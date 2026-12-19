-- V1 product contract (CBD-28), part 2: recommendations are Azure Advisor records only.
--
-- CloudLedger's own recommendation rules and the merge of CloudLedger and Advisor items are
-- retired (OD-C03-04). Their records are archived with their workflow and history, never deleted
-- and never relabelled as Microsoft records (OD-C03-16). Each Azure Advisor recommendation is one
-- record, identified by its Advisor id. Values the earlier parser may have defaulted or derived
-- (impact, solution, monthly savings, CloudLedger wording, confidence) move to `legacy` and show
-- as "not provided" until Advisor is read again. Advisor's state moves to its own columns and
-- never changes the customer's workflow (OD-C03-18). Savings estimates are stored individually as
-- the exact values Advisor returned, never summed (OD-C03-15 as amended, CBD-28a). Every changed
-- row is copied first to `private.v1_migration_before_image` (recovery: docs/DATABASE.md).

begin;

lock table public.sync_jobs in exclusive mode;
do $$
begin
  if exists (select 1 from public.sync_jobs where status = 'running') then
    raise exception 'V1 migration: a synchronization job is running; stop the worker first';
  end if;
end;
$$;

-- The record key of an Advisor recommendation, from its id (also in TypeScript:
-- src/lib/domain/advisor-identity.ts). Ids too long for the key are hashed.
create or replace function private.advisor_identity_key(p_id text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when char_length('advisor:' || lower(p_id)) <= 300 then 'advisor:' || lower(p_id)
    else 'advisor:sha256:' || encode(sha256(convert_to(lower(p_id), 'UTF8')), 'hex')
  end
$$;
revoke all on function private.advisor_identity_key(text) from public, anon, authenticated;

insert into private.v1_migration_before_image (table_name, row_id, before)
select 'recommendations', r.id, to_jsonb(r) from public.recommendations r;

-- The savings pair check is replaced after the data steps (N7). Found by its definition.
do $$
declare
  c text;
begin
  for c in
    select conname from pg_constraint
     where conrelid = 'public.recommendations'::regclass and contype = 'c'
       and pg_get_constraintdef(oid) ilike '%(estimated_monthly_savings IS NULL) = (savings_currency IS NULL)%'
  loop
    execute format('alter table public.recommendations drop constraint %I', c);
  end loop;
end;
$$;

alter table public.recommendations
  alter column priority drop not null,
  alter column recommended_action drop not null,
  alter column explanation drop not null,
  alter column confidence drop not null,
  alter column confidence drop default,
  alter column category drop not null,
  add column provider_status_at timestamptz,
  add column provider_identity text check (char_length(provider_identity) <= 2000),
  add column retired_at timestamptz,
  add column retired_reason text check (retired_reason in (
    'cloudledger_rule_retired', 'merged_record_archived', 'duplicate_advisor_identity',
    'advisor_identity_unverified')),
  add column legacy jsonb,
  add column advisor_savings_amount numeric,
  add column advisor_annual_savings_amount numeric,
  add constraint recommendations_retired_pair check ((retired_at is null) = (retired_reason is null));

alter table public.recommendations drop constraint recommendations_provider_status_check;
alter table public.recommendations add constraint recommendations_provider_status_check
  check (provider_status in ('New', 'InProgress', 'Completed', 'Postponed', 'Dismissed'));

-- Archived rows never block an Advisor record with the same key.
alter table public.recommendations drop constraint recommendations_client_dedupe_key_key;

alter table public.recommendation_history drop constraint recommendation_history_event_type_check;
alter table public.recommendation_history add constraint recommendation_history_event_type_check
  check (event_type in ('detected', 'status_changed', 'note', 'reopened', 'auto_resolved',
                        'assigned', 'provider_state', 'retired'));

-- ---------------------------------------------------------------------------------------------
-- Classification (the workflow status, assignee and history of every row stay as they are)
-- ---------------------------------------------------------------------------------------------
create temporary table v1_recommendation_class on commit drop as
with base as (
  select r.id, r.client_id, r.last_evaluated_at,
         'advisor' = any(r.sources)
           or (not (r.sources && array['advisor', 'cloudledger']) and r.rule_id like 'advisor.%')
           as has_advisor,
         'cloudledger' = any(r.sources)
           or (not (r.sources && array['advisor', 'cloudledger']) and r.rule_id not like 'advisor.%')
           as has_cloudledger,
         -- Verified identity: an Advisor recommendation id under the row's own subscription.
         case when s.id is not null
               and substring(lower(r.external_id) from
                     '^/subscriptions/([^/]+)(?:/.*)?/providers/microsoft\.advisor/recommendations/[^/]+$')
                   = lower(s.external_id)
              then lower(r.external_id) end as identity
    from public.recommendations r
    left join public.cloud_subscriptions s on s.client_id = r.client_id and s.id = r.subscription_id
), ranked as (
  select b.*,
         case when b.has_advisor and not b.has_cloudledger and b.identity is not null
              then row_number() over (partition by b.client_id, b.identity
                                      order by b.last_evaluated_at desc, b.id) end as rn
    from base b
)
select id, identity,
       case when not has_advisor then 'cloudledger_rule_retired'
            when has_cloudledger then 'merged_record_archived'
            when identity is null then 'advisor_identity_unverified'
            when rn > 1 then 'duplicate_advisor_identity'
       end as reason
  from ranked;

-- Archived: nothing else changes.
update public.recommendations r
   set retired_at = now(), retired_reason = c.reason, provider_identity = c.identity
  from v1_recommendation_class c
 where c.id = r.id and c.reason is not null;

insert into public.recommendation_history (organization_id, client_id, recommendation_id, event_type, note)
select r.organization_id, r.client_id, r.id, 'retired',
       'Archived by the V1 product contract (CBD-28): ' || case c.reason
         when 'cloudledger_rule_retired' then
           'CloudLedger recommendation rules are no longer evaluated.'
         when 'merged_record_archived' then
           'this record combined a CloudLedger rule with an Azure Advisor recommendation; Azure Advisor recommendations are now separate records.'
         when 'advisor_identity_unverified' then
           'its Azure Advisor recommendation id could not be verified for its subscription.'
         else
           'another record of the same Azure Advisor recommendation is kept as the current record.'
       end
  from public.recommendations r
  join v1_recommendation_class c on c.id = r.id
 where c.reason is not null;

-- Kept Advisor records: values that may have been defaulted or derived move to `legacy` and are
-- "not provided" until Advisor is read again. The title (Advisor's problem text) is kept. The
-- category is kept only where the rule id shows Microsoft's own category; the earlier parser
-- defaulted a missing one to OperationalExcellence.
update public.recommendations r
   set legacy = jsonb_build_object(
         'dedupe_key', r.dedupe_key, 'priority', r.priority,
         'recommended_action', r.recommended_action, 'explanation', r.explanation,
         'estimated_monthly_savings', r.estimated_monthly_savings,
         'savings_currency', r.savings_currency, 'limitations', r.limitations,
         'confidence', r.confidence, 'provider_status', r.provider_status,
         'category', r.category, 'evidence', r.evidence),
       priority = null,
       recommended_action = null,
       explanation = null,
       estimated_monthly_savings = null,
       savings_currency = null,
       limitations = null,
       confidence = null,
       category = case when r.rule_id in ('advisor.cost', 'advisor.security',
                                          'advisor.highavailability', 'advisor.performance')
                       then r.category end,
       provider_identity = c.identity,
       provider_status = case when r.evidence ->> 'advisorStatus'
                                   in ('New', 'InProgress', 'Completed', 'Postponed', 'Dismissed')
                              then r.evidence ->> 'advisorStatus' end,
       provider_status_at = r.last_evaluated_at,
       evidence = case when jsonb_typeof(r.evidence) = 'object' then r.evidence else '{}'::jsonb end
                  || jsonb_build_object('migratedFromV0', true),
       dedupe_key = private.advisor_identity_key(c.identity)
  from v1_recommendation_class c
 where c.id = r.id and c.reason is null;

-- One non-archived record per key (a remaining collision aborts the whole migration).
create unique index recommendations_client_dedupe_key_uidx
  on public.recommendations (organization_id, client_id, dedupe_key) where retired_at is null;

-- Savings (N7): a currency exactly when an amount is stored; Advisor amounts are positive.
alter table public.recommendations
  add constraint recommendations_savings_currency_pair check (
    (savings_currency is not null) = (estimated_monthly_savings is not null
                                      or advisor_savings_amount is not null
                                      or advisor_annual_savings_amount is not null)),
  add constraint recommendations_advisor_savings_positive
    check (advisor_savings_amount is null or advisor_savings_amount > 0),
  add constraint recommendations_advisor_annual_savings_positive
    check (advisor_annual_savings_amount is null or advisor_annual_savings_amount > 0),
  -- Old-worker fence: a CloudLedger rule or a merged item can no longer be written as current.
  add constraint recommendations_advisor_current
    check (retired_at is not null or (sources = '{advisor}' and provider_identity is not null));

-- One definition of "current": not archived, active in Advisor (or state not reported), returned
-- by the latest complete read, resource not confirmed deleted.
alter table public.recommendations
  add column is_current boolean generated always as (
    retired_at is null
    and (provider_status is null or provider_status in ('New', 'InProgress'))
    and not (evidence ? 'notReturnedSince')
    and not (evidence ? 'resourceDeletedAt')
  ) stored;
create index recommendations_client_current_idx on public.recommendations (client_id, is_current);

-- Advisor's state is recorded in the history by the trigger that records workflow transitions,
-- so a state change and its event are written together (N-02). Users cannot change it, and a
-- user's decision no longer clears it (OD-C03-18). Created after the data steps above, which
-- therefore record no events.
create or replace function private.track_recommendation_status()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  system_change boolean := (select auth.uid()) is null;
begin
  if not system_change then
    new.status_note := old.status_note;
    new.provider_status := old.provider_status;
    new.provider_status_at := old.provider_status_at;
  end if;
  if new.status is distinct from old.status then
    insert into public.recommendation_history (organization_id, client_id, recommendation_id, event_type, from_status, to_status, actor_id, note)
    values (new.organization_id, new.client_id, new.id,
            case when system_change and new.status = 'completed' then 'auto_resolved'
                 when system_change and new.status = 'open' then 'reopened'
                 else 'status_changed' end,
            old.status, new.status, (select auth.uid()),
            case when system_change then new.status_note end);
    if not system_change then
      perform private.write_audit(new.organization_id, 'recommendation.status_changed', 'recommendation', new.id::text, new.client_id,
        jsonb_build_object('from', old.status, 'to', new.status, 'title', new.title));
    end if;
  end if;
  if new.assigned_to is distinct from old.assigned_to then
    insert into public.recommendation_history (organization_id, client_id, recommendation_id, event_type, actor_id, note)
    values (new.organization_id, new.client_id, new.id, 'assigned', (select auth.uid()), new.assigned_to::text);
  end if;
  if system_change and new.provider_status is distinct from old.provider_status then
    insert into public.recommendation_history (organization_id, client_id, recommendation_id, event_type, note)
    values (new.organization_id, new.client_id, new.id, 'provider_state',
            format('Azure Advisor: %s → %s.',
                   coalesce(old.provider_status, 'not reported'),
                   coalesce(new.provider_status, 'not reported')));
  end if;
  if system_change and new.evidence ? 'resourceDeletedAt'
     and not coalesce(old.evidence ? 'resourceDeletedAt', false) then
    insert into public.recommendation_history (organization_id, client_id, recommendation_id, event_type, note)
    values (new.organization_id, new.client_id, new.id, 'provider_state',
            'The resource was deleted (confirmed by Azure Resource Manager).');
  end if;
  return new;
end;
$$;

revoke all on function private.track_recommendation_status() from public, anon, authenticated;

-- Metric rotation (CX-V1T-01): every resource, deferred ones included, is read by oldest attempt.
-- The C1 comment said deferred reads were retried first (CX-V1T3-02). Metadata only.
comment on column public.resources.metrics_status is
  'Outcome of the last metric collection attempt (C1): collected (usable points stored), no_data (Azure answered with no points), rejected (Azure returned points but none was usable), partial (some metrics stored, some failed or were rejected), deferred (temporary failure such as throttling; read again in its turn, by oldest attempt), failed (the read failed, e.g. missing permission). Null: unknown or never attempted.';

commit;

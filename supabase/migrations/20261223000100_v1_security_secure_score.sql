-- V1 product contract (CBD-28), part 1: security simplification and Microsoft Secure Score.
--
-- CloudLedger's own security checks are retired (OD-C03-02, OD-C03-03). Their findings are kept as
-- archived history, never deleted and never relabelled as Microsoft findings (OD-C03-16). Defender
-- for Cloud findings keep the customer's workflow untouched; Microsoft's state moves to its own
-- columns (OD-C03-18), derived only from provider evidence. Severities that the earlier parser may
-- have defaulted become "not provided" until Microsoft is read again. Microsoft Secure Score gets
-- its own table and capability. The capability `security` (the retired rules stage) is replaced by
-- `secure_score` in every capability list; open retries and obligations that only awaited it are
-- settled with a recorded reason. The job-claim functions require the V1 worker contract, so a
-- worker built before this migration cannot claim a job. Every changed row is copied first to
-- `private.v1_migration_before_image` (recovery: docs/DATABASE.md).

-- The Supabase CLI adds no transaction: the whole migration is one explicit transaction, so it
-- applies completely or not at all.
begin;

-- Fence: no synchronization may run while the migration changes what synchronizations write.
lock table public.sync_jobs in exclusive mode;
do $$
begin
  if exists (select 1 from public.sync_jobs where status = 'running') then
    raise exception 'V1 migration: a synchronization job is running; stop the worker first';
  end if;
end;
$$;

create table private.v1_migration_before_image (
  id bigserial primary key,
  table_name text not null,
  row_id uuid not null,
  before jsonb not null,
  migrated_at timestamptz not null default now()
);
revoke all on private.v1_migration_before_image from public, anon, authenticated, service_role;
revoke all on sequence private.v1_migration_before_image_id_seq
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- Security findings
-- ---------------------------------------------------------------------------------------------
insert into private.v1_migration_before_image (table_name, row_id, before)
select 'security_findings', f.id, to_jsonb(f) from public.security_findings f;

alter table public.security_findings
  alter column severity drop not null,
  alter column description drop not null,
  add column provider_status text check (provider_status in ('Unhealthy', 'Healthy')),
  add column provider_status_at timestamptz,
  add column provider_identity text check (char_length(provider_identity) <= 1000),
  add column retired_at timestamptz,
  add column retired_reason text check (retired_reason in ('cloudledger_check_retired')),
  add column legacy jsonb,
  add constraint security_findings_retired_pair check ((retired_at is null) = (retired_reason is null));

-- Archived rows never block a provider record with the same key.
alter table public.security_findings drop constraint security_findings_client_dedupe_key_key;
create unique index security_findings_client_dedupe_key_uidx
  on public.security_findings (organization_id, client_id, dedupe_key) where retired_at is null;

alter table public.security_finding_history
  drop constraint security_finding_history_event_type_check,
  add constraint security_finding_history_event_type_check
    check (event_type in ('detected', 'status_changed', 'note', 'reopened', 'auto_resolved',
                          'assigned', 'provider_state', 'retired'));

-- Defender: Microsoft's state from provider evidence only. `last_observed_at` is set only when the
-- Unhealthy query returned the assessment; a later system auto-resolution records the Healthy
-- result or the confirmed deletion. The customer's workflow is not read and not changed.
with last_resolution as (
  select distinct on (f.id) f.id, h.note, h.created_at
    from public.security_findings f
    join public.security_finding_history h on h.client_id = f.client_id and h.finding_id = f.id
   where f.source = 'defender' and h.event_type = 'auto_resolved' and h.actor_id is null
     and h.created_at > f.last_observed_at
   order by f.id, h.created_at desc
), identity as (
  select f.id,
         case when lower(f.external_id) ~ '^/subscriptions/[^/]+(/.*)?/providers/microsoft\.security/assessments/[^/]+$'
                   and substring(lower(f.external_id) from '^/subscriptions/([^/]+)') = lower(s.external_id)
              then lower(f.external_id) end as provider_identity
    from public.security_findings f
    left join public.cloud_subscriptions s on s.client_id = f.client_id and s.id = f.subscription_id
   where f.source = 'defender'
)
update public.security_findings f
   set provider_status = case when r.note = 'Defender for Cloud reports this assessment as healthy.'
                              then 'Healthy' else 'Unhealthy' end,
       provider_status_at = case when r.note = 'Defender for Cloud reports this assessment as healthy.'
                                 then r.created_at else f.last_observed_at end,
       evidence = case when r.note like 'The resource was deleted%'
                       then f.evidence || jsonb_build_object('resourceDeletedAt', r.created_at)
                       else f.evidence end,
       legacy = jsonb_build_object('severity', f.severity, 'description', f.description),
       severity = null,
       description = nullif(f.description, 'See Defender for Cloud.'),
       provider_identity = i.provider_identity
  from identity i
  left join last_resolution r on r.id = i.id
 where f.id = i.id;

-- CloudLedger security checks: archived, with a history record; nothing else changes.
update public.security_findings
   set retired_at = now(), retired_reason = 'cloudledger_check_retired'
 where source = 'cloudledger';
insert into public.security_finding_history (organization_id, client_id, finding_id, event_type, note)
select organization_id, client_id, id, 'retired',
       'Archived by the V1 product contract (CBD-28): CloudLedger security checks are no longer evaluated.'
  from public.security_findings where source = 'cloudledger';

-- A worker built before this migration cannot write a CloudLedger check as current.
alter table public.security_findings
  add constraint security_findings_cloudledger_retired check (source <> 'cloudledger' or retired_at is not null),
  add column is_current boolean generated always as (
    retired_at is null
    and provider_status is distinct from 'Healthy'
    and not (evidence ? 'notReturnedSince')
    and not (evidence ? 'resourceDeletedAt')
  ) stored;
create index security_findings_client_current_idx on public.security_findings (client_id, is_current);
create index security_findings_identity_idx on public.security_findings (client_id, provider_identity);

-- Microsoft's state is recorded in the history by the same trigger that records workflow
-- transitions, so a state change and its event are written together or not at all (N-02).
-- Created after the data steps above, which therefore record no events.
create or replace function private.track_finding_status()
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
  end if;
  if new.status is distinct from old.status then
    if new.status = 'resolved' and old.status <> 'resolved' then
      new.resolved_at := now();
    elsif new.status <> 'resolved' then
      new.resolved_at := null;
    end if;
    insert into public.security_finding_history (organization_id, client_id, finding_id, event_type, from_status, to_status, actor_id, note)
    values (new.organization_id, new.client_id, new.id,
            case when system_change and new.status = 'resolved' then 'auto_resolved'
                 when system_change and old.status = 'resolved' then 'reopened'
                 else 'status_changed' end,
            old.status, new.status, (select auth.uid()),
            case when system_change then new.status_note end);
    if not system_change then
      perform private.write_audit(new.organization_id, 'finding.status_changed', 'security_finding', new.id::text, new.client_id,
        jsonb_build_object('from', old.status, 'to', new.status, 'title', new.title));
    end if;
  end if;
  if new.assigned_to is distinct from old.assigned_to then
    insert into public.security_finding_history (organization_id, client_id, finding_id, event_type, actor_id, note)
    values (new.organization_id, new.client_id, new.id, 'assigned', (select auth.uid()), new.assigned_to::text);
  end if;
  if system_change and new.provider_status is not null
     and new.provider_status is distinct from old.provider_status then
    insert into public.security_finding_history (organization_id, client_id, finding_id, event_type, note)
    values (new.organization_id, new.client_id, new.id, 'provider_state',
            format('Microsoft Defender for Cloud: %s → %s.',
                   coalesce(old.provider_status, 'not recorded'), new.provider_status));
  end if;
  if system_change and new.evidence ? 'resourceDeletedAt'
     and not coalesce(old.evidence ? 'resourceDeletedAt', false) then
    insert into public.security_finding_history (organization_id, client_id, finding_id, event_type, note)
    values (new.organization_id, new.client_id, new.id, 'provider_state',
            'The resource was deleted (confirmed by Azure Resource Manager).');
  end if;
  return new;
end;
$$;

revoke all on function private.track_finding_status() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Microsoft Secure Score (P-19), one row per score item and subscription
-- ---------------------------------------------------------------------------------------------
create table public.secure_scores (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  subscription_id uuid not null,
  external_id text not null check (char_length(external_id) <= 500),
  score_name text not null check (char_length(score_name) <= 200),
  display_name text check (char_length(display_name) <= 300),
  score_current numeric,
  score_max numeric,
  percentage numeric,
  weight bigint,
  controls jsonb not null default '[]'::jsonb check (jsonb_typeof(controls) = 'array'),
  controls_complete boolean not null default false,
  observed_at timestamptz not null,
  not_returned_since timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (client_id, subscription_id, score_name),
  unique (client_id, id),
  foreign key (organization_id, client_id) references public.clients (organization_id, id) on delete cascade,
  foreign key (client_id, subscription_id) references public.cloud_subscriptions (client_id, id) on delete cascade
);
create index secure_scores_client_idx on public.secure_scores (client_id);
create trigger secure_scores_updated_at before update on public.secure_scores
  for each row execute function private.set_updated_at();
create trigger secure_scores_immutable before update on public.secure_scores
  for each row execute function private.forbid_tenant_change();
alter table public.secure_scores enable row level security;
revoke all on public.secure_scores from public, anon, authenticated;
grant select on public.secure_scores to authenticated;
grant select, insert, update, delete on public.secure_scores to service_role;
create policy secure_scores_select on public.secure_scores for select to authenticated
  using (client_id in (select private.accessible_client_ids('security.view')));

-- ---------------------------------------------------------------------------------------------
-- Capabilities: `security` (the retired rules stage) is replaced by `secure_score`
-- ---------------------------------------------------------------------------------------------
create or replace function private.capability_sync_kind(p_capability text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_capability
    when 'inventory' then 'inventory'
    when 'resource_health' then 'inventory'
    when 'service_health' then 'inventory'
    when 'secure_score' then 'security'
    when 'defender' then 'security'
    when 'costs' then 'costs'
    when 'metrics' then 'metrics'
    when 'activity' then 'activity'
  end;
$$;

create or replace function private.kind_reads_capability(p_kind text, p_capability text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case
    when p_kind = 'full' then p_capability in ('inventory', 'resource_health', 'service_health',
      'secure_score', 'defender', 'costs', 'metrics', 'activity', 'advisor')
    else p_kind = private.capability_sync_kind(p_capability)
  end;
$$;

create or replace function public.sync_retry_superseded(p_job_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  r public.sync_jobs;
  needed text[];
  c text;
  since timestamptz;
begin
  select * into r from public.sync_jobs where id = p_job_id;
  if not found or r.trigger <> 'retry' or r.follow_up_of is null then
    return false;
  end if;
  needed := case when cardinality(r.retry_capabilities) > 0 then r.retry_capabilities
                 else array(select x from unnest(array['inventory', 'resource_health',
                                   'service_health', 'secure_score', 'defender', 'costs', 'metrics',
                                   'activity', 'advisor']) x
                             where private.kind_reads_capability(r.kind, x)) end;
  if cardinality(needed) = 0 then
    return false;
  end if;
  foreach c in array needed loop
    select greatest(r.created_at, max(p.finished_at)) into since
      from public.sync_jobs p
     where p.connection_id = r.connection_id and p.id <> r.id
       and p.follow_up_state in ('pending', 'scheduled') and c = any (p.follow_up_capabilities);
    if not private.sync_capability_discharged(r.connection_id, since, c, r.id) then
      return false;
    end if;
  end loop;
  return true;
end;
$$;

create or replace function public.connection_sync_states(p_org uuid,
                                              p_client uuid default null)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  with conns as (
    select c.id from public.cloud_connections c
     where c.organization_id = p_org
       and (p_client is null or c.client_id = p_client)
  ),
  states as (
    select c.id,
      (select coalesce(jsonb_agg(jsonb_build_object(
                'id', q.id, 'kind', q.kind, 'trigger', q.trigger, 'status', q.status,
                'run_after', q.run_after, 'retry_capabilities', q.retry_capabilities,
                'stage', q.stage, 'progress', q.progress)
                order by q.created_at), '[]'::jsonb)
         from public.sync_jobs q
        where q.connection_id = c.id and q.status in ('queued', 'running')) as active,
      (select jsonb_build_object('id', f.id, 'kind', f.kind, 'status', f.status,
                                 'finished_at', f.finished_at, 'finish_seq', f.finish_seq,
                                 'error_summary', f.error_summary)
         from public.sync_jobs f
        where f.connection_id = c.id and f.finish_seq is not null
          and f.status in ('succeeded', 'partial', 'failed')
        order by f.finish_seq desc limit 1) as last_finished,
      (select max(f.finish_seq) from public.sync_jobs f
        where f.connection_id = c.id and f.finish_seq is not null) as max_seq,
      (select jsonb_object_agg(cap, jsonb_strip_nulls(jsonb_build_object(
                'last_read', (select jsonb_build_object('job_id', j.id, 'finished_at', j.finished_at,
                                                        'result', j.capability_results -> cap)
                                from public.sync_jobs j
                               where j.connection_id = c.id and j.finish_seq is not null
                                 and j.status in ('succeeded', 'partial', 'failed')
                                 and j.capability_results ? cap
                                 and (j.capability_results -> cap ->> 'status') <> 'skipped'
                               order by j.finish_seq desc limit 1),
                'skipped', (select case when (j.capability_results -> cap ->> 'status') = 'skipped'
                                        then jsonb_build_object('job_id', j.id,
                                               'finished_at', j.finished_at,
                                               'result', j.capability_results -> cap) end
                              from public.sync_jobs j
                             where j.connection_id = c.id and j.finish_seq is not null
                               and j.status in ('succeeded', 'partial', 'failed')
                               and j.capability_results ? cap
                             order by j.finish_seq desc limit 1),
                'retry', (select jsonb_build_object('job_id', q.id, 'run_after', q.run_after)
                            from public.sync_jobs q
                           where q.connection_id = c.id and q.status = 'queued'
                             and q.trigger = 'retry' and cap = any (q.retry_capabilities)
                           order by q.run_after limit 1))))
         from unnest(array['inventory', 'resource_health', 'service_health', 'secure_score',
                           'defender', 'costs', 'metrics', 'activity', 'advisor']) cap)
        as capabilities
      from conns c
  )
  select jsonb_build_object(
    'cursor', coalesce((select max(max_seq) from states), 0),
    'connections', coalesce(jsonb_agg(jsonb_build_object(
        'connection_id', s.id, 'active', s.active, 'last_finished', s.last_finished,
        'capabilities', s.capabilities)), '[]'::jsonb))
    from states s;
$$;

create or replace function public.record_connection_check(
  p_connection_id uuid, p_actor uuid, p_capabilities jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  conn public.cloud_connections;
  k text;
  v jsonb;
  merged jsonb;
begin
  conn := private.lock_manageable_connection_for(p_connection_id, p_actor);
  if p_capabilities is null or jsonb_typeof(p_capabilities) <> 'object' then
    raise exception 'The capability check must be an object' using errcode = '22023';
  end if;
  merged := coalesce(conn.capabilities, '{}'::jsonb);
  for k, v in select * from jsonb_each(p_capabilities) loop
    if k not in ('inventory', 'costs', 'metrics', 'advisor', 'secure_score', 'defender', 'activity',
                 'resource_health', 'service_health') then
      raise exception 'Unknown capability' using errcode = '22023';
    end if;
    if jsonb_typeof(v) <> 'object'
       or exists (select 1 from jsonb_object_keys(v) x
                   where x not in ('status', 'message', 'checkedAt', 'source'))
       or v ->> 'source' is distinct from 'connection_check'
       or (v ->> 'status') is null
       or (v ->> 'status') not in ('available', 'partial', 'missing_permission', 'unsupported',
                                  'error', 'unknown')
       or jsonb_typeof(v -> 'status') <> 'string'
       or (v ? 'message' and (jsonb_typeof(v -> 'message') <> 'string'
                              or char_length(v ->> 'message') > 500))
       or jsonb_typeof(v -> 'checkedAt') is distinct from 'string' then
      raise exception 'Invalid capability check entry' using errcode = '22023';
    end if;
    begin
      perform (v ->> 'checkedAt')::timestamptz;
    exception when others then
      raise exception 'Invalid capability check time' using errcode = '22023';
    end;
    if (v ->> 'checkedAt')::timestamptz > now() + interval '5 minutes' then
      raise exception 'Invalid capability check time' using errcode = '22023';
    end if;
    -- A synchronization result (no source) is authoritative and newer information.
    if merged ? k and (merged -> k ->> 'source') is distinct from 'connection_check' then
      continue;
    end if;
    merged := merged || jsonb_build_object(k, v);
  end loop;
  update public.cloud_connections set capabilities = merged where id = conn.id;
end;
$$;

-- Stored capability statuses: the retired capability's status is removed from each connection,
-- so the engine, which carries stored statuses forward, never keeps reporting it.
insert into private.v1_migration_before_image (table_name, row_id, before)
select 'cloud_connections', c.id, to_jsonb(c) from public.cloud_connections c
 where c.capabilities ? 'security';
update public.cloud_connections set capabilities = capabilities - 'security'
 where capabilities ? 'security';

-- Open obligations and queued retries that awaited the retired capability.
insert into private.v1_migration_before_image (table_name, row_id, before)
select 'sync_jobs', j.id, to_jsonb(j) from public.sync_jobs j
 where ('security' = any (coalesce(j.follow_up_capabilities, '{}'::text[]))
        and j.follow_up_state in ('pending', 'scheduled'))
    or (j.status = 'queued' and 'security' = any (coalesce(j.retry_capabilities, '{}'::text[])));

update public.sync_jobs
   set follow_up_capabilities = array_remove(follow_up_capabilities, 'security')
 where follow_up_state in ('pending', 'scheduled') and 'security' = any (follow_up_capabilities);
update public.sync_jobs
   set follow_up_state = 'not_scheduled', follow_up_note = 'capability_retired',
       follow_up_check_after = null
 where follow_up_state in ('pending', 'scheduled') and cardinality(follow_up_capabilities) = 0;
update public.sync_jobs
   set retry_capabilities = array_remove(retry_capabilities, 'security')
 where status = 'queued' and 'security' = any (retry_capabilities);
update public.sync_jobs
   set status = 'cancelled', finished_at = now(),
       error_summary = 'Capability retired by the V1 product contract (CBD-28)'
 where status = 'queued' and trigger = 'retry' and retry_capabilities is not null
   and cardinality(retry_capabilities) = 0
   and id in (select row_id from private.v1_migration_before_image where table_name = 'sync_jobs');

-- ---------------------------------------------------------------------------------------------
-- Worker contract fence: only a worker built for this schema can claim a job
-- ---------------------------------------------------------------------------------------------
alter function public.claim_sync_job(text) rename to claim_sync_job_v0;
alter function public.claim_sync_job_v0(text) set schema private;
alter function public.claim_sync_job_scoped(text, uuid) rename to claim_sync_job_scoped_v0;
alter function public.claim_sync_job_scoped_v0(text, uuid) set schema private;
revoke all on function private.claim_sync_job_v0(text) from public, anon, authenticated, service_role;
revoke all on function private.claim_sync_job_scoped_v0(text, uuid)
  from public, anon, authenticated, service_role;

create function public.claim_sync_job(p_worker text, p_contract integer)
returns setof public.sync_jobs
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_contract is distinct from 2 then
    raise exception 'worker contract mismatch' using errcode = '22023';
  end if;
  return query select * from private.claim_sync_job_v0(p_worker);
end;
$$;
create function public.claim_sync_job_scoped(p_worker text, p_connection_id uuid, p_contract integer)
returns setof public.sync_jobs
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_contract is distinct from 2 then
    raise exception 'worker contract mismatch' using errcode = '22023';
  end if;
  return query select * from private.claim_sync_job_scoped_v0(p_worker, p_connection_id);
end;
$$;
revoke all on function public.claim_sync_job(text, integer) from public, anon, authenticated;
revoke all on function public.claim_sync_job_scoped(text, uuid, integer) from public, anon, authenticated;
grant execute on function public.claim_sync_job(text, integer) to service_role;
grant execute on function public.claim_sync_job_scoped(text, uuid, integer) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Demo seeding writes the synthetic Secure Scores too (same function, one more table)
-- ---------------------------------------------------------------------------------------------
create or replace function public.seed_demo_workspace(p_org uuid, p_owner uuid, p_seed jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  t text;
begin
  if not exists (
    select 1 from public.organizations o
      join public.organization_members m on m.organization_id = o.id
     where o.id = p_org and o.is_demo and m.user_id = p_owner and m.role = 'owner') then
    raise exception 'Not a demo organization owned by this user' using errcode = '42501';
  end if;
  -- Every row must belong to the demo organization.
  if exists (select 1 from jsonb_each(p_seed) s, jsonb_array_elements(
               case when jsonb_typeof(s.value) = 'array' then s.value else '[]'::jsonb end) r
             where (r ->> 'organization_id')::uuid is distinct from p_org) then
    raise exception 'Seed rows must belong to the demo organization' using errcode = '22023';
  end if;
  foreach t in array array[
    'clients', 'environments', 'cloud_connections', 'cloud_subscriptions', 'projects',
    'classification_rules', 'resources', 'resource_relationships', 'cost_records', 'budgets',
    'budget_alerts', 'security_findings', 'security_finding_history', 'secure_scores',
    'recommendations', 'recommendation_history', 'metric_records', 'health_events', 'sync_jobs',
    'resource_changes']
  loop
    perform private.seed_rows(t, p_seed -> t);
  end loop;
  if p_seed ? 'org_policy' and jsonb_typeof(p_seed -> 'org_policy') = 'object' then
    update public.governance_policies g
       set (required_tags, require_environment, require_project, require_budget, enabled, updated_at) =
           (select r.required_tags, r.require_environment, r.require_project, r.require_budget, r.enabled, now()
              from jsonb_populate_record(g, p_seed -> 'org_policy') r)
     where g.organization_id = p_org and g.client_id is null;
  end if;
  foreach t in array array[
    'governance_policies', 'notifications', 'notification_preferences', 'audit_logs', 'reports']
  loop
    perform private.seed_rows(t, p_seed -> t);
  end loop;
end;
$$;

revoke all on function public.seed_demo_workspace(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.seed_demo_workspace(uuid, uuid, jsonb) to service_role;

commit;

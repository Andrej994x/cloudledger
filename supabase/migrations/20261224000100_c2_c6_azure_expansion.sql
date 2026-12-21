-- C2–C6 Azure expansion (owner approval 2026-12-20; docs/analysis/azure-api-coverage).
--
-- Additive and backward-compatible: no existing row is deleted or rewritten, except the
-- capability lists of SQL functions and the job-claim contract. New:
--   * public.provider_records — Microsoft records of ten read-only sources (change history,
--     locks, role assignments and definitions, Defender plan settings, Azure Policy assignment
--     summaries and states, Backup items and jobs, patch assessments, Service Health impacted
--     resources, maintenance updates). Values are stored as Microsoft returned them.
--   * public.cost_forecasts — Microsoft Cost Management forecast rows, never mixed with actual
--     cost records.
--   * public.monitor_alerts (+ history) — Azure Monitor fired alerts: Microsoft's monitor
--     condition and alert state are kept apart from the customer's workflow.
--   * health_events: Microsoft's event type, status and impact window, stored as returned.
--   * Twelve capabilities, three narrow job kinds for bounded retries, worker contract 3.
--   * private.provider_quota_waits — throttling waits per Microsoft principal (tenant and
--     application), honoured by every connection that uses the same service principal.
--   * monitoring.manage permission (alert workflow).
--   * Retention of the new history follows the organization's `changes` period.

begin;

-- Fence: no synchronization may run while the migration changes what synchronizations write.
lock table public.sync_jobs in exclusive mode;
do $$
begin
  if exists (select 1 from public.sync_jobs where status = 'running') then
    raise exception 'C2-C6 migration: a synchronization job is running; stop the worker first';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Permission: monitoring.manage (alert workflow)
-- ---------------------------------------------------------------------------------------------
create or replace function private.role_permissions(p_role text)
returns text[]
language sql
immutable
set search_path = ''
as $$
  select case p_role
    when 'owner' then array[
      'org.view','org.manage','members.manage','clients.view','clients.manage',
      'connections.view','connections.manage','sync.trigger','inventory.view',
      'classification.manage','projects.manage','costs.view','budgets.manage',
      'security.view','security.manage','monitoring.view','monitoring.manage','changes.view',
      'recommendations.view','recommendations.manage','governance.view',
      'governance.manage','reports.generate','audit.view','notifications.view']
    when 'admin' then array[
      'org.view','org.manage','clients.view','clients.manage',
      'connections.view','connections.manage','sync.trigger','inventory.view',
      'classification.manage','projects.manage','costs.view','budgets.manage',
      'security.view','security.manage','monitoring.view','monitoring.manage','changes.view',
      'recommendations.view','recommendations.manage','governance.view',
      'governance.manage','reports.generate','audit.view','notifications.view']
    when 'cloud_engineer' then array[
      'org.view','clients.view','connections.view','sync.trigger','inventory.view',
      'classification.manage','costs.view','security.view','security.manage',
      'monitoring.view','monitoring.manage','changes.view','recommendations.view',
      'recommendations.manage','governance.view','reports.generate','notifications.view']
    when 'finance' then array[
      'org.view','clients.view','connections.view','inventory.view','costs.view',
      'budgets.manage','recommendations.view','governance.view','reports.generate',
      'notifications.view']
    when 'security_analyst' then array[
      'org.view','clients.view','connections.view','inventory.view','security.view',
      'security.manage','monitoring.view','monitoring.manage','changes.view',
      'recommendations.view','governance.view','reports.generate','notifications.view']
    when 'viewer' then array[
      'org.view','clients.view','connections.view','inventory.view','costs.view',
      'security.view','monitoring.view','changes.view','recommendations.view',
      'governance.view','reports.generate','notifications.view']
    else array[]::text[]
  end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Microsoft records of the read-only sources (snapshots and events)
-- ---------------------------------------------------------------------------------------------
create table public.provider_records (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  subscription_id uuid not null,
  source text not null check (source in (
    'resource_change', 'lock', 'role_assignment', 'role_definition', 'defender_plan',
    'policy_assignment', 'policy_state', 'backup_item', 'backup_job', 'patch_assessment',
    'impacted_resource', 'maintenance_update')),
  -- Microsoft's identifier as returned, and its lower-cased comparison key.
  external_id text not null check (char_length(external_id) between 1 and 1000),
  external_key text not null check (char_length(external_key) between 1 and 1000
                                    and external_key = lower(external_key)),
  -- The Azure resource the record concerns (lower-cased ARM id); no foreign key, so records of
  -- deleted resources and of resources outside the inventory are kept.
  resource_key text check (resource_key is null
                           or (char_length(resource_key) <= 1000 and resource_key = lower(resource_key))),
  title text check (char_length(title) <= 500),
  -- Microsoft's primary state value, verbatim (never a CloudLedger verdict).
  state text check (char_length(state) <= 200),
  -- Microsoft's time for the record (change time, job start, assessment time, ...).
  provider_time timestamptz,
  data jsonb not null default '{}'::jsonb
    check (jsonb_typeof(data) = 'object' and pg_column_size(data) < 131072),
  first_observed_at timestamptz not null,
  observed_at timestamptz not null,
  -- Set when a complete read of a snapshot source no longer returned the record. Absence is not
  -- deletion, resolution or recovery; the record stays as last observed.
  not_returned_since timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (client_id, source, external_key),
  unique (client_id, id),
  foreign key (organization_id, client_id) references public.clients (organization_id, id) on delete cascade,
  foreign key (client_id, subscription_id) references public.cloud_subscriptions (client_id, id) on delete cascade
);
create index provider_records_client_source_time_idx
  on public.provider_records (client_id, source, provider_time desc);
create index provider_records_client_resource_idx
  on public.provider_records (client_id, resource_key) where resource_key is not null;
create index provider_records_subscription_idx on public.provider_records (subscription_id, source);
create trigger provider_records_updated_at before update on public.provider_records
  for each row execute function private.set_updated_at();
create trigger provider_records_immutable before update on public.provider_records
  for each row execute function private.forbid_tenant_change();
create trigger enforce_sync_lease before insert or update or delete on public.provider_records
  for each statement execute function private.enforce_sync_lease();
alter table public.provider_records enable row level security;
revoke all on public.provider_records from public, anon, authenticated;
grant select on public.provider_records to authenticated;
grant select, insert, update, delete on public.provider_records to service_role;
-- One policy per module permission: a member sees a source only with that module's permission.
create policy provider_records_changes on public.provider_records for select to authenticated
  using (source = 'resource_change'
         and client_id in (select private.accessible_client_ids('changes.view')));
create policy provider_records_security on public.provider_records for select to authenticated
  using (source in ('role_assignment', 'role_definition', 'defender_plan')
         and client_id in (select private.accessible_client_ids('security.view')));
create policy provider_records_governance on public.provider_records for select to authenticated
  using (source in ('lock', 'policy_assignment', 'policy_state')
         and client_id in (select private.accessible_client_ids('governance.view')));
create policy provider_records_monitoring on public.provider_records for select to authenticated
  using (source in ('backup_item', 'backup_job', 'patch_assessment', 'impacted_resource',
                    'maintenance_update')
         and client_id in (select private.accessible_client_ids('monitoring.view')));

comment on table public.provider_records is
  'Microsoft records of read-only Azure sources, stored as returned (C2-C6). Absence from a later read sets not_returned_since and never implies deletion, resolution or recovery.';

-- ---------------------------------------------------------------------------------------------
-- Microsoft Cost Management forecast (P-21)
-- ---------------------------------------------------------------------------------------------
create table public.cost_forecasts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  subscription_id uuid not null,
  usage_date date not null,
  cost numeric not null,
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  -- Microsoft's CostStatus value as returned (documented: "Forecast"); never inferred.
  cost_status text check (char_length(cost_status) <= 50),
  retrieved_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (client_id, subscription_id, usage_date, currency, cost_status),
  unique (client_id, id),
  foreign key (organization_id, client_id) references public.clients (organization_id, id) on delete cascade,
  foreign key (client_id, subscription_id) references public.cloud_subscriptions (client_id, id) on delete cascade
);
-- When Microsoft's forecast of the subscription was last read successfully, whether or not it
-- returned rows: Microsoft asks for at most one read a day, an empty answer included (IV-04).
alter table public.cloud_subscriptions add column forecast_read_at timestamptz;
comment on column public.cloud_subscriptions.forecast_read_at is
  'Last successful Microsoft Cost Management forecast read of this subscription (rows or none).';

create index cost_forecasts_client_date_idx on public.cost_forecasts (client_id, usage_date);
create trigger cost_forecasts_immutable before update on public.cost_forecasts
  for each row execute function private.forbid_tenant_change();
create trigger enforce_sync_lease before insert or update or delete on public.cost_forecasts
  for each statement execute function private.enforce_sync_lease();
alter table public.cost_forecasts enable row level security;
revoke all on public.cost_forecasts from public, anon, authenticated;
grant select on public.cost_forecasts to authenticated;
grant select, insert, update, delete on public.cost_forecasts to service_role;
create policy cost_forecasts_select on public.cost_forecasts for select to authenticated
  using (client_id in (select private.accessible_client_ids('costs.view')));

-- ---------------------------------------------------------------------------------------------
-- Azure Monitor fired alerts: Microsoft state and customer workflow in separate columns
-- ---------------------------------------------------------------------------------------------
create table public.monitor_alerts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  subscription_id uuid not null,
  external_id text not null check (char_length(external_id) between 1 and 1000),
  external_key text not null check (char_length(external_key) between 1 and 1000
                                    and external_key = lower(external_key)),
  name text check (char_length(name) <= 500),
  -- Microsoft (Azure Monitor), verbatim.
  severity text check (char_length(severity) <= 20),
  signal_type text check (char_length(signal_type) <= 50),
  monitor_condition text check (char_length(monitor_condition) <= 50),
  alert_state text check (char_length(alert_state) <= 50),
  monitor_service text check (char_length(monitor_service) <= 100),
  target_resource_key text check (target_resource_key is null
                                  or (char_length(target_resource_key) <= 1000
                                      and target_resource_key = lower(target_resource_key))),
  target_resource_name text check (char_length(target_resource_name) <= 500),
  target_resource_type text check (char_length(target_resource_type) <= 300),
  target_resource_group text check (char_length(target_resource_group) <= 300),
  alert_rule text check (char_length(alert_rule) <= 1000),
  description text check (char_length(description) <= 4000),
  started_at timestamptz,
  last_modified_at timestamptz,
  condition_resolved_at timestamptz,
  -- Personal data (user name of the last change in Azure); see docs/PRIVACY.md.
  last_modified_by text check (char_length(last_modified_by) <= 320),
  first_observed_at timestamptz not null,
  observed_at timestamptz not null,
  not_returned_since timestamptz,
  -- Customer workflow (CloudLedger), never changed by synchronization.
  status text not null default 'open'
    check (status in ('open', 'acknowledged', 'in_progress', 'resolved', 'dismissed')),
  assigned_to uuid references auth.users (id) on delete set null,
  status_changed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (client_id, external_key),
  unique (client_id, id),
  foreign key (organization_id, client_id) references public.clients (organization_id, id) on delete cascade,
  foreign key (client_id, subscription_id) references public.cloud_subscriptions (client_id, id) on delete cascade
);
create index monitor_alerts_client_time_idx on public.monitor_alerts (client_id, started_at desc);
create index monitor_alerts_client_target_idx on public.monitor_alerts (client_id, target_resource_key);
create trigger monitor_alerts_updated_at before update on public.monitor_alerts
  for each row execute function private.set_updated_at();
create trigger monitor_alerts_immutable before update on public.monitor_alerts
  for each row execute function private.forbid_tenant_change();
create trigger enforce_sync_lease before insert or update or delete on public.monitor_alerts
  for each statement execute function private.enforce_sync_lease();
create trigger check_assignee before insert or update of assigned_to on public.monitor_alerts
  for each row execute function private.check_assignee('monitoring.view');

create table public.monitor_alert_history (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  alert_id uuid not null,
  event_type text not null check (event_type in ('detected', 'status_changed', 'assigned',
                                                 'note', 'provider_state')),
  from_status text,
  to_status text,
  actor_id uuid references auth.users (id) on delete set null,
  note text check (char_length(note) <= 2000),
  created_at timestamptz not null default now(),
  foreign key (client_id, alert_id) references public.monitor_alerts (client_id, id) on delete cascade,
  foreign key (organization_id, client_id) references public.clients (organization_id, id) on delete cascade
);
create index monitor_alert_history_alert_idx on public.monitor_alert_history (alert_id, created_at);
create trigger enforce_sync_lease before insert or update or delete on public.monitor_alert_history
  for each statement execute function private.enforce_sync_lease();

alter table public.monitor_alerts enable row level security;
alter table public.monitor_alert_history enable row level security;
revoke all on public.monitor_alerts, public.monitor_alert_history from public, anon, authenticated;
grant select on public.monitor_alerts to authenticated;
grant update (status, assigned_to) on public.monitor_alerts to authenticated;
grant select, insert, update, delete on public.monitor_alerts to service_role;
grant select, insert on public.monitor_alert_history to authenticated;
grant select, insert, update, delete on public.monitor_alert_history to service_role;
create policy monitor_alerts_select on public.monitor_alerts for select to authenticated
  using (client_id in (select private.accessible_client_ids('monitoring.view')));
create policy monitor_alerts_update on public.monitor_alerts for update to authenticated
  using (client_id in (select private.accessible_client_ids('monitoring.manage')))
  with check (client_id in (select private.accessible_client_ids('monitoring.manage')));
create policy monitor_alert_history_select on public.monitor_alert_history for select to authenticated
  using (client_id in (select private.accessible_client_ids('monitoring.view')));
create policy monitor_alert_history_insert on public.monitor_alert_history for insert to authenticated
  with check (
    client_id in (select private.accessible_client_ids('monitoring.manage'))
    and event_type = 'note'
    and actor_id = (select auth.uid())
    and exists (select 1 from public.monitor_alerts a
                 where a.client_id = monitor_alert_history.client_id
                   and a.id = monitor_alert_history.alert_id
                   and a.organization_id = monitor_alert_history.organization_id));

-- Workflow and Microsoft-state history, written by the same trigger as the change itself.
create or replace function private.track_monitor_alert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  system_change boolean := (select auth.uid()) is null;
begin
  if tg_op = 'INSERT' then
    insert into public.monitor_alert_history (organization_id, client_id, alert_id, event_type, note)
    values (new.organization_id, new.client_id, new.id, 'detected',
            format('Azure Monitor: monitor condition %s, alert state %s.',
                   coalesce(new.monitor_condition, 'not provided'),
                   coalesce(new.alert_state, 'not provided')));
    return new;
  end if;
  if not system_change then
    -- Members change only the workflow; Microsoft's fields are the worker's.
    if (new.monitor_condition, new.alert_state, new.severity, new.observed_at, new.not_returned_since)
       is distinct from
       (old.monitor_condition, old.alert_state, old.severity, old.observed_at, old.not_returned_since) then
      raise exception 'Microsoft alert fields are read-only' using errcode = '42501';
    end if;
  end if;
  if new.status is distinct from old.status then
    new.status_changed_at := now();
    insert into public.monitor_alert_history (organization_id, client_id, alert_id, event_type,
                                              from_status, to_status, actor_id)
    values (new.organization_id, new.client_id, new.id, 'status_changed', old.status, new.status,
            (select auth.uid()));
    if not system_change then
      perform private.write_audit(new.organization_id, 'monitor_alert.status_changed',
        'monitor_alert', new.id::text, new.client_id,
        jsonb_build_object('from', old.status, 'to', new.status, 'name', new.name));
    end if;
  end if;
  if new.assigned_to is distinct from old.assigned_to then
    insert into public.monitor_alert_history (organization_id, client_id, alert_id, event_type,
                                              actor_id, note)
    values (new.organization_id, new.client_id, new.id, 'assigned', (select auth.uid()),
            new.assigned_to::text);
  end if;
  if system_change and (new.monitor_condition, new.alert_state)
                       is distinct from (old.monitor_condition, old.alert_state) then
    insert into public.monitor_alert_history (organization_id, client_id, alert_id, event_type, note)
    values (new.organization_id, new.client_id, new.id, 'provider_state',
            format('Azure Monitor: monitor condition %s → %s; alert state %s → %s.',
                   coalesce(old.monitor_condition, 'not provided'),
                   coalesce(new.monitor_condition, 'not provided'),
                   coalesce(old.alert_state, 'not provided'),
                   coalesce(new.alert_state, 'not provided')));
  end if;
  return new;
end;
$$;
revoke all on function private.track_monitor_alert() from public, anon, authenticated;
-- The history row of an insert needs the row to exist: "detected" is recorded after insert.
create trigger monitor_alerts_track_update before update on public.monitor_alerts
  for each row execute function private.track_monitor_alert();
create trigger monitor_alerts_track_insert after insert on public.monitor_alerts
  for each row execute function private.track_monitor_alert();

-- Notification category for newly fired Azure Monitor alerts (Microsoft severity Sev0/Sev1).
alter table public.notifications drop constraint notifications_category_check;
alter table public.notifications add constraint notifications_category_check
  check (category in ('budget_threshold', 'cost_anomaly', 'security_finding', 'resource_health',
                      'sync_failed', 'credential_expiring', 'infrastructure_change',
                      'recommendation', 'monitor_alert'));
alter table public.notification_preferences drop constraint notification_preferences_category_check;
alter table public.notification_preferences add constraint notification_preferences_category_check
  check (category in ('budget_threshold', 'cost_anomaly', 'security_finding', 'resource_health',
                      'sync_failed', 'credential_expiring', 'infrastructure_change',
                      'recommendation', 'monitor_alert'));

-- ---------------------------------------------------------------------------------------------
-- Service Health: Microsoft's event type, status and impact window, as returned
-- ---------------------------------------------------------------------------------------------
alter table public.health_events
  add column event_type text check (char_length(event_type) <= 50),
  add column provider_status text check (char_length(provider_status) <= 50),
  add column impact_end_at timestamptz,
  add column provider_updated_at timestamptz;
comment on column public.health_events.impact_end_at is
  'Microsoft''s ImpactMitigationTime as returned (for planned maintenance and advisories the end of the window); unlike resolved_at it may lie in the future.';

-- ---------------------------------------------------------------------------------------------
-- Staging and commit of the new sources (same fencing as the inventory snapshot)
-- ---------------------------------------------------------------------------------------------
alter table private.sync_snapshot_rows drop constraint sync_snapshot_rows_kind_check;
alter table private.sync_snapshot_rows add constraint sync_snapshot_rows_kind_check
  check (kind in ('resource', 'change', 'cost', 'provider_record', 'cost_forecast', 'monitor_alert'));

create or replace function public.sync_stage_rows(p_job_id uuid, p_kind text, p_rows jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  j public.sync_jobs;
  n integer;
begin
  j := private.sync_job_for_write(p_job_id);
  if p_kind not in ('resource', 'change', 'cost', 'provider_record', 'cost_forecast', 'monitor_alert') then
    raise exception 'Unknown snapshot row kind' using errcode = '22023';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'Snapshot rows must be an array' using errcode = '22023';
  end if;
  insert into private.sync_snapshot_rows (job_id, generation, kind, payload)
  select j.id, j.claim_generation, p_kind, e
    from jsonb_array_elements(p_rows) e;
  get diagnostics n = row_count;
  return n;
end;
$$;

-- The subscriptions of the job's own connection among p_subscription_ids; raises otherwise.
create or replace function private.job_subscriptions(j public.sync_jobs, p_subscription_ids uuid[])
returns uuid[]
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  ids uuid[];
begin
  select coalesce(array_agg(s.id), '{}') into ids
    from public.cloud_subscriptions s
   where s.id = any (coalesce(p_subscription_ids, '{}'))
     and s.organization_id = j.organization_id and s.client_id = j.client_id
     and s.connection_id = j.connection_id;
  if cardinality(ids) <> cardinality(array(select distinct x from unnest(coalesce(p_subscription_ids, '{}')) x)) then
    raise exception 'A subscription does not belong to the job''s connection' using errcode = '42501';
  end if;
  return ids;
end;
$$;
revoke all on function private.job_subscriptions(public.sync_jobs, uuid[]) from public, anon, authenticated;

-- Commits the staged records of one source read across p_subscription_ids. Records are upserted
-- (Microsoft values replace the stored ones; first observation kept). With a complete read of a
-- snapshot source, stored records of those subscriptions that were not returned are marked
-- not_returned_since; event sources (changes, backup jobs) and incomplete reads mark nothing.
create or replace function public.sync_commit_provider_records(
  p_job_id uuid, p_source text, p_subscription_ids uuid[], p_complete boolean, p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  j public.sync_jobs;
  subs uuid[];
  written integer := 0;
  marked integer := 0;
begin
  j := private.sync_job_for_write(p_job_id);
  if p_source not in ('resource_change', 'lock', 'role_assignment', 'role_definition',
      'defender_plan', 'policy_assignment', 'policy_state', 'backup_item', 'backup_job',
      'patch_assessment', 'impacted_resource', 'maintenance_update') then
    raise exception 'Unknown provider record source' using errcode = '22023';
  end if;
  if p_now is null or p_now > now() + interval '5 minutes' then
    raise exception 'Invalid observation time' using errcode = '22023';
  end if;
  subs := private.job_subscriptions(j, p_subscription_ids);
  if exists (
    select 1 from private.sync_snapshot_rows r
     where r.job_id = j.id and r.generation = j.claim_generation and r.kind = 'provider_record'
       and r.payload ->> 'source' = p_source
       and (r.payload ->> 'subscription_id' is null
            or not ((r.payload ->> 'subscription_id')::uuid = any (subs)))) then
    raise exception 'A staged record names a subscription outside this read' using errcode = '42501';
  end if;
  with staged as (
    select distinct on (lower(r.payload ->> 'external_key')) r.payload p
      from private.sync_snapshot_rows r
     where r.job_id = j.id and r.generation = j.claim_generation and r.kind = 'provider_record'
       and r.payload ->> 'source' = p_source
     order by lower(r.payload ->> 'external_key'), r.id desc
  )
  insert into public.provider_records as t (organization_id, client_id, subscription_id, source,
      external_id, external_key, resource_key, title, state, provider_time, data,
      first_observed_at, observed_at, not_returned_since)
  select j.organization_id, j.client_id, (p ->> 'subscription_id')::uuid, p_source,
         p ->> 'external_id', lower(p ->> 'external_key'), lower(p ->> 'resource_key'),
         p ->> 'title', p ->> 'state', (p ->> 'provider_time')::timestamptz,
         coalesce(p -> 'data', '{}'::jsonb), p_now, p_now, null
    from staged
  on conflict (client_id, source, external_key) do update
     set subscription_id = excluded.subscription_id,
         external_id = excluded.external_id,
         resource_key = excluded.resource_key,
         title = excluded.title,
         state = excluded.state,
         provider_time = excluded.provider_time,
         data = excluded.data,
         observed_at = excluded.observed_at,
         not_returned_since = null;
  get diagnostics written = row_count;
  if p_complete and p_source not in ('resource_change', 'backup_job') then
    update public.provider_records t
       set not_returned_since = p_now
     where t.client_id = j.client_id and t.source = p_source
       and t.subscription_id = any (subs)
       and t.not_returned_since is null
       and t.observed_at < p_now;
    get diagnostics marked = row_count;
  end if;
  delete from private.sync_snapshot_rows r
   where r.job_id = j.id and r.kind = 'provider_record' and r.payload ->> 'source' = p_source;
  return jsonb_build_object('written', written, 'not_returned', marked);
end;
$$;

-- Replaces one subscription's Microsoft forecast with the staged rows of a complete read.
-- Called only after a successful read; a failed read keeps the previous forecast.
create or replace function public.sync_commit_cost_forecast(
  p_job_id uuid, p_subscription_id uuid, p_now timestamptz)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  j public.sync_jobs;
  n integer;
begin
  j := private.sync_job_for_write(p_job_id);
  perform private.job_subscriptions(j, array[p_subscription_id]);
  if p_now is null or p_now > now() + interval '5 minutes' then
    raise exception 'Invalid retrieval time' using errcode = '22023';
  end if;
  if exists (select 1 from private.sync_snapshot_rows r
              where r.job_id = j.id and r.generation = j.claim_generation and r.kind = 'cost_forecast'
                and (r.payload ->> 'subscription_id')::uuid is distinct from p_subscription_id) then
    raise exception 'A staged forecast row names another subscription' using errcode = '42501';
  end if;
  delete from public.cost_forecasts
   where client_id = j.client_id and subscription_id = p_subscription_id;
  insert into public.cost_forecasts (organization_id, client_id, subscription_id, usage_date, cost,
                                     currency, cost_status, retrieved_at)
  select j.organization_id, j.client_id, p_subscription_id, (p ->> 'usage_date')::date,
         (p ->> 'cost')::numeric, p ->> 'currency', p ->> 'cost_status', p_now
    from (select r.payload p from private.sync_snapshot_rows r
           where r.job_id = j.id and r.generation = j.claim_generation and r.kind = 'cost_forecast') s
  on conflict (client_id, subscription_id, usage_date, currency, cost_status) do update
     set cost = excluded.cost, retrieved_at = excluded.retrieved_at;
  get diagnostics n = row_count;
  update public.cloud_subscriptions
     set forecast_read_at = p_now
   where id = p_subscription_id and client_id = j.client_id;
  delete from private.sync_snapshot_rows r where r.job_id = j.id and r.kind = 'cost_forecast';
  return n;
end;
$$;

-- Upserts Microsoft's alert fields; the workflow columns are never written here.
create or replace function public.sync_commit_monitor_alerts(
  p_job_id uuid, p_subscription_ids uuid[], p_complete boolean, p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  j public.sync_jobs;
  subs uuid[];
  written integer := 0;
  marked integer := 0;
begin
  j := private.sync_job_for_write(p_job_id);
  subs := private.job_subscriptions(j, p_subscription_ids);
  if p_now is null or p_now > now() + interval '5 minutes' then
    raise exception 'Invalid observation time' using errcode = '22023';
  end if;
  if exists (
    select 1 from private.sync_snapshot_rows r
     where r.job_id = j.id and r.generation = j.claim_generation and r.kind = 'monitor_alert'
       and (r.payload ->> 'subscription_id' is null
            or not ((r.payload ->> 'subscription_id')::uuid = any (subs)))) then
    raise exception 'A staged alert names a subscription outside this read' using errcode = '42501';
  end if;
  with staged as (
    select distinct on (lower(r.payload ->> 'external_key')) r.payload p
      from private.sync_snapshot_rows r
     where r.job_id = j.id and r.generation = j.claim_generation and r.kind = 'monitor_alert'
     order by lower(r.payload ->> 'external_key'), r.id desc
  )
  insert into public.monitor_alerts as t (organization_id, client_id, subscription_id, external_id,
      external_key, name, severity, signal_type, monitor_condition, alert_state, monitor_service,
      target_resource_key, target_resource_name, target_resource_type, target_resource_group,
      alert_rule, description, started_at, last_modified_at, condition_resolved_at,
      last_modified_by, first_observed_at, observed_at, not_returned_since)
  select j.organization_id, j.client_id, (p ->> 'subscription_id')::uuid, p ->> 'external_id',
         lower(p ->> 'external_key'), p ->> 'name', p ->> 'severity', p ->> 'signal_type',
         p ->> 'monitor_condition', p ->> 'alert_state', p ->> 'monitor_service',
         lower(p ->> 'target_resource_key'), p ->> 'target_resource_name',
         p ->> 'target_resource_type', p ->> 'target_resource_group', p ->> 'alert_rule',
         p ->> 'description', (p ->> 'started_at')::timestamptz,
         (p ->> 'last_modified_at')::timestamptz, (p ->> 'condition_resolved_at')::timestamptz,
         p ->> 'last_modified_by', p_now, p_now, null
    from staged
  on conflict (client_id, external_key) do update
     set subscription_id = excluded.subscription_id,
         name = excluded.name, severity = excluded.severity, signal_type = excluded.signal_type,
         monitor_condition = excluded.monitor_condition, alert_state = excluded.alert_state,
         monitor_service = excluded.monitor_service,
         target_resource_key = excluded.target_resource_key,
         target_resource_name = excluded.target_resource_name,
         target_resource_type = excluded.target_resource_type,
         target_resource_group = excluded.target_resource_group,
         alert_rule = excluded.alert_rule, description = excluded.description,
         started_at = excluded.started_at, last_modified_at = excluded.last_modified_at,
         condition_resolved_at = excluded.condition_resolved_at,
         last_modified_by = excluded.last_modified_by,
         observed_at = excluded.observed_at, not_returned_since = null;
  get diagnostics written = row_count;
  if p_complete then
    update public.monitor_alerts t
       set not_returned_since = p_now
     where t.client_id = j.client_id and t.subscription_id = any (subs)
       and t.not_returned_since is null and t.observed_at < p_now;
    get diagnostics marked = row_count;
  end if;
  delete from private.sync_snapshot_rows r where r.job_id = j.id and r.kind = 'monitor_alert';
  return jsonb_build_object('written', written, 'not_returned', marked);
end;
$$;

revoke all on function public.sync_stage_rows(uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.sync_commit_provider_records(uuid, text, uuid[], boolean, timestamptz)
  from public, anon, authenticated;
revoke all on function public.sync_commit_cost_forecast(uuid, uuid, timestamptz)
  from public, anon, authenticated;
revoke all on function public.sync_commit_monitor_alerts(uuid, uuid[], boolean, timestamptz)
  from public, anon, authenticated;
grant execute on function public.sync_stage_rows(uuid, text, jsonb) to service_role;
grant execute on function public.sync_commit_provider_records(uuid, text, uuid[], boolean, timestamptz)
  to service_role;
grant execute on function public.sync_commit_cost_forecast(uuid, uuid, timestamptz) to service_role;
grant execute on function public.sync_commit_monitor_alerts(uuid, uuid[], boolean, timestamptz)
  to service_role;

-- ---------------------------------------------------------------------------------------------
-- Throttling waits per Microsoft identity (connections may share one service principal)
-- ---------------------------------------------------------------------------------------------
-- Microsoft documents the quota scopes: Azure Resource Graph throttles per principal (user or
-- application) in a tenant; Cost Management's QPU quota (12 QPU/10 s, 60/min, 600/h) applies per
-- tenant. A wait Azure asked one connection for is therefore honoured by every other connection
-- sharing that quota: for Resource Graph the connections of the same tenant and application, for
-- Cost Management every connection of the same tenant, whatever its application. The connection
-- that received the wait already defers the throttled capability itself (C1 waitUntil); this
-- table adds the other connections.
create table private.provider_quota_waits (
  identity_key text not null check (identity_key ~ '^[0-9a-f]{64}$'),
  scope text not null check (scope in ('resource_graph', 'cost_management')),
  connection_id uuid not null references public.cloud_connections (id) on delete cascade,
  wait_until timestamptz not null,
  updated_at timestamptz not null default now(),
  primary key (identity_key, scope, connection_id)
);
alter table private.provider_quota_waits enable row level security;
revoke all on private.provider_quota_waits from public, anon, authenticated, service_role;

-- The quota holder of a job's connection for one scope, hashed: no identifier is stored in clear
-- text. Resource Graph: tenant and application; Cost Management: tenant. Without the values the
-- connection is its own quota holder.
create or replace function private.job_quota_identity(j public.sync_jobs, p_scope text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select encode(extensions.digest(
           case when p_scope = 'cost_management' and c.external_tenant_id is not null
                  then 'tenant|' || lower(c.external_tenant_id)
                when p_scope = 'resource_graph' and c.external_tenant_id is not null
                     and c.application_id is not null
                  then lower(c.external_tenant_id) || '|' || lower(c.application_id)
                else 'connection|' || c.id::text end,
           'sha256'), 'hex')
    from public.cloud_connections c
   where c.id = j.connection_id;
$$;
revoke all on function private.job_quota_identity(public.sync_jobs, text) from public, anon, authenticated;

-- Active waits recorded by OTHER connections sharing the job's quota, per scope:
-- { scope: wait_until }.
create or replace function public.sync_quota_waits(p_job_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  j public.sync_jobs;
begin
  j := private.sync_job_for_write(p_job_id);
  return coalesce((
    select jsonb_object_agg(q.scope, q.wait_until)
      from (select w.scope, max(w.wait_until) wait_until
              from private.provider_quota_waits w
             where w.identity_key = private.job_quota_identity(j, w.scope)
               and w.connection_id <> j.connection_id
               and w.wait_until > now()
             group by w.scope) q), '{}'::jsonb);
end;
$$;

-- Records a wait Azure asked this job's connection for (capped at 24 hours).
create or replace function public.sync_record_quota_wait(p_job_id uuid, p_scope text, p_until timestamptz)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  j public.sync_jobs;
begin
  j := private.sync_job_for_write(p_job_id);
  if p_scope not in ('resource_graph', 'cost_management') then
    raise exception 'Unknown quota scope' using errcode = '22023';
  end if;
  if p_until is null or p_until <= now() then
    return;
  end if;
  insert into private.provider_quota_waits (identity_key, scope, connection_id, wait_until)
  values (private.job_quota_identity(j, p_scope), p_scope, j.connection_id,
          least(p_until, now() + interval '24 hours'))
  on conflict (identity_key, scope, connection_id) do update
     set wait_until = greatest(private.provider_quota_waits.wait_until, excluded.wait_until),
         updated_at = now();
  delete from private.provider_quota_waits where wait_until < now() - interval '1 day';
end;
$$;
revoke all on function public.sync_quota_waits(uuid) from public, anon, authenticated;
revoke all on function public.sync_record_quota_wait(uuid, text, timestamptz) from public, anon, authenticated;
grant execute on function public.sync_quota_waits(uuid) to service_role;
grant execute on function public.sync_record_quota_wait(uuid, text, timestamptz) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Job kinds and capabilities
-- ---------------------------------------------------------------------------------------------
alter table public.sync_jobs drop constraint sync_jobs_kind_check;
alter table public.sync_jobs add constraint sync_jobs_kind_check
  check (kind in ('full', 'inventory', 'costs', 'security', 'metrics', 'activity', 'validate',
                  'changes', 'governance', 'monitoring'));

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
    when 'defender_plans' then 'security'
    when 'costs' then 'costs'
    when 'cost_forecast' then 'costs'
    when 'metrics' then 'metrics'
    when 'activity' then 'activity'
    when 'change_history' then 'changes'
    when 'locks' then 'governance'
    when 'rbac' then 'governance'
    when 'policy' then 'governance'
    when 'monitor_alerts' then 'monitoring'
    when 'backup_items' then 'monitoring'
    when 'backup_jobs' then 'monitoring'
    when 'patch_assessment' then 'monitoring'
    when 'impacted_resources' then 'monitoring'
    when 'maintenance' then 'monitoring'
  end;
$$;

create or replace function private.all_capabilities()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array['inventory', 'resource_health', 'service_health', 'secure_score', 'defender',
               'costs', 'metrics', 'activity', 'advisor', 'change_history', 'locks', 'rbac',
               'defender_plans', 'policy', 'cost_forecast', 'monitor_alerts', 'backup_items',
               'backup_jobs', 'patch_assessment', 'impacted_resources', 'maintenance'];
$$;
revoke all on function private.all_capabilities() from public, anon, authenticated;

create or replace function private.kind_reads_capability(p_kind text, p_capability text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case
    when p_kind = 'full' then p_capability = any (private.all_capabilities())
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
                 else array(select x from unnest(private.all_capabilities()) x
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
         from unnest(private.all_capabilities()) cap)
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
grant execute on function private.all_capabilities() to authenticated;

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
    if not (k = any (private.all_capabilities())) then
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

-- ---------------------------------------------------------------------------------------------
-- Worker contract 3: only a worker built for this schema can claim a job
-- ---------------------------------------------------------------------------------------------
create or replace function public.claim_sync_job(p_worker text, p_contract integer)
returns setof public.sync_jobs
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_contract is distinct from 3 then
    raise exception 'worker contract mismatch' using errcode = '22023';
  end if;
  return query select * from private.claim_sync_job_v0(p_worker);
end;
$$;
create or replace function public.claim_sync_job_scoped(p_worker text, p_connection_id uuid, p_contract integer)
returns setof public.sync_jobs
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_contract is distinct from 3 then
    raise exception 'worker contract mismatch' using errcode = '22023';
  end if;
  return query select * from private.claim_sync_job_scoped_v0(p_worker, p_connection_id);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Retention: the new history follows the organization's `changes` period (OD-AZ-11)
-- ---------------------------------------------------------------------------------------------
create or replace function public.apply_retention()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  o record;
  totals jsonb := jsonb_build_object('metrics', 0, 'changes', 0, 'sync_events', 0, 'notifications', 0,
                                     'provider_records', 0, 'monitor_alerts', 0);
  failed uuid[] := array[]::uuid[];
  metrics_d integer;
  changes_d integer;
  events_d integer;
  notifications_d integer;
  n_metrics integer;
  n_changes integer;
  n_events integer;
  n_notifications integer;
  n_records integer;
  n_alerts integer;
begin
  for o in select id, settings from public.organizations order by id loop
    metrics_d := private.org_setting_int(o.settings, '{retention_days,metrics}', 7, 400);
    changes_d := private.org_setting_int(o.settings, '{retention_days,changes}', 30, 730);
    events_d := private.org_setting_int(o.settings, '{retention_days,sync_events}', 7, 365);
    notifications_d := private.org_setting_int(o.settings, '{retention_days,notifications}', 7, 365);
    if metrics_d is null or changes_d is null or events_d is null or notifications_d is null then
      failed := failed || o.id;
      continue;
    end if;
    begin
      delete from public.metric_records where organization_id = o.id
        and bucket_start < now() - make_interval(days => metrics_d);
      get diagnostics n_metrics = row_count;
      delete from public.resource_changes where organization_id = o.id
        and detected_at < now() - make_interval(days => changes_d);
      get diagnostics n_changes = row_count;
      delete from public.sync_job_events where organization_id = o.id
        and created_at < now() - make_interval(days => events_d);
      get diagnostics n_events = row_count;
      delete from public.notifications where organization_id = o.id and read_at is not null
        and created_at < now() - make_interval(days => notifications_d);
      get diagnostics n_notifications = row_count;
      -- Events by their Microsoft time; snapshot records once not returned for the period.
      delete from public.provider_records where organization_id = o.id
        and ((source in ('resource_change', 'backup_job')
              and coalesce(provider_time, observed_at) < now() - make_interval(days => changes_d))
          or (not_returned_since is not null
              and not_returned_since < now() - make_interval(days => changes_d)));
      get diagnostics n_records = row_count;
      delete from public.monitor_alerts where organization_id = o.id
        and not_returned_since is not null
        and not_returned_since < now() - make_interval(days => changes_d)
        and status in ('resolved', 'dismissed');
      get diagnostics n_alerts = row_count;
      totals := jsonb_build_object(
        'metrics', (totals ->> 'metrics')::int + n_metrics,
        'changes', (totals ->> 'changes')::int + n_changes,
        'sync_events', (totals ->> 'sync_events')::int + n_events,
        'notifications', (totals ->> 'notifications')::int + n_notifications,
        'provider_records', (totals ->> 'provider_records')::int + n_records,
        'monitor_alerts', (totals ->> 'monitor_alerts')::int + n_alerts);
    exception when others then
      failed := failed || o.id;
    end;
  end loop;
  delete from public.provider_activity_events where event_time < now() - interval '90 days';
  delete from private.security_events where occurred_at < now() - interval '90 days';
  return totals || jsonb_build_object('failed_organizations', to_jsonb(failed));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Demo seeding writes the new synthetic records too (same function, more tables)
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
    'resource_changes', 'provider_activity_events', 'provider_records', 'cost_forecasts',
    'monitor_alerts']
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

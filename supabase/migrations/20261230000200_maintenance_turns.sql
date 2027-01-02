-- Retention and notices, one organization or connection at a time (Graph usage audit, C-06).
--
-- Before: apply_retention() deleted for every organization in one statement of the worker. One slow
-- organization or one lock ended the statement at its time limit, and with it the deletion for all
-- of them, on every run. The same held for the notices about end dates.
--
-- Now this work is a queue of small turns. One turn is one kind of data of one organization, or
-- the notices of one connection:
--
--   * refresh_maintenance_turns() adds the turns of new organizations and connections;
--   * claim_maintenance_turn() names the turn that has waited longest and moves it to the end
--     before anything is done, so a turn that fails or runs into its time limit never keeps the
--     front, also not after a restart of the worker;
--   * run_maintenance_turn() does one portion of it in a transaction of its own, limited in rows
--     and time. It never waits for a row somebody else holds. What is left over gets another turn,
--     behind everything that is still waiting.
--
-- What is deleted, and after how long, does not change. apply_retention() and
-- notify_expiring_credentials() stay unchanged for a worker that does not know the new functions, and
-- such a worker works as before on this database.
--
-- Additive: no row is changed or deleted by the migration itself.

begin;

-- Fence: the indexes below lock tables that synchronizations write.
lock table public.sync_jobs in exclusive mode;
do $$
begin
  if exists (select 1 from public.sync_jobs where status = 'running') then
    raise exception 'Retention migration: a synchronization job is running; stop the worker first';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Finding what is due without reading a whole table
-- ---------------------------------------------------------------------------------------------
create index sync_job_events_org_time_idx on public.sync_job_events (organization_id, created_at);
create index notifications_org_read_idx on public.notifications (organization_id, created_at)
  where read_at is not null;
create index provider_records_org_event_idx
  on public.provider_records (organization_id, (coalesce(provider_time, observed_at)))
  where source in ('resource_change', 'backup_job');
create index provider_records_org_missing_idx
  on public.provider_records (organization_id, not_returned_since) where not_returned_since is not null;
create index monitor_alerts_org_missing_idx
  on public.monitor_alerts (organization_id, not_returned_since) where not_returned_since is not null;
create index directory_objects_org_missing_idx
  on public.directory_objects (organization_id, not_returned_since) where not_returned_since is not null;
create index directory_credentials_org_missing_idx
  on public.directory_credentials (organization_id, not_returned_since) where not_returned_since is not null;
-- Replaced by the one with the organization.
drop index public.directory_objects_missing_idx;

-- ---------------------------------------------------------------------------------------------
-- Whose turn it is
-- ---------------------------------------------------------------------------------------------
create function private.retention_kinds()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array['directory', 'staged', 'activity', 'metrics', 'changes', 'sync_events',
               'notifications', 'provider_records', 'monitor_alerts'];
$$;

-- No foreign key: it would make a claim wait for an organization that is being deleted.
create table private.maintenance_turns (
  -- A kind of data of an organization, 'notices' of a connection, or 'security_events'.
  task text not null,
  subject_id uuid not null,
  due_at timestamptz not null default '-infinity',
  claimed_at timestamptz,
  primary key (task, subject_id)
);
create index maintenance_turns_due_idx on private.maintenance_turns (due_at, subject_id, task);
alter table private.maintenance_turns enable row level security;
revoke all on private.maintenance_turns from public, anon, authenticated, service_role;
comment on table private.maintenance_turns is
  'When each part of the maintenance is due next. Written before the work starts, so work that fails never stays at the front.';

create function public.refresh_maintenance_turns()
returns void
language plpgsql
security definer
set search_path = ''
set statement_timeout = '10s'
set lock_timeout = '2s'
as $$
begin
  delete from private.maintenance_turns t
   where (t.task = any (private.retention_kinds())
          and not exists (select 1 from public.organizations o where o.id = t.subject_id))
      or (t.task = 'notices'
          and not exists (select 1 from public.cloud_connections c
                           where c.id = t.subject_id and not c.is_synthetic and c.status <> 'disabled'));
  insert into private.maintenance_turns (task, subject_id)
  select k, o.id from public.organizations o, unnest(private.retention_kinds()) k
  union all
  select 'notices', c.id from public.cloud_connections c where not c.is_synthetic and c.status <> 'disabled'
  union all
  select 'security_events', '00000000-0000-0000-0000-000000000000'
  on conflict do nothing;
end;
$$;

create function public.claim_maintenance_turn(out task text, out subject_id uuid)
language sql
security definer
set search_path = ''
set statement_timeout = '10s'
set lock_timeout = '2s'
as $$
  update private.maintenance_turns t
     set due_at = now() + interval '1 hour', claimed_at = now()
   where (t.task, t.subject_id) = (
     select x.task, x.subject_id from private.maintenance_turns x
      where x.due_at <= now()
      order by x.due_at, x.subject_id, x.task
      limit 1
      for update skip locked)
  returning t.task, t.subject_id;
$$;
comment on function public.claim_maintenance_turn() is
  'The part of the maintenance that has waited longest, or nulls. Each part is due once an hour, and again at once while something is left over.';

-- ---------------------------------------------------------------------------------------------
-- One portion
-- ---------------------------------------------------------------------------------------------
-- Rows that another transaction holds are left for the next turn. A row is chosen and locked by
-- its latest version, so one that a synchronization has just returned again is not deleted.
create function private.delete_expired(
  p_org uuid, p_kind text, p_days integer, p_limit integer,
  out deleted integer, out more boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  cutoff timestamptz := now() - make_interval(days => p_days);
  gone uuid[];
  n integer;
begin
  deleted := 0;
  more := false;
  case p_kind
  when 'directory' then
    -- The connection first: from its first deleted object on, a disconnected directory has no
    -- complete read any more, so nothing can present the rest of it as the whole or as "0".
    update public.cloud_connections c
       set capabilities = '{}'::jsonb, permission_check = null
     where c.id = any (array(
       select x.id from public.cloud_connections x
        where x.organization_id = p_org and x.provider = 'microsoft_graph' and not x.is_synthetic
          and x.status = 'disabled' and x.disconnected_at < cutoff
          and (x.capabilities <> '{}'::jsonb or x.permission_check is not null)
          for no key update skip locked));
    -- Held until the end of this portion: connecting it again waits, and then ends the deletion.
    gone := array(
      select x.id from public.cloud_connections x
       where x.organization_id = p_org and x.provider = 'microsoft_graph'
         and x.status = 'disabled' and x.disconnected_at < cutoff
         and (x.capabilities = '{}'::jsonb or x.is_synthetic)
         and exists (select 1 from public.directory_objects o where o.connection_id = x.id)
         for no key update skip locked);
    delete from public.directory_objects t
     where t.id = any (array(
       select x.id from public.directory_objects x
        where x.connection_id = any (gone) limit p_limit for update skip locked));
    get diagnostics n = row_count;
    deleted := deleted + n;
    more := more or n >= p_limit;
    delete from public.directory_credentials t
     where t.id = any (array(
       select x.id from public.directory_credentials x
        where x.organization_id = p_org and x.not_returned_since < cutoff
        limit p_limit for update skip locked));
    get diagnostics n = row_count;
    deleted := deleted + n;
    more := more or n >= p_limit;
    delete from public.directory_objects t
     where t.id = any (array(
       select x.id from public.directory_objects x
        where x.organization_id = p_org and x.not_returned_since < cutoff
        limit p_limit for update skip locked));
  when 'staged' then
    -- Names of an interrupted read, which nobody continues.
    delete from private.sync_snapshot_rows t
     where t.id = any (array(
       select r.id from private.sync_snapshot_rows r
         join public.sync_jobs s on s.id = r.job_id
        where s.organization_id = p_org and r.kind = 'directory_object' and s.status <> 'running'
        limit p_limit for update of r skip locked));
  when 'activity' then
    delete from public.provider_activity_events t
     where t.id = any (array(
       select e.id from public.provider_activity_events e
         join public.clients c on c.id = e.client_id
        where c.organization_id = p_org and e.event_time < cutoff
        limit p_limit for update of e skip locked));
  when 'metrics' then
    delete from public.metric_records t
     where t.id = any (array(
       select x.id from public.metric_records x
        where x.organization_id = p_org and x.bucket_start < cutoff
        limit p_limit for update skip locked));
  when 'changes' then
    delete from public.resource_changes t
     where t.id = any (array(
       select x.id from public.resource_changes x
        where x.organization_id = p_org and x.detected_at < cutoff
        limit p_limit for update skip locked));
  when 'sync_events' then
    delete from public.sync_job_events t
     where t.id = any (array(
       select x.id from public.sync_job_events x
        where x.organization_id = p_org and x.created_at < cutoff
        limit p_limit for update skip locked));
  when 'notifications' then
    delete from public.notifications t
     where t.id = any (array(
       select x.id from public.notifications x
        where x.organization_id = p_org and x.read_at is not null and x.created_at < cutoff
        limit p_limit for update skip locked));
  when 'provider_records' then
    -- Events by their Microsoft time; snapshot records once not returned for the period.
    delete from public.provider_records t
     where t.id = any (array(
       select x.id from public.provider_records x
        where x.organization_id = p_org and x.source in ('resource_change', 'backup_job')
          and coalesce(x.provider_time, x.observed_at) < cutoff
        limit p_limit for update skip locked));
    get diagnostics n = row_count;
    deleted := deleted + n;
    more := more or n >= p_limit;
    delete from public.provider_records t
     where t.id = any (array(
       select x.id from public.provider_records x
        where x.organization_id = p_org and x.not_returned_since < cutoff
        limit p_limit for update skip locked));
  when 'monitor_alerts' then
    delete from public.monitor_alerts t
     where t.id = any (array(
       select x.id from public.monitor_alerts x
        where x.organization_id = p_org and x.not_returned_since < cutoff
          and x.status in ('resolved', 'dismissed')
        limit p_limit for update skip locked));
  else
    raise exception 'Unknown kind of data' using errcode = '22023';
  end case;
  get diagnostics n = row_count;
  deleted := deleted + n;
  more := more or n >= p_limit;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Notices about end dates of one connection, as notify_expiring_credentials() does for all
-- ---------------------------------------------------------------------------------------------
create function private.announce_credentials(p_connection uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  c public.cloud_connections;
  sent integer := 0;
  days integer;
  v_stage text;
  added integer;
begin
  select * into c from public.cloud_connections x
   where x.id = p_connection and not x.is_synthetic and x.status <> 'disabled';
  if not found then
    return 0;
  end if;
  if c.provider = 'microsoft_graph' then
    sent := private.notify_directory_credentials(c.id);
  end if;
  days := private.credential_alert_days(c.organization_id);
  if c.credential_expires_at is null
     or c.credential_expires_at > now() + make_interval(days => days) then
    return sent;
  end if;
  v_stage := private.credential_stage(c.credential_expires_at);
  with ins as (
    insert into private.credential_notices (connection_id, subject, end_at, stage)
    select c.id, 'connection', c.credential_expires_at, s.stage
      from (values ('first', 1), ('week', 2), ('expired', 3)) s(stage, n)
     where s.n <= case v_stage when 'first' then 1 when 'week' then 2 else 3 end
    on conflict do nothing
    returning stage)
  select count(*) into added from ins where ins.stage = v_stage;
  if added > 0 then
    sent := sent + private.notify(c.organization_id, c.client_id, 'credential_expiring', 'info',
      left('Credential of ' || c.display_name || case v_stage when 'expired' then ' has expired'
             when 'week' then ' expires within 7 days' else ' expires within ' || days || ' days' end, 200),
      left('End date entered in CloudLedger: '
           || to_char(c.credential_expires_at at time zone 'UTC', 'DD Mon YYYY')
           || '. Synchronization stops when Microsoft no longer accepts the credential.', 1000),
      '/connections',
      'connection-credential:' || c.id || ':' || v_stage || ':'
        || extract(epoch from c.credential_expires_at)::bigint, 'connections.view');
  end if;
  return sent;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- One turn
-- ---------------------------------------------------------------------------------------------
create function public.run_maintenance_turn(p_task text, p_subject uuid, p_limit integer default 5000)
returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '20s'
set lock_timeout = '2s'
as $$
declare
  v_settings jsonb;
  days integer;
  r record;
begin
  if p_limit is null or p_limit not between 1 and 50000 or p_subject is null then
    raise exception 'Invalid maintenance request' using errcode = '22023';
  end if;
  if p_task = 'notices' then
    return jsonb_build_object('sent', private.announce_credentials(p_subject));
  elsif p_task = 'security_events' then
    delete from private.security_events t
     where t.id = any (array(
       select x.id from private.security_events x
        where x.occurred_at < now() - interval '90 days'
        limit p_limit for update skip locked));
    get diagnostics days = row_count;
    select days as deleted, days >= p_limit as more into r;
  elsif p_task = any (private.retention_kinds()) then
    select o.settings into v_settings from public.organizations o where o.id = p_subject;
    if not found then
      return jsonb_build_object('deleted', 0, 'more', false);
    end if;
    -- Periods that are not a setting hold also when the settings cannot be read, so unreadable
    -- settings never keep personal data longer.
    days := case p_task
      when 'directory' then 30
      when 'staged' then 0
      when 'activity' then 90
      when 'metrics' then private.org_setting_int(v_settings, '{retention_days,metrics}', 7, 400)
      when 'sync_events' then private.org_setting_int(v_settings, '{retention_days,sync_events}', 7, 365)
      when 'notifications' then private.org_setting_int(v_settings, '{retention_days,notifications}', 7, 365)
      else private.org_setting_int(v_settings, '{retention_days,changes}', 30, 730) end;
    if days is null then
      -- Nothing is deleted on a guessed period (F-22).
      return jsonb_build_object('deleted', 0, 'more', false, 'unreadable_settings', true);
    end if;
    select * into r from private.delete_expired(p_subject, p_task, days, p_limit);
  else
    raise exception 'Unknown maintenance task' using errcode = '22023';
  end if;
  if r.more then
    -- Behind everything that is still waiting.
    update private.maintenance_turns t set due_at = now()
     where t.task = p_task and t.subject_id = p_subject;
  end if;
  return jsonb_build_object('deleted', r.deleted, 'more', r.more);
end;
$$;
comment on function public.run_maintenance_turn(text, uuid, integer) is
  'One portion of one turn: deletes data past its period (deleted, more, unreadable_settings) or creates notices (sent).';

comment on function public.apply_retention() is
  'All organizations in one transaction, for a worker from before 20261230000200. The worker now uses claim_maintenance_turn() and run_maintenance_turn().';
comment on function public.notify_expiring_credentials() is
  'All connections in one transaction, for a worker from before 20261230000200. See private.announce_credentials().';

revoke all on function private.retention_kinds() from public, anon, authenticated, service_role;
revoke all on function private.delete_expired(uuid, text, integer, integer) from public, anon, authenticated, service_role;
revoke all on function private.announce_credentials(uuid) from public, anon, authenticated, service_role;
revoke all on function public.refresh_maintenance_turns() from public, anon, authenticated;
revoke all on function public.claim_maintenance_turn() from public, anon, authenticated;
revoke all on function public.run_maintenance_turn(text, uuid, integer) from public, anon, authenticated;
grant execute on function public.refresh_maintenance_turns() to service_role;
grant execute on function public.claim_maintenance_turn() to service_role;
grant execute on function public.run_maintenance_turn(text, uuid, integer) to service_role;

commit;

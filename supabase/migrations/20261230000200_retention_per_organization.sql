-- Retention and notices, one organization or connection at a time (Graph usage audit, C-06).
--
-- Before: apply_retention() deleted for every organization in one statement of the worker. One slow
-- organization or one lock ended the statement at its time limit, and with it the deletion for all
-- of them, on every run. The same held for the notices about end dates.
--
-- Now the worker asks for one organization after the other. Each answer is a transaction of its
-- own, limited in rows and time, that never waits for a row somebody else holds:
--
--   * claim_retention_organization() names the organization whose turn it is. The turn is recorded
--     before anything is deleted, so an organization whose deletion fails is at the end of the
--     queue afterwards and cannot stop the others, also after a restart of the worker;
--   * apply_organization_retention() deletes one portion per kind of data. A kind that fails is
--     reported and does not undo the others. What is left over gets another turn;
--   * apply_account_retention() deletes old security events of accounts, which belong to no
--     organization;
--   * announce_expiring_credentials() creates the notices; a connection that fails is reported.
--
-- What is deleted, and after how long, does not change. apply_retention() and
-- notify_expiring_credentials() stay for a worker that does not know the new functions, and such a
-- worker works as before on this database.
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
-- No foreign key: it would make a claim wait for an organization that is being deleted.
create table private.retention_state (
  organization_id uuid primary key,
  due_at timestamptz not null,
  claimed_at timestamptz
);
create index retention_state_due_idx on private.retention_state (due_at, organization_id);
alter table private.retention_state enable row level security;
revoke all on private.retention_state from public, anon, authenticated, service_role;
comment on table private.retention_state is
  'When the retention of each organization is due next. Written before its data is touched, so a deletion that fails never keeps the organization at the front of the queue.';

create function public.claim_retention_organization()
returns uuid
language plpgsql
security definer
set search_path = ''
set statement_timeout = '10s'
set lock_timeout = '2s'
as $$
declare
  v uuid;
begin
  delete from private.retention_state s
   where not exists (select 1 from public.organizations o where o.id = s.organization_id);
  insert into private.retention_state (organization_id, due_at)
  select o.id, '-infinity' from public.organizations o
   where not exists (select 1 from private.retention_state s where s.organization_id = o.id)
  on conflict do nothing;
  update private.retention_state s
     set due_at = now() + interval '1 hour', claimed_at = now()
   where s.organization_id = (
     select x.organization_id from private.retention_state x
      where x.due_at <= now()
      order by x.due_at, x.organization_id
      limit 1
      for update skip locked)
  returning s.organization_id into v;
  return v;
end;
$$;
comment on function public.claim_retention_organization() is
  'The organization whose retention is due, or null. Each organization is due once an hour, and again at once while something is left over.';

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

create function public.apply_organization_retention(
  p_org uuid, p_kinds text[] default null, p_limit integer default 5000)
returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '20s'
set lock_timeout = '2s'
as $$
declare
  all_kinds constant text[] := array['directory', 'staged', 'activity', 'metrics', 'changes',
                                     'sync_events', 'notifications', 'provider_records',
                                     'monitor_alerts'];
  v_settings jsonb;
  k text;
  days integer;
  r record;
  deleted jsonb := '{}'::jsonb;
  failed jsonb := '{}'::jsonb;
  unreadable text[] := '{}'::text[];
  more boolean := false;
begin
  if p_limit is null or p_limit not between 1 and 50000 or not coalesce(p_kinds, all_kinds) <@ all_kinds then
    raise exception 'Invalid retention request' using errcode = '22023';
  end if;
  select o.settings into v_settings from public.organizations o where o.id = p_org;
  if not found then
    return jsonb_build_object('deleted', deleted, 'failed', failed,
                              'unreadable_settings', to_jsonb(unreadable), 'more', false);
  end if;
  foreach k in array coalesce(p_kinds, all_kinds) loop
    -- Periods that are not a setting hold also when the settings cannot be read, so unreadable
    -- settings never keep personal data longer.
    days := case k
      when 'directory' then 30
      when 'staged' then 0
      when 'activity' then 90
      when 'metrics' then private.org_setting_int(v_settings, '{retention_days,metrics}', 7, 400)
      when 'sync_events' then private.org_setting_int(v_settings, '{retention_days,sync_events}', 7, 365)
      when 'notifications' then private.org_setting_int(v_settings, '{retention_days,notifications}', 7, 365)
      else private.org_setting_int(v_settings, '{retention_days,changes}', 30, 730) end;
    if days is null then
      -- Nothing is deleted on a guessed period (F-22).
      unreadable := unreadable || k;
      continue;
    end if;
    begin
      select * into r from private.delete_expired(p_org, k, days, p_limit);
      deleted := deleted || jsonb_build_object(k, r.deleted);
      more := more or r.more;
    exception when others then
      failed := failed || jsonb_build_object(k, sqlstate);
    end;
  end loop;
  if more then
    -- Behind every organization that is still waiting.
    update private.retention_state set due_at = now() where organization_id = p_org;
  end if;
  return jsonb_build_object('deleted', deleted, 'failed', failed,
                            'unreadable_settings', to_jsonb(unreadable), 'more', more);
end;
$$;
comment on function public.apply_organization_retention(uuid, text[], integer) is
  'Deletes one portion of the data of one organization that is past its period, per kind. Returns what was deleted, the kinds that failed with their SQLSTATE, the kinds whose period cannot be read, and whether something is left over.';

create function public.apply_account_retention(p_limit integer default 5000)
returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '20s'
set lock_timeout = '2s'
as $$
declare
  n integer;
begin
  if p_limit is null or p_limit not between 1 and 50000 then
    raise exception 'Invalid retention request' using errcode = '22023';
  end if;
  delete from private.security_events t
   where t.id = any (array(
     select x.id from private.security_events x
      where x.occurred_at < now() - interval '90 days'
      limit p_limit for update skip locked));
  get diagnostics n = row_count;
  return jsonb_build_object('deleted', n, 'more', n >= p_limit);
end;
$$;

comment on function public.apply_retention() is
  'All organizations in one transaction, for a worker from before 20261230000200. The worker now uses claim_retention_organization() and apply_organization_retention().';

-- ---------------------------------------------------------------------------------------------
-- Notices about end dates
-- ---------------------------------------------------------------------------------------------
-- As before; a connection that fails is undone alone, reported and tried again on the next run.
create function public.announce_expiring_credentials()
returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '60s'
set lock_timeout = '2s'
as $$
declare
  r record;
  sent integer := 0;
  v_stage text;
  days integer;
  added integer;
  failed uuid[] := '{}'::uuid[];
begin
  for r in select c.id from public.cloud_connections c
            where c.provider = 'microsoft_graph' and not c.is_synthetic and c.status <> 'disabled'
            order by c.id
  loop
    begin
      sent := sent + private.notify_directory_credentials(r.id);
    exception when others then
      failed := failed || r.id;
    end;
  end loop;
  for r in select c.* from public.cloud_connections c
            where not c.is_synthetic and c.status <> 'disabled' and c.credential_expires_at is not null
              and c.credential_expires_at <= now()
                  + make_interval(days => private.credential_alert_days(c.organization_id))
            order by c.id
  loop
    begin
      v_stage := private.credential_stage(r.credential_expires_at);
      days := private.credential_alert_days(r.organization_id);
      with ins as (
        insert into private.credential_notices (connection_id, subject, end_at, stage)
        select r.id, 'connection', r.credential_expires_at, s.stage
          from (values ('first', 1), ('week', 2), ('expired', 3)) s(stage, n)
         where s.n <= case v_stage when 'first' then 1 when 'week' then 2 else 3 end
        on conflict do nothing
        returning stage)
      select count(*) into added from ins where ins.stage = v_stage;
      if added > 0 then
        sent := sent + private.notify(r.organization_id, r.client_id, 'credential_expiring', 'info',
          left('Credential of ' || r.display_name || case v_stage when 'expired' then ' has expired'
                 when 'week' then ' expires within 7 days' else ' expires within ' || days || ' days' end, 200),
          left('End date entered in CloudLedger: '
               || to_char(r.credential_expires_at at time zone 'UTC', 'DD Mon YYYY')
               || '. Synchronization stops when Microsoft no longer accepts the credential.', 1000),
          '/connections',
          'connection-credential:' || r.id || ':' || v_stage || ':'
            || extract(epoch from r.credential_expires_at)::bigint, 'connections.view');
      end if;
    exception when others then
      if not (r.id = any (failed)) then
        failed := failed || r.id;
      end if;
    end;
  end loop;
  return jsonb_build_object('sent', sent, 'failed_connections', to_jsonb(failed));
end;
$$;

create or replace function public.notify_expiring_credentials()
returns integer
language plpgsql
security definer
set search_path = ''
set statement_timeout = '60s'
as $$
declare
  r jsonb := public.announce_expiring_credentials();
begin
  if jsonb_array_length(r -> 'failed_connections') > 0 then
    raise warning 'Notices of % connection(s) failed', jsonb_array_length(r -> 'failed_connections');
  end if;
  return (r ->> 'sent')::integer;
end;
$$;

revoke all on function private.delete_expired(uuid, text, integer, integer) from public, anon, authenticated, service_role;
revoke all on function public.claim_retention_organization() from public, anon, authenticated;
revoke all on function public.apply_organization_retention(uuid, text[], integer) from public, anon, authenticated;
revoke all on function public.apply_account_retention(integer) from public, anon, authenticated;
revoke all on function public.announce_expiring_credentials() from public, anon, authenticated;
revoke all on function public.notify_expiring_credentials() from public, anon, authenticated;
grant execute on function public.claim_retention_organization() to service_role;
grant execute on function public.apply_organization_retention(uuid, text[], integer) to service_role;
grant execute on function public.apply_account_retention(integer) to service_role;
grant execute on function public.announce_expiring_credentials() to service_role;
grant execute on function public.notify_expiring_credentials() to service_role;

commit;

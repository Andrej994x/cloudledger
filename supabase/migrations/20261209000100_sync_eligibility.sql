-- =============================================================================
-- Synchronization eligibility: only connections that can authenticate are synchronized.
-- =============================================================================
-- Root cause (found during local manual-testing startup, 2026-12-08): scheduling selected
-- every non-synthetic connection in status active/degraded, and request_sync accepted any
-- non-synthetic, non-disabled connection, without checking that the connection could
-- authenticate. A service-principal connection without a stored credential (or a consent
-- connection whose tenant was never verified) was therefore queued, claimed by the worker and
-- failed only there. On a database holding such rows (fixtures inserted directly as `active`)
-- the worker queued and failed one job per row on start-up.
--
-- One definition of "can authenticate" is now shared by scheduling and manual requests:
--   - synthetic (demo) connections never;
--   - a directory (tenant) ID is required;
--   - service principal: an application ID and a stored, encrypted credential;
--   - multi-tenant consent: a tenant verified from a Microsoft identity (F-155).
-- Scheduling marks an active/degraded connection that fails the check as `error` with the
-- reason (shown on the connections page) instead of queueing a job that cannot succeed, and
-- never schedules it again until it is fixed. A manual request is refused with the reason.
-- Nothing is deleted. The worker keeps its own checks (defence in depth).

create or replace function private.connection_sync_blocker(p_connection public.cloud_connections)
returns text
language sql
stable
set search_path = ''
as $$
  select case
    when p_connection.is_synthetic or p_connection.auth_method = 'synthetic' then
      'Synthetic demo connections are never synchronized'
    when p_connection.external_tenant_id is null then
      'The connection has no directory (tenant) ID. Connect the tenant again.'
    when p_connection.auth_method = 'service_principal'
         and (p_connection.application_id is null
              or not exists (select 1 from private.cloud_credentials cr
                              where cr.connection_id = p_connection.id)) then
      'No credential is stored for this connection. Update the credential to synchronize it again.'
    when p_connection.auth_method = 'multi_tenant_consent'
         and p_connection.consent_verified_at is null then
      'The Azure tenant of this connection was never verified. Connect the tenant again.'
    else null
  end;
$$;
-- Internal: called only by the security-definer functions below (which run as the owner).
revoke all on function private.connection_sync_blocker(public.cloud_connections)
  from public, anon, authenticated, service_role;

comment on function private.connection_sync_blocker(public.cloud_connections) is
  'Why a connection cannot be synchronized (null when it can). Shared by enqueue_scheduled_syncs and request_sync.';

-- Scheduling: due, active/degraded connections that can authenticate are queued; those that
-- cannot are marked as errors with the reason (once: an error connection is never scheduled).
create or replace function public.enqueue_scheduled_syncs()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  queued integer;
begin
  update public.cloud_connections c
     set status = 'error',
         status_message = private.connection_sync_blocker(c)
   where not c.is_synthetic
     and c.status in ('active', 'degraded')
     and private.connection_sync_blocker(c) is not null;

  insert into public.sync_jobs (organization_id, client_id, connection_id, kind, trigger, priority)
  select c.organization_id, c.client_id, c.id, 'full', 'scheduled', 6
  from public.cloud_connections c
  join public.organizations o on o.id = c.organization_id
  where not c.is_synthetic
    and c.status in ('active', 'degraded')
    and private.connection_sync_blocker(c) is null
    and (c.last_sync_at is null or c.last_sync_at < now()
         - make_interval(hours => coalesce(
             private.org_setting_int(o.settings, '{sync_interval_hours}', 1, 168), 24)))
  on conflict (connection_id, kind) where status in ('queued', 'running') do nothing;
  get diagnostics queued = row_count;
  return queued;
end;
$$;

-- Manual and initial requests: refused with the reason when the connection cannot
-- authenticate. Unchanged otherwise (permission, synthetic, disabled, kind, coalescing,
-- rate limit, audit).
create or replace function public.request_sync(p_connection_id uuid, p_kind text default 'full')
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  conn public.cloud_connections;
  job_id uuid;
  blocker text;
begin
  select * into conn from public.cloud_connections where id = p_connection_id;
  if not found or not private.can_access_client(conn.client_id, 'sync.trigger') then
    raise exception 'Connection not found or synchronization not permitted' using errcode = '42501';
  end if;
  if conn.is_synthetic then
    raise exception 'Synthetic demo connections cannot be synchronized' using errcode = '22023';
  end if;
  if conn.status = 'disabled' then
    raise exception 'This connection is disabled' using errcode = '22023';
  end if;
  blocker := private.connection_sync_blocker(conn);
  if blocker is not null then
    raise exception '%', blocker using errcode = '22023';
  end if;
  if p_kind not in ('full', 'inventory', 'costs', 'security', 'metrics', 'activity', 'validate') then
    raise exception 'Unknown synchronization kind' using errcode = '22023';
  end if;
  select id into job_id from public.sync_jobs
   where connection_id = p_connection_id and kind = p_kind and status in ('queued', 'running');
  if found then
    return job_id;
  end if;
  if not private.rate_limit_hit('sync:' || p_connection_id, 12, 3600) then
    raise exception 'Synchronization was requested too often for this connection. Try again later.' using errcode = '54000';
  end if;
  insert into public.sync_jobs (organization_id, client_id, connection_id, kind, trigger, priority, requested_by)
  values (conn.organization_id, conn.client_id, conn.id, p_kind,
          case when conn.last_sync_at is null then 'initial' else 'manual' end, 2, (select auth.uid()))
  on conflict (connection_id, kind) where status in ('queued', 'running') do nothing
  returning id into job_id;
  if job_id is null then
    select id into job_id from public.sync_jobs
     where connection_id = p_connection_id and kind = p_kind and status in ('queued', 'running');
  else
    perform private.write_audit(conn.organization_id, 'sync.requested', 'connection', conn.id::text, conn.client_id,
      jsonb_build_object('kind', p_kind, 'job_id', job_id));
  end if;
  return job_id;
end;
$$;

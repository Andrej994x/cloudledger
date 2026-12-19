-- C1 scoped worker, independent re-verification findings CX-C1-SW-R1-01/02/03.
--
-- R1-01: the sole-connection rule was checked only when a scoped function was called. A
-- connection added to the organization while a scoped job runs did not stop that job, whose
-- engine also writes client- and organization-wide records. A job claimed by the scoped
-- worker is now marked (`sync_jobs.scoped`), and while such a job runs no connection can be
-- added to its organization. The scoped claim and that check lock the organization row, so a
-- claim and a concurrent insert are serialized: whichever comes second sees the other.
-- (A connection's organization and client never change: private.forbid_tenant_change.)
--
-- R1-02: one connection now does not prove that all data in the organization came from it. A
-- deleted connection leaves records that are not tied to a subscription or resource (for
-- example client-wide recommendations). The scope is now accepted only if the organization's
-- audit trail shows this connection created and no other connection ever created or deleted
-- there. Subscription- and resource-bound data of a connection is deleted with it (foreign
-- keys on delete cascade), so every synchronized record in the organization then comes from
-- this connection. Configuration entered by people (budgets, policies, rules) can still exist
-- and is read by the engine.
--
-- R1-03: the scoped worker no longer delivers email. Its email function is removed; queued
-- emails stay in the outbox untouched.
--
-- The normal worker functions are unchanged.

alter table public.sync_jobs add column scoped boolean not null default false;
comment on column public.sync_jobs.scoped is
  'Claimed by the development-only scoped worker. While such a job runs, no connection can be added to its organization.';

-- Scope check shared by every scoped function: null, unknown and synthetic scopes, other
-- connections (000700), and now the organization's connection history.
create or replace function private.scoped_worker_connection(p_connection_id uuid)
returns public.cloud_connections
language plpgsql
stable
set search_path = ''
as $$
declare
  c public.cloud_connections;
begin
  if p_connection_id is null then
    raise exception 'scoped worker: a connection scope is required' using errcode = '22004';
  end if;
  select * into c from public.cloud_connections where id = p_connection_id;
  if not found then
    raise exception 'scoped worker: the scoped connection does not exist' using errcode = 'P0002';
  end if;
  if c.is_synthetic or c.auth_method = 'synthetic' then
    raise exception 'scoped worker: synthetic connections are never synchronized'
      using errcode = '22023';
  end if;
  if exists (select 1 from public.cloud_connections o
              where o.id <> c.id
                and (o.client_id = c.client_id or o.organization_id = c.organization_id)) then
    raise exception 'scoped worker: the scoped connection must be the only connection in its client and organization'
      using errcode = '55000';
  end if;
  if not exists (select 1 from public.audit_logs a
                  where a.organization_id = c.organization_id
                    and a.action = 'connection.created' and a.target_id = c.id::text)
     or exists (select 1 from public.audit_logs a
                 where a.organization_id = c.organization_id
                   and (a.action = 'connection.deleted'
                        or (a.action = 'connection.created' and a.target_id <> c.id::text))) then
    raise exception 'scoped worker: the organization''s data cannot be attributed to the scoped connection alone (another connection existed there, or its creation is not recorded)'
      using errcode = '55000';
  end if;
  return c;
end;
$$;

revoke all on function private.scoped_worker_connection(uuid) from public, anon, authenticated;

-- The worker's startup and preflight check: the same rules, read-only.
create or replace function public.check_worker_scope(p_connection_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.scoped_worker_connection(p_connection_id);
end;
$$;

revoke all on function public.check_worker_scope(uuid) from public, anon, authenticated;
grant execute on function public.check_worker_scope(uuid) to service_role;

-- claim_sync_job_scoped (000600), now locking the organization and marking the job.
create or replace function public.claim_sync_job_scoped(p_worker text, p_connection_id uuid)
returns setof public.sync_jobs
language plpgsql
security definer
set search_path = ''
as $$
declare
  violated text;
begin
  -- Serializes with private.refuse_connection_during_scoped_run (R1-01).
  perform 1 from public.organizations o
   where o.id = (select c.organization_id from public.cloud_connections c where c.id = p_connection_id)
     for no key update;
  perform private.scoped_worker_connection(p_connection_id);
  return query
  update public.sync_jobs j
     set status = 'running', locked_by = p_worker, locked_at = now(), heartbeat_at = now(),
         started_at = coalesce(j.started_at, now()), attempts = j.attempts + 1, progress = 0,
         stage = 'starting', claim_generation = j.claim_generation + 1, scoped = true
   where j.id = (
     select q.id from public.sync_jobs q
      where q.connection_id = p_connection_id
        and q.status = 'queued' and q.run_after <= now()
        and not exists (select 1 from public.sync_jobs r
                         where r.connection_id = q.connection_id and r.status = 'running')
      order by q.priority, q.run_after
      for update skip locked
      limit 1)
  returning j.*;
exception
  when unique_violation then
    get stacked diagnostics violated = constraint_name;
    if violated = 'sync_jobs_one_running_per_connection_uidx' then
      return;
    end if;
    raise;
end;
$$;

revoke all on function public.claim_sync_job_scoped(text, uuid) from public, anon, authenticated;
grant execute on function public.claim_sync_job_scoped(text, uuid) to service_role;

-- No connection joins an organization while a scoped job runs there (R1-01).
create or replace function private.refuse_connection_during_scoped_run()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform 1 from public.organizations o where o.id = new.organization_id for share;
  if exists (select 1 from public.sync_jobs j
              where j.organization_id = new.organization_id
                and j.status = 'running' and j.scoped) then
    raise exception 'A development-only scoped synchronization is running in this organization; add the connection after it ends'
      using errcode = '55000';
  end if;
  return new;
end;
$$;

revoke all on function private.refuse_connection_during_scoped_run() from public, anon, authenticated;

create trigger cloud_connections_scoped_run before insert on public.cloud_connections
  for each row execute function private.refuse_connection_during_scoped_run();

-- The scoped worker delivers no email (R1-03).
drop function public.claim_notification_emails_scoped(uuid, integer);

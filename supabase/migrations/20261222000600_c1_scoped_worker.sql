-- C1 manual acceptance: a development-only scoped worker mode.
--
-- The normal worker is global: every maintenance run queues scheduled syncs for every eligible
-- connection, marks connections without credentials as failed, applies retention to every
-- organization, removes orphaned profile pictures and delivers every queued email. A
-- developer database that holds test residue cannot run it for one connection without touching
-- everything else (C1-07).
--
-- These functions let a worker started with `--scope-connection <id>` work on exactly one
-- connection:
--   * claim_sync_job_scoped                    claims only that connection's queued jobs;
--   * recover_stale_sync_jobs_scoped           recovers only that connection's stale jobs;
--   * schedule_pending_sync_follow_ups_scoped  revisits only that connection's retry
--                                              obligations (the retry lifecycle itself is
--                                              unchanged: schedule_sync_follow_up decides);
--   * claim_notification_emails_scoped         claims only emails of that connection's
--                                              organization, with none of the global outbox
--                                              clean-up.
-- Each body is the corresponding global function with the scope added; nothing global
-- (scheduled syncs, retention, avatar sweep, outbox deletion) has a scoped variant. The
-- global functions are not changed, so the normal worker behaves exactly as before.
--
-- Fail closed: every function raises when the scope is null, names no connection, or names a
-- synthetic connection; it never falls back to the global queue. Only the service role may
-- call them. Refusing to run in production is the worker's job (it requires a local Supabase
-- URL and NODE_ENV other than production, see docs/WORKER_OPERATIONS.md); the database cannot
-- tell a developer database from a deployment.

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
  return c;
end;
$$;

revoke all on function private.scoped_worker_connection(uuid) from public, anon, authenticated;

-- claim_sync_job (20261222000200) restricted to one connection.
create or replace function public.claim_sync_job_scoped(p_worker text, p_connection_id uuid)
returns setof public.sync_jobs
language plpgsql
security definer
set search_path = ''
as $$
declare
  violated text;
begin
  perform private.scoped_worker_connection(p_connection_id);
  return query
  update public.sync_jobs j
     set status = 'running', locked_by = p_worker, locked_at = now(), heartbeat_at = now(),
         started_at = coalesce(j.started_at, now()), attempts = j.attempts + 1, progress = 0,
         stage = 'starting', claim_generation = j.claim_generation + 1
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

-- recover_stale_sync_jobs restricted to one connection.
create or replace function public.recover_stale_sync_jobs_scoped(
  p_connection_id uuid, p_stale_seconds integer default 600)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  recovered integer;
begin
  perform private.scoped_worker_connection(p_connection_id);
  update public.sync_jobs
     set status = case when attempts >= max_attempts then 'failed' else 'queued' end,
         run_after = now() + make_interval(secs => least(3600, 60 * power(2, attempts))),
         locked_by = null, locked_at = null,
         finished_at = case when attempts >= max_attempts then now() else null end,
         error_summary = coalesce(error_summary, 'Worker stopped responding; job recovered automatically')
   where connection_id = p_connection_id
     and status = 'running'
     and coalesce(heartbeat_at, locked_at) < now() - make_interval(secs => p_stale_seconds);
  get diagnostics recovered = row_count;
  return recovered;
end;
$$;

-- schedule_pending_sync_follow_ups (20261222000300) restricted to one connection.
create or replace function public.schedule_pending_sync_follow_ups_scoped(
  p_connection_id uuid, p_limit integer default 100)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
  total integer := 0;
begin
  perform private.scoped_worker_connection(p_connection_id);
  for r in
    select id from public.sync_jobs
     where connection_id = p_connection_id
       and follow_up_state in ('pending', 'scheduled')
       and status not in ('queued', 'running')
       and coalesce(follow_up_check_after, finished_at, '-infinity') <= now()
     order by coalesce(follow_up_check_after, finished_at) nulls first
     limit greatest(1, least(coalesce(p_limit, 100), 1000))
  loop
    begin
      total := total + public.schedule_sync_follow_up(r.id);
    exception
      when others then
        raise warning 'follow-up of sync job % could not be evaluated (SQLSTATE %)', r.id, sqlstate;
        update public.sync_jobs set follow_up_check_after = now() + interval '1 hour'
         where id = r.id;
    end;
  end loop;
  return total;
end;
$$;

-- claim_notification_emails (20261207001700) restricted to the scoped connection's
-- organization. The global outbox clean-up (deleting rows finished more than 30 days ago) is
-- housekeeping and is left out; expiry and the recipient re-check apply to that organization
-- only.
create or replace function public.claim_notification_emails_scoped(
  p_connection_id uuid, p_limit integer default 25)
returns table (id uuid, recipient text, organization_name text, title text, body text,
               link_path text, severity text, category text, attempts integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  scope_org uuid := (private.scoped_worker_connection(p_connection_id)).organization_id;
begin
  update private.notification_email_outbox o
     set failed_at = now(), last_error = 'expired', claimed_until = null
   where o.organization_id = scope_org
     and o.sent_at is null and o.failed_at is null and o.created_at < now() - interval '7 days';

  update private.notification_email_outbox o
     set failed_at = now(), last_error = 'recipient_ineligible', claimed_until = null
   where o.organization_id = scope_org
     and o.sent_at is null and o.failed_at is null
     and (not private.notification_recipient_ok(o.organization_id, o.client_id, o.user_id, o.permission)
          or not coalesce((select np.email from public.notification_preferences np
                            where np.user_id = o.user_id and np.organization_id = o.organization_id
                              and np.category = o.category), false));

  return query
  with due as (
    select o.id from private.notification_email_outbox o
     where o.organization_id = scope_org
       and o.sent_at is null and o.failed_at is null and o.next_attempt_at <= now()
       and (o.claimed_until is null or o.claimed_until < now())
     order by o.next_attempt_at, o.id
     limit greatest(1, least(coalesce(p_limit, 25), 100))
     for update skip locked
  ), claimed as (
    update private.notification_email_outbox o
       set claimed_until = now() + interval '5 minutes'
      from due where o.id = due.id
    returning o.*
  )
  select c.id, u.email::text, org.name, c.title, c.body, c.link_path, c.severity, c.category,
         c.attempts
    from claimed c
    join auth.users u on u.id = c.user_id
    join public.organizations org on org.id = c.organization_id
   where u.email is not null;
end;
$$;

revoke all on function public.claim_sync_job_scoped(text, uuid) from public, anon, authenticated;
revoke all on function public.recover_stale_sync_jobs_scoped(uuid, integer) from public, anon, authenticated;
revoke all on function public.schedule_pending_sync_follow_ups_scoped(uuid, integer) from public, anon, authenticated;
revoke all on function public.claim_notification_emails_scoped(uuid, integer) from public, anon, authenticated;
grant execute on function public.claim_sync_job_scoped(text, uuid) to service_role;
grant execute on function public.recover_stale_sync_jobs_scoped(uuid, integer) to service_role;
grant execute on function public.schedule_pending_sync_follow_ups_scoped(uuid, integer) to service_role;
grant execute on function public.claim_notification_emails_scoped(uuid, integer) to service_role;

-- =============================================================================
-- Sync job fencing (remediation B1-W1: F-501/F-290, F-253, F-202)
--
-- Problem: a job recovered from a stalled worker could be re-claimed by another worker while
-- the original worker kept writing inventory, costs, findings, progress and finally the job
-- result. A running sync could also flip a connection whose credential had just been revoked
-- back to active.
--
-- Fix: every claim gets a new `claim_generation`. The worker performs all writes for a job
-- through a client that sends the header `x-cloudledger-lease: <job id>:<generation>`.
-- A statement-level trigger on every table a sync writes accepts such a write only while
--   - the job is still `running` with exactly that generation, and
--   - (except for the job's own bookkeeping) the job's connection is not `disabled`.
-- The check locks the job and connection rows FOR SHARE, so recovery, re-claiming and
-- revocation (which update those rows) are serialized against in-flight writes: whichever
-- commits first wins. Later writes of a stale lease fail with SQLSTATE PT409; estate writes of a
-- job whose connection was disabled fail with PT410 (PostgREST maps them to HTTP 409/410).
--
-- Requests without the header are not affected (user requests, demo provisioning,
-- maintenance functions). The header can only restrict a write, never permit one.
-- =============================================================================

alter table public.sync_jobs add column claim_generation bigint not null default 0;

comment on column public.sync_jobs.claim_generation is
  'Incremented by every claim. Writes made under an older generation are rejected (fencing).';

create or replace function public.claim_sync_job(p_worker text)
returns setof public.sync_jobs
language plpgsql
security definer
set search_path = ''
as $$
begin
  return query
  update public.sync_jobs j
     set status = 'running', locked_by = p_worker, locked_at = now(), heartbeat_at = now(),
         started_at = coalesce(j.started_at, now()), attempts = j.attempts + 1, progress = 0,
         stage = 'starting', claim_generation = j.claim_generation + 1
   where j.id = (
     select q.id from public.sync_jobs q
      where q.status = 'queued' and q.run_after <= now()
      order by q.priority, q.run_after
      for update skip locked
      limit 1)
  returning j.*;
end;
$$;

-- Reads the lease the current request carries, or null when it carries none.
create or replace function private.request_sync_lease(out job_id uuid, out generation bigint)
language plpgsql
stable
set search_path = ''
as $$
declare
  raw text;
  headers json;
begin
  raw := nullif(current_setting('request.headers', true), '');
  if raw is null then
    return;
  end if;
  begin
    headers := raw::json;
  exception when others then
    return;
  end;
  raw := headers ->> 'x-cloudledger-lease';
  if raw is null then
    return;
  end if;
  if raw !~ '^[0-9a-fA-F-]{36}:[0-9]{1,18}$' then
    raise exception 'Malformed synchronization lease' using errcode = 'PT409';
  end if;
  job_id := split_part(raw, ':', 1)::uuid;
  generation := split_part(raw, ':', 2)::bigint;
end;
$$;

-- Statement trigger. TG_ARGV[0] = 'job_only' for the job's own bookkeeping tables, which may
-- still record the outcome after the connection was disabled.
create or replace function private.enforce_sync_lease()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  lease record;
  conn uuid;
  ok boolean;
begin
  select * into lease from private.request_sync_lease();
  if lease.job_id is null then
    return null;
  end if;
  select j.connection_id into conn
    from public.sync_jobs j
   where j.id = lease.job_id and j.claim_generation = lease.generation and j.status = 'running'
     for share of j;
  if conn is null then
    raise exception 'Synchronization lease lost for job %', lease.job_id using errcode = 'PT409';
  end if;
  if coalesce(tg_argv[0], '') <> 'job_only' then
    select true into ok
      from public.cloud_connections c
     where c.id = conn and c.status <> 'disabled'
       for share of c;
    if ok is null then
      raise exception 'The connection of job % was disabled', lease.job_id using errcode = 'PT410';
    end if;
  end if;
  return null;
end;
$$;

revoke all on function private.request_sync_lease() from public, anon, authenticated;
revoke all on function private.enforce_sync_lease() from public, anon, authenticated;

do $$
declare
  t text;
begin
  foreach t in array array[
    'cloud_connections', 'cloud_subscriptions', 'resources', 'resource_relationships',
    'resource_changes', 'health_events', 'security_findings', 'security_finding_history',
    'cost_records', 'metric_records', 'provider_activity_events', 'recommendations',
    'recommendation_history', 'budget_alerts', 'notifications']
  loop
    execute format(
      'create trigger enforce_sync_lease before insert or update or delete on public.%I
         for each statement execute function private.enforce_sync_lease()', t);
  end loop;
  foreach t in array array['sync_jobs', 'sync_job_events']
  loop
    execute format(
      'create trigger enforce_sync_lease before insert or update or delete on public.%I
         for each statement execute function private.enforce_sync_lease(''job_only'')', t);
  end loop;
end;
$$;

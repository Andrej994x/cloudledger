-- C1 remediation after the independent review (C1/codex-review, CX-C1-02 to CX-C1-06).
--
-- 1. Metric outcomes tell "Azure returned nothing" apart from "Azure returned points that could
--    not be used" (rejected) and "the read failed for a temporary reason" (deferred). Only a
--    genuinely empty answer counts as "no data" (CX-C1-03); deferred resources are retried
--    first without blocking the rotation of the others (CX-C1-02).
-- 2. The follow-up of a transient capability failure is recorded on the finished job in the
--    same fenced update that records the result, then queued. A worker that stops in between,
--    or a failed queue call, leaves the intent pending and worker maintenance queues it later
--    (CX-C1-04). The follow-up never runs before the wait Azure asked for (CX-C1-05). Retry
--    state shown to users comes from the queued jobs themselves, not from a copied time
--    (CX-C1-06).
-- 3. `claim_sync_job` skips connections that already have a running job (C1-04) and treats only
--    a violation of the one-running-job index as a lost race.

-- ---------------------------------------------------------------------------------------
-- 1. Metric outcomes
-- ---------------------------------------------------------------------------------------
alter table public.resources drop constraint resources_metrics_status_check;
alter table public.resources add constraint resources_metrics_status_check
  check (metrics_status in ('collected', 'no_data', 'rejected', 'partial', 'deferred', 'failed'));

comment on column public.resources.metrics_status is
  'Outcome of the last metric collection attempt (C1): collected (usable points stored), no_data (Azure answered with no points), rejected (Azure returned points but none was usable), partial (some metrics stored, some failed or were rejected), deferred (temporary failure such as throttling; retried first), failed (the read failed, e.g. missing permission). Null: unknown or never attempted.';

-- ---------------------------------------------------------------------------------------
-- 2. Durable follow-up intent
-- ---------------------------------------------------------------------------------------
alter table public.sync_jobs
  add column follow_up_capabilities text[],
  add column follow_up_wait_seconds integer check (follow_up_wait_seconds >= 0),
  add column follow_up_state text
    check (follow_up_state in ('pending', 'scheduled', 'not_scheduled')),
  add column follow_up_note text check (char_length(follow_up_note) <= 100),
  add constraint sync_jobs_follow_up_intent_check
    check ((follow_up_state is null) = (follow_up_capabilities is null));

comment on column public.sync_jobs.follow_up_capabilities is
  'Capabilities of this finished job that failed for a temporary reason and should be read again by an automatic follow-up (CB-12). Written with the job result.';
comment on column public.sync_jobs.follow_up_wait_seconds is
  'The longest wait Azure asked for (Retry-After) among those failures; the follow-up never runs earlier.';
comment on column public.sync_jobs.follow_up_state is
  'pending: not yet acted on; scheduled: a follow-up job of the needed kind is queued or running; not_scheduled: no follow-up (see follow_up_note).';
comment on column public.sync_jobs.follow_up_note is
  'Why no (or only part of the) follow-up was queued: depth_limit, expired, wait_too_long, connection_not_eligible, no_narrow_kind, job_not_incomplete; partly_no_narrow_kind when some capabilities (Advisor) have no narrower job.';

create index sync_jobs_follow_up_pending_idx
  on public.sync_jobs (finished_at) where follow_up_state = 'pending';

-- Replaced: the intent now comes from the job row, not from the caller.
drop function public.schedule_sync_follow_up(uuid, text[], integer);

-- Acts once on a finished job's pending follow-up intent. Bounded: at most three follow-ups per
-- chain; the delay is 15, 30 or 60 minutes after the job finished, or Azure's longer wait;
-- a wait over 24 hours, a disabled, synthetic or ineligible connection, or an intent older than
-- 24 hours queues nothing; at most one queued or running job per connection and kind (an
-- already queued automatic retry is moved later if it would run before Azure's wait). The
-- outcome is recorded on the job. Worker only; idempotent.
create function public.schedule_sync_follow_up(p_job_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  job public.sync_jobs;
  conn public.cloud_connections;
  depth integer;
  run_at timestamptz;
  k text;
  covered integer := 0;
  inserted integer := 0;
  n integer;
  missing_kind boolean;
  note text;
begin
  select * into job from public.sync_jobs where id = p_job_id for update;
  if not found or job.follow_up_state is distinct from 'pending'
     or job.status in ('queued', 'running') then
    return 0;
  end if;
  depth := job.follow_up_depth + 1;
  if job.status not in ('partial', 'failed') then
    note := 'job_not_incomplete';
  elsif depth > 3 then
    note := 'depth_limit';
  elsif job.finished_at < now() - interval '24 hours' then
    note := 'expired';
  elsif coalesce(job.follow_up_wait_seconds, 0) > 86400 then
    note := 'wait_too_long';
  else
    select * into conn from public.cloud_connections where id = job.connection_id for update;
    if not found or conn.is_synthetic or conn.status not in ('active', 'degraded')
       or private.connection_sync_blocker(conn) is not null then
      note := 'connection_not_eligible';
    end if;
  end if;
  if note is not null then
    update public.sync_jobs
       set follow_up_state = 'not_scheduled', follow_up_note = note
     where id = job.id;
    return 0;
  end if;

  run_at := coalesce(job.finished_at, now()) + make_interval(
    secs => greatest(coalesce(job.follow_up_wait_seconds, 0), 900 * power(2, depth - 1)::integer));
  for k in
    select distinct private.capability_sync_kind(c)
      from unnest(job.follow_up_capabilities) c
     where private.capability_sync_kind(c) is not null
  loop
    insert into public.sync_jobs (organization_id, client_id, connection_id, kind, trigger,
                                  priority, run_after, follow_up_of, follow_up_depth)
    values (job.organization_id, job.client_id, job.connection_id, k, 'retry', 5, run_at,
            job.id, depth)
    on conflict (connection_id, kind) where status in ('queued', 'running') do nothing;
    get diagnostics n = row_count;
    if n = 0 then
      update public.sync_jobs q
         set run_after = run_at
       where q.connection_id = job.connection_id and q.kind = k and q.status = 'queued'
         and q.trigger = 'retry' and q.run_after < run_at;
    end if;
    inserted := inserted + n;
    covered := covered + 1;
  end loop;
  missing_kind := exists (select 1 from unnest(job.follow_up_capabilities) c
                           where private.capability_sync_kind(c) is null);
  update public.sync_jobs
     set follow_up_state = case when covered > 0 then 'scheduled' else 'not_scheduled' end,
         follow_up_note = case
           when covered = 0 then 'no_narrow_kind'
           when missing_kind then 'partly_no_narrow_kind'
         end
   where id = job.id;
  return inserted;
end;
$$;
revoke all on function public.schedule_sync_follow_up(uuid) from public, anon, authenticated;
grant execute on function public.schedule_sync_follow_up(uuid) to service_role;

-- Worker maintenance: acts on intents a worker recorded but could not queue (it stopped, or the
-- queue call failed). Oldest first, at most p_limit per call.
create function public.schedule_pending_sync_follow_ups(p_limit integer default 100)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
  total integer := 0;
begin
  for r in
    select id from public.sync_jobs
     where follow_up_state = 'pending' and status not in ('queued', 'running')
     order by finished_at nulls first
     limit greatest(1, least(coalesce(p_limit, 100), 1000))
  loop
    total := total + public.schedule_sync_follow_up(r.id);
  end loop;
  return total;
end;
$$;
revoke all on function public.schedule_pending_sync_follow_ups(integer)
  from public, anon, authenticated;
grant execute on function public.schedule_pending_sync_follow_ups(integer) to service_role;

-- ---------------------------------------------------------------------------------------
-- 3. One running job per connection: the claim
-- ---------------------------------------------------------------------------------------
-- Jobs of different kinds (a scheduled full sync and a cost follow-up, say) used to be able to
-- run side by side for one connection when several workers ran, and both rewrote the
-- connection's capability status from what they had read at start (C1-04). A claim now skips
-- connections with a running job, and the unique index sync_jobs_one_running_per_connection_uidx
-- (20261222000100) makes that a hard guarantee: a claim that loses the race finds nothing and
-- the worker polls again.
create or replace function public.claim_sync_job(p_worker text)
returns setof public.sync_jobs
language plpgsql
security definer
set search_path = ''
as $$
declare
  violated text;
begin
  return query
  update public.sync_jobs j
     set status = 'running', locked_by = p_worker, locked_at = now(), heartbeat_at = now(),
         started_at = coalesce(j.started_at, now()), attempts = j.attempts + 1, progress = 0,
         stage = 'starting', claim_generation = j.claim_generation + 1
   where j.id = (
     select q.id from public.sync_jobs q
      where q.status = 'queued' and q.run_after <= now()
        and not exists (select 1 from public.sync_jobs r
                         where r.connection_id = q.connection_id and r.status = 'running')
      order by q.priority, q.run_after
      for update skip locked
      limit 1)
  returning j.*;
exception
  when unique_violation then
    -- Only the one-running-job index means "lost the race"; any other violation is a real
    -- error and is raised again.
    get stacked diagnostics violated = constraint_name;
    if violated = 'sync_jobs_one_running_per_connection_uidx' then
      return;
    end if;
    raise;
end;
$$;

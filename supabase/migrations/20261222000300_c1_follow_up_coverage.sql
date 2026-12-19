-- C1 remediation after the independent re-verification (C1/codex-reverification, CX-C1-R-01,
-- CX-C1-R-04; completes CX-C1-04, -05 and -06).
--
-- Root cause of CX-C1-R-01: an intent was marked "scheduled" as soon as a queued or running job
-- of the needed kind existed, and never looked at again. That job could fail before reaching the
-- capability, be cancelled, or skip it, and the intent was lost.
--
-- The intent is now settled by what happened to the capability itself, not by the existence of a
-- job:
--   * covered      the capability was read by a synchronization after this job finished (that
--                  read's own job owns any further retry);
--   * scheduled    not read yet, but a queued or running job that reads it exists; re-checked
--                  periodically by worker maintenance until it is covered;
--   * pending      not acted on yet;
--   * not_scheduled nothing more will be queued, with the reason in follow_up_note.
-- A capability that is neither read nor waited for gets a new automatic retry, at most three
-- rounds per intent and never more than 24 hours after the job; an intent still open after
-- 48 hours expires.
--
-- An automatic retry job records the capabilities it exists for (retry_capabilities), so the
-- connection page shows a queued retry only next to those capabilities (CX-C1-R-04).

-- ---------------------------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------------------------
alter table public.sync_jobs
  add column retry_capabilities text[],
  add column follow_up_rounds smallint not null default 0
    check (follow_up_rounds between 0 and 10),
  add column follow_up_check_after timestamptz,
  add constraint sync_jobs_retry_capabilities_check
    check (retry_capabilities is null or trigger = 'retry');

alter table public.sync_jobs drop constraint sync_jobs_follow_up_state_check;
alter table public.sync_jobs add constraint sync_jobs_follow_up_state_check
  check (follow_up_state in ('pending', 'scheduled', 'covered', 'not_scheduled'));

comment on column public.sync_jobs.retry_capabilities is
  'For an automatic retry job (trigger retry): the capabilities it was queued to read again. Shown next to those capabilities only.';
comment on column public.sync_jobs.follow_up_state is
  'pending: not acted on yet; scheduled: not read yet, a queued or running job that reads it exists (re-checked by maintenance); covered: read by a later synchronization; not_scheduled: nothing more will be queued (see follow_up_note).';
comment on column public.sync_jobs.follow_up_note is
  'Why nothing (more) was queued: depth_limit, expired, wait_too_long, connection_not_eligible, no_narrow_kind, job_not_incomplete, rounds_exhausted; partly_no_narrow_kind when some capabilities (Advisor) have no narrower job.';
comment on column public.sync_jobs.follow_up_rounds is
  'How many times automatic retries were queued for this intent (at most 3).';
comment on column public.sync_jobs.follow_up_check_after is
  'When worker maintenance next re-checks an open intent. Null: as soon as possible.';

drop index public.sync_jobs_follow_up_pending_idx;
create index sync_jobs_follow_up_open_idx
  on public.sync_jobs ((coalesce(follow_up_check_after, finished_at)))
  where follow_up_state in ('pending', 'scheduled');

-- Existing automatic retries: the capabilities their intent asked for, of their kind.
update public.sync_jobs q
   set retry_capabilities = array(
         select c from unnest(p.follow_up_capabilities) c
          where private.capability_sync_kind(c) = q.kind)
  from public.sync_jobs p
 where q.follow_up_of = p.id and q.trigger = 'retry' and q.retry_capabilities is null
   and p.follow_up_capabilities is not null;

-- Intents marked scheduled under the old rule are checked again under the new one.
update public.sync_jobs set follow_up_check_after = null where follow_up_state = 'scheduled';

-- ---------------------------------------------------------------------------------------
-- 2. Helpers
-- ---------------------------------------------------------------------------------------
-- A timestamp from capability JSON, or null if it is missing or malformed (never an error).
create function private.try_timestamptz(p_value text)
returns timestamptz
language plpgsql
stable
set search_path = ''
as $$
begin
  return p_value::timestamptz;
exception
  when others then
    return null;
end;
$$;
revoke all on function private.try_timestamptz(text) from public, anon, authenticated;

-- Whether a job of this kind reads the capability (mirrors KIND_CAPABILITIES in the engine).
create function private.kind_reads_capability(p_kind text, p_capability text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case
    when p_kind = 'full' then p_capability in ('inventory', 'resource_health', 'service_health',
      'security', 'defender', 'costs', 'metrics', 'activity', 'advisor')
    else p_kind = private.capability_sync_kind(p_capability)
  end;
$$;
revoke all on function private.kind_reads_capability(text, text)
  from public, anon, authenticated;

-- Whether a synchronization read the capability after the given time. A connection check
-- (source connection_check) only tests access and is not a read.
create function private.capability_read_after(p_capabilities jsonb, p_capability text,
                                              p_after timestamptz)
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(
    (p_capabilities -> p_capability ->> 'source') is distinct from 'connection_check'
      and private.try_timestamptz(p_capabilities -> p_capability ->> 'checkedAt') > p_after,
    false);
$$;
revoke all on function private.capability_read_after(jsonb, text, timestamptz)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------
-- 3. Acting on an intent
-- ---------------------------------------------------------------------------------------
create or replace function public.schedule_sync_follow_up(p_job_id uuid)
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
  run_floor timestamptz;
  narrow text[];
  missing_kind boolean;
  uncovered text[] := '{}'::text[];
  waiting text[] := '{}'::text[];
  c text;
  k text;
  caps_k text[];
  inserted integer := 0;
  n integer;
  note text;
  next_check timestamptz;
begin
  select * into job from public.sync_jobs where id = p_job_id for update;
  if not found or job.follow_up_state not in ('pending', 'scheduled')
     or job.status in ('queued', 'running') then
    return 0;
  end if;
  depth := job.follow_up_depth + 1;
  narrow := array(select x from unnest(job.follow_up_capabilities) x
                   where private.capability_sync_kind(x) is not null);
  missing_kind := cardinality(narrow) < cardinality(job.follow_up_capabilities);

  -- Checks that only depend on the job itself, made once.
  if job.follow_up_state = 'pending' then
    if job.status not in ('partial', 'failed') then
      note := 'job_not_incomplete';
    elsif depth > 3 then
      note := 'depth_limit';
    elsif coalesce(job.follow_up_wait_seconds, 0) > 86400 then
      note := 'wait_too_long';
    elsif cardinality(narrow) = 0 then
      note := 'no_narrow_kind';
    end if;
  end if;
  if note is null then
    select * into conn from public.cloud_connections where id = job.connection_id for update;
    if not found then
      note := 'connection_not_eligible';
    end if;
  end if;
  if note is not null then
    update public.sync_jobs
       set follow_up_state = 'not_scheduled', follow_up_note = note,
           follow_up_check_after = null
     where id = job.id;
    return 0;
  end if;

  -- Never earlier than the policy delay after the job, Azure's wait it reported, or the wait the
  -- connection's capability currently records.
  run_floor := coalesce(job.finished_at, now()) + make_interval(
    secs => greatest(coalesce(job.follow_up_wait_seconds, 0), 900 * power(2, depth - 1)::integer));
  select greatest(run_floor, max(private.try_timestamptz(conn.capabilities -> x ->> 'waitUntil')))
    into run_floor from unnest(narrow) x;
  run_at := greatest(run_floor, now());

  -- What happened to each capability since the job finished.
  foreach c in array narrow loop
    if private.capability_read_after(conn.capabilities, c, job.finished_at) then
      continue;
    elsif exists (select 1 from public.sync_jobs q
                   where q.connection_id = job.connection_id
                     and q.status in ('queued', 'running')
                     and private.kind_reads_capability(q.kind, c)) then
      waiting := waiting || c;
    else
      uncovered := uncovered || c;
    end if;
  end loop;

  -- A queued automatic retry that will read a waiting capability runs no earlier than the wait
  -- and records that it exists for it.
  for k in select distinct private.capability_sync_kind(x) from unnest(waiting) x loop
    caps_k := array(select x from unnest(waiting) x where private.capability_sync_kind(x) = k);
    update public.sync_jobs q
       set run_after = greatest(q.run_after, run_floor),
           retry_capabilities = array(select distinct y
                                        from unnest(coalesce(q.retry_capabilities, '{}') || caps_k) y
                                       order by y)
     where q.connection_id = job.connection_id and q.kind = k and q.status = 'queued'
       and q.trigger = 'retry';
  end loop;

  if cardinality(uncovered) = 0 then
    if cardinality(waiting) = 0 then
      update public.sync_jobs
         set follow_up_state = 'covered',
             follow_up_note = case when missing_kind then 'partly_no_narrow_kind' end,
             follow_up_check_after = null
       where id = job.id;
    elsif job.finished_at < now() - interval '48 hours' then
      update public.sync_jobs
         set follow_up_state = 'not_scheduled', follow_up_note = 'expired',
             follow_up_check_after = null
       where id = job.id;
    else
      -- Re-checked once the job it waits for can have run.
      select greatest(now(), min(case when q.status = 'running' then now() else q.run_after end))
             + interval '5 minutes'
        into next_check
        from public.sync_jobs q
       where q.connection_id = job.connection_id and q.status in ('queued', 'running')
         and exists (select 1 from unnest(waiting) x where private.kind_reads_capability(q.kind, x));
      update public.sync_jobs
         set follow_up_state = 'scheduled',
             follow_up_note = case when missing_kind then 'partly_no_narrow_kind' end,
             follow_up_check_after = next_check
       where id = job.id;
    end if;
    return 0;
  end if;

  -- Some capability is neither read nor waited for: queue a retry, within the bounds.
  if job.finished_at < now() - interval '24 hours' then
    note := 'expired';
  elsif job.follow_up_rounds >= 3 then
    note := 'rounds_exhausted';
  elsif conn.is_synthetic or conn.status not in ('active', 'degraded')
        or private.connection_sync_blocker(conn) is not null then
    note := 'connection_not_eligible';
  end if;
  if note is not null then
    update public.sync_jobs
       set follow_up_state = 'not_scheduled', follow_up_note = note,
           follow_up_check_after = null
     where id = job.id;
    return 0;
  end if;

  for k in select distinct private.capability_sync_kind(x) from unnest(uncovered) x loop
    caps_k := array(select x from unnest(uncovered) x
                     where private.capability_sync_kind(x) = k order by x);
    insert into public.sync_jobs (organization_id, client_id, connection_id, kind, trigger,
                                  priority, run_after, follow_up_of, follow_up_depth,
                                  retry_capabilities)
    values (job.organization_id, job.client_id, job.connection_id, k, 'retry', 5, run_at,
            job.id, depth, caps_k)
    on conflict (connection_id, kind) where status in ('queued', 'running') do nothing;
    get diagnostics n = row_count;
    if n = 0 then
      -- Queued or started meanwhile: it reads these capabilities. A queued automatic retry is
      -- kept no earlier than the wait and records them.
      update public.sync_jobs q
         set run_after = greatest(q.run_after, run_floor),
             retry_capabilities = array(select distinct y
                                          from unnest(coalesce(q.retry_capabilities, '{}') || caps_k) y
                                         order by y)
       where q.connection_id = job.connection_id and q.kind = k and q.status = 'queued'
         and q.trigger = 'retry';
    end if;
    inserted := inserted + n;
  end loop;
  update public.sync_jobs
     set follow_up_state = 'scheduled',
         follow_up_rounds = job.follow_up_rounds + 1,
         follow_up_note = case when missing_kind then 'partly_no_narrow_kind' end,
         follow_up_check_after = run_at + interval '5 minutes'
   where id = job.id;
  return inserted;
end;
$$;
revoke all on function public.schedule_sync_follow_up(uuid) from public, anon, authenticated;
grant execute on function public.schedule_sync_follow_up(uuid) to service_role;

-- Worker maintenance: acts on new intents and re-checks open ones that are due, oldest first, at
-- most p_limit per call. One intent that cannot be evaluated is postponed by an hour and does not
-- stop the others.
create or replace function public.schedule_pending_sync_follow_ups(p_limit integer default 100)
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
     where follow_up_state in ('pending', 'scheduled')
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
revoke all on function public.schedule_pending_sync_follow_ups(integer)
  from public, anon, authenticated;
grant execute on function public.schedule_pending_sync_follow_ups(integer) to service_role;

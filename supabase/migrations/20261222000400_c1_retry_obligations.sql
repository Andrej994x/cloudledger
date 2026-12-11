-- C1 third remediation: retry obligations settled only by finalized jobs (CX-C1-R2-01, -R2-04),
-- database time for every lifecycle comparison, and per-connection synchronization state for
-- the connections page (CX-C1-R2-03).
--
-- The model. A job that finishes with a temporary failure records an obligation in the same
-- fenced update as its result: follow_up_capabilities, follow_up_state 'pending'. The obligation
-- for a capability is discharged only by a LATER FINALIZED job of the same connection, that is
-- one that started after the obligated job finished (both database time), whose final update
-- either recorded a result for the capability other than 'skipped', or took the obligation
-- over in that same update (the capability is in its own follow_up_capabilities). Nothing that
-- happens while a job is still running counts, so a worker that stops mid-job cannot discharge
-- anyone's obligation; the running job is recovered by recover_stale_sync_jobs and, if it never
-- finalizes, the obligation is still open and acted on. Connection checks, cancelled jobs and
-- retries that stopped as superseded record no result and discharge nothing. The capability
-- JSON on the connection (written while jobs run, on the worker's clock) is no longer used for
-- this decision. The engine asks the same database rule whether a retry is still needed.

-- ---------------------------------------------------------------------------------------
-- 1. Finalization in database time, with a per-organization finish sequence
-- ---------------------------------------------------------------------------------------
alter table public.sync_jobs add column finish_seq bigint;
comment on column public.sync_jobs.finish_seq is
  'Order in which the organization''s jobs reached a final state (set by the database). '
  'Strictly increasing within an organization; never compared across organizations.';

create table private.sync_finish_counters (
  organization_id uuid primary key references public.organizations (id) on delete cascade,
  last_seq bigint not null
);
alter table private.sync_finish_counters enable row level security;
revoke all on private.sync_finish_counters from public, anon, authenticated;

-- Existing final jobs, in the order they finished.
with ordered as (
  select id, row_number() over (partition by organization_id
                                order by finished_at nulls first, created_at, id) as n
    from public.sync_jobs
   where status in ('succeeded', 'partial', 'failed', 'cancelled')
)
update public.sync_jobs j set finish_seq = o.n from ordered o where j.id = o.id;
insert into private.sync_finish_counters (organization_id, last_seq)
select organization_id, max(finish_seq) from public.sync_jobs
 where finish_seq is not null group by organization_id;

-- A job reaching a final state gets its finish time from the database clock (so lifecycle
-- comparisons never mix worker clocks) and the next number of its organization's sequence.
create function private.sync_job_finalized()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status in ('succeeded', 'partial', 'failed', 'cancelled')
     and (tg_op = 'INSERT' or old.status in ('queued', 'running')) then
    if tg_op = 'UPDATE' then
      new.finished_at := now();
    else
      new.finished_at := coalesce(new.finished_at, now());
    end if;
    insert into private.sync_finish_counters as c (organization_id, last_seq)
    values (new.organization_id, 1)
    on conflict (organization_id) do update set last_seq = c.last_seq + 1
    returning last_seq into new.finish_seq;
  end if;
  return new;
end;
$$;
revoke all on function private.sync_job_finalized() from public, anon, authenticated;
create trigger sync_jobs_finalized
  before insert or update of status on public.sync_jobs
  for each row execute function private.sync_job_finalized();

create index sync_jobs_connection_finish_idx
  on public.sync_jobs (connection_id, finish_seq desc) where finish_seq is not null;

-- ---------------------------------------------------------------------------------------
-- 2. The one rule: what discharges an obligation, and what will read a capability
-- ---------------------------------------------------------------------------------------
create function private.sync_capability_discharged(p_connection_id uuid, p_after timestamptz,
                                                   p_capability text, p_exclude uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1 from public.sync_jobs j
     where j.connection_id = p_connection_id
       and j.id <> p_exclude
       and j.status in ('succeeded', 'partial', 'failed')
       and j.started_at >= p_after
       and ((j.capability_results ? p_capability
             and (j.capability_results -> p_capability ->> 'status') is distinct from 'skipped')
            or p_capability = any (j.follow_up_capabilities)));
$$;
revoke all on function private.sync_capability_discharged(uuid, timestamptz, text, uuid)
  from public, anon, authenticated;

-- Whether a queued or running job will attempt the capability. A retry attempts only the
-- capabilities it was queued for (retry_capabilities); older retries without them, their kind.
-- At most one job of a connection runs at a time, so a running job started after any job of the
-- connection that is already final.
create function private.sync_capability_awaited(p_connection_id uuid, p_capability text,
                                                p_exclude uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1 from public.sync_jobs q
     where q.connection_id = p_connection_id
       and q.id <> p_exclude
       and q.status in ('queued', 'running')
       and private.kind_reads_capability(q.kind, p_capability)
       and (q.trigger <> 'retry' or q.retry_capabilities is null
            or p_capability = any (q.retry_capabilities)));
$$;
revoke all on function private.sync_capability_awaited(uuid, text, uuid)
  from public, anon, authenticated;

drop function private.capability_read_after(jsonb, text, timestamptz);

-- ---------------------------------------------------------------------------------------
-- 3. Acting on an obligation (same bounds as before: depth 3, three rounds, a retry no later
--    than 24 hours and an open obligation no longer than 48 hours after the job)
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
  -- connection's capability currently records (timing only; it decides no obligation).
  run_floor := coalesce(job.finished_at, now()) + make_interval(
    secs => greatest(coalesce(job.follow_up_wait_seconds, 0), 900 * power(2, depth - 1)::integer));
  select greatest(run_floor, max(private.try_timestamptz(conn.capabilities -> x ->> 'waitUntil')))
    into run_floor from unnest(narrow) x;
  run_at := greatest(run_floor, now());

  foreach c in array narrow loop
    if private.sync_capability_discharged(job.connection_id, job.finished_at, c, job.id) then
      continue;
    elsif private.sync_capability_awaited(job.connection_id, c, job.id) then
      waiting := waiting || c;
    else
      uncovered := uncovered || c;
    end if;
  end loop;

  -- A queued retry that will attempt a waiting capability runs no earlier than the wait.
  update public.sync_jobs q
     set run_after = greatest(q.run_after, run_floor)
   where q.connection_id = job.connection_id and q.status = 'queued' and q.trigger = 'retry'
     and q.retry_capabilities && waiting;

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
      -- Checked again once the jobs it waits for can have run and finalized.
      select greatest(now(), min(case when q.status = 'running' then now() else q.run_after end))
             + interval '5 minutes'
        into next_check
        from public.sync_jobs q
       where q.connection_id = job.connection_id and q.id <> job.id
         and q.status in ('queued', 'running')
         and exists (select 1 from unnest(waiting) x
                      where private.kind_reads_capability(q.kind, x)
                        and (q.trigger <> 'retry' or q.retry_capabilities is null
                             or x = any (q.retry_capabilities)));
      update public.sync_jobs
         set follow_up_state = 'scheduled',
             follow_up_note = case when missing_kind then 'partly_no_narrow_kind' end,
             follow_up_check_after = coalesce(next_check, now() + interval '5 minutes')
       where id = job.id;
    end if;
    return 0;
  end if;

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
      -- A job of this kind is already queued or running. A queued retry takes these
      -- capabilities on and runs no earlier than the wait; otherwise the re-check below finds
      -- out whether that job read them.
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

-- Whether an automatic retry still has work: false as soon as one capability it was queued for
-- is not discharged since the retry was queued, or since a still-open obligation that needs it
-- finished, whichever is later. The engine calls this before any Azure request (CX-C1-R2-04).
create function public.sync_retry_superseded(p_job_id uuid)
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
                                   'service_health', 'security', 'defender', 'costs', 'metrics',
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
revoke all on function public.sync_retry_superseded(uuid) from public, anon, authenticated;
grant execute on function public.sync_retry_superseded(uuid) to service_role;

-- Open obligations are evaluated again under this rule at the next maintenance run.
update public.sync_jobs set follow_up_check_after = null where follow_up_state = 'scheduled';

-- ---------------------------------------------------------------------------------------
-- 4. Per-connection synchronization state for the connections page (CX-C1-R2-03)
-- ---------------------------------------------------------------------------------------
-- Runs with the caller's rights: row-level security decides which connections and jobs are
-- visible. Exact per connection, with no global row limits: every queued or running job (at most
-- one per kind, sync_jobs_active_uidx), the last finished job, the last finished job that carries
-- security posture totals, and for each capability its last read, whether the latest job that
-- held it skipped it, and the retry queued for it. Used by the connections page, the dashboard,
-- the action center and the posture view, so none of them derives a connection's state from a
-- capped list of the organization's newest jobs. `cursor` is
-- the highest finish sequence in scope; it changes whenever a job in scope reaches a final state.
create function public.connection_sync_states(p_org uuid,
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
      (select jsonb_build_object('job_id', f.id, 'client_id', f.client_id,
                                 'finished_at', f.finished_at, 'stats', f.stats)
         from public.sync_jobs f
        where f.connection_id = c.id and f.finish_seq is not null
          and f.status in ('succeeded', 'partial', 'failed')
          and jsonb_typeof(f.stats -> 'posture_weight_assessed') = 'number'
        order by f.finish_seq desc limit 1) as last_posture,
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
         from unnest(array['inventory', 'resource_health', 'service_health', 'security',
                           'defender', 'costs', 'metrics', 'activity', 'advisor']) cap)
        as capabilities
      from conns c
  )
  select jsonb_build_object(
    'cursor', coalesce((select max(max_seq) from states), 0),
    'connections', coalesce(jsonb_agg(jsonb_build_object(
        'connection_id', s.id, 'active', s.active, 'last_finished', s.last_finished,
        'last_posture', s.last_posture, 'capabilities', s.capabilities)), '[]'::jsonb))
    from states s;
$$;
revoke all on function public.connection_sync_states(uuid, uuid) from public, anon;
grant execute on function public.connection_sync_states(uuid, uuid) to authenticated, service_role;

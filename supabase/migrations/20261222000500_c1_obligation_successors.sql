-- C1 fourth remediation (CX-C1-R3-01): an obligation becomes final only on facts that can no
-- longer change.
--
-- An obligation (a finished job's follow_up_capabilities) asks that a capability that failed for
-- a temporary reason be read again. Until now a later job discharged it by recording any result
-- for the capability or by taking the obligation over, and the discharge was final at once,
-- even when that later job had failed temporarily itself and its own obligation was then
-- refused (depth, wait, no narrower kind). The earlier obligation was lost without a retry.
--
-- Rule from this migration, for the scheduler and the engine alike:
--
-- * discharged (final): a job of the connection that started after the obligated job finished
--   has reached a final state and recorded a definitive result for the capability: present,
--   not skipped, and not a temporary failure (the capability is not in that job's own
--   follow_up_capabilities). A finalized job's results and obligation never change, so this
--   decision cannot be invalidated later;
-- * held by a successor (waiting): such a later finalized job failed the capability for a
--   temporary reason (or skipped it during Azure's wait), and its own obligation for it is
--   still open (pending or scheduled). The earlier obligation waits; it is not settled;
-- * ended with its own chain (final): no successor holds it any more, and a job of this
--   obligation's own follow-up chain (follow_up_of) held it and its obligation ended
--   (not_scheduled). The chain's bounds (three follow-ups deep, three rounds each) are the
--   obligation's own bounds, so nothing more is queued for it ('chain_ended');
-- * otherwise the obligation acts within its own bounds: it waits for a queued or running job
--   that will attempt the capability, or queues a narrower retry. A successor from another
--   chain that ended therefore never ends this obligation (the R3-01 counterexample).
--
-- Unchanged: one active job per connection and kind, at most one running job per connection,
-- depth 3, three rounds per obligation, no retry queued more than 24 hours after the job, open
-- obligations expire after 48 hours, a wait Azure asked for over 24 hours queues nothing.
-- Terminal states recorded before this migration are kept.

-- ---------------------------------------------------------------------------------------
-- 1. The facts
-- ---------------------------------------------------------------------------------------
create or replace function private.sync_capability_discharged(p_connection_id uuid,
                                                              p_after timestamptz,
                                                              p_capability text,
                                                              p_exclude uuid)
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
       and j.capability_results ? p_capability
       and (j.capability_results -> p_capability ->> 'status') is distinct from 'skipped'
       and not (p_capability = any (coalesce(j.follow_up_capabilities, '{}'::text[]))));
$$;
revoke all on function private.sync_capability_discharged(uuid, timestamptz, text, uuid)
  from public, anon, authenticated;

-- Whether p_job descends from p_ancestor through follow_up_of (chains are at most three deep).
create function private.sync_job_descends_from(p_job uuid, p_ancestor uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  with recursive up (parent, n) as (
    select j.follow_up_of, 1 from public.sync_jobs j where j.id = p_job
    union all
    select j.follow_up_of, up.n + 1
      from up join public.sync_jobs j on j.id = up.parent
     where up.n < 10)
  select exists (select 1 from up where up.parent = p_ancestor);
$$;
revoke all on function private.sync_job_descends_from(uuid, uuid)
  from public, anon, authenticated;

-- What later finalized jobs that failed the capability temporarily did with it, for the
-- obligation of p_job: 'held' while one of their obligations is open; otherwise 'ended' when a
-- job of p_job's own follow-up chain held it and its obligation ended (the chain's bounds are
-- p_job's own); otherwise null (only other chains held it and ended: p_job acts itself).
create function private.sync_capability_successor(p_job_id uuid, p_connection_id uuid,
                                                  p_after timestamptz, p_capability text)
returns text
language sql
stable
set search_path = ''
as $$
  select case
           when bool_or(j.follow_up_state in ('pending', 'scheduled')) then 'held'
           when bool_or(j.follow_up_state = 'not_scheduled'
                        and private.sync_job_descends_from(j.id, p_job_id)) then 'ended'
         end
    from public.sync_jobs j
   where j.connection_id = p_connection_id
     and j.id <> p_job_id
     and j.status in ('succeeded', 'partial', 'failed')
     and j.started_at >= p_after
     and p_capability = any (j.follow_up_capabilities);
$$;
revoke all on function private.sync_capability_successor(uuid, uuid, timestamptz, text)
  from public, anon, authenticated;

comment on column public.sync_jobs.follow_up_state is
  'pending: not acted on yet; scheduled: open, waiting for a queued or running job, for a later job that holds the capability in its own open obligation, or for its own retry (re-checked by maintenance); covered: every capability got a definitive result from a later finalized job; not_scheduled: nothing more will be queued (see follow_up_note, for example chain_ended when its own follow-up chain ended).';

-- ---------------------------------------------------------------------------------------
-- 2. Acting on an obligation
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
  conn_id uuid;
  conn_found boolean;
  depth integer;
  run_at timestamptz;
  run_floor timestamptz;
  narrow text[];
  missing_kind boolean;
  uncovered text[] := '{}'::text[];
  waiting text[] := '{}'::text[];
  ended text[] := '{}'::text[];
  successor text;
  c text;
  k text;
  caps_k text[];
  inserted integer := 0;
  n integer;
  note text;
  next_check timestamptz;
begin
  -- One lock order everywhere: the connection, then the job. Maintenance evaluates several jobs
  -- of a connection in one transaction; locking the job first could deadlock with a concurrent
  -- evaluation of another job of the same connection.
  select j.connection_id into conn_id from public.sync_jobs j where j.id = p_job_id;
  if not found then
    return 0;
  end if;
  select * into conn from public.cloud_connections where id = conn_id for update;
  conn_found := found;
  select * into job from public.sync_jobs where id = p_job_id for update;
  if not found or job.connection_id is distinct from conn_id
     or job.follow_up_state not in ('pending', 'scheduled')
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
  if note is null and not conn_found then
    note := 'connection_not_eligible';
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
    end if;
    successor := private.sync_capability_successor(job.id, job.connection_id, job.finished_at, c);
    if successor = 'held' or private.sync_capability_awaited(job.connection_id, c, job.id) then
      waiting := waiting || c;
    elsif successor = 'ended' then
      ended := ended || c;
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
         set follow_up_state = case when cardinality(ended) = 0 then 'covered'
                                    else 'not_scheduled' end,
             follow_up_note = case when cardinality(ended) > 0 then 'chain_ended'
                                   when missing_kind then 'partly_no_narrow_kind' end,
             follow_up_check_after = null
       where id = job.id;
    elsif job.finished_at < now() - interval '48 hours' then
      update public.sync_jobs
         set follow_up_state = 'not_scheduled', follow_up_note = 'expired',
             follow_up_check_after = null
       where id = job.id;
    else
      -- Checked again once the jobs it waits for can have run and finalized, or once a later
      -- job holding the capability has had its own obligation acted on.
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
  elsif run_at > now() + interval '24 hours' then
    -- The wait the capability records (for example from a later job) is over 24 hours.
    note := 'wait_too_long';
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

-- C1: Azure integration and synchronization reliability.
--
-- 1. Per-resource metric collection outcome (CB-71): `metrics_collected_at` now means "usable
--    metric points were stored", a separate `metrics_attempted_at` drives the oldest-first
--    rotation, and `metrics_status` records what the last attempt produced.
-- 2. Activity Log correlation id (CB-15): events of one operation share it, so individual
--    events can be told apart from operations.
-- 3. Bounded automatic follow-up of capabilities that failed for a transient reason, such as
--    Azure throttling (CB-12): `follow_up_of` / `follow_up_depth` and
--    `schedule_sync_follow_up`.
-- 4. At most one running job per connection (C1-04): jobs of different kinds for the same
--    connection no longer run side by side.

-- ---------------------------------------------------------------------------------------
-- 1. Metric collection outcome
-- ---------------------------------------------------------------------------------------
alter table public.resources
  add column metrics_attempted_at timestamptz,
  add column metrics_status text
    check (metrics_status in ('collected', 'no_data', 'partial', 'failed'));

comment on column public.resources.metrics_collected_at is
  'Last time usable metric points were stored for this resource (C1, CB-71). An attempt that stored nothing does not change it.';
comment on column public.resources.metrics_attempted_at is
  'Last metric collection attempt; collection rotates oldest attempt first (F-186, O-06, CB-71).';
comment on column public.resources.metrics_status is
  'Outcome of the last metric collection attempt: collected (points stored), no_data (Azure returned no usable points), partial (some metrics failed), failed (the read failed). Null: never attempted.';

-- Existing markers were written on every attempt that did not throw, whether or not any point
-- was stored (CB-71), so they only prove an attempt. They move to the attempt column. The
-- collection time and outcome cannot be derived from the old marker (`metric_records` keeps no
-- write time, and an old point does not show that the LAST attempt stored one), so both are
-- cleared and become known again at the next collection (CX-C1-07).
update public.resources r
   set metrics_attempted_at = r.metrics_collected_at,
       metrics_collected_at = null,
       metrics_status = null
 where r.metrics_collected_at is not null;

drop index if exists public.resources_metrics_rotation_idx;
create index resources_metrics_rotation_idx
  on public.resources (connection_id, metrics_attempted_at nulls first);

-- ---------------------------------------------------------------------------------------
-- 2. Activity Log correlation
-- ---------------------------------------------------------------------------------------
alter table public.provider_activity_events
  add column correlation_id text check (char_length(correlation_id) <= 100);

comment on column public.provider_activity_events.correlation_id is
  'Azure correlationId: events that share it belong to the same operation (Activity Log schema). Null for events stored before C1.';

-- ---------------------------------------------------------------------------------------
-- 3. Automatic follow-up of transient capability failures
-- ---------------------------------------------------------------------------------------
alter table public.sync_jobs
  add column follow_up_of uuid references public.sync_jobs (id) on delete set null,
  add column follow_up_depth smallint not null default 0
    check (follow_up_depth between 0 and 10);

comment on column public.sync_jobs.follow_up_of is
  'The job whose transient capability failure (for example Azure throttling) queued this one (CB-12).';
comment on column public.sync_jobs.follow_up_depth is
  'Number of automatic follow-ups in this chain; bounded by schedule_sync_follow_up (CB-12).';

-- The job kind that re-reads a capability; null when no narrower kind exists (Advisor is only
-- read by a full synchronization and is left to the next scheduled run).
create function private.capability_sync_kind(p_capability text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_capability
    when 'inventory' then 'inventory'
    when 'resource_health' then 'inventory'
    when 'service_health' then 'inventory'
    when 'security' then 'security'
    when 'defender' then 'security'
    when 'costs' then 'costs'
    when 'metrics' then 'metrics'
    when 'activity' then 'activity'
  end;
$$;
revoke all on function private.capability_sync_kind(text) from public, anon, authenticated;

-- Queues a narrower follow-up job for capabilities of a finished partial (or failed) job that
-- failed for a transient reason. Bounded: at most three follow-ups per chain, the delay grows
-- 15, 30, 60 minutes and honours a longer provider-requested delay (at most 6 hours), the
-- unique index allows one queued or running job per connection and kind, and nothing is
-- queued for a disabled, synthetic or ineligible connection. The capability status of the
-- connection records `retryAt`, the time of the queued attempt, for the UI. Worker only.
create function public.schedule_sync_follow_up(
  p_job_id uuid,
  p_capabilities text[],
  p_retry_after_seconds integer default null
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  job public.sync_jobs;
  conn public.cloud_connections;
  depth integer;
  delay_seconds integer;
  run_at timestamptz;
  k text;
  cap text;
  queued integer := 0;
  n integer;
  caps jsonb;
  next_at timestamptz;
begin
  select * into job from public.sync_jobs where id = p_job_id;
  if not found or job.status not in ('partial', 'failed') or job.kind = 'validate' then
    return 0;
  end if;
  depth := job.follow_up_depth + 1;
  if depth > 3 then
    return 0;
  end if;
  select * into conn from public.cloud_connections where id = job.connection_id for update;
  if not found or conn.is_synthetic or conn.status not in ('active', 'degraded')
     or private.connection_sync_blocker(conn) is not null then
    return 0;
  end if;
  delay_seconds := least(21600, greatest(coalesce(p_retry_after_seconds, 0),
                                         900 * power(2, depth - 1)::integer));
  run_at := now() + make_interval(secs => delay_seconds);
  for k in
    select distinct private.capability_sync_kind(c)
      from unnest(coalesce(p_capabilities, '{}'::text[])) c
     where private.capability_sync_kind(c) is not null
  loop
    insert into public.sync_jobs (organization_id, client_id, connection_id, kind, trigger,
                                  priority, run_after, follow_up_of, follow_up_depth)
    values (job.organization_id, job.client_id, job.connection_id, k, 'retry', 5, run_at,
            job.id, depth)
    on conflict (connection_id, kind) where status in ('queued', 'running') do nothing;
    get diagnostics n = row_count;
    queued := queued + n;
  end loop;
  caps := coalesce(conn.capabilities, '{}'::jsonb);
  foreach cap in array coalesce(p_capabilities, '{}'::text[]) loop
    if jsonb_typeof(caps -> cap) <> 'object' then
      continue;
    end if;
    select q.run_after into next_at
      from public.sync_jobs q
     where q.connection_id = conn.id and q.status = 'queued'
       and q.kind = private.capability_sync_kind(cap);
    if next_at is not null then
      caps := jsonb_set(caps, array[cap, 'retryAt'], to_jsonb(next_at));
    end if;
  end loop;
  update public.cloud_connections set capabilities = caps where id = conn.id;
  return queued;
end;
$$;
revoke all on function public.schedule_sync_follow_up(uuid, text[], integer)
  from public, anon, authenticated;
grant execute on function public.schedule_sync_follow_up(uuid, text[], integer) to service_role;

-- ---------------------------------------------------------------------------------------
-- 4. One running job per connection
-- ---------------------------------------------------------------------------------------
-- Jobs of different kinds (a scheduled full sync and a cost follow-up, say) used to be able to
-- run side by side for one connection when several workers ran, and both rewrote the
-- connection's capability status from what they had read at start. A claim now skips
-- connections with a running job, and the unique index makes that a hard guarantee: a claim
-- that loses the race finds nothing and the worker polls again.
--
-- Before C1 two jobs of different kinds could already be running for one connection, and the
-- index below cannot be built over such rows (CX-C1-08). For each such connection the job that
-- started first keeps running; the others go back to the queue as `recover_stale_sync_jobs`
-- re-queues a job: the lease of the worker still holding one then no longer matches a running
-- job, so its later writes fail with PT409 and nothing it read is recorded, and the job runs
-- again after a short delay (its next claim gets a new generation). The claim of the lost run
-- is not counted as an attempt. Rows that are not running are not touched.
with ranked as (
  select id,
         row_number() over (partition by connection_id
                            order by coalesce(started_at, locked_at, created_at), id) as n
    from public.sync_jobs
   where status = 'running'
)
update public.sync_jobs j
   set status = 'queued',
       run_after = now() + interval '5 minutes',
       locked_by = null,
       locked_at = null,
       attempts = greatest(j.attempts - 1, 0),
       stage = 'requeued',
       error_summary = coalesce(j.error_summary,
         'Another job of this connection was running; this one was queued again (C1 upgrade)')
  from ranked
 where j.id = ranked.id and ranked.n > 1;

create unique index sync_jobs_one_running_per_connection_uidx
  on public.sync_jobs (connection_id) where status = 'running';

-- `claim_sync_job` skips connections with a running job: see 20261222000200.

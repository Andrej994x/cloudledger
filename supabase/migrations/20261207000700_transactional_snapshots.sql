-- =============================================================================
-- Transactional inventory snapshots (remediation B2-W2: F-505)
--
-- Problem: the worker upserted resources in chunks and inserted the matching change events
-- afterwards, each as its own HTTP request and transaction. A failure after the first resource
-- chunk advanced the comparison baseline (configuration hash) without its change events, and a
-- successful retry compared against the new baseline, so the events were lost for good.
--
-- Fix: the worker stages the complete snapshot (resource rows and change events) under the
-- job's claim generation, then one call commits resource upserts, confirmed deletions,
-- first-missing marks and change events in a single transaction and clears the staging rows.
-- A failure while staging leaves the live tables untouched; a failure inside the commit rolls
-- the whole snapshot back. Either way the previous baseline stays, and the next sync recomputes
-- every change exactly once.
--
-- Fencing: the staging and commit functions accept only a job that is `running`; when the
-- request carries the worker lease (`x-cloudledger-lease`), it must name this job and its
-- current generation. Estate writes inside the commit are additionally checked by the existing
-- statement triggers (PT409 lease lost, PT410 connection disabled). Only the generation that
-- staged a row can commit it.
--
-- Scope: every staged row is re-validated against the job (organization, client, connection,
-- subscription, resource ownership) before anything is written.
-- =============================================================================

create table private.sync_snapshot_rows (
  id bigint generated always as identity primary key,
  job_id uuid not null references public.sync_jobs (id) on delete cascade,
  generation bigint not null,
  kind text not null check (kind in ('resource', 'change')),
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  created_at timestamptz not null default now()
);

create index sync_snapshot_rows_job_idx on private.sync_snapshot_rows (job_id, generation, kind);

alter table private.sync_snapshot_rows enable row level security;
revoke all on private.sync_snapshot_rows from public, anon, authenticated, service_role;

comment on table private.sync_snapshot_rows is
  'Staged inventory snapshot of a running sync job; committed atomically by sync_commit_inventory (F-505).';

-- The running job a staging or commit call acts for. Raises PT409 when the job is not running,
-- or when the request's lease names another job or another generation.
create or replace function private.sync_job_for_write(p_job_id uuid)
returns public.sync_jobs
language plpgsql
security definer
set search_path = ''
as $$
declare
  lease record;
  j public.sync_jobs;
begin
  select * into lease from private.request_sync_lease();
  if lease.job_id is not null and lease.job_id <> p_job_id then
    raise exception 'The synchronization lease belongs to another job' using errcode = 'PT409';
  end if;
  select * into j
    from public.sync_jobs s
   where s.id = p_job_id
     and s.status = 'running'
     and (lease.generation is null or s.claim_generation = lease.generation)
     for share of s;
  if j.id is null then
    raise exception 'Synchronization lease lost for job %', p_job_id using errcode = 'PT409';
  end if;
  return j;
end;
$$;

revoke all on function private.sync_job_for_write(uuid) from public, anon, authenticated;

-- Discards the staging rows of this job (every generation) and of finished jobs of the same
-- connection, so an interrupted run never leaves staging behind for long.
create or replace function public.sync_stage_reset(p_job_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  j public.sync_jobs;
begin
  j := private.sync_job_for_write(p_job_id);
  delete from private.sync_snapshot_rows r
   using public.sync_jobs s
   where r.job_id = s.id
     and s.connection_id = j.connection_id
     and (s.id = j.id or s.status <> 'running');
end;
$$;

-- Appends rows of one kind to the job's snapshot under its current generation.
create or replace function public.sync_stage_rows(p_job_id uuid, p_kind text, p_rows jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  j public.sync_jobs;
  n integer;
begin
  j := private.sync_job_for_write(p_job_id);
  if p_kind not in ('resource', 'change') then
    raise exception 'Unknown snapshot row kind' using errcode = '22023';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'Snapshot rows must be an array' using errcode = '22023';
  end if;
  insert into private.sync_snapshot_rows (job_id, generation, kind, payload)
  select j.id, j.claim_generation, p_kind, e
    from jsonb_array_elements(p_rows) e;
  get diagnostics n = row_count;
  return n;
end;
$$;

-- Typed views of a job generation's staged rows.
create or replace function private.staged_resources(p_job_id uuid, p_generation bigint)
returns table (
  id uuid, organization_id uuid, client_id uuid, connection_id uuid, subscription_id uuid,
  provider text, external_id text, name text, provider_type text, category text,
  region text, resource_group text, sku text, kind text, status text, health_state text,
  health_checked_at timestamptz, tags jsonb, properties jsonb, config_hash text,
  project_id uuid, project_source text, environment_id uuid, environment_source text,
  first_seen_at timestamptz, last_seen_at timestamptz, last_synced_at timestamptz)
language sql
stable
set search_path = ''
as $$
  select r.*
    from private.sync_snapshot_rows s
   cross join lateral jsonb_to_record(s.payload) as r (
     id uuid, organization_id uuid, client_id uuid, connection_id uuid, subscription_id uuid,
     provider text, external_id text, name text, provider_type text, category text,
     region text, resource_group text, sku text, kind text, status text, health_state text,
     health_checked_at timestamptz, tags jsonb, properties jsonb, config_hash text,
     project_id uuid, project_source text, environment_id uuid, environment_source text,
     first_seen_at timestamptz, last_seen_at timestamptz, last_synced_at timestamptz)
   where s.job_id = p_job_id and s.generation = p_generation and s.kind = 'resource';
$$;

create or replace function private.staged_changes(p_job_id uuid, p_generation bigint)
returns table (
  organization_id uuid, client_id uuid, resource_id uuid, resource_name text,
  resource_type text, change_type text, summary text, diff jsonb, detected_at timestamptz,
  source text, sync_job_id uuid)
language sql
stable
set search_path = ''
as $$
  select r.*
    from private.sync_snapshot_rows s
   cross join lateral jsonb_to_record(s.payload) as r (
     organization_id uuid, client_id uuid, resource_id uuid, resource_name text,
     resource_type text, change_type text, summary text, diff jsonb, detected_at timestamptz,
     source text, sync_job_id uuid)
   where s.job_id = p_job_id and s.generation = p_generation and s.kind = 'change';
$$;

revoke all on function private.staged_resources(uuid, bigint) from public, anon, authenticated;
revoke all on function private.staged_changes(uuid, bigint) from public, anon, authenticated;

-- Commits the staged snapshot of the job's current generation in one transaction.
create or replace function public.sync_commit_inventory(
  p_job_id uuid,
  p_now timestamptz,
  p_deleted uuid[],
  p_missing uuid[]
)
returns table (resources integer, changes integer, deleted integer, missing integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  j public.sync_jobs;
  n_resources integer := 0;
  n_changes integer := 0;
  n_deleted integer := 0;
  n_missing integer := 0;
begin
  j := private.sync_job_for_write(p_job_id);

  -- Scope re-validation: nothing outside the job's organization, client and connection.
  if exists (
    select 1 from private.staged_resources(j.id, j.claim_generation) r
     where r.id is null
        or r.organization_id is distinct from j.organization_id
        or r.client_id is distinct from j.client_id
        or r.connection_id is distinct from j.connection_id
        or not exists (
          select 1 from public.cloud_subscriptions cs
           where cs.id = r.subscription_id and cs.connection_id = j.connection_id)
        or exists (
          select 1 from public.resources x
           where x.id = r.id and x.connection_id <> j.connection_id)
  ) then
    raise exception 'A staged resource is outside the job''s scope' using errcode = '42501';
  end if;
  if exists (
    select 1 from private.staged_changes(j.id, j.claim_generation) c
     where c.organization_id is distinct from j.organization_id
        or c.client_id is distinct from j.client_id
        or c.sync_job_id is distinct from j.id
        or c.source is distinct from 'sync'
        or (c.resource_id is not null
            and not exists (select 1 from private.staged_resources(j.id, j.claim_generation) r where r.id = c.resource_id)
            and not exists (
              select 1 from public.resources x
               where x.id = c.resource_id and x.connection_id = j.connection_id))
  ) then
    raise exception 'A staged change is outside the job''s scope' using errcode = '42501';
  end if;

  insert into public.resources (
    id, organization_id, client_id, connection_id, subscription_id, provider, external_id,
    name, provider_type, category, region, resource_group, sku, kind, status, health_state,
    health_checked_at, tags, properties, config_hash, project_id, project_source,
    environment_id, environment_source, first_seen_at, last_seen_at, last_synced_at,
    deleted_at, missing_since)
  select
    r.id, r.organization_id, r.client_id, r.connection_id, r.subscription_id, r.provider,
    r.external_id, r.name, r.provider_type, r.category, r.region, r.resource_group, r.sku,
    r.kind, r.status, coalesce(r.health_state, 'unknown'), r.health_checked_at,
    coalesce(r.tags, '{}'::jsonb), coalesce(r.properties, '{}'::jsonb), r.config_hash,
    r.project_id, coalesce(r.project_source, 'none'), r.environment_id,
    coalesce(r.environment_source, 'none'), coalesce(r.first_seen_at, p_now),
    coalesce(r.last_seen_at, p_now), coalesce(r.last_synced_at, p_now), null, null
    from private.staged_resources(j.id, j.claim_generation) r
  on conflict (id) do update set
    subscription_id = excluded.subscription_id,
    provider = excluded.provider,
    external_id = excluded.external_id,
    name = excluded.name,
    provider_type = excluded.provider_type,
    category = excluded.category,
    region = excluded.region,
    resource_group = excluded.resource_group,
    sku = excluded.sku,
    kind = excluded.kind,
    status = excluded.status,
    health_state = excluded.health_state,
    health_checked_at = excluded.health_checked_at,
    tags = excluded.tags,
    properties = excluded.properties,
    config_hash = excluded.config_hash,
    project_id = excluded.project_id,
    project_source = excluded.project_source,
    environment_id = excluded.environment_id,
    environment_source = excluded.environment_source,
    first_seen_at = excluded.first_seen_at,
    last_seen_at = excluded.last_seen_at,
    last_synced_at = excluded.last_synced_at,
    deleted_at = null,
    missing_since = null;
  get diagnostics n_resources = row_count;

  update public.resources x
     set deleted_at = p_now, missing_since = null
   where x.id = any (coalesce(p_deleted, '{}'))
     and x.organization_id = j.organization_id
     and x.connection_id = j.connection_id
     and x.deleted_at is null;
  get diagnostics n_deleted = row_count;

  update public.resources x
     set missing_since = p_now
   where x.id = any (coalesce(p_missing, '{}'))
     and x.organization_id = j.organization_id
     and x.connection_id = j.connection_id
     and x.deleted_at is null
     and x.missing_since is null;
  get diagnostics n_missing = row_count;

  insert into public.resource_changes (
    organization_id, client_id, resource_id, resource_name, resource_type, change_type,
    summary, diff, detected_at, source, sync_job_id)
  select c.organization_id, c.client_id, c.resource_id, c.resource_name, c.resource_type,
         c.change_type, c.summary, coalesce(c.diff, '[]'::jsonb), coalesce(c.detected_at, p_now),
         c.source, c.sync_job_id
    from private.staged_changes(j.id, j.claim_generation) c;
  get diagnostics n_changes = row_count;

  delete from private.sync_snapshot_rows s where s.job_id = j.id;

  return query select n_resources, n_changes, n_deleted, n_missing;
end;
$$;

revoke all on function public.sync_stage_reset(uuid) from public, anon, authenticated;
revoke all on function public.sync_stage_rows(uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.sync_commit_inventory(uuid, timestamptz, uuid[], uuid[])
  from public, anon, authenticated;
grant execute on function public.sync_stage_reset(uuid) to service_role;
grant execute on function public.sync_stage_rows(uuid, text, jsonb) to service_role;
grant execute on function public.sync_commit_inventory(uuid, timestamptz, uuid[], uuid[])
  to service_role;

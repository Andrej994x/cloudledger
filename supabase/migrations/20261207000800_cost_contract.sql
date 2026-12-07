-- =============================================================================
-- Cost ingestion contract (remediation B2-W3: F-01, F-02, F-03, F-156, F-503, F-504)
--
-- - `cost_records.charge_type` gains `mixed`: Azure reported several services and several
--   charge types for one resource and day, and the two documented two-dimension queries
--   cannot separate them (F-01). The amounts stay exact per service; the charge-type split is
--   shown as not available instead of being guessed.
-- - `cloud_subscriptions.cost_history_from` / `cost_complete_at`: per-subscription coverage
--   of complete cost reads. A subscription whose history does not reach the initial window
--   (first sync, or a failed or partial earlier read) is backfilled, and later windows start
--   no later than the last complete read, so a failure never leaves a permanent gap (F-504).
-- - Costs of one subscription and window are replaced atomically from the job's staged rows
--   by `sync_commit_costs`, together with the coverage update (F-02): a failure keeps the
--   previous rows and coverage.
-- =============================================================================

alter table public.cost_records drop constraint cost_records_charge_type_check;
alter table public.cost_records add constraint cost_records_charge_type_check
  check (charge_type in ('usage', 'purchase', 'refund', 'credit', 'tax', 'other', 'mixed'));

comment on column public.cost_records.charge_type is
  'Azure charge type; mixed = several services and charge types on one resource and day that the documented queries cannot separate (F-01).';

alter table public.cloud_subscriptions
  add column cost_history_from date,
  add column cost_complete_at timestamptz;

comment on column public.cloud_subscriptions.cost_history_from is
  'First day of the contiguous cost history read completely up to cost_complete_at (F-504).';
comment on column public.cloud_subscriptions.cost_complete_at is
  'When the last complete cost read of this subscription was committed (F-504).';

alter table private.sync_snapshot_rows drop constraint sync_snapshot_rows_kind_check;
alter table private.sync_snapshot_rows add constraint sync_snapshot_rows_kind_check
  check (kind in ('resource', 'change', 'cost'));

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
  if p_kind not in ('resource', 'change', 'cost') then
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

create or replace function private.staged_costs(p_job_id uuid, p_generation bigint)
returns table (
  organization_id uuid, client_id uuid, subscription_id uuid, resource_id uuid,
  resource_external_id text, usage_date date, service_name text, meter_category text,
  resource_group text, region text, charge_type text, cost numeric, currency text,
  dedupe_key text, source text)
language sql
stable
set search_path = ''
as $$
  select r.*
    from private.sync_snapshot_rows s
   cross join lateral jsonb_to_record(s.payload) as r (
     organization_id uuid, client_id uuid, subscription_id uuid, resource_id uuid,
     resource_external_id text, usage_date date, service_name text, meter_category text,
     resource_group text, region text, charge_type text, cost numeric, currency text,
     dedupe_key text, source text)
   where s.job_id = p_job_id and s.generation = p_generation and s.kind = 'cost';
$$;

revoke all on function private.staged_costs(uuid, bigint) from public, anon, authenticated;

-- Replaces the cost rows of one subscription and window with the staged rows, and records
-- the new coverage, in one transaction.
create or replace function public.sync_commit_costs(
  p_job_id uuid,
  p_subscription_id uuid,
  p_from date,
  p_to date,
  p_history_from date,
  p_now timestamptz
)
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
  if p_from is null or p_to is null or p_from > p_to or p_history_from is null
     or p_history_from > p_from then
    raise exception 'Invalid cost window' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.cloud_subscriptions cs
     where cs.id = p_subscription_id and cs.connection_id = j.connection_id
       and cs.organization_id = j.organization_id and cs.client_id = j.client_id
  ) then
    raise exception 'The subscription is outside the job''s scope' using errcode = '42501';
  end if;
  if exists (
    select 1 from private.staged_costs(j.id, j.claim_generation) c
     where c.subscription_id = p_subscription_id
       and (c.organization_id is distinct from j.organization_id
            or c.client_id is distinct from j.client_id
            or c.usage_date not between p_from and p_to
            or c.source is distinct from 'provider'
            or (c.resource_id is not null and not exists (
                  select 1 from public.resources x
                   where x.id = c.resource_id and x.connection_id = j.connection_id)))
  ) then
    raise exception 'A staged cost row is outside the job''s scope' using errcode = '42501';
  end if;

  delete from public.cost_records c
   where c.organization_id = j.organization_id
     and c.subscription_id = p_subscription_id
     and c.usage_date between p_from and p_to;

  insert into public.cost_records (
    organization_id, client_id, subscription_id, resource_id, resource_external_id,
    usage_date, service_name, meter_category, resource_group, region, charge_type, cost,
    currency, dedupe_key, source, ingested_at)
  select c.organization_id, c.client_id, c.subscription_id, c.resource_id,
         c.resource_external_id, c.usage_date, c.service_name, c.meter_category,
         c.resource_group, c.region, c.charge_type, c.cost, c.currency, c.dedupe_key,
         c.source, p_now
    from private.staged_costs(j.id, j.claim_generation) c
   where c.subscription_id = p_subscription_id;
  get diagnostics n = row_count;

  update public.cloud_subscriptions cs
     set cost_history_from = p_history_from, cost_complete_at = p_now
   where cs.id = p_subscription_id;

  delete from private.sync_snapshot_rows s
   where s.job_id = j.id and s.kind = 'cost'
     and s.payload ->> 'subscription_id' = p_subscription_id::text;
  return n;
end;
$$;

revoke all on function public.sync_commit_costs(uuid, uuid, date, date, date, timestamptz)
  from public, anon, authenticated;
grant execute on function public.sync_commit_costs(uuid, uuid, date, date, date, timestamptz)
  to service_role;

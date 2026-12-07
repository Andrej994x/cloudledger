-- =============================================================================
-- Complete reads (remediation B3-W1: F-502, F-531, F-402)
--
-- The Data API returns at most `max_rows` (1,000) rows per request and silently drops the
-- rest. Application reads now page over a total order (`src/lib/data/read-all.ts`); this
-- migration gives the set-returning functions a total order and moves two aggregations into
-- the database, so their results are small and exact:
--
-- - `cost_summary` is ordered by (key, currency) — previously only by key, which is not
--   unique when a group has several currencies, so pages could overlap or skip a row.
-- - `resource_daily_costs` sums one resource's cost records per day and currency (exact
--   numeric). The browser used to fetch the raw records, and lost all beyond 1,000.
-- - `latest_metric_times` returns each resource's latest daily metric bucket; the browser
--   used to scan raw metric records, and lost all beyond 1,000.
--
-- All are SECURITY INVOKER: row level security of the caller applies unchanged.
-- =============================================================================

create or replace function public.cost_summary(
  p_org uuid,
  p_from date,
  p_to date,
  p_group text,
  p_client uuid default null,
  p_subscription uuid default null,
  p_project uuid default null,
  p_environment uuid default null,
  p_provider text default null)
returns table (key text, label text, currency text, amount numeric, resource_count bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    case p_group
      when 'day' then c.usage_date::text
      when 'month' then to_char(c.usage_date, 'YYYY-MM')
      when 'client' then c.client_id::text
      when 'subscription' then c.subscription_id::text
      when 'resource_group' then coalesce(lower(c.resource_group), '(none)')
      when 'resource' then coalesce(c.resource_id::text, '(unattributed)')
      when 'service' then c.service_name
      when 'region' then coalesce(c.region, '(none)')
      when 'project' then coalesce(r.project_id::text, '(unassigned)')
      when 'environment' then coalesce(r.environment_id::text, '(unassigned)')
      when 'category' then coalesce(r.category, '(unattributed)')
      when 'charge_type' then c.charge_type
      else 'total'
    end as key,
    max(case p_group
      when 'client' then cl.name
      when 'subscription' then s.display_name
      when 'resource' then r.name
      when 'project' then p.name
      when 'environment' then e.name
      when 'resource_group' then c.resource_group
      else null
    end) as label,
    c.currency,
    sum(c.cost) as amount,
    count(distinct c.resource_id) as resource_count
  from public.cost_records c
  join public.clients cl on cl.id = c.client_id
  join public.cloud_subscriptions s on s.id = c.subscription_id
  left join public.resources r on r.id = c.resource_id
  left join public.projects p on p.id = r.project_id
  left join public.environments e on e.id = r.environment_id
  where c.organization_id = p_org
    and c.usage_date between p_from and p_to
    and (p_client is null or c.client_id = p_client)
    and (p_subscription is null or c.subscription_id = p_subscription)
    and (p_project is null or r.project_id = p_project)
    and (p_environment is null or r.environment_id = p_environment)
    and (p_provider is null or s.provider = p_provider)
    and p_group in ('day', 'month', 'client', 'subscription', 'resource_group', 'resource', 'service', 'region', 'project', 'environment', 'category', 'charge_type', 'total')
  group by 1, c.currency
  order by 1, c.currency;
$$;

create or replace function public.resource_daily_costs(p_resource uuid, p_from date, p_to date)
returns table (usage_date date, currency text, amount numeric)
language sql
stable
security invoker
set search_path = ''
as $$
  select c.usage_date, c.currency, sum(c.cost)
    from public.cost_records c
   where c.resource_id = p_resource
     and c.usage_date between p_from and p_to
   group by c.usage_date, c.currency
   order by c.usage_date, c.currency;
$$;

create or replace function public.latest_metric_times(
  p_org uuid,
  p_since timestamptz,
  p_client uuid default null)
returns table (resource_id uuid, bucket_start timestamptz)
language sql
stable
security invoker
set search_path = ''
as $$
  select m.resource_id, max(m.bucket_start)
    from public.metric_records m
   where m.organization_id = p_org
     and m.granularity = 'P1D'
     and m.bucket_start >= p_since
     and (p_client is null or m.client_id = p_client)
   group by m.resource_id
   order by m.resource_id;
$$;

revoke all on function public.resource_daily_costs(uuid, date, date) from public, anon, authenticated;
revoke all on function public.latest_metric_times(uuid, timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.resource_daily_costs(uuid, date, date) to authenticated, service_role;
grant execute on function public.latest_metric_times(uuid, timestamptz, uuid) to authenticated, service_role;

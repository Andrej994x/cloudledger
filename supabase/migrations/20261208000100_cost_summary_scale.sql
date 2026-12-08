-- F-530: cost summaries timed out (57014) on a year of 166,667 cost rows.
--
-- Root cause: cost_summary joined public.clients row by row to read the client name and to
-- apply the clients visibility rule. The function's generic plan probed clients once per cost
-- row, and the clients policy calls private.can_view_client() for every probe, so a year of
-- costs made 166,667 permission checks (each through role_permissions()) and exceeded the
-- 8-second statement timeout. Subscription, project and environment labels were joined the
-- same way.
--
-- Fix: aggregate the visible cost rows first, then look up labels for the aggregated keys
-- only. Visibility is unchanged and still enforced by Row Level Security in the caller's
-- context (security invoker):
--   * cost_records: its own policy (costs.view);
--   * clients: a semi-join on public.clients, so the clients policy is evaluated once per
--     client of the organization instead of once per cost row;
--   * subscriptions: a semi-join on public.cloud_subscriptions, which also carries the
--     provider filter;
--   * resources, projects and environments: the same left join and label lookups as before,
--     through their own policies.
-- Results (keys, labels, currencies, amounts, resource counts, order) are identical; see
-- supabase/tests/database/016_cost_summary_scale.test.sql.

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
  with agg as (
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
        when 'resource' then r.name
        when 'resource_group' then c.resource_group
        else null
      end) as row_label,
      c.currency,
      sum(c.cost) as amount,
      count(distinct c.resource_id) as resource_count
    from public.cost_records c
    left join public.resources r on r.id = c.resource_id
    where c.organization_id = p_org
      and c.usage_date between p_from and p_to
      and c.client_id in (select cl.id from public.clients cl where cl.organization_id = p_org)
      and c.subscription_id in (
        select s.id from public.cloud_subscriptions s
         where s.organization_id = p_org
           and (p_provider is null or s.provider = p_provider))
      and (p_client is null or c.client_id = p_client)
      and (p_subscription is null or c.subscription_id = p_subscription)
      and (p_project is null or r.project_id = p_project)
      and (p_environment is null or r.environment_id = p_environment)
      and p_group in ('day', 'month', 'client', 'subscription', 'resource_group', 'resource', 'service', 'region', 'project', 'environment', 'category', 'charge_type', 'total')
    group by 1, c.currency
  )
  select
    a.key,
    case p_group
      when 'client' then
        (select cl.name from public.clients cl where cl.id = a.key::uuid)
      when 'subscription' then
        (select s.display_name from public.cloud_subscriptions s where s.id = a.key::uuid)
      when 'project' then
        case when a.key <> '(unassigned)' then
          (select p.name from public.projects p where p.id = a.key::uuid) end
      when 'environment' then
        case when a.key <> '(unassigned)' then
          (select e.name from public.environments e where e.id = a.key::uuid) end
      else a.row_label
    end as label,
    a.currency,
    a.amount,
    a.resource_count
  from agg a
  order by 1, a.currency;
$$;

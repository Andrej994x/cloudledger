-- =============================================================================
-- Resource cost breakdown (remediation B3-W2: F-06, F-506)
--
-- Recommendations needed each resource's trailing cost per currency (F-506: a map keyed by
-- resource alone kept one currency and dropped the other) and per Azure service (F-06: the
-- stopped-VM estimate is the VM's own "Virtual Machines" charges instead of a fixed share of
-- its total). `resource_cost_breakdown` returns one row per resource, service and currency,
-- ordered by all three (a total order, so it can be paged). SECURITY INVOKER: row level
-- security of the caller applies.
-- =============================================================================

create or replace function public.resource_cost_breakdown(
  p_org uuid,
  p_client uuid,
  p_from date,
  p_to date)
returns table (resource_id uuid, service_name text, currency text, amount numeric)
language sql
stable
security invoker
set search_path = ''
as $$
  select c.resource_id, c.service_name, c.currency, sum(c.cost)
    from public.cost_records c
   where c.organization_id = p_org
     and c.client_id = p_client
     and c.resource_id is not null
     and c.usage_date between p_from and p_to
   group by c.resource_id, c.service_name, c.currency
   order by c.resource_id, c.service_name, c.currency;
$$;

revoke all on function public.resource_cost_breakdown(uuid, uuid, date, date)
  from public, anon, authenticated;
grant execute on function public.resource_cost_breakdown(uuid, uuid, date, date)
  to authenticated, service_role;

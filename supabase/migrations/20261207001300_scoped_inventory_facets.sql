-- G-01 (R8.4): inventory facet counts follow the subscription / project / environment scope
-- selected in the top bar, not only the client. The function is replaced by one with optional
-- refinements (one signature, so PostgREST never has to choose between overloads).
-- Security invoker: RLS applies.

drop function public.inventory_facets(uuid, uuid);

create function public.inventory_facets(
  p_org uuid,
  p_client uuid default null,
  p_subscription uuid default null,
  p_project uuid default null,
  p_environment uuid default null
)
returns table (facet text, value text, count bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  with r as (
    select * from public.resources
    where organization_id = p_org
      and deleted_at is null
      and (p_client is null or client_id = p_client)
      and (p_subscription is null or subscription_id = p_subscription)
      and (p_project is null or project_id = p_project)
      and (p_environment is null or environment_id = p_environment)
  )
  select 'category', category, count(*) from r group by category
  union all select 'region', coalesce(region, '(none)'), count(*) from r group by region
  union all select 'provider_type', provider_type, count(*) from r group by provider_type
  union all select 'health_state', health_state, count(*) from r group by health_state
  union all select 'resource_group', coalesce(lower(resource_group), '(none)'), count(*) from r group by lower(resource_group);
$$;

revoke all on function public.inventory_facets(uuid, uuid, uuid, uuid, uuid) from public, anon;
grant execute on function public.inventory_facets(uuid, uuid, uuid, uuid, uuid)
  to authenticated, service_role;

-- Fix: creating a client through the API failed with "violates row-level security".
--
-- PostgREST inserts with `RETURNING`, which also applies the SELECT policy to the new row.
-- `clients_select` looked the row up through private.accessible_client_ids(), a query on
-- public.clients that cannot see the row being inserted, so every insert was rejected.
-- The policy now decides from the row's own columns plus the caller's membership.

create or replace function private.can_view_client(p_org uuid, p_client uuid, p_permission text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.organization_members m
     where m.organization_id = p_org
       and m.user_id = (select auth.uid())
       and p_permission = any (private.role_permissions(m.role))
       and (
         m.client_access = 'all'
         or exists (
           select 1 from public.client_members cm
            where cm.client_id = p_client and cm.user_id = m.user_id)));
$$;

revoke all on function private.can_view_client(uuid, uuid, text) from public;
grant execute on function private.can_view_client(uuid, uuid, text) to authenticated;

drop policy clients_select on public.clients;
create policy clients_select on public.clients for select to authenticated
  using (private.can_view_client(organization_id, id, 'clients.view'));

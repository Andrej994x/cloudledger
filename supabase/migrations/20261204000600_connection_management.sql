-- Connection management helpers used by the connection wizard.

-- Whether the caller may manage (replace/revoke credentials of) a real connection.
-- Server code calls this with the USER's session before using the privileged credential
-- vault, so the authorization decision stays in the database.
create or replace function public.can_manage_connection(p_connection_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.cloud_connections c
      join public.organizations o on o.id = c.organization_id
     where c.id = p_connection_id
       and not c.is_synthetic
       and not o.is_demo
       and private.can_access_client(c.client_id, 'connections.manage'));
$$;

revoke all on function public.can_manage_connection(uuid) from public, anon;
grant execute on function public.can_manage_connection(uuid) to authenticated;

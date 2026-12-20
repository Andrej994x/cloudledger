-- C1 scoped worker, independent verification finding CX-C1-SW-01.
--
-- A scoped job runs the normal synchronization engine, and the engine also writes records that
-- belong to the connection's client or organization rather than to the connection alone (for
-- example it retires client-wide recommendations and raises organization-wide budget alerts).
-- With another connection in the same client or organization, a run "for one connection"
-- would change evidence that also belongs to that other connection.
--
-- The scope check every scoped function calls now also refuses a connection that shares its
-- client or its organization with any other connection. The scope is then the whole
-- organization, which holds nothing but this connection's data. Nothing else changes; the
-- normal worker functions are untouched.

create or replace function private.scoped_worker_connection(p_connection_id uuid)
returns public.cloud_connections
language plpgsql
stable
set search_path = ''
as $$
declare
  c public.cloud_connections;
begin
  if p_connection_id is null then
    raise exception 'scoped worker: a connection scope is required' using errcode = '22004';
  end if;
  select * into c from public.cloud_connections where id = p_connection_id;
  if not found then
    raise exception 'scoped worker: the scoped connection does not exist' using errcode = 'P0002';
  end if;
  if c.is_synthetic or c.auth_method = 'synthetic' then
    raise exception 'scoped worker: synthetic connections are never synchronized'
      using errcode = '22023';
  end if;
  if exists (select 1 from public.cloud_connections o
              where o.id <> c.id
                and (o.client_id = c.client_id or o.organization_id = c.organization_id)) then
    raise exception 'scoped worker: the scoped connection must be the only connection in its client and organization'
      using errcode = '55000';
  end if;
  return c;
end;
$$;

revoke all on function private.scoped_worker_connection(uuid) from public, anon, authenticated;

-- V-DB-2 / F-242: check-to-use window. Disposable stack only; everything is rolled back.
-- Recreates the PRE-FIX service-role writer (body of public.store_connection_credential from
-- migration 20261204000200, verbatim) under a temporary name and replays the interleaving:
-- the manager passes the permission check, is removed, and the use-time write still runs.
-- Only adaptation: the dropped column revoked_at is no longer assigned.
-- Then the same interleaving against the FIXED function (replace_connection_credential).
\set ON_ERROR_STOP 1
begin;
create or replace function pg_temp.prefix_store_connection_credential(
  p_connection_id uuid, p_key_version integer, p_iv text, p_auth_tag text, p_ciphertext text,
  p_expires_at timestamptz default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  org uuid;
begin
  select organization_id into org from public.cloud_connections where id = p_connection_id;
  if org is null then
    raise exception 'Connection not found' using errcode = '22023';
  end if;
  insert into private.cloud_credentials (connection_id, organization_id, key_version, iv, auth_tag, ciphertext)
  values (p_connection_id, org, p_key_version, p_iv, p_auth_tag, p_ciphertext)
  on conflict (connection_id) do update
    set key_version = excluded.key_version, iv = excluded.iv, auth_tag = excluded.auth_tag,
        ciphertext = excluded.ciphertext, rotated_at = now();  -- ", revoked_at = null" removed: column dropped by the fix migration
  update public.cloud_connections
     set credential_updated_at = now(), credential_expires_at = p_expires_at
   where id = p_connection_id;
end;
$$;

insert into public.organizations (id, name) values ('00000000-0000-4000-8000-0000000d2001', 'VDB2 Org');
insert into auth.users (id, email, aud, role) values ('00000000-0000-4000-8000-0000000d2002', 'vdb2-manager@cloudledger.test', 'authenticated', 'authenticated');
insert into public.organization_members (organization_id, user_id, role) values ('00000000-0000-4000-8000-0000000d2001', '00000000-0000-4000-8000-0000000d2002', 'admin');
insert into public.clients (id, organization_id, name) values ('00000000-0000-4000-8000-0000000d2003', '00000000-0000-4000-8000-0000000d2001', 'VDB2 client');
insert into public.cloud_connections (id, organization_id, client_id, provider, display_name, auth_method, status)
values ('00000000-0000-4000-8000-0000000d2004', '00000000-0000-4000-8000-0000000d2001', '00000000-0000-4000-8000-0000000d2003', 'azure', 'VDB2', 'service_principal', 'active');
insert into private.cloud_credentials (connection_id, organization_id, key_version, iv, auth_tag, ciphertext)
values ('00000000-0000-4000-8000-0000000d2004', '00000000-0000-4000-8000-0000000d2001', 1, 'iv0', 'tag0', 'ORIGINAL');

-- Step 1: the manager's check (as in manageable()) succeeds.
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000d2002","role":"authenticated"}', true);
select 'check before removal' as step, public.can_manage_connection('00000000-0000-4000-8000-0000000d2004') as allowed;
-- Step 2: an owner removes the manager (commits while Azure validation is running).
delete from public.organization_members where user_id = '00000000-0000-4000-8000-0000000d2002';
select 'check after removal' as step, public.can_manage_connection('00000000-0000-4000-8000-0000000d2004') as allowed;
-- Step 3a: PRE-FIX use-time write (service role, no actor) still succeeds.
select pg_temp.prefix_store_connection_credential('00000000-0000-4000-8000-0000000d2004', 1, 'iv1', 'tag1', 'STALE-PREFIX', null);
select 'pre-fix result' as step, ciphertext from private.cloud_credentials where connection_id = '00000000-0000-4000-8000-0000000d2004';
-- Step 3b: FIXED write with the removed manager's session is refused.
update private.cloud_credentials set ciphertext = 'ORIGINAL' where connection_id = '00000000-0000-4000-8000-0000000d2004';
do $$
begin
  perform public.replace_connection_credential('00000000-0000-4000-8000-0000000d2004', 1, 'iv2', 'tag2', 'STALE-FIXED');
  raise notice 'fixed: write ACCEPTED';
exception when insufficient_privilege then
  raise notice 'fixed: write REJECTED (42501)';
end $$;
select 'fixed result' as step, ciphertext from private.cloud_credentials where connection_id = '00000000-0000-4000-8000-0000000d2004';
rollback;

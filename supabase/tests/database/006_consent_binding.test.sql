-- pgTAP: verified, one-time multi-tenant consent binding (F-155). The protocol itself
-- (replay, concurrency, actor binding, scope) is covered by
-- tests/integration/consent-binding.test.ts.
begin;
create extension if not exists pgtap with schema extensions;
select plan(9);

select ok(
  (select relrowsecurity from pg_class where oid = 'private.azure_consent_transactions'::regclass),
  'F-155: the consent transaction table has RLS enabled');

select is(
  (select count(*)::int from information_schema.role_table_grants
    where table_schema = 'private' and table_name = 'azure_consent_transactions'
      and grantee in ('anon', 'authenticated', 'service_role')),
  0, 'F-155: no API role has table privileges on consent transactions');

select ok(
  not has_function_privilege('authenticated', 'public.azure_consent_begin(uuid, uuid, text, text, uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.azure_consent_lookup(text, uuid, uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.azure_consent_verified(text, uuid, text, text, text[], text, uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.complete_consent_connection(text, uuid, text[], text, uuid)', 'execute')
  and not has_function_privilege('anon', 'public.complete_consent_connection(text, uuid, text[], text, uuid)', 'execute'),
  'F-155: consent protocol functions are not callable by users');

select ok(
  has_function_privilege('service_role', 'public.complete_consent_connection(text, uuid, text[], text, uuid)', 'execute'),
  'F-155: the server completes consent through the service role');

select hasnt_function('public', 'complete_consent_connection',
  array['uuid', 'uuid', 'text', 'text', 'integer'],
  'F-155: the old completion that accepted a caller-supplied tenant is gone');

select ok(
  pg_get_functiondef('public.complete_consent_connection(text, uuid, text[], text, uuid)'::regprocedure)
    like '%external_tenant_id = tx.tenant_id%',
  'F-155: the bound tenant comes from the verified transaction');

select ok(
  pg_get_functiondef('public.complete_consent_connection(text, uuid, text[], text, uuid)'::regprocedure)
    like '%lock_manageable_connection_for%',
  'F-155: completion re-checks connections.manage');

select has_column('public', 'cloud_connections', 'consent_verified_at',
  'F-155: connections record when their tenant was verified');

select is(
  (select count(*)::int from public.cloud_connections
    where auth_method = 'multi_tenant_consent' and external_tenant_id is not null
      and consent_verified_at is null and status <> 'error'),
  0, 'F-155: no unverified bound consent connection is left active');

select * from finish();
rollback;

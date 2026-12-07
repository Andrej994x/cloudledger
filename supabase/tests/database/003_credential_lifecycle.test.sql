-- pgTAP: credential lifecycle (F-201, F-242). Structural guarantees; behaviour is covered by
-- tests/integration/credential-lifecycle.test.ts.
begin;
create extension if not exists pgtap with schema extensions;
select plan(6);

-- 1. The service-role writers that trusted their caller are gone.
select is(
  (select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('store_connection_credential', 'revoke_connection_credential')),
  0,
  'no credential writer trusts a service caller');

-- 2. Credential mutations are callable only with a user session (they check auth.uid()).
select is(
  (select count(*)::int from unnest(array[
      'public.create_service_principal_connection(uuid,uuid,text,text,text,integer,text,text,text,timestamptz,integer)',
      'public.replace_connection_credential(uuid,integer,text,text,text,timestamptz)',
      'public.revoke_connection_access(uuid)']) f
    where has_function_privilege('authenticated', f, 'execute')
      and not has_function_privilege('anon', f, 'execute')),
  3,
  'credential mutations are executable by authenticated only');

-- 3. Without a user identity every mutation is refused.
select throws_ok(
  $$select public.revoke_connection_access(gen_random_uuid())$$,
  '42501', null, 'revocation without a user identity is refused');
select throws_ok(
  $$select public.replace_connection_credential(gen_random_uuid(), 1, 'a', 'b', 'c')$$,
  '42501', null, 'replacement without a user identity is refused');

-- 4. Rotation is a compare-and-swap on a revision that is never reused.
select col_not_null('private', 'cloud_credentials', 'revision', 'credentials carry a revision');
select is(
  public.rotate_connection_credential(gen_random_uuid(), 1, 2, 'a', 'b', 'c'),
  false,
  'rotation never creates a credential');

rollback;

-- pgTAP: structural security invariants that must hold for every table and function.
begin;
create extension if not exists pgtap with schema extensions;
select plan(8);

-- 1. Every table in public has RLS enabled.
select is(
  (select count(*)::int from pg_tables where schemaname = 'public' and not rowsecurity),
  0,
  'every public table has row level security enabled'
);

-- 2. anon has no table privileges at all in public.
select is(
  (select count(*)::int from information_schema.role_table_grants
    where grantee = 'anon' and table_schema = 'public'),
  0,
  'anon has no privileges on public tables'
);

-- 3. authenticated never has TRUNCATE, REFERENCES or TRIGGER privileges.
select is(
  (select count(*)::int from information_schema.role_table_grants
    where grantee = 'authenticated' and table_schema = 'public'
      and privilege_type in ('TRUNCATE', 'REFERENCES', 'TRIGGER')),
  0,
  'authenticated has no TRUNCATE/REFERENCES/TRIGGER privileges'
);

-- 4. authenticated cannot write to the audit log.
select is(
  (select count(*)::int from information_schema.role_table_grants
    where grantee = 'authenticated' and table_schema = 'public' and table_name = 'audit_logs'
      and privilege_type in ('INSERT', 'UPDATE', 'DELETE')),
  0,
  'audit_logs is read-only for authenticated'
);

-- 5. Nothing in the private schema is granted to anon or authenticated (tables).
select is(
  (select count(*)::int from information_schema.role_table_grants
    where grantee in ('anon', 'authenticated') and table_schema = 'private'),
  0,
  'private tables are not granted to client roles'
);

-- 6. Every SECURITY DEFINER function pins its search_path.
select is(
  (select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private') and p.prosecdef
      and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')),
  0,
  'every SECURITY DEFINER function sets search_path'
);

-- 7. Worker and credential functions are not executable by client roles.
select is(
  (select count(*)::int from unnest(array[
      'public.claim_sync_job(text,integer)', 'public.recover_stale_sync_jobs(integer)',
      'public.enqueue_scheduled_syncs()', 'public.apply_retention()',
      'public.get_connection_credential(uuid)', 'public.list_credentials_for_rotation(integer)',
      'public.rotate_connection_credential(uuid,bigint,integer,text,text,text)',
      'public.seed_demo_workspace(uuid,uuid,jsonb)',
      'public.create_notification(uuid,uuid,text,text,text,text,text,text,text)']) f
    where has_function_privilege('authenticated', f, 'execute') or has_function_privilege('anon', f, 'execute')),
  0,
  'privileged functions are restricted to service_role'
);

-- 8. anon cannot execute any function in public.
select is(
  (select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and has_function_privilege('anon', p.oid, 'execute')),
  0,
  'anon cannot execute public functions'
);

select * from finish();
rollback;

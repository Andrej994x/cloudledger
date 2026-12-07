-- pgTAP: staged, atomic inventory snapshots (F-505). Atomicity, retry, fencing and scope are
-- covered end to end by tests/integration/transactional-snapshots.test.ts.
begin;
create extension if not exists pgtap with schema extensions;
select plan(7);

select ok(
  (select relrowsecurity from pg_class where oid = 'private.sync_snapshot_rows'::regclass),
  'F-505: the snapshot staging table has RLS enabled');

select is(
  (select count(*)::int from information_schema.role_table_grants
    where table_schema = 'private' and table_name = 'sync_snapshot_rows'
      and grantee in ('anon', 'authenticated', 'service_role')),
  0, 'F-505: no API role has table privileges on staged snapshots');

select ok(
  not has_function_privilege('anon', 'public.sync_stage_rows(uuid, text, jsonb)', 'execute')
  and not has_function_privilege('authenticated', 'public.sync_stage_rows(uuid, text, jsonb)', 'execute')
  and not has_function_privilege('authenticated', 'public.sync_stage_reset(uuid)', 'execute')
  and not has_function_privilege('anon', 'public.sync_commit_inventory(uuid, timestamptz, uuid[], uuid[])', 'execute')
  and not has_function_privilege('authenticated', 'public.sync_commit_inventory(uuid, timestamptz, uuid[], uuid[])', 'execute'),
  'F-505: snapshot functions are not callable by users');

select ok(
  has_function_privilege('service_role', 'public.sync_commit_inventory(uuid, timestamptz, uuid[], uuid[])', 'execute'),
  'F-505: the worker commits through the service role');

select is(
  (select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private')
      and p.proname in ('sync_stage_reset', 'sync_stage_rows', 'sync_commit_inventory',
                        'sync_job_for_write', 'staged_resources', 'staged_changes')
      and coalesce(array_to_string(p.proconfig, ','), '') not like '%search_path=""%'),
  0, 'F-505: every snapshot function pins an empty search_path');

-- A job that is not running can neither stage nor commit (no lease header in this session).
insert into public.organizations (id, name)
values ('00000000-0000-4000-8000-00000000f505', 'F-505 org');
insert into public.clients (id, organization_id, name)
values ('00000000-0000-4000-8000-00000000c505', '00000000-0000-4000-8000-00000000f505', 'F-505 client');
insert into public.cloud_connections (id, organization_id, client_id, provider, display_name,
  auth_method, external_tenant_id, application_id, status)
values ('00000000-0000-4000-8000-00000000a505', '00000000-0000-4000-8000-00000000f505',
  '00000000-0000-4000-8000-00000000c505', 'azure', 'F-505', 'service_principal',
  '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', 'pending');
insert into public.sync_jobs (id, organization_id, client_id, connection_id, kind, trigger, status)
values ('00000000-0000-4000-8000-00000000b505', '00000000-0000-4000-8000-00000000f505',
  '00000000-0000-4000-8000-00000000c505', '00000000-0000-4000-8000-00000000a505',
  'inventory', 'manual', 'queued');

select throws_ok(
  $$select public.sync_stage_rows('00000000-0000-4000-8000-00000000b505', 'resource', '[]')$$,
  'PT409', null, 'F-505: a job that is not running cannot stage rows');

select throws_ok(
  $$select * from public.sync_commit_inventory('00000000-0000-4000-8000-00000000b505', now(), '{}', '{}')$$,
  'PT409', null, 'F-505: a job that is not running cannot commit');

select * from finish();
rollback;

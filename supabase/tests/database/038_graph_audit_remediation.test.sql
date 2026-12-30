-- pgTAP: audit log access by client (C-03) and retention per organization (C-06).
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(25);

-- ------------------------------------------------------------------ who may call what
select ok(not has_function_privilege('anon', f, 'execute'), f || ': not for anonymous callers')
  from unnest(array['public.claim_retention_organization()',
                    'public.apply_organization_retention(uuid, text[], integer)',
                    'public.apply_account_retention(integer)',
                    'public.announce_expiring_credentials()',
                    'public.notify_expiring_credentials()']) f;
select ok(not has_function_privilege('authenticated', f, 'execute'), f || ': not for members')
  from unnest(array['public.claim_retention_organization()',
                    'public.apply_organization_retention(uuid, text[], integer)',
                    'public.apply_account_retention(integer)',
                    'public.announce_expiring_credentials()',
                    'public.notify_expiring_credentials()']) f;
select ok(has_function_privilege('service_role', f, 'execute'), f || ': the worker may')
  from unnest(array['public.claim_retention_organization()',
                    'public.apply_organization_retention(uuid, text[], integer)',
                    'public.apply_account_retention(integer)',
                    'public.announce_expiring_credentials()',
                    'public.notify_expiring_credentials()']) f;
select ok(not has_function_privilege('service_role', 'private.delete_expired(uuid, text, integer, integer)', 'execute'),
  'nobody deletes with a period of their own');
select ok(not has_table_privilege('service_role', 'private.retention_state', 'select, insert, update, delete'),
  'the queue is written by the functions only');

-- ------------------------------------------------------------------ the policy
select policies_are('public', 'audit_logs', array['audit_logs_select'], 'one policy, for reading');
select ok((select qual ~ 'orgs_with_permission_all_clients' and qual ~ 'accessible_client_ids'
             from pg_policies where tablename = 'audit_logs'), 'it looks at the client');

-- ------------------------------------------------------------------ periods
insert into auth.users (id, instance_id, aud, role, email)
values ('00000000-0000-4000-8000-0000000038a1', '00000000-0000-0000-0000-000000000000', 'authenticated',
        'authenticated', 'owner-038@cloudledger.test');
insert into public.organizations (id, name, type, created_by)
values ('00000000-0000-4000-8000-000000003801', 'Retention 038', 'msp',
        '00000000-0000-4000-8000-0000000038a1');
delete from private.security_events where occurred_at < now() - interval '80 days';
insert into private.security_events (kind, occurred_at)
select 'password_failed', now() - make_interval(days => d) from unnest(array[89, 91, 92]) d;
select is(public.apply_account_retention(1), '{"deleted": 1, "more": true}'::jsonb, 'account events go in portions');
select is(public.apply_account_retention(1), '{"deleted": 1, "more": true}'::jsonb, 'until none is due');
select is(public.apply_account_retention(1), '{"deleted": 0, "more": false}'::jsonb, 'and not before 90 days');

select throws_ok($$ select public.apply_organization_retention('00000000-0000-4000-8000-000000003801', array['clients']) $$,
  '22023', null, 'only data with a period can be named');
select is(public.apply_organization_retention('00000000-0000-4000-8000-000000003801') -> 'more', 'false'::jsonb,
  'nothing due is no work left');
select is(public.apply_organization_retention(gen_random_uuid()) -> 'deleted', '{}'::jsonb,
  'an organization that is gone is no error');

select * from finish();
rollback;

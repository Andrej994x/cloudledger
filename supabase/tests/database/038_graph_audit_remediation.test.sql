-- pgTAP: audit log access by client (C-03) and retention per organization (C-06).
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(25);

-- ------------------------------------------------------------------ who may call what
select ok(not has_function_privilege('anon', f, 'execute'), f || ': not for anonymous callers')
  from unnest(array['public.refresh_maintenance_turns()',
                    'public.claim_maintenance_turn()',
                    'public.run_maintenance_turn(text, uuid, integer)',
                    'public.apply_retention()',
                    'public.notify_expiring_credentials()']) f;
select ok(not has_function_privilege('authenticated', f, 'execute'), f || ': not for members')
  from unnest(array['public.refresh_maintenance_turns()',
                    'public.claim_maintenance_turn()',
                    'public.run_maintenance_turn(text, uuid, integer)',
                    'public.apply_retention()',
                    'public.notify_expiring_credentials()']) f;
select ok(has_function_privilege('service_role', f, 'execute'), f || ': the worker may')
  from unnest(array['public.refresh_maintenance_turns()',
                    'public.claim_maintenance_turn()',
                    'public.run_maintenance_turn(text, uuid, integer)',
                    'public.apply_retention()',
                    'public.notify_expiring_credentials()']) f;
select ok(not has_function_privilege('service_role', 'private.delete_expired(uuid, text, integer, integer)', 'execute'),
  'nobody deletes with a period of their own');
select ok(not has_table_privilege('service_role', 'private.maintenance_turns', 'select, insert, update, delete'),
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
select is(public.run_maintenance_turn('security_events', '00000000-0000-0000-0000-000000000000', 1), '{"deleted": 1, "more": true}'::jsonb, 'account events go in portions');
select is(public.run_maintenance_turn('security_events', '00000000-0000-0000-0000-000000000000', 1), '{"deleted": 1, "more": true}'::jsonb, 'until none is due');
select is(public.run_maintenance_turn('security_events', '00000000-0000-0000-0000-000000000000', 1), '{"deleted": 0, "more": false}'::jsonb, 'and not before 90 days');

select throws_ok($$ select public.run_maintenance_turn('clients', '00000000-0000-4000-8000-000000003801') $$,
  '22023', null, 'only data with a period can be named');
select is(public.run_maintenance_turn('metrics', '00000000-0000-4000-8000-000000003801'), '{"deleted": 0, "more": false}'::jsonb,
  'nothing due is no work left');
select is(public.run_maintenance_turn('metrics', gen_random_uuid()), '{"deleted": 0, "more": false}'::jsonb,
  'an organization that is gone is no error');

select * from finish();
rollback;

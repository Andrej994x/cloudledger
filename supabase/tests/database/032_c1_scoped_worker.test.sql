-- pgTAP: the development-only scoped worker (C1 manual acceptance). Its functions are for the
-- worker only, refuse a missing, unknown or synthetic scope, and never fall back to the global
-- queue: with the scoped connection idle, another connection's due job is left alone.
begin;
create extension if not exists pgtap with schema extensions;
select plan(17);

insert into public.organizations (id, name) values ('00000000-0000-4000-8000-00000000c501', 'Scoped Org');
insert into public.clients (id, organization_id, name)
values ('00000000-0000-4000-8000-00000000c502', '00000000-0000-4000-8000-00000000c501', 'Scoped Client');
insert into public.cloud_connections (id, organization_id, client_id, provider, display_name, auth_method, status)
values ('00000000-0000-4000-8000-00000000c503', '00000000-0000-4000-8000-00000000c501',
        '00000000-0000-4000-8000-00000000c502', 'azure', 'Scoped connection', 'service_principal', 'active'),
       ('00000000-0000-4000-8000-00000000c504', '00000000-0000-4000-8000-00000000c501',
        '00000000-0000-4000-8000-00000000c502', 'azure', 'Other connection', 'service_principal', 'active');
-- Another connection's job, due and first in the global queue.
insert into public.sync_jobs (id, organization_id, client_id, connection_id, kind, trigger, status,
                              priority, run_after)
values ('00000000-0000-4000-8000-00000000c511', '00000000-0000-4000-8000-00000000c501',
        '00000000-0000-4000-8000-00000000c502', '00000000-0000-4000-8000-00000000c504',
        'full', 'manual', 'queued', 0, '2000-01-01');

-- 1-8. Worker only.
select is(has_function_privilege(r, f, 'execute'), false, format('%s cannot execute %s', r, f))
  from unnest(array['anon', 'authenticated']) r,
       unnest(array['public.claim_sync_job_scoped(text,uuid)',
                    'public.recover_stale_sync_jobs_scoped(uuid,integer)',
                    'public.schedule_pending_sync_follow_ups_scoped(uuid,integer)',
                    'public.claim_notification_emails_scoped(uuid,integer)']) f;
-- 9.
select ok(has_function_privilege('service_role', 'public.claim_sync_job_scoped(text,uuid)', 'execute'),
          'the worker (service role) can claim scoped');
-- 10.
select is(has_function_privilege('authenticated', 'private.scoped_worker_connection(uuid)', 'execute'),
          false, 'the scope check is internal');

-- 11-13. Fail closed.
select throws_ok($$ select * from public.claim_sync_job_scoped('w', null) $$, '22004', null,
                 'a missing scope is refused');
select throws_ok($$ select * from public.claim_sync_job_scoped('w', '00000000-0000-4000-8000-00000000c5ff') $$,
                 'P0002', null, 'an unknown scope is refused');
select throws_ok($$ select public.recover_stale_sync_jobs_scoped(null) $$, '22004', null,
                 'recovery refuses a missing scope');
-- 14-15.
select throws_ok($$ select public.schedule_pending_sync_follow_ups_scoped(null) $$, '22004', null,
                 'the retry reconciler refuses a missing scope');
select throws_ok($$ select * from public.claim_notification_emails_scoped(null) $$, '22004', null,
                 'email delivery refuses a missing scope');

-- 16-17. Never a fallback to the global queue.
select is((select count(*)::int from public.claim_sync_job_scoped('w', '00000000-0000-4000-8000-00000000c503')),
          0, 'an idle scoped connection claims nothing');
select is((select status from public.sync_jobs where id = '00000000-0000-4000-8000-00000000c511'),
          'queued', 'the other connection''s due job stays queued');

select * from finish();
rollback;

-- pgTAP: the development-only scoped worker (C1 manual acceptance). Its functions are for the
-- worker only, refuse a missing, unknown or synthetic scope, and never fall back to the global
-- queue: with the scoped connection idle, another connection's due job is left alone. A
-- connection that shares its client or organization with another is refused (CX-C1-SW-01), and
-- so is one whose organization had another connection (R1-02). While a scoped job runs, no
-- connection joins its organization (R1-01). There is no scoped email function (R1-03). A
-- Microsoft Graph connection is one directory of possibly several and is scoped by itself.
begin;
create extension if not exists pgtap with schema extensions;
select plan(29);

-- The scoped connection, alone in its organization; another organization's connection.
insert into public.organizations (id, name)
values ('00000000-0000-4000-8000-00000000c501', 'Scoped Org'),
       ('00000000-0000-4000-8000-00000000c521', 'Other Org');
insert into public.clients (id, organization_id, name)
values ('00000000-0000-4000-8000-00000000c502', '00000000-0000-4000-8000-00000000c501', 'Scoped Client'),
       ('00000000-0000-4000-8000-00000000c522', '00000000-0000-4000-8000-00000000c521', 'Other Client');
insert into public.cloud_connections (id, organization_id, client_id, provider, display_name, auth_method, status)
values ('00000000-0000-4000-8000-00000000c503', '00000000-0000-4000-8000-00000000c501',
        '00000000-0000-4000-8000-00000000c502', 'azure', 'Scoped connection', 'service_principal', 'active'),
       ('00000000-0000-4000-8000-00000000c504', '00000000-0000-4000-8000-00000000c521',
        '00000000-0000-4000-8000-00000000c522', 'azure', 'Other connection', 'service_principal', 'active');
-- Another connection's job, due and first in the global queue.
insert into public.sync_jobs (id, organization_id, client_id, connection_id, kind, trigger, status,
                              priority, run_after)
values ('00000000-0000-4000-8000-00000000c511', '00000000-0000-4000-8000-00000000c521',
        '00000000-0000-4000-8000-00000000c522', '00000000-0000-4000-8000-00000000c504',
        'full', 'manual', 'queued', 0, '2000-01-01');

-- 1-8. Worker only.
select is(has_function_privilege(r, f, 'execute'), false, format('%s cannot execute %s', r, f))
  from unnest(array['anon', 'authenticated']) r,
       unnest(array['public.claim_sync_job_scoped(text,uuid,integer)',
                    'public.recover_stale_sync_jobs_scoped(uuid,integer)',
                    'public.schedule_pending_sync_follow_ups_scoped(uuid,integer)',
                    'public.check_worker_scope(uuid)']) f;
-- 9.
select ok(has_function_privilege('service_role', 'public.claim_sync_job_scoped(text,uuid,integer)', 'execute'),
          'the worker (service role) can claim scoped');
-- 10.
select is(has_function_privilege('authenticated', 'private.scoped_worker_connection(uuid)', 'execute'),
          false, 'the scope check is internal');

-- 11-13. Fail closed.
select throws_ok($$ select * from public.claim_sync_job_scoped('w', null, 4) $$, '22004', null,
                 'a missing scope is refused');
select throws_ok($$ select * from public.claim_sync_job_scoped('w', '00000000-0000-4000-8000-00000000c5ff', 4) $$,
                 'P0002', null, 'an unknown scope is refused');
select throws_ok($$ select public.recover_stale_sync_jobs_scoped(null) $$, '22004', null,
                 'recovery refuses a missing scope');
-- 14-15.
select throws_ok($$ select public.schedule_pending_sync_follow_ups_scoped(null) $$, '22004', null,
                 'the retry reconciler refuses a missing scope');
select throws_ok($$ select public.check_worker_scope(null) $$, '22004', null,
                 'the startup check refuses a missing scope');

-- 16-17. Never a fallback to the global queue.
select is((select count(*)::int from public.claim_sync_job_scoped('w', '00000000-0000-4000-8000-00000000c503', 4)),
          0, 'an idle scoped connection claims nothing');
select is((select status from public.sync_jobs where id = '00000000-0000-4000-8000-00000000c511'),
          'queued', 'the other connection''s due job stays queued');

-- 18-20. Only a connection alone in its client and organization (CX-C1-SW-01).
insert into public.clients (id, organization_id, name)
values ('00000000-0000-4000-8000-00000000c523', '00000000-0000-4000-8000-00000000c521', 'Second Client');
insert into public.cloud_connections (id, organization_id, client_id, provider, display_name, auth_method, status)
values ('00000000-0000-4000-8000-00000000c505', '00000000-0000-4000-8000-00000000c521',
        '00000000-0000-4000-8000-00000000c523', 'azure', 'Same organization', 'service_principal', 'active');
select throws_ok($$ select * from public.claim_sync_job_scoped('w', '00000000-0000-4000-8000-00000000c504', 4) $$,
                 '55000', null, 'a connection sharing its organization is refused');
select throws_ok($$ select public.recover_stale_sync_jobs_scoped('00000000-0000-4000-8000-00000000c505') $$,
                 '55000', null, 'so is the other connection of that organization');
insert into public.cloud_connections (id, organization_id, client_id, provider, display_name, auth_method, status)
values ('00000000-0000-4000-8000-00000000c506', '00000000-0000-4000-8000-00000000c501',
        '00000000-0000-4000-8000-00000000c502', 'azure', 'Same client', 'service_principal', 'active');
select throws_ok($$ select public.check_worker_scope('00000000-0000-4000-8000-00000000c503') $$,
                 '55000', null, 'a connection sharing its client is refused');

-- 21. No scoped email (CX-C1-SW-R1-03).
select hasnt_function('public', 'claim_notification_emails_scoped', array['uuid', 'integer'],
                      'the scoped worker has no email function');

-- 22-23. No connection joins while a scoped job runs (CX-C1-SW-R1-01).
insert into public.organizations (id, name) values ('00000000-0000-4000-8000-00000000c531', 'Running Org');
insert into public.clients (id, organization_id, name)
values ('00000000-0000-4000-8000-00000000c532', '00000000-0000-4000-8000-00000000c531', 'Running Client');
insert into public.cloud_connections (id, organization_id, client_id, provider, display_name, auth_method, status)
values ('00000000-0000-4000-8000-00000000c533', '00000000-0000-4000-8000-00000000c531',
        '00000000-0000-4000-8000-00000000c532', 'azure', 'Running connection', 'service_principal', 'active');
insert into public.sync_jobs (organization_id, client_id, connection_id, kind, trigger, status, run_after)
values ('00000000-0000-4000-8000-00000000c531', '00000000-0000-4000-8000-00000000c532',
        '00000000-0000-4000-8000-00000000c533', 'full', 'manual', 'queued', '2000-01-01');
select is((select scoped from public.claim_sync_job_scoped('w', '00000000-0000-4000-8000-00000000c533', 4)),
          true, 'a scoped claim marks its job');
select throws_ok($$ insert into public.cloud_connections (organization_id, client_id, provider, display_name, auth_method, status)
                   values ('00000000-0000-4000-8000-00000000c531', '00000000-0000-4000-8000-00000000c532',
                           'azure', 'Joining', 'service_principal', 'active') $$,
                 '55000', null, 'no connection joins an organization while a scoped job runs there');

-- 24. Only an organization whose connection history is this connection alone (CX-C1-SW-R1-02).
insert into public.organizations (id, name) values ('00000000-0000-4000-8000-00000000c541', 'History Org');
insert into public.clients (id, organization_id, name)
values ('00000000-0000-4000-8000-00000000c542', '00000000-0000-4000-8000-00000000c541', 'History Client');
insert into public.cloud_connections (id, organization_id, client_id, provider, display_name, auth_method, status)
values ('00000000-0000-4000-8000-00000000c543', '00000000-0000-4000-8000-00000000c541',
        '00000000-0000-4000-8000-00000000c542', 'azure', 'Earlier connection', 'service_principal', 'active');
delete from public.cloud_connections where id = '00000000-0000-4000-8000-00000000c543';
insert into public.cloud_connections (id, organization_id, client_id, provider, display_name, auth_method, status)
values ('00000000-0000-4000-8000-00000000c544', '00000000-0000-4000-8000-00000000c541',
        '00000000-0000-4000-8000-00000000c542', 'azure', 'Current connection', 'service_principal', 'active');
select throws_ok($$ select public.check_worker_scope('00000000-0000-4000-8000-00000000c544') $$,
                 '55000', null, 'an organization that had another connection is refused');

-- 25-29. Microsoft Graph: a client can have several directories, each in its own scope.
insert into public.organizations (id, name) values ('00000000-0000-4000-8000-00000000c551', 'Directories Org');
insert into public.clients (id, organization_id, name)
values ('00000000-0000-4000-8000-00000000c552', '00000000-0000-4000-8000-00000000c551', 'Directories Client');
insert into public.cloud_connections (id, organization_id, client_id, provider, display_name, auth_method,
                                      external_tenant_id, application_id, status)
select ('00000000-0000-4000-8000-00000000c55' || n)::uuid, '00000000-0000-4000-8000-00000000c551',
       '00000000-0000-4000-8000-00000000c552', 'microsoft_graph', 'Directory ' || n, 'service_principal',
       '55555555-0000-4000-8000-00000000000' || n, '55555555-0000-4000-8000-0000000000a' || n, 'active'
  from generate_series(3, 5) n;
delete from public.cloud_connections where id = '00000000-0000-4000-8000-00000000c555';
insert into public.sync_jobs (id, organization_id, client_id, connection_id, kind, trigger, status, run_after)
select ('00000000-0000-4000-8000-00000000c56' || n)::uuid, '00000000-0000-4000-8000-00000000c551',
       '00000000-0000-4000-8000-00000000c552', ('00000000-0000-4000-8000-00000000c55' || n)::uuid,
       'identity', 'manual', 'queued', '2000-01-01' from generate_series(3, 4) n;
select lives_ok($$ select public.check_worker_scope('00000000-0000-4000-8000-00000000c554') $$,
                'a further directory is accepted, also after another one was removed');
select is((select array_agg(id) from public.claim_sync_job_scoped('w', '00000000-0000-4000-8000-00000000c554', 4)),
          array['00000000-0000-4000-8000-00000000c564']::uuid[], 'only the job of the scoped directory is claimed');
select is((select status || ':' || attempts from public.sync_jobs where id = '00000000-0000-4000-8000-00000000c563'),
          'queued:0', 'the other directory''s job is untouched');
select throws_ok($$ insert into public.cloud_connections (organization_id, client_id, provider, display_name,
                      auth_method, external_tenant_id, application_id, status)
                   values ('00000000-0000-4000-8000-00000000c551', '00000000-0000-4000-8000-00000000c552',
                           'microsoft_graph', 'Joining', 'service_principal', '55555555-0000-4000-8000-000000000009',
                           '55555555-0000-4000-8000-0000000000a9', 'active') $$,
                 '55000', null, 'no directory joins while a scoped job runs');
-- Its own creation must be on record (a missing entry means an unknown origin).
delete from public.audit_logs where target_id = '00000000-0000-4000-8000-00000000c553';
select throws_ok($$ select public.check_worker_scope('00000000-0000-4000-8000-00000000c553') $$,
                 '55000', null, 'a directory without a record of its creation is refused');

select * from finish();
rollback;

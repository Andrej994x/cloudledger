-- pgTAP: C1 retry obligations (CX-C1-R2-01, -R2-04) and per-connection sync state (-R2-03).
-- A job's finish time and finish order come from the database; an obligation is discharged only
-- by a later finalized job that recorded a definitive result (CX-C1-R3-01: a temporary failure
-- or a skip it holds in its own obligation is not one); the new functions and tables are
-- reachable only by the roles that need them.
begin;
create extension if not exists pgtap with schema extensions;
select plan(17);

insert into public.organizations (id, name) values ('00000000-0000-4000-8000-00000000c301', 'Obligation Org');
insert into public.clients (id, organization_id, name)
values ('00000000-0000-4000-8000-00000000c302', '00000000-0000-4000-8000-00000000c301', 'Obligation Client');
insert into public.cloud_connections (id, organization_id, client_id, provider, display_name, auth_method, status)
values ('00000000-0000-4000-8000-00000000c303', '00000000-0000-4000-8000-00000000c301',
        '00000000-0000-4000-8000-00000000c302', 'azure', 'Obligation connection', 'service_principal', 'active');

create function pg_temp.job(p_id text, p_status text, p_started timestamptz, p_results jsonb,
                            p_follow_up text[] default null)
returns void language sql as $$
  insert into public.sync_jobs (id, organization_id, client_id, connection_id, kind, trigger, status,
                                started_at, capability_results, follow_up_capabilities, follow_up_state)
  values (p_id::uuid, '00000000-0000-4000-8000-00000000c301', '00000000-0000-4000-8000-00000000c302',
          '00000000-0000-4000-8000-00000000c303', 'full', 'scheduled', p_status, p_started, p_results,
          p_follow_up, case when p_follow_up is not null then 'pending' end);
$$;

-- 1. Finalization: database time and the organization's finish sequence.
select pg_temp.job('00000000-0000-4000-8000-00000000c311', 'running', now(), '{}');
update public.sync_jobs set status = 'partial', finished_at = '2000-01-01'
 where id = '00000000-0000-4000-8000-00000000c311';
select is((select finished_at from public.sync_jobs where id = '00000000-0000-4000-8000-00000000c311'),
          now(), 'a worker-supplied finish time is replaced by the database time');
select is((select finish_seq from public.sync_jobs where id = '00000000-0000-4000-8000-00000000c311'),
          1::bigint, 'the first final job of an organization is number 1');
update public.sync_jobs set follow_up_note = 'x' where id = '00000000-0000-4000-8000-00000000c311';
select is((select finish_seq from public.sync_jobs where id = '00000000-0000-4000-8000-00000000c311'),
          1::bigint, 'updating a final job does not renumber it');
select pg_temp.job('00000000-0000-4000-8000-00000000c312', 'queued', null, '{}');
update public.sync_jobs set status = 'cancelled' where id = '00000000-0000-4000-8000-00000000c312';
select is((select finish_seq from public.sync_jobs where id = '00000000-0000-4000-8000-00000000c312'),
          2::bigint, 'every final state advances the sequence, a cancellation included');
select isnt((select finished_at from public.sync_jobs where id = '00000000-0000-4000-8000-00000000c312'),
            null, 'a cancelled job gets a finish time');

-- 2. What discharges an obligation of a job that finished at now().
create function pg_temp.discharged(p_cap text) returns boolean language sql as $$
  select private.sync_capability_discharged('00000000-0000-4000-8000-00000000c303', now(), p_cap,
                                            '00000000-0000-4000-8000-00000000c311');
$$;
select is(pg_temp.discharged('costs'), false, 'nothing discharges without a later final job');
select pg_temp.job('00000000-0000-4000-8000-00000000c313', 'running', now(),
                   '{"costs": {"status": "succeeded"}}', array['costs']);
select is(pg_temp.discharged('costs'), false, 'a running job never discharges, whatever its row holds');
update public.sync_jobs set status = 'cancelled' where id = '00000000-0000-4000-8000-00000000c313';
select pg_temp.job('00000000-0000-4000-8000-00000000c314', 'partial', now() - interval '1 minute',
                   '{"costs": {"status": "succeeded"}}');
select is(pg_temp.discharged('costs'), false, 'a job that started before the obligated one finished does not count');
select pg_temp.job('00000000-0000-4000-8000-00000000c315', 'partial', now(),
                   '{"costs": {"status": "skipped"}, "metrics": {"status": "failed"}}');
select is(pg_temp.discharged('costs'), false, 'a skip without taking the obligation over does not count');
select is(pg_temp.discharged('metrics'), true, 'a definitive result counts');
select pg_temp.job('00000000-0000-4000-8000-00000000c316', 'partial', now(),
                   '{"defender": {"status": "skipped"}}', array['defender']);
select is(pg_temp.discharged('defender'), false,
          'a job holding the capability in its own obligation does not discharge (CX-C1-R3-01)');

-- 3. Who may call what.
select is(has_function_privilege('authenticated', 'public.sync_retry_superseded(uuid)', 'execute'),
          false, 'signed-in users cannot call sync_retry_superseded');
select is(has_function_privilege('service_role', 'public.sync_retry_superseded(uuid)', 'execute'),
          true, 'the worker can call sync_retry_superseded');
select is(has_function_privilege('anon', 'public.connection_sync_states(uuid, uuid)', 'execute'),
          false, 'anonymous callers cannot read synchronization state');
select is(has_function_privilege('authenticated', 'public.connection_sync_states(uuid, uuid)', 'execute'),
          true, 'members read synchronization state, filtered by row-level security');
select is(has_function_privilege('authenticated',
            'private.sync_capability_discharged(uuid, timestamp with time zone, text, uuid)', 'execute'),
          false, 'the discharge rule is internal');
select is(has_table_privilege('authenticated', 'private.sync_finish_counters', 'select'),
          false, 'finish counters are internal');

select * from finish();
rollback;

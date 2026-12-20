-- pgTAP: sync job fencing (F-501/F-290, F-202). A write carrying a synchronization lease is
-- accepted only while the job is running under that exact claim generation and, for estate
-- data, only while the job's connection is not disabled.
begin;
create extension if not exists pgtap with schema extensions;
select plan(14);

-- Fixtures (rolled back at the end).
insert into public.organizations (id, name) values ('00000000-0000-4000-8000-00000000f001', 'Fence Org');
insert into public.clients (id, organization_id, name)
values ('00000000-0000-4000-8000-00000000f002', '00000000-0000-4000-8000-00000000f001', 'Fence Client');
insert into public.cloud_connections (id, organization_id, client_id, provider, display_name, auth_method, status)
values ('00000000-0000-4000-8000-00000000f003', '00000000-0000-4000-8000-00000000f001',
        '00000000-0000-4000-8000-00000000f002', 'azure', 'Fence connection', 'service_principal', 'active');
insert into public.sync_jobs (id, organization_id, client_id, connection_id, kind, trigger, status, run_after, priority)
values ('00000000-0000-4000-8000-00000000f004', '00000000-0000-4000-8000-00000000f001',
        '00000000-0000-4000-8000-00000000f002', '00000000-0000-4000-8000-00000000f003',
        'full', 'manual', 'queued', '2000-01-01', 0);

-- 1. Claiming increments the generation.
select is(
  (select claim_generation from public.claim_sync_job('fence-worker-a', 2)
    where id = '00000000-0000-4000-8000-00000000f004'),
  1::bigint,
  'claim_sync_job starts generation 1');

create function pg_temp.lease(gen int) returns void language sql as $$
  select set_config('request.headers',
    json_build_object('x-cloudledger-lease', '00000000-0000-4000-8000-00000000f004:' || gen)::text, true);
$$;
create function pg_temp.no_lease() returns void language sql as $$
  select set_config('request.headers', '{}', true);
$$;

-- 2. The current lease may write estate data and job bookkeeping.
select pg_temp.lease(1);
select lives_ok(
  $$update public.cloud_connections set status_message = 'from lease 1'
     where id = '00000000-0000-4000-8000-00000000f003'$$,
  'current lease may update its connection');
select lives_ok(
  $$insert into public.sync_job_events (organization_id, job_id, level, message)
    values ('00000000-0000-4000-8000-00000000f001', '00000000-0000-4000-8000-00000000f004', 'info', 'ok')$$,
  'current lease may log job events');

-- 3. A lease with the wrong generation is rejected.
select pg_temp.lease(7);
select throws_ok(
  $$update public.cloud_connections set status_message = 'stale'
     where id = '00000000-0000-4000-8000-00000000f003'$$,
  'PT409', null, 'wrong generation cannot write estate data');
select throws_ok(
  $$update public.sync_jobs set progress = 50 where id = '00000000-0000-4000-8000-00000000f004'$$,
  'PT409', null, 'wrong generation cannot update the job');

-- 4. After recovery and a re-claim, the former worker's lease is dead even with the same worker id.
select pg_temp.no_lease();
update public.sync_jobs set status = 'queued', locked_by = null, run_after = '2000-01-01'
 where id = '00000000-0000-4000-8000-00000000f004';
select pg_temp.lease(1);
select throws_ok(
  $$insert into public.sync_job_events (organization_id, job_id, level, message)
    values ('00000000-0000-4000-8000-00000000f001', '00000000-0000-4000-8000-00000000f004', 'info', 'late')$$,
  'PT409', null, 'recovered (queued) job rejects the old lease');
select pg_temp.no_lease();
select is(
  (select claim_generation from public.claim_sync_job('fence-worker-a', 2)
    where id = '00000000-0000-4000-8000-00000000f004'),
  2::bigint,
  're-claim by the same worker id gets generation 2');
select pg_temp.lease(1);
select throws_ok(
  $$update public.sync_jobs set status = 'succeeded', finished_at = now()
     where id = '00000000-0000-4000-8000-00000000f004'$$,
  'PT409', null, 'the former claim cannot record a result over the new claim');
select pg_temp.lease(2);
select lives_ok(
  $$update public.sync_jobs set progress = 10 where id = '00000000-0000-4000-8000-00000000f004'$$,
  'the new claim may update the job');

-- 5. Revocation (connection disabled) stops estate writes of the running job but lets it
--    record its own outcome; the connection can never be re-activated by the job.
select pg_temp.no_lease();
update public.cloud_connections set status = 'disabled' where id = '00000000-0000-4000-8000-00000000f003';
select pg_temp.lease(2);
select throws_ok(
  $$update public.cloud_connections set status = 'active'
     where id = '00000000-0000-4000-8000-00000000f003'$$,
  'PT410', null, 'running job cannot re-activate a disabled connection');
select throws_ok(
  $$insert into public.notifications (organization_id, category, severity, title)
    values ('00000000-0000-4000-8000-00000000f001', 'sync_failed', 'high', 'x')$$,
  'PT410', null, 'running job cannot write after revocation');
select lives_ok(
  $$update public.sync_jobs set status = 'failed', finished_at = now()
     where id = '00000000-0000-4000-8000-00000000f004'$$,
  'job may still record its outcome after revocation');

-- 6. Malformed leases are rejected; requests without a lease are unaffected.
select set_config('request.headers', '{"x-cloudledger-lease":"not-a-lease"}', true);
select throws_ok(
  $$update public.cloud_connections set status_message = 'x' where id = '00000000-0000-4000-8000-00000000f003'$$,
  'PT409', null, 'malformed lease is rejected');

-- 7. Every table the sync engine writes is fenced.
select is(
  (select count(*)::int from pg_trigger where tgname = 'enforce_sync_lease' and not tgisinternal),
  17,
  'all 17 sync-written tables carry the lease trigger');

rollback;

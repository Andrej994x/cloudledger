-- pgTAP: C1 obligations held by later jobs (CX-C1-R3-01). A later job that failed the capability
-- temporarily holds it while its own obligation is open; when that obligation ends, the earlier
-- obligation ends with it only if the later job belongs to its own follow-up chain; otherwise
-- the earlier obligation acts itself. Settlement is final only on definitive results.
begin;
create extension if not exists pgtap with schema extensions;
select plan(12);

insert into public.organizations (id, name) values ('00000000-0000-4000-8000-00000000c401', 'Successor Org');
insert into public.clients (id, organization_id, name)
values ('00000000-0000-4000-8000-00000000c402', '00000000-0000-4000-8000-00000000c401', 'Successor Client');
insert into public.cloud_connections (id, organization_id, client_id, provider, display_name, auth_method, status)
values ('00000000-0000-4000-8000-00000000c403', '00000000-0000-4000-8000-00000000c401',
        '00000000-0000-4000-8000-00000000c402', 'azure', 'Successor connection', 'service_principal', 'active');

-- A final job holding 'costs' in its own obligation (failed temporarily), optionally a retry of
-- another job.
create function pg_temp.job(p_id text, p_state text, p_parent text default null, p_depth int default 0)
returns void language sql as $$
  insert into public.sync_jobs (id, organization_id, client_id, connection_id, kind, trigger, status,
                                started_at, capability_results, follow_up_capabilities,
                                follow_up_state, follow_up_of, follow_up_depth, retry_capabilities)
  values (p_id::uuid, '00000000-0000-4000-8000-00000000c401', '00000000-0000-4000-8000-00000000c402',
          '00000000-0000-4000-8000-00000000c403',
          case when p_parent is null then 'full' else 'costs' end,
          case when p_parent is null then 'scheduled' else 'retry' end,
          'partial', now(), '{"costs": {"status": "failed"}}', array['costs'], p_state,
          p_parent::uuid, p_depth, case when p_parent is not null then array['costs'] end);
$$;
create function pg_temp.successor() returns text language sql as $$
  select private.sync_capability_successor('00000000-0000-4000-8000-00000000c411',
                                           '00000000-0000-4000-8000-00000000c403', now(), 'costs');
$$;
create function pg_temp.state() returns text language sql as $$
  select follow_up_state || '/' || coalesce(follow_up_note, '')
    from public.sync_jobs where id = '00000000-0000-4000-8000-00000000c411';
$$;

-- The obligated job P (finished at now(): the later jobs below start at now() too).
insert into public.sync_jobs (id, organization_id, client_id, connection_id, kind, trigger, status,
                              finished_at, follow_up_capabilities, follow_up_state)
values ('00000000-0000-4000-8000-00000000c411', '00000000-0000-4000-8000-00000000c401',
        '00000000-0000-4000-8000-00000000c402', '00000000-0000-4000-8000-00000000c403',
        'full', 'manual', 'partial', now(), array['costs'], 'pending');

select is(pg_temp.successor(), null, 'no later job holds the capability');

-- Another chain's job holds it.
select pg_temp.job('00000000-0000-4000-8000-00000000c412', 'pending');
select is(pg_temp.successor(), 'held', 'a later job holding it in a pending obligation holds it');
update public.sync_jobs set follow_up_state = 'not_scheduled', follow_up_note = 'depth_limit'
 where id = '00000000-0000-4000-8000-00000000c412';
select is(pg_temp.successor(), null, 'another chain that ended does not end this obligation');

-- This obligation's own retry holds it; the chain continues one level down.
select pg_temp.job('00000000-0000-4000-8000-00000000c413', 'scheduled', '00000000-0000-4000-8000-00000000c411', 1);
select pg_temp.job('00000000-0000-4000-8000-00000000c414', 'pending', '00000000-0000-4000-8000-00000000c413', 2);
select is(private.sync_job_descends_from('00000000-0000-4000-8000-00000000c414',
                                         '00000000-0000-4000-8000-00000000c411'),
          true, 'a retry of a retry descends from the obligated job');
select is(private.sync_job_descends_from('00000000-0000-4000-8000-00000000c412',
                                         '00000000-0000-4000-8000-00000000c411'),
          false, 'another chain does not descend from it');
select is(pg_temp.successor(), 'held', 'its own retry holds it while that obligation is open');
select is(public.schedule_sync_follow_up('00000000-0000-4000-8000-00000000c411'), 0,
          'nothing is queued while it is held');
select is(pg_temp.state(), 'scheduled/', 'the obligation waits, it is not settled');

-- The chain ends: every obligation of its own chain ended.
update public.sync_jobs set follow_up_state = 'not_scheduled', follow_up_note = 'depth_limit'
 where id in ('00000000-0000-4000-8000-00000000c413', '00000000-0000-4000-8000-00000000c414');
select is(pg_temp.successor(), 'ended', 'its own chain ended');
update public.sync_jobs set follow_up_check_after = null where id = '00000000-0000-4000-8000-00000000c411';
select is(public.schedule_sync_follow_up('00000000-0000-4000-8000-00000000c411'), 0,
          'an obligation whose own chain ended queues nothing');
select is(pg_temp.state(), 'not_scheduled/chain_ended', 'and ends with its chain');

select is(has_function_privilege('authenticated',
            'private.sync_capability_successor(uuid, uuid, timestamp with time zone, text)', 'execute'),
          false, 'the successor rule is internal');

select * from finish();
rollback;

-- pgTAP: C2–C6 Azure expansion (provider records, forecast, Azure Monitor alerts, capabilities,
-- worker contract 3, shared-identity waits, retention). Worker behaviour is covered by
-- tests/integration/c2-c6-sync.test.ts and the isolated acceptance.
begin;
create extension if not exists pgtap with schema extensions;
select plan(45);

-- Fixture: one organization, two clients (A, B), one connection per client, members with
-- different roles; a restricted engineer sees client A only.
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000034f1', 'c2c6-owner@example.test'),
  ('00000000-0000-4000-8000-0000000034f2', 'c2c6-finance@example.test'),
  ('00000000-0000-4000-8000-0000000034f3', 'c2c6-viewer@example.test'),
  ('00000000-0000-4000-8000-0000000034f4', 'c2c6-engineer@example.test');
insert into private.terms_acceptances (user_id, version, method)
select id, private.current_terms_version(), 'terms_screen' from auth.users
on conflict (user_id) do update set version = excluded.version;
insert into public.organizations (id, name) values ('00000000-0000-4000-8000-0000000034a1', 'C2C6 Org');
insert into public.organization_members (organization_id, user_id, role, client_access) values
  ('00000000-0000-4000-8000-0000000034a1', '00000000-0000-4000-8000-0000000034f1', 'owner', 'all'),
  ('00000000-0000-4000-8000-0000000034a1', '00000000-0000-4000-8000-0000000034f2', 'finance', 'all'),
  ('00000000-0000-4000-8000-0000000034a1', '00000000-0000-4000-8000-0000000034f3', 'viewer', 'all'),
  ('00000000-0000-4000-8000-0000000034a1', '00000000-0000-4000-8000-0000000034f4', 'cloud_engineer', 'restricted');
insert into public.clients (id, organization_id, name) values
  ('00000000-0000-4000-8000-0000000034c1', '00000000-0000-4000-8000-0000000034a1', 'Client A'),
  ('00000000-0000-4000-8000-0000000034c2', '00000000-0000-4000-8000-0000000034a1', 'Client B');
insert into public.client_members (organization_id, client_id, user_id) values
  ('00000000-0000-4000-8000-0000000034a1', '00000000-0000-4000-8000-0000000034c1', '00000000-0000-4000-8000-0000000034f4');
-- d1 and d2 share one Microsoft principal (tenant and application); d3 is another.
insert into public.cloud_connections (id, organization_id, client_id, provider, display_name,
  auth_method, external_tenant_id, application_id, status) values
  ('00000000-0000-4000-8000-0000000034d1', '00000000-0000-4000-8000-0000000034a1', '00000000-0000-4000-8000-0000000034c1',
   'azure', 'Conn A', 'service_principal', '34343434-0000-4000-8000-000000000001', '34343434-0000-4000-8000-0000000000a1', 'active'),
  ('00000000-0000-4000-8000-0000000034d2', '00000000-0000-4000-8000-0000000034a1', '00000000-0000-4000-8000-0000000034c2',
   'azure', 'Conn B', 'service_principal', '34343434-0000-4000-8000-000000000001', '34343434-0000-4000-8000-0000000000a1', 'active'),
  ('00000000-0000-4000-8000-0000000034d3', '00000000-0000-4000-8000-0000000034a1', '00000000-0000-4000-8000-0000000034c2',
   'azure', 'Conn B2', 'service_principal', '34343434-0000-4000-8000-000000000001', '34343434-0000-4000-8000-0000000000a2', 'active');
insert into public.cloud_subscriptions (id, organization_id, client_id, connection_id, provider, external_id, display_name) values
  ('00000000-0000-4000-8000-0000000034e1', '00000000-0000-4000-8000-0000000034a1', '00000000-0000-4000-8000-0000000034c1',
   '00000000-0000-4000-8000-0000000034d1', 'azure', '34343434-1111-4000-8000-000000000001', 'Sub A'),
  ('00000000-0000-4000-8000-0000000034e2', '00000000-0000-4000-8000-0000000034a1', '00000000-0000-4000-8000-0000000034c2',
   '00000000-0000-4000-8000-0000000034d2', 'azure', '34343434-1111-4000-8000-000000000002', 'Sub B');

create function pg_temp.rec(p_client text, p_sub text, p_source text, p_key text,
                            p_not_returned timestamptz default null, p_time timestamptz default now())
returns void language sql as $$
  insert into public.provider_records (organization_id, client_id, subscription_id, source,
    external_id, external_key, provider_time, first_observed_at, observed_at, not_returned_since)
  values ('00000000-0000-4000-8000-0000000034a1', p_client::uuid, p_sub::uuid, p_source, p_key,
          lower(p_key), p_time, now(), now(), p_not_returned);
$$;
select pg_temp.rec('00000000-0000-4000-8000-0000000034c1', '00000000-0000-4000-8000-0000000034e1', s, 'a-' || s)
  from unnest(array['resource_change', 'lock', 'role_assignment', 'defender_plan', 'policy_state',
                    'backup_item', 'backup_job', 'patch_assessment', 'impacted_resource',
                    'maintenance_update']) s;
select pg_temp.rec('00000000-0000-4000-8000-0000000034c2', '00000000-0000-4000-8000-0000000034e2', 'lock', 'b-lock');
insert into public.cost_forecasts (organization_id, client_id, subscription_id, usage_date, cost, currency, cost_status, retrieved_at)
values ('00000000-0000-4000-8000-0000000034a1', '00000000-0000-4000-8000-0000000034c1',
        '00000000-0000-4000-8000-0000000034e1', current_date, 12.5, 'EUR', 'Forecast', now());
insert into public.monitor_alerts (id, organization_id, client_id, subscription_id, external_id, external_key,
  name, severity, monitor_condition, alert_state, first_observed_at, observed_at) values
  ('00000000-0000-4000-8000-0000000034b1', '00000000-0000-4000-8000-0000000034a1', '00000000-0000-4000-8000-0000000034c1',
   '00000000-0000-4000-8000-0000000034e1', 'alert-a', 'alert-a', 'CPU high', 'Sev1', 'Fired', 'New', now(), now()),
  ('00000000-0000-4000-8000-0000000034b2', '00000000-0000-4000-8000-0000000034a1', '00000000-0000-4000-8000-0000000034c2',
   '00000000-0000-4000-8000-0000000034e2', 'alert-b', 'alert-b', 'Disk', 'Sev3', 'Fired', 'New', now(), now());

-- 1. Schema and grants
select ok(has_table_privilege('authenticated', 'public.provider_records', 'select')
  and not has_table_privilege('authenticated', 'public.provider_records', 'insert')
  and not has_table_privilege('authenticated', 'public.provider_records', 'update')
  and not has_table_privilege('authenticated', 'public.provider_records', 'delete'),
  'members only read Microsoft records');
select ok(not has_table_privilege('authenticated', 'public.cost_forecasts', 'insert')
  and not has_table_privilege('authenticated', 'public.cost_forecasts', 'update'),
  'members cannot write forecasts');
select ok(not has_column_privilege('authenticated', 'public.monitor_alerts', 'alert_state', 'update')
  and not has_column_privilege('authenticated', 'public.monitor_alerts', 'monitor_condition', 'update')
  and has_column_privilege('authenticated', 'public.monitor_alerts', 'status', 'update'),
  'members change only the alert workflow, never Microsoft''s alert fields');
select ok(not has_table_privilege('anon', 'public.provider_records', 'select')
  and not has_table_privilege('anon', 'public.monitor_alerts', 'select')
  and not has_table_privilege('anon', 'public.cost_forecasts', 'select'), 'anonymous callers read nothing');
select ok(not has_table_privilege('service_role', 'private.provider_quota_waits', 'select'),
  'shared waits are internal');
select is((select count(*)::int from pg_policies where tablename = 'provider_records' and cmd = 'SELECT'), 4,
  'one read policy per module permission');
select throws_ok($$ insert into public.provider_records (organization_id, client_id, subscription_id, source,
    external_id, external_key, first_observed_at, observed_at)
  values ('00000000-0000-4000-8000-0000000034a1', '00000000-0000-4000-8000-0000000034c1',
          '00000000-0000-4000-8000-0000000034e2', 'lock', 'x', 'x', now(), now()) $$,
  '23503', null, 'a record cannot name a subscription of another client');
select throws_ok($$ insert into public.provider_records (organization_id, client_id, subscription_id, source,
    external_id, external_key, first_observed_at, observed_at)
  values ('00000000-0000-4000-8000-0000000034a1', '00000000-0000-4000-8000-0000000034c1',
          '00000000-0000-4000-8000-0000000034e1', 'verdict', 'x', 'x', now(), now()) $$,
  '23514', null, 'only documented sources are stored');
select throws_ok($$ insert into public.cost_forecasts (organization_id, client_id, subscription_id, usage_date, cost, currency, retrieved_at)
  values ('00000000-0000-4000-8000-0000000034a1', '00000000-0000-4000-8000-0000000034c1',
          '00000000-0000-4000-8000-0000000034e1', current_date, 1, 'euro', now()) $$,
  '23514', null, 'a forecast carries an ISO currency');

-- 2. Capabilities, kinds and the worker contract
select is(private.capability_sync_kind('locks'), 'governance', 'locks retry as governance');
select is(private.capability_sync_kind('cost_forecast'), 'costs', 'the forecast retries with costs');
select is(private.capability_sync_kind('defender_plans'), 'security', 'Defender plans retry with security');
select is(private.capability_sync_kind('maintenance'), 'monitoring', 'maintenance retries as monitoring');
select ok(private.kind_reads_capability('full', 'policy') and private.kind_reads_capability('monitoring', 'backup_jobs')
  and not private.kind_reads_capability('governance', 'costs'), 'kinds read their capabilities only');
select is(cardinality(private.all_capabilities()), 21, 'twenty-one capabilities');
select lives_ok($$ insert into public.sync_jobs (organization_id, client_id, connection_id, kind, trigger)
  values ('00000000-0000-4000-8000-0000000034a1', '00000000-0000-4000-8000-0000000034c1',
          '00000000-0000-4000-8000-0000000034d1', 'monitoring', 'retry') $$, 'the new narrow kinds are accepted');
select throws_ok($$ select * from public.claim_sync_job('old-worker', 2) $$, '22023', null,
  'a worker built before C2–C6 cannot claim');
select ok('monitoring.manage' = any (private.role_permissions('cloud_engineer'))
  and 'monitoring.manage' = any (private.role_permissions('security_analyst'))
  and not ('monitoring.manage' = any (private.role_permissions('viewer')))
  and not ('monitoring.manage' = any (private.role_permissions('finance'))),
  'alert workflow belongs to owner, admin, engineer and analyst');

-- 3. Row-level security per module permission and client
create function pg_temp.as_user(p_id text) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', p_id, 'role', 'authenticated', 'aal', 'aal2')::text, true);
$$;
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-8000-0000000034f1');
select is((select count(*)::int from public.provider_records), 11, 'the owner sees every record');
select pg_temp.as_user('00000000-0000-4000-8000-0000000034f2');
select is((select array_agg(distinct source order by source) from public.provider_records),
  array['lock', 'policy_state'], 'finance sees governance records only (locks and policy)');
select is((select count(*)::int from public.cost_forecasts), 1, 'finance sees the forecast');
select is((select count(*)::int from public.monitor_alerts), 0, 'finance sees no alerts');
select pg_temp.as_user('00000000-0000-4000-8000-0000000034f4');
select is((select count(*)::int from public.provider_records where client_id = '00000000-0000-4000-8000-0000000034c2'), 0,
  'a restricted engineer sees nothing of another client');
select is((select count(*)::int from public.monitor_alerts), 1, 'a restricted engineer sees the alerts of their client');
select is((select count(*)::int from public.provider_records where source = 'role_assignment'), 1,
  'an engineer sees role assignments of their client');
-- Workflow: an engineer may change the status of their client's alert; history is written.
update public.monitor_alerts set status = 'acknowledged' where id = '00000000-0000-4000-8000-0000000034b1';
update public.monitor_alerts set status = 'acknowledged' where id = '00000000-0000-4000-8000-0000000034b2';
select is((select count(*)::int from public.monitor_alert_history where alert_id = '00000000-0000-4000-8000-0000000034b1'
           and event_type = 'status_changed'), 1, 'a workflow change is recorded in the alert history');
select pg_temp.as_user('00000000-0000-4000-8000-0000000034f3');
update public.monitor_alerts set status = 'resolved' where id = '00000000-0000-4000-8000-0000000034b1';
reset role;
select is((select status from public.monitor_alerts where id = '00000000-0000-4000-8000-0000000034b1'), 'acknowledged',
  'a viewer cannot change the alert workflow');
select is((select status from public.monitor_alerts where id = '00000000-0000-4000-8000-0000000034b2'), 'open',
  'a restricted engineer cannot change another client''s alert');
select is((select monitor_condition from public.monitor_alerts where id = '00000000-0000-4000-8000-0000000034b1'), 'Fired',
  'the workflow change leaves Microsoft''s monitor condition unchanged');

-- 4. Commit functions validate the job's scope
insert into public.sync_jobs (id, organization_id, client_id, connection_id, kind, trigger, status, attempts, claim_generation)
values ('00000000-0000-4000-8000-000000003491', '00000000-0000-4000-8000-0000000034a1', '00000000-0000-4000-8000-0000000034c1',
        '00000000-0000-4000-8000-0000000034d1', 'full', 'manual', 'running', 1, 1);
select throws_ok($$ select public.sync_commit_provider_records('00000000-0000-4000-8000-000000003491', 'lock',
    array['00000000-0000-4000-8000-0000000034e2']::uuid[], true, now()) $$,
  '42501', null, 'a commit cannot name another connection''s subscription');
select public.sync_stage_rows('00000000-0000-4000-8000-000000003491', 'provider_record',
  jsonb_build_array(jsonb_build_object('source', 'lock', 'subscription_id', '00000000-0000-4000-8000-0000000034e2',
                                       'external_id', 'x', 'external_key', 'x')));
select throws_ok($$ select public.sync_commit_provider_records('00000000-0000-4000-8000-000000003491', 'lock',
    array['00000000-0000-4000-8000-0000000034e1']::uuid[], true, now()) $$,
  '42501', null, 'a staged record naming a foreign subscription is refused');
select public.sync_stage_reset('00000000-0000-4000-8000-000000003491');
select public.sync_stage_rows('00000000-0000-4000-8000-000000003491', 'provider_record',
  jsonb_build_array(jsonb_build_object('source', 'lock', 'subscription_id', '00000000-0000-4000-8000-0000000034e1',
                                       'external_id', 'NEW-LOCK', 'external_key', 'NEW-LOCK', 'state', 'CanNotDelete')));
select is(public.sync_commit_provider_records('00000000-0000-4000-8000-000000003491', 'lock',
    array['00000000-0000-4000-8000-0000000034e1']::uuid[], true, now() + interval '1 second') ->> 'not_returned', '1',
  'a complete read marks a stored lock that was not returned');
select is((select not_returned_since is null from public.provider_records where external_key = 'new-lock'), true,
  'the returned lock is current, keyed in lower case');
select is((select count(*)::int from public.provider_records where external_key = 'a-lock'), 1,
  'a lock that was not returned is kept, never deleted');
select public.sync_stage_rows('00000000-0000-4000-8000-000000003491', 'provider_record',
  jsonb_build_array(jsonb_build_object('source', 'backup_job', 'subscription_id', '00000000-0000-4000-8000-0000000034e1',
                                       'external_id', 'job-2', 'external_key', 'job-2')));
select is(public.sync_commit_provider_records('00000000-0000-4000-8000-000000003491', 'backup_job',
    array['00000000-0000-4000-8000-0000000034e1']::uuid[], true, now() + interval '1 second') ->> 'not_returned', '0',
  'events (backup jobs) are history: absence marks nothing');
select is(public.sync_commit_cost_forecast('00000000-0000-4000-8000-000000003491', '00000000-0000-4000-8000-0000000034e1', now()), 0,
  'an empty complete forecast replaces the stored forecast');
select is((select forecast_read_at is not null from public.cloud_subscriptions
            where id = '00000000-0000-4000-8000-0000000034e1'), true,
  'an empty successful forecast read is recorded as the day''s read (IV-04)');

-- 5. Shared-identity waits
select public.sync_record_quota_wait('00000000-0000-4000-8000-000000003491', 'resource_graph', now() + interval '10 minutes');
insert into public.sync_jobs (id, organization_id, client_id, connection_id, kind, trigger, status, attempts, claim_generation) values
  ('00000000-0000-4000-8000-000000003492', '00000000-0000-4000-8000-0000000034a1', '00000000-0000-4000-8000-0000000034c2',
   '00000000-0000-4000-8000-0000000034d2', 'full', 'manual', 'running', 1, 1),
  ('00000000-0000-4000-8000-000000003493', '00000000-0000-4000-8000-0000000034a1', '00000000-0000-4000-8000-0000000034c2',
   '00000000-0000-4000-8000-0000000034d3', 'full', 'manual', 'running', 1, 1);
select ok(public.sync_quota_waits('00000000-0000-4000-8000-000000003492') ? 'resource_graph',
  'a connection sharing the principal honours the wait');
select is(public.sync_quota_waits('00000000-0000-4000-8000-000000003493'), '{}'::jsonb,
  'another application of the same tenant is not held');
select is(public.sync_quota_waits('00000000-0000-4000-8000-000000003491'), '{}'::jsonb,
  'the connection that was asked keeps its own per-capability wait');
-- Cost Management's QPU quota is per tenant (Microsoft): another application of the tenant waits.
select public.sync_record_quota_wait('00000000-0000-4000-8000-000000003491', 'cost_management', now() + interval '10 minutes');
select ok(public.sync_quota_waits('00000000-0000-4000-8000-000000003493') ? 'cost_management',
  'a Cost Management wait is honoured by another application of the same tenant');
select ok(not (public.sync_quota_waits('00000000-0000-4000-8000-000000003493') ? 'resource_graph'),
  'a Resource Graph wait is not honoured by another application of the same tenant');
select throws_ok($$ select public.sync_record_quota_wait('00000000-0000-4000-8000-000000003491', 'arm', now() + interval '1 minute') $$,
  '22023', null, 'only documented shared quotas are recorded');

-- 6. Retention: history follows the organization's changes period
select pg_temp.rec('00000000-0000-4000-8000-0000000034c1', '00000000-0000-4000-8000-0000000034e1', 'resource_change',
                   'old-change', null, now() - interval '400 days');
select pg_temp.rec('00000000-0000-4000-8000-0000000034c1', '00000000-0000-4000-8000-0000000034e1', 'backup_item',
                   'gone-item', now() - interval '400 days');
select public.apply_retention();
select is((select count(*)::int from public.provider_records where external_key in ('old-change', 'gone-item')), 0,
  'old change records and long-unreturned snapshots are removed by retention');
select is((select count(*)::int from public.provider_records where external_key = 'a-resource_change'), 1,
  'recent change records are kept');

select * from finish();
rollback;

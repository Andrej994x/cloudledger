-- pgTAP: complete reads (F-502, F-531, F-402). Paging through the Data API is covered by
-- tests/integration/complete-reads.test.ts; this file checks the database side.
begin;
create extension if not exists pgtap with schema extensions;
select plan(6);

select ok(
  pg_get_functiondef('public.cost_summary(uuid, date, date, text, uuid, uuid, uuid, uuid, text)'::regprocedure)
    like '%order by 1, a.currency%',
  'F-502: cost_summary has a total order (key, currency), so pages never overlap or skip');

select ok(
  not (select prosecdef from pg_proc where oid = 'public.resource_daily_costs(uuid, date, date)'::regprocedure)
  and not (select prosecdef from pg_proc where oid = 'public.latest_metric_times(uuid, timestamptz, uuid)'::regprocedure),
  'F-502: the new aggregates run as the caller, so row level security applies');

select ok(
  has_function_privilege('authenticated', 'public.resource_daily_costs(uuid, date, date)', 'execute')
  and has_function_privilege('authenticated', 'public.latest_metric_times(uuid, timestamptz, uuid)', 'execute'),
  'F-502: signed-in users may call the aggregates');

select ok(
  not has_function_privilege('anon', 'public.resource_daily_costs(uuid, date, date)', 'execute')
  and not has_function_privilege('anon', 'public.latest_metric_times(uuid, timestamptz, uuid)', 'execute'),
  'F-502: anonymous callers may not');

-- A caller without membership sees nothing through the aggregates (RLS of cost_records and
-- metric_records), even for an existing resource.
insert into public.organizations (id, name) values ('00000000-0000-4000-8000-00000000c001', 'Reads Org');
insert into public.clients (id, organization_id, name) values ('00000000-0000-4000-8000-00000000c002', '00000000-0000-4000-8000-00000000c001', 'Reads Client');
insert into public.cloud_connections (id, organization_id, client_id, provider, display_name, auth_method, status)
values ('00000000-0000-4000-8000-00000000c003', '00000000-0000-4000-8000-00000000c001', '00000000-0000-4000-8000-00000000c002', 'azure', 'Reads', 'service_principal', 'active');
insert into public.cloud_subscriptions (id, organization_id, client_id, connection_id, provider, external_id, display_name)
values ('00000000-0000-4000-8000-00000000c004', '00000000-0000-4000-8000-00000000c001', '00000000-0000-4000-8000-00000000c002', '00000000-0000-4000-8000-00000000c003', 'azure', 'reads-sub', 'Reads Sub');
insert into public.resources (id, organization_id, client_id, connection_id, subscription_id, provider, external_id, name, provider_type, category)
values ('00000000-0000-4000-8000-00000000c005', '00000000-0000-4000-8000-00000000c001', '00000000-0000-4000-8000-00000000c002', '00000000-0000-4000-8000-00000000c003', '00000000-0000-4000-8000-00000000c004', 'azure', '/subscriptions/reads/x', 'x', 'microsoft.compute/disks', 'storage');
insert into public.cost_records (organization_id, client_id, subscription_id, resource_id, usage_date, service_name, cost, currency, dedupe_key)
values ('00000000-0000-4000-8000-00000000c001', '00000000-0000-4000-8000-00000000c002', '00000000-0000-4000-8000-00000000c004', '00000000-0000-4000-8000-00000000c005', current_date, 'Disks', 3, 'EUR', 'reads-1');

select is(
  (select count(*)::int from public.resource_daily_costs('00000000-0000-4000-8000-00000000c005', current_date - 1, current_date)),
  1, 'F-502: the aggregate returns one row per day and currency for an authorized caller');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000c0ff","role":"authenticated"}', true);
select is(
  (select count(*)::int from public.resource_daily_costs('00000000-0000-4000-8000-00000000c005', current_date - 1, current_date)),
  0, 'F-502: a caller without membership sees no costs through the aggregate');
reset role;

select * from finish();
rollback;

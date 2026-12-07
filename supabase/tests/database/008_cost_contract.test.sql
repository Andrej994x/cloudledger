-- pgTAP: cost ingestion contract (F-01, F-02, F-504). Behaviour end to end is covered by
-- tests/integration/cost-contract.test.ts.
begin;
create extension if not exists pgtap with schema extensions;
select plan(5);

select ok(
  pg_get_constraintdef((select oid from pg_constraint where conname = 'cost_records_charge_type_check'))
    like '%mixed%',
  'F-01: a charge-type split Azure does not report is stored as mixed');

select has_column('public', 'cloud_subscriptions', 'cost_history_from',
  'F-504: per-subscription cost coverage start');

select ok(
  not has_function_privilege('anon', 'public.sync_commit_costs(uuid, uuid, date, date, date, timestamptz)', 'execute')
  and not has_function_privilege('authenticated', 'public.sync_commit_costs(uuid, uuid, date, date, date, timestamptz)', 'execute')
  and has_function_privilege('service_role', 'public.sync_commit_costs(uuid, uuid, date, date, date, timestamptz)', 'execute'),
  'F-02: only the worker replaces a cost window');

select is(
  (select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where (n.nspname, p.proname) in (('public', 'sync_commit_costs'), ('private', 'staged_costs'))
      and coalesce(array_to_string(p.proconfig, ','), '') not like '%search_path=""%'),
  0, 'F-02: cost commit functions pin an empty search_path');

select throws_ok(
  $$select public.sync_commit_costs(gen_random_uuid(), gen_random_uuid(), current_date, current_date, current_date, now())$$,
  'PT409', null, 'F-02: no cost commit without a running job');

select * from finish();
rollback;

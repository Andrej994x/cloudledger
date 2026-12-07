-- pgTAP: resource cost breakdown for recommendations (F-06, F-506). Behaviour through the
-- worker is covered by tests/integration/recommendation-evidence.test.ts.
begin;
create extension if not exists pgtap with schema extensions;
select plan(4);

select ok(
  not (select prosecdef from pg_proc where oid = 'public.resource_cost_breakdown(uuid, uuid, date, date)'::regprocedure),
  'F-506: the breakdown runs as the caller, so row level security applies');

select ok(
  pg_get_functiondef('public.resource_cost_breakdown(uuid, uuid, date, date)'::regprocedure)
    like '%order by c.resource_id, c.service_name, c.currency%',
  'F-506: one row per resource, service and currency, in a total order (pageable)');

select ok(
  has_function_privilege('service_role', 'public.resource_cost_breakdown(uuid, uuid, date, date)', 'execute')
  and has_function_privilege('authenticated', 'public.resource_cost_breakdown(uuid, uuid, date, date)', 'execute'),
  'F-506: the worker and signed-in users may call it');

select ok(
  not has_function_privilege('anon', 'public.resource_cost_breakdown(uuid, uuid, date, date)', 'execute'),
  'F-506: anonymous callers may not');

select * from finish();
rollback;

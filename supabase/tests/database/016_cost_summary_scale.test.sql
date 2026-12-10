-- pgTAP: cost summaries at scale (F-530). cost_summary aggregates the visible cost rows first
-- and looks up labels afterwards, instead of checking client visibility once per cost row.
-- This file proves the rewrite returns exactly what the previous query returned, for every
-- grouping and filter and for callers with different access; the year-scale timing is covered
-- by tests/integration/cost-summary-scale.test.ts.
begin;
create extension if not exists pgtap with schema extensions;
select plan(10);

select is(
  (select prosecdef from pg_proc
    where oid = 'public.cost_summary(uuid, date, date, text, uuid, uuid, uuid, uuid, text)'::regprocedure),
  false,
  'F-530: cost_summary still runs as the caller (Row Level Security applies)');

-- The previous definition (20261207001000_complete_reads.sql), kept only for this comparison.
create function public.cost_summary_v1_test(
  p_org uuid, p_from date, p_to date, p_group text, p_client uuid default null,
  p_subscription uuid default null, p_project uuid default null,
  p_environment uuid default null, p_provider text default null)
returns table (key text, label text, currency text, amount numeric, resource_count bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    case p_group
      when 'day' then c.usage_date::text
      when 'month' then to_char(c.usage_date, 'YYYY-MM')
      when 'client' then c.client_id::text
      when 'subscription' then c.subscription_id::text
      when 'resource_group' then coalesce(lower(c.resource_group), '(none)')
      when 'resource' then coalesce(c.resource_id::text, '(unattributed)')
      when 'service' then c.service_name
      when 'region' then coalesce(c.region, '(none)')
      when 'project' then coalesce(r.project_id::text, '(unassigned)')
      when 'environment' then coalesce(r.environment_id::text, '(unassigned)')
      when 'category' then coalesce(r.category, '(unattributed)')
      when 'charge_type' then c.charge_type
      else 'total'
    end as key,
    max(case p_group
      when 'client' then cl.name
      when 'subscription' then s.display_name
      when 'resource' then r.name
      when 'project' then p.name
      when 'environment' then e.name
      when 'resource_group' then c.resource_group
      else null
    end) as label,
    c.currency,
    sum(c.cost) as amount,
    count(distinct c.resource_id) as resource_count
  from public.cost_records c
  join public.clients cl on cl.id = c.client_id
  join public.cloud_subscriptions s on s.id = c.subscription_id
  left join public.resources r on r.id = c.resource_id
  left join public.projects p on p.id = r.project_id
  left join public.environments e on e.id = r.environment_id
  where c.organization_id = p_org
    and c.usage_date between p_from and p_to
    and (p_client is null or c.client_id = p_client)
    and (p_subscription is null or c.subscription_id = p_subscription)
    and (p_project is null or r.project_id = p_project)
    and (p_environment is null or r.environment_id = p_environment)
    and (p_provider is null or s.provider = p_provider)
    and p_group in ('day', 'month', 'client', 'subscription', 'resource_group', 'resource', 'service', 'region', 'project', 'environment', 'category', 'charge_type', 'total')
  group by 1, c.currency
  order by 1, c.currency;
$$;
grant execute on function public.cost_summary_v1_test(uuid, date, date, text, uuid, uuid, uuid, uuid, text) to authenticated;

-- Fixture: two clients; a project and an environment; attributed and unattributed costs in
-- two currencies over two months, with and without resource group and region.
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000001601', 'f530-owner@example.test'),
  ('00000000-0000-4000-8000-000000001602', 'f530-finance@example.test'),
  ('00000000-0000-4000-8000-000000001603', 'f530-security@example.test'),
  ('00000000-0000-4000-8000-000000001604', 'f530-outsider@example.test');
-- Synthetic users accepted the current Terms (R2: organization data and joining need it).
insert into private.terms_acceptances (user_id, version, method)
select id, private.current_terms_version(), 'terms_screen' from auth.users
on conflict (user_id) do update set version = excluded.version;
insert into public.organizations (id, name) values ('00000000-0000-4000-8000-0000000016a0', 'F530');
insert into public.organization_members (organization_id, user_id, role, client_access) values
  ('00000000-0000-4000-8000-0000000016a0', '00000000-0000-4000-8000-000000001601', 'owner', 'all'),
  ('00000000-0000-4000-8000-0000000016a0', '00000000-0000-4000-8000-000000001602', 'finance', 'restricted'),
  ('00000000-0000-4000-8000-0000000016a0', '00000000-0000-4000-8000-000000001603', 'security_analyst', 'all');
insert into public.clients (id, organization_id, name) values
  ('00000000-0000-4000-8000-0000000016c1', '00000000-0000-4000-8000-0000000016a0', 'Client A'),
  ('00000000-0000-4000-8000-0000000016c2', '00000000-0000-4000-8000-0000000016a0', 'Client B');
insert into public.client_members (organization_id, client_id, user_id) values
  ('00000000-0000-4000-8000-0000000016a0', '00000000-0000-4000-8000-0000000016c1', '00000000-0000-4000-8000-000000001602');
insert into public.cloud_connections (id, organization_id, client_id, provider, display_name, auth_method, status) values
  ('00000000-0000-4000-8000-0000000016d1', '00000000-0000-4000-8000-0000000016a0', '00000000-0000-4000-8000-0000000016c1', 'azure', 'Conn A', 'service_principal', 'active'),
  ('00000000-0000-4000-8000-0000000016d2', '00000000-0000-4000-8000-0000000016a0', '00000000-0000-4000-8000-0000000016c2', 'azure', 'Conn B', 'service_principal', 'active');
insert into public.cloud_subscriptions (id, organization_id, client_id, connection_id, provider, external_id, display_name) values
  ('00000000-0000-4000-8000-0000000016e1', '00000000-0000-4000-8000-0000000016a0', '00000000-0000-4000-8000-0000000016c1', '00000000-0000-4000-8000-0000000016d1', 'azure', 'f530-a', 'Sub A'),
  ('00000000-0000-4000-8000-0000000016e2', '00000000-0000-4000-8000-0000000016a0', '00000000-0000-4000-8000-0000000016c2', '00000000-0000-4000-8000-0000000016d2', 'azure', 'f530-b', 'Sub B');
insert into public.projects (id, organization_id, client_id, name) values
  ('00000000-0000-4000-8000-0000000016b1', '00000000-0000-4000-8000-0000000016a0', '00000000-0000-4000-8000-0000000016c1', 'Project A');
insert into public.environments (id, organization_id, name, kind) values
  ('00000000-0000-4000-8000-0000000016f1', '00000000-0000-4000-8000-0000000016a0', 'F530 prod', 'production');
insert into public.resources (id, organization_id, client_id, connection_id, subscription_id, provider, external_id, name, provider_type, category, project_id, environment_id) values
  ('00000000-0000-4000-8000-000000001611', '00000000-0000-4000-8000-0000000016a0', '00000000-0000-4000-8000-0000000016c1', '00000000-0000-4000-8000-0000000016d1', '00000000-0000-4000-8000-0000000016e1', 'azure', '/f530/a1', 'vm-a1', 'microsoft.compute/virtualmachines', 'compute', '00000000-0000-4000-8000-0000000016b1', '00000000-0000-4000-8000-0000000016f1'),
  ('00000000-0000-4000-8000-000000001612', '00000000-0000-4000-8000-0000000016a0', '00000000-0000-4000-8000-0000000016c1', '00000000-0000-4000-8000-0000000016d1', '00000000-0000-4000-8000-0000000016e1', 'azure', '/f530/a2', 'disk-a2', 'microsoft.compute/disks', 'storage', null, null),
  ('00000000-0000-4000-8000-000000001613', '00000000-0000-4000-8000-0000000016a0', '00000000-0000-4000-8000-0000000016c2', '00000000-0000-4000-8000-0000000016d2', '00000000-0000-4000-8000-0000000016e2', 'azure', '/f530/b1', 'vnet-b1', 'microsoft.network/virtualnetworks', 'networking', null, '00000000-0000-4000-8000-0000000016f1');
insert into public.cost_records (organization_id, client_id, subscription_id, resource_id, usage_date, service_name, resource_group, region, charge_type, cost, currency, dedupe_key)
select '00000000-0000-4000-8000-0000000016a0',
       case when g % 3 = 2 then '00000000-0000-4000-8000-0000000016c2' else '00000000-0000-4000-8000-0000000016c1' end::uuid,
       case when g % 3 = 2 then '00000000-0000-4000-8000-0000000016e2' else '00000000-0000-4000-8000-0000000016e1' end::uuid,
       case g % 3
         when 0 then case when g % 2 = 0 then '00000000-0000-4000-8000-000000001611' else '00000000-0000-4000-8000-000000001612' end
         when 1 then null
         else case when g % 4 = 0 then null else '00000000-0000-4000-8000-000000001613' end
       end::uuid,
       date '2026-10-01' + (g % 61),
       case when g % 5 = 0 then 'Storage' else 'Virtual Machines' end,
       case when g % 7 = 0 then null else 'RG-' || (g % 3) end,
       case when g % 11 = 0 then null else 'westeurope' end,
       case when g % 13 = 0 then 'purchase' else 'usage' end,
       (g % 17) + 0.25,
       case when g % 2 = 0 then 'EUR' else 'USD' end,
       'f530-' || g
  from generate_series(1, 400) g;

-- Every grouping with every filter: identical rows, labels, amounts, counts and order.
create function public.cost_summary_mismatches_test() returns int language sql as $$
  select count(*)::int
    from unnest(array['day', 'month', 'client', 'subscription', 'resource_group', 'resource',
                      'service', 'region', 'project', 'environment', 'category', 'charge_type',
                      'total', 'unknown']) g
   cross join (values
     (null::uuid, null::uuid, null::uuid, null::uuid, null::text),
     ('00000000-0000-4000-8000-0000000016c1', null, null, null, null),
     (null, '00000000-0000-4000-8000-0000000016e2', null, null, null),
     (null, null, '00000000-0000-4000-8000-0000000016b1', null, null),
     (null, null, null, '00000000-0000-4000-8000-0000000016f1', null),
     (null, null, null, null, 'azure'),
     (null, null, null, null, 'aws')) f(cl, su, pr, en, pv)
   where array(select row(x.*)::text from public.cost_summary('00000000-0000-4000-8000-0000000016a0', '2026-09-01', '2026-12-31', g, f.cl, f.su, f.pr, f.en, f.pv) x)
         is distinct from
         array(select row(y.*)::text from public.cost_summary_v1_test('00000000-0000-4000-8000-0000000016a0', '2026-09-01', '2026-12-31', g, f.cl, f.su, f.pr, f.en, f.pv) y);
$$;
grant execute on function public.cost_summary_mismatches_test() to authenticated;

set local role authenticated;

select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000001601","role":"authenticated","aal":"aal2"}', true);
select is(public.cost_summary_mismatches_test(), 0, 'F-530: owner — identical results to the previous query for 98 groupings and filters');
select is(
  (select array_agg(distinct label order by label) from public.cost_summary('00000000-0000-4000-8000-0000000016a0', '2026-09-01', '2026-12-31', 'client')),
  array['Client A', 'Client B'],
  'F-530: owner sees both clients with their names');
select is(
  (select label from public.cost_summary('00000000-0000-4000-8000-0000000016a0', '2026-09-01', '2026-12-31', 'project')
    where key = '00000000-0000-4000-8000-0000000016b1' limit 1),
  'Project A',
  'F-530: project labels are looked up after aggregation');

select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000001602","role":"authenticated","aal":"aal2"}', true);
select is(public.cost_summary_mismatches_test(), 0, 'F-530: restricted finance member — identical results to the previous query');
select is(
  (select array_agg(distinct key) from public.cost_summary('00000000-0000-4000-8000-0000000016a0', '2026-09-01', '2026-12-31', 'client')),
  array['00000000-0000-4000-8000-0000000016c1'],
  'F-530: a member restricted to client A sees only client A');
select is(
  (select count(*)::int from public.cost_summary('00000000-0000-4000-8000-0000000016a0', '2026-09-01', '2026-12-31', 'subscription')
    where key = '00000000-0000-4000-8000-0000000016e2'),
  0,
  'F-530: and nothing of client B''s subscription');

select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000001603","role":"authenticated","aal":"aal2"}', true);
select is(public.cost_summary_mismatches_test(), 0, 'F-530: member without costs.view — identical (empty) results');
select is(
  (select count(*)::int from public.cost_summary('00000000-0000-4000-8000-0000000016a0', '2026-09-01', '2026-12-31', 'total')),
  0, 'F-530: a member without costs.view sees no costs');

select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000001604","role":"authenticated","aal":"aal2"}', true);
select is(
  (select count(*)::int from public.cost_summary('00000000-0000-4000-8000-0000000016a0', '2026-09-01', '2026-12-31', 'total')),
  0, 'F-530: a non-member sees no costs');
reset role;

select * from finish();
rollback;

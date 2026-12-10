-- pgTAP: least privilege for functions in the private schema (local-startup preflight,
-- 2026-12-08). No private function is executable by PUBLIC or anon; the functions that RLS
-- policies and the settings CHECK constraint call stay executable by the roles that need
-- them. The first assertion also catches a future private function whose migration forgets
-- to revoke the PostgreSQL default PUBLIC grant.
begin;
create extension if not exists pgtap with schema extensions;
select plan(11);

select is(
  (select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'private'
      and (p.proacl is null or exists (select 1 from aclexplode(p.proacl) a
                                        where a.grantee = 0 and a.privilege_type = 'EXECUTE'))),
  0, 'no private function is executable by PUBLIC');

select is(
  (select coalesce(string_agg(p.proname, ', '), '') from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'private' and has_function_privilege('anon', p.oid, 'execute')),
  '', 'anonymous callers can execute no private function');

-- Functions called by RLS policies run with the caller's privileges.
select cmp_ok(
  (select count(distinct m[1])::int
     from pg_policies, regexp_matches(coalesce(qual, '') || ' ' || coalesce(with_check, ''),
                                      'private\.([a-z_]+)\(', 'g') as m),
  '>=', 5, 'RLS policies call private functions (the next check is not vacuous)');
select is(
  (select coalesce(string_agg(distinct p.proname, ', '), '')
     from pg_policies pol,
          regexp_matches(coalesce(pol.qual, '') || ' ' || coalesce(pol.with_check, ''),
                         'private\.([a-z_]+)\(', 'g') as m
     join pg_proc p on p.proname = m[1]
     join pg_namespace n on n.oid = p.pronamespace and n.nspname = 'private'
    where not has_function_privilege('authenticated', p.oid, 'execute')),
  '', 'every private function used by an RLS policy is executable by signed-in users');

-- The settings CHECK constraint runs with the writer's privileges.
select ok(has_function_privilege('authenticated', 'private.valid_org_settings(jsonb)', 'execute')
      and has_function_privilege('authenticated', 'private.org_setting_int(jsonb, text[], integer, integer)', 'execute'),
  'signed-in users can run the settings validation used by the CHECK constraint');
select ok(has_function_privilege('service_role', 'private.valid_org_settings(jsonb)', 'execute')
      and has_function_privilege('service_role', 'private.org_setting_int(jsonb, text[], integer, integer)', 'execute'),
  'the server can run the settings validation');
select ok(not has_function_privilege('anon', 'private.valid_org_settings(jsonb)', 'execute')
      and not has_function_privilege('anon', 'private.org_setting_int(jsonb, text[], integer, integer)', 'execute'),
  'anonymous callers cannot run the settings validation');

-- Behaviour that depends on the grants is unchanged.
insert into auth.users (id, email) values ('00000000-0000-4000-8000-0000000018f1', 'pfg-owner@example.test');
-- Synthetic users accepted the current Terms (R2: organization data and joining need it).
insert into private.terms_acceptances (user_id, version, method)
select id, private.current_terms_version(), 'terms_screen' from auth.users
on conflict (user_id) do update set version = excluded.version;
insert into public.organizations (id, name) values ('00000000-0000-4000-8000-0000000018a1', 'Private grants');
insert into public.organization_members (organization_id, user_id, role)
  values ('00000000-0000-4000-8000-0000000018a1', '00000000-0000-4000-8000-0000000018f1', 'owner');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000018f1","role":"authenticated","aal":"aal2"}', true);
select lives_ok(
  $$ update public.organizations set settings = jsonb_set(settings, '{sync_interval_hours}', '12')
      where id = '00000000-0000-4000-8000-0000000018a1' $$,
  'an owner can still save valid settings (the CHECK runs as the owner)');
select is((select (settings ->> 'sync_interval_hours')::int from public.organizations
            where id = '00000000-0000-4000-8000-0000000018a1'), 12, 'and the settings are saved');
select throws_ok(
  $$ update public.organizations set settings = jsonb_set(settings, '{sync_interval_hours}', '"daily"')
      where id = '00000000-0000-4000-8000-0000000018a1' $$,
  '23514', null, 'invalid settings are still rejected by the CHECK constraint');
reset role;

set local role anon;
select throws_ok($$ select private.valid_org_settings('{}'::jsonb) $$, '42501', null,
  'an anonymous caller cannot call the settings validation');
reset role;

select * from finish();
rollback;

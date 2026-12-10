-- pgTAP: the current Terms must be accepted before organization data is visible or an
-- organization can be joined (R2, OD-03; A01-001, A02-002). Leaving stays possible.
begin;
create extension if not exists pgtap with schema extensions;
select plan(14);

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000026a1', 'accepted@example.test'),
  ('00000000-0000-4000-8000-0000000026a2', 'pending@example.test'),
  ('00000000-0000-4000-8000-0000000026a3', 'leaving@example.test');
insert into private.terms_acceptances (user_id, version, method) values
  ('00000000-0000-4000-8000-0000000026a1', private.current_terms_version(), 'terms_screen');
insert into public.organizations (id, name) values
  ('00000000-0000-4000-8000-0000000026c1', 'Gate Org');
insert into public.organizations (id, name, is_demo) values
  ('00000000-0000-4000-8000-0000000026c2', 'Gate Demo', true);
-- Added server-side (as an owner's invitation would be): allowed without the invitee's Terms.
insert into public.organization_members (organization_id, user_id, role) values
  ('00000000-0000-4000-8000-0000000026c1', '00000000-0000-4000-8000-0000000026a1', 'owner'),
  ('00000000-0000-4000-8000-0000000026c1', '00000000-0000-4000-8000-0000000026a2', 'viewer'),
  ('00000000-0000-4000-8000-0000000026c2', '00000000-0000-4000-8000-0000000026a2', 'owner'),
  ('00000000-0000-4000-8000-0000000026c1', '00000000-0000-4000-8000-0000000026a3', 'viewer');
select pass('a membership for a user without an acceptance can be added server-side');

create function pg_temp.as_user(uid text, aal text default 'aal2') returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated',
    'aal', aal, 'amr', json_build_array(
      json_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint),
      json_build_object('method', 'password', 'timestamp', extract(epoch from now())::bigint)))::text, true);
$$;
grant execute on function pg_temp.as_user(text, text) to authenticated;

select ok(not has_function_privilege('anon', 'private.terms_accepted()', 'execute'),
  'anon cannot call terms_accepted');
select ok(not has_function_privilege('anon', 'private.current_terms_version()', 'execute'),
  'anon cannot call current_terms_version');

set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-8000-0000000026a1');
select is((select count(*)::int from public.organizations
            where id = '00000000-0000-4000-8000-0000000026c1'), 1,
  'a member who accepted the current Terms sees the organization (aal2)');

select pg_temp.as_user('00000000-0000-4000-8000-0000000026a2');
select is((select count(*)::int from public.organizations
            where id in ('00000000-0000-4000-8000-0000000026c1', '00000000-0000-4000-8000-0000000026c2')), 0,
  'without the current Terms, neither the real nor the demo organization is visible (aal2)');
select is((select count(*)::int from public.organization_members
            where organization_id = '00000000-0000-4000-8000-0000000026c1'), 0,
  'nor its members');
select is(private.has_permission('00000000-0000-4000-8000-0000000026c1', 'org.view'), false,
  'permission helpers refuse');
select throws_ok($$ select public.create_organization('Not yet', 'msp', false) $$, '42501',
  'terms_not_accepted', 'creating an organization needs the current Terms');
select pg_temp.as_user('00000000-0000-4000-8000-0000000026a3');
select throws_ok($$ select public.create_organization('Not yet', 'msp', true) $$, '42501',
  'terms_not_accepted', 'creating a demo workspace needs them too');
reset role;

-- An acceptance of an earlier version does not count.
insert into private.terms_acceptances (user_id, version, method) values
  ('00000000-0000-4000-8000-0000000026a2', '2025-01-01', 'signup_checkbox');
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-8000-0000000026a2');
select is((select count(*)::int from public.organizations
            where id = '00000000-0000-4000-8000-0000000026c1'), 0,
  'an acceptance of an earlier version does not give access');

-- Deleting the account (which ends every membership) does not depend on the Terms.
select pg_temp.as_user('00000000-0000-4000-8000-0000000026a3');
select lives_ok($$ select public.delete_own_account('leaving@example.test') $$,
  'a member who has not accepted the current Terms can still delete their account');
reset role;
select is((select count(*)::int from public.organization_members
            where user_id = '00000000-0000-4000-8000-0000000026a3'), 0,
  'and their membership is gone');

-- Accepting gives access.
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-8000-0000000026a2');
select public.accept_terms(private.current_terms_version());
select is((select count(*)::int from public.organizations
            where id in ('00000000-0000-4000-8000-0000000026c1', '00000000-0000-4000-8000-0000000026c2')), 2,
  'after accepting, both organizations are visible');
reset role;

-- Server-side callers are not affected.
select is((select count(*)::int from public.organizations
            where id in ('00000000-0000-4000-8000-0000000026c1', '00000000-0000-4000-8000-0000000026c2')), 2,
  'the service role is not gated');

select * from finish();
rollback;

-- pgTAP: multi-factor authentication is enforced in the database (migration
-- 20261212000100_mfa_session_security). Organizations with real data need an aal2 token for
-- every role; demo workspaces and onboarding do not; sensitive changes need a TOTP
-- verification from the last 10 minutes; aal2 tokens of a downgraded session are refused.
begin;
create extension if not exists pgtap with schema extensions;
select plan(71);

-- Fixtures ---------------------------------------------------------------------------------
-- Real org ...23c1 with one member per role (users ...23a1-a6); demo org ...23c2 (owner a1 and
-- demo-only viewer a7); a8 has no organization yet.
insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000023a1', 'mfa-owner@example.test', 'x', now(), '{}'),
  ('00000000-0000-4000-8000-0000000023a2', 'mfa-admin@example.test', 'x', now(), '{}'),
  ('00000000-0000-4000-8000-0000000023a3', 'mfa-engineer@example.test', 'x', now(), '{}'),
  ('00000000-0000-4000-8000-0000000023a4', 'mfa-finance@example.test', 'x', now(), '{}'),
  ('00000000-0000-4000-8000-0000000023a5', 'mfa-security@example.test', 'x', now(), '{}'),
  ('00000000-0000-4000-8000-0000000023a6', 'mfa-viewer@example.test', 'x', now(), '{}'),
  ('00000000-0000-4000-8000-0000000023a7', 'mfa-demo@example.test', 'x', now(), '{}'),
  ('00000000-0000-4000-8000-0000000023a8', 'mfa-new@example.test', 'x', now(), '{}');
-- Synthetic users accepted the current Terms (R2: organization data and joining need it).
insert into private.terms_acceptances (user_id, version, method)
select id, private.current_terms_version(), 'terms_screen' from auth.users
on conflict (user_id) do update set version = excluded.version;
-- Session ...23eN belongs to user ...23aN and is aal2; ...23d1 is a1's aal1 session.
insert into auth.sessions (id, user_id, aal, created_at)
  select replace(u.id::text, '-0000000023a', '-0000000023e')::uuid, u.id, 'aal2', now() - interval '1 minute'
    from auth.users u where u.id::text like '00000000-0000-4000-8000-0000000023a_';
insert into auth.sessions (id, user_id, aal, created_at) values
  ('00000000-0000-4000-8000-0000000023d1', '00000000-0000-4000-8000-0000000023a1', 'aal1', now() - interval '1 minute');
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, secret, created_at, updated_at) values
  ('00000000-0000-4000-8000-0000000023f1', '00000000-0000-4000-8000-0000000023a1', 'Phone', 'totp',
   'verified', 'TEST_ONLY_NOT_A_SECRET', now(), now());
insert into public.organizations (id, name, is_demo) values
  ('00000000-0000-4000-8000-0000000023c1', 'MFA Real Org', false),
  ('00000000-0000-4000-8000-0000000023c2', 'MFA Demo Org', true);
insert into public.organization_members (organization_id, user_id, role) values
  ('00000000-0000-4000-8000-0000000023c1', '00000000-0000-4000-8000-0000000023a1', 'owner'),
  ('00000000-0000-4000-8000-0000000023c1', '00000000-0000-4000-8000-0000000023a2', 'admin'),
  ('00000000-0000-4000-8000-0000000023c1', '00000000-0000-4000-8000-0000000023a3', 'cloud_engineer'),
  ('00000000-0000-4000-8000-0000000023c1', '00000000-0000-4000-8000-0000000023a4', 'finance'),
  ('00000000-0000-4000-8000-0000000023c1', '00000000-0000-4000-8000-0000000023a5', 'security_analyst'),
  ('00000000-0000-4000-8000-0000000023c1', '00000000-0000-4000-8000-0000000023a6', 'viewer'),
  ('00000000-0000-4000-8000-0000000023c2', '00000000-0000-4000-8000-0000000023a1', 'owner'),
  ('00000000-0000-4000-8000-0000000023c2', '00000000-0000-4000-8000-0000000023a7', 'viewer');
insert into public.clients (id, organization_id, name) values
  ('00000000-0000-4000-8000-0000000023b1', '00000000-0000-4000-8000-0000000023c1', 'Real Client'),
  ('00000000-0000-4000-8000-0000000023b2', '00000000-0000-4000-8000-0000000023c2', 'Demo Client');
insert into public.cloud_connections (id, organization_id, client_id, provider, display_name, auth_method,
                                      external_tenant_id, application_id, status) values
  ('00000000-0000-4000-8000-000000002301', '00000000-0000-4000-8000-0000000023c1',
   '00000000-0000-4000-8000-0000000023b1', 'azure', 'Real tenant', 'service_principal',
   '00000000-0000-4000-8000-00000000aaaa', '00000000-0000-4000-8000-00000000bbbb', 'active');
insert into auth.audit_log_entries (instance_id, id, payload, created_at, ip_address) values
  ('00000000-0000-0000-0000-000000000000', gen_random_uuid(),
   '{"action":"login","actor_id":"00000000-0000-4000-8000-0000000023a1"}', now(), '192.0.2.1'),
  ('00000000-0000-0000-0000-000000000000', gen_random_uuid(),
   '{"action":"token_refreshed","actor_id":"00000000-0000-4000-8000-0000000023a1"}', now(), '192.0.2.1'),
  ('00000000-0000-0000-0000-000000000000', gen_random_uuid(),
   '{"action":"login","actor_id":"00000000-0000-4000-8000-0000000023a2"}', now(), '192.0.2.2');

-- Signs in as user ...23aN. aal2 tokens carry a TOTP verification `totp_age` seconds old.
create function pg_temp.as_user(n int, aal text default 'aal2', totp_age int default 0) returns void
language sql as $$
  select set_config('request.jwt.claims', json_build_object(
    'sub', '00000000-0000-4000-8000-0000000023a' || n, 'role', 'authenticated', 'aal', aal,
    'session_id', '00000000-0000-4000-8000-0000000023e' || n,
    'amr', case when aal = 'aal2'
                then json_build_array(
                       json_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint - totp_age),
                       json_build_object('method', 'password', 'timestamp', extract(epoch from now())::bigint - 7200))
                else json_build_array(json_build_object('method', 'password',
                       'timestamp', extract(epoch from now())::bigint)) end)::text, true);
$$;
grant execute on function pg_temp.as_user(int, text, int) to authenticated;

-- Rows of one organization visible to the caller across every table with organization_id.
create function pg_temp.visible_rows(p_org uuid) returns int language plpgsql as $$
declare
  t text;
  n int;
  total int := 0;
begin
  for t in
    select r.relname::text from pg_class r
      join pg_attribute a on a.attrelid = r.oid and a.attname = 'organization_id' and not a.attisdropped
     where r.relnamespace = 'public'::regnamespace and r.relkind = 'r'
       and has_table_privilege('authenticated', r.oid, 'select')
  loop
    execute format('select count(*)::int from public.%I where organization_id = $1', t) into n using p_org;
    total := total + n;
  end loop;
  return total + (select count(*)::int from public.organizations where id = p_org);
end;
$$;
grant execute on function pg_temp.visible_rows(uuid) to authenticated;

-- Configuration --------------------------------------------------------------------------------
select ok(not has_function_privilege('anon', 'public.mfa_status()', 'execute')
      and not has_function_privilege('anon', 'public.my_sessions()', 'execute')
      and not has_function_privilege('anon', 'public.my_security_activity(integer)', 'execute'),
  'anonymous callers cannot use the MFA and session functions');
select ok(not has_function_privilege('anon', 'private.mfa_satisfied(uuid)', 'execute')
      and not has_function_privilege('anon', 'private.mfa_recent(integer)', 'execute'),
  'anonymous callers cannot use the private MFA helpers');

-- aal1: no role sees anything of an organization with real data --------------------------------
set local role authenticated;
select pg_temp.as_user(1, 'aal1');
select is(pg_temp.visible_rows('00000000-0000-4000-8000-0000000023c1'), 0, 'owner at aal1: no rows of the real organization');
select is(public.current_permissions('00000000-0000-4000-8000-0000000023c1'), array[]::text[], 'owner at aal1: no permissions');
select pg_temp.as_user(2, 'aal1');
select is(pg_temp.visible_rows('00000000-0000-4000-8000-0000000023c1'), 0, 'admin at aal1: no rows');
select is(public.current_permissions('00000000-0000-4000-8000-0000000023c1'), array[]::text[], 'admin at aal1: no permissions');
select pg_temp.as_user(3, 'aal1');
select is(pg_temp.visible_rows('00000000-0000-4000-8000-0000000023c1'), 0, 'cloud engineer at aal1: no rows');
select is(public.current_permissions('00000000-0000-4000-8000-0000000023c1'), array[]::text[], 'cloud engineer at aal1: no permissions');
select pg_temp.as_user(4, 'aal1');
select is(pg_temp.visible_rows('00000000-0000-4000-8000-0000000023c1'), 0, 'finance at aal1: no rows');
select is(public.current_permissions('00000000-0000-4000-8000-0000000023c1'), array[]::text[], 'finance at aal1: no permissions');
select pg_temp.as_user(5, 'aal1');
select is(pg_temp.visible_rows('00000000-0000-4000-8000-0000000023c1'), 0, 'security analyst at aal1: no rows');
select is(public.current_permissions('00000000-0000-4000-8000-0000000023c1'), array[]::text[], 'security analyst at aal1: no permissions');
select pg_temp.as_user(6, 'aal1');
select is(pg_temp.visible_rows('00000000-0000-4000-8000-0000000023c1'), 0, 'viewer at aal1: no rows');
select is(public.current_permissions('00000000-0000-4000-8000-0000000023c1'), array[]::text[], 'viewer at aal1: no permissions');
select is((select count(*)::int from public.profiles where id <> '00000000-0000-4000-8000-0000000023a6'), 0,
  'viewer at aal1: no other member profiles');
select is((select count(*)::int from public.cost_summary('00000000-0000-4000-8000-0000000023c1', '2026-01-01', '2026-12-31', 'total')
            where amount is not null and amount <> 0), 0,
  'viewer at aal1: the cost RPC returns nothing');

-- aal2: each role gets exactly its own permissions -----------------------------------------------
select pg_temp.as_user(1);
select ok(pg_temp.visible_rows('00000000-0000-4000-8000-0000000023c1') > 0, 'owner at aal2 sees the organization');
select is(public.current_permissions('00000000-0000-4000-8000-0000000023c1'), private.role_permissions('owner'), 'owner at aal2: owner permissions');
select pg_temp.as_user(2);
select is(public.current_permissions('00000000-0000-4000-8000-0000000023c1'), private.role_permissions('admin'), 'admin at aal2: admin permissions');
select pg_temp.as_user(3);
select is(public.current_permissions('00000000-0000-4000-8000-0000000023c1'), private.role_permissions('cloud_engineer'), 'cloud engineer at aal2: its permissions');
select pg_temp.as_user(4);
select is(public.current_permissions('00000000-0000-4000-8000-0000000023c1'), private.role_permissions('finance'), 'finance at aal2: its permissions');
select pg_temp.as_user(5);
select is(public.current_permissions('00000000-0000-4000-8000-0000000023c1'), private.role_permissions('security_analyst'), 'security analyst at aal2: its permissions');
select pg_temp.as_user(6);
select is(public.current_permissions('00000000-0000-4000-8000-0000000023c1'), private.role_permissions('viewer'), 'viewer at aal2: viewer permissions');
select ok(pg_temp.visible_rows('00000000-0000-4000-8000-0000000023c1') > 0, 'viewer at aal2 sees the organization');
select is((select count(*)::int from public.profiles where id <> '00000000-0000-4000-8000-0000000023a6'), 5,
  'viewer at aal2: sees the other members'' profiles');

-- aal2 does not widen access: tenant isolation and RBAC are unchanged.
select pg_temp.as_user(7);
select is(pg_temp.visible_rows('00000000-0000-4000-8000-0000000023c1'), 0, 'aal2 does not open another tenant');
select pg_temp.as_user(6);
select is((select count(*)::int from public.cloud_connections), 1, 'the viewer reads connections');
update public.cloud_connections set display_name = 'Renamed' where id = '00000000-0000-4000-8000-000000002301';
select pg_temp.as_user(1);
select is((select display_name from public.cloud_connections where id = '00000000-0000-4000-8000-000000002301'),
  'Real tenant', 'aal2 does not give a viewer write access');

-- Demo workspaces and onboarding at aal1 ----------------------------------------------------------
select pg_temp.as_user(7, 'aal1');
select ok(pg_temp.visible_rows('00000000-0000-4000-8000-0000000023c2') > 0, 'demo workspaces stay readable at aal1');
select is(public.current_permissions('00000000-0000-4000-8000-0000000023c2'), private.role_permissions('viewer'),
  'demo workspace permissions at aal1');
select pg_temp.as_user(1, 'aal1');
select ok(pg_temp.visible_rows('00000000-0000-4000-8000-0000000023c2') > 0
      and pg_temp.visible_rows('00000000-0000-4000-8000-0000000023c1') = 0,
  'one aal1 token: the demo workspace is visible, the real organization is not');
select pg_temp.as_user(8, 'aal1');
select is((select mfa_required from public.mfa_status()), false, 'a new user without organizations does not need MFA yet');
select lives_ok($$ select public.create_organization('MFA New Org', 'msp', false) $$,
  'organizations can be created at aal1 (onboarding)');
select is((select mfa_required from public.mfa_status()), true, 'after that, MFA is required');
select is((select count(*)::int from public.organizations where name = 'MFA New Org'), 0,
  'and the new organization is only shown at aal2');
select pg_temp.as_user(8);
select is((select count(*)::int from public.organizations where name = 'MFA New Org'), 1,
  'at aal2 the creator sees it');

-- mfa_status ------------------------------------------------------------------------------------
select pg_temp.as_user(1, 'aal1');
select is((select row(aal, mfa_required, has_verified_factor, real_memberships)::text from public.mfa_status()),
  '(aal1,t,t,1)', 'mfa_status reports level, requirement, factor and memberships');
select pg_temp.as_user(6, 'aal1');
select is((select row(mfa_required, has_verified_factor)::text from public.mfa_status()), '(t,f)',
  'a viewer of a real organization must enroll');

-- Account data ------------------------------------------------------------------------------------
select pg_temp.as_user(1, 'aal1');
update public.profiles set full_name = 'Changed at aal1' where id = '00000000-0000-4000-8000-0000000023a1';
select throws_ok($$ select * from public.my_sessions() $$, '42501', 'mfa_required',
  'sessions are not listed at aal1 when MFA applies');
select throws_ok($$ select * from public.my_security_activity() $$, '42501', 'mfa_required',
  'security activity is not listed at aal1 when MFA applies');
select throws_ok($$ select * from public.account_deletion_check() $$, '42501', 'mfa_required',
  'the deletion check is not available at aal1 when MFA applies');
select throws_ok($$ insert into storage.objects (bucket_id, name, owner_id)
                    values ('avatars', '00000000-0000-4000-8000-0000000023a1/avatar-aaaaaaaa.png',
                            '00000000-0000-4000-8000-0000000023a1') $$, '42501', null,
  'profile pictures cannot be uploaded at aal1 when MFA applies');
select pg_temp.as_user(1);
select isnt((select full_name from public.profiles where id = '00000000-0000-4000-8000-0000000023a1'),
  'Changed at aal1', 'the profile is not changed at aal1 when MFA applies');
select is((select count(*)::int from public.my_sessions()), 2, 'at aal2 the user sees both own sessions');
select is((select id from public.my_sessions() where is_current), '00000000-0000-4000-8000-0000000023e1'::uuid,
  'and the current session is marked');
select is((select array_agg(action order by action) from public.my_security_activity()), array['login'],
  'security activity: own events only, token refreshes left out');
select pg_temp.as_user(7, 'aal1');
update public.profiles set full_name = 'Demo user' where id = '00000000-0000-4000-8000-0000000023a7';
reset role;
select is((select full_name from public.profiles where id = '00000000-0000-4000-8000-0000000023a7'),
  'Demo user', 'demo-only users manage their profile at aal1');

-- Step-up: sensitive changes need a TOTP verification from the last 10 minutes --------------------
set local role authenticated;
select pg_temp.as_user(1, 'aal2', 1200);
select throws_ok($$ update public.organization_members set role = 'finance'
                     where user_id = '00000000-0000-4000-8000-0000000023a6'
                       and organization_id = '00000000-0000-4000-8000-0000000023c1' $$,
  '42501', 'mfa_step_up_required', 'a role change needs a recent verification');
select throws_ok($$ update public.organization_members set role = 'owner'
                     where user_id = '00000000-0000-4000-8000-0000000023a2'
                       and organization_id = '00000000-0000-4000-8000-0000000023c1' $$,
  '42501', 'mfa_step_up_required', 'granting ownership needs a recent verification');
select throws_ok($$ delete from public.organization_members
                     where user_id = '00000000-0000-4000-8000-0000000023a6'
                       and organization_id = '00000000-0000-4000-8000-0000000023c1' $$,
  '42501', 'mfa_step_up_required', 'removing a member needs a recent verification');
select throws_ok($$ insert into public.organization_invitations (organization_id, email, role, token_hash, invited_by)
                    values ('00000000-0000-4000-8000-0000000023c1', 'invitee@example.test', 'viewer', encode(extensions.digest('mfa-inv', 'sha256'), 'hex'),
                            '00000000-0000-4000-8000-0000000023a1') $$,
  '42501', 'mfa_step_up_required', 'inviting needs a recent verification');
select throws_ok($$ insert into public.client_members (organization_id, client_id, user_id)
                    values ('00000000-0000-4000-8000-0000000023c1', '00000000-0000-4000-8000-0000000023b1',
                            '00000000-0000-4000-8000-0000000023a6') $$,
  '42501', 'mfa_step_up_required', 'changing client access needs a recent verification');
select throws_ok($$ select public.revoke_connection_access('00000000-0000-4000-8000-000000002301') $$,
  '42501', 'mfa_step_up_required', 'revoking an Azure credential needs a recent verification');
select throws_ok($$ select public.start_consent_connection('00000000-0000-4000-8000-0000000023b1', 'New', '00000000-0000-4000-8000-00000000cccc') $$,
  '42501', 'mfa_step_up_required', 'starting an Azure connection needs a recent verification');
select throws_ok($$ delete from public.cloud_connections where id = '00000000-0000-4000-8000-000000002301' $$,
  '42501', 'mfa_step_up_required', 'deleting a connection needs a recent verification');
select throws_ok($$ select public.delete_own_account('mfa-owner@example.test') $$,
  '42501', 'mfa_step_up_required', 'deleting the account needs a recent verification');
-- Own client access is no exception: an admin adding themselves to a client needs step-up too.
select pg_temp.as_user(2, 'aal2', 1200);
select throws_ok($$ insert into public.client_members (organization_id, client_id, user_id)
                    values ('00000000-0000-4000-8000-0000000023c1', '00000000-0000-4000-8000-0000000023b1',
                            '00000000-0000-4000-8000-0000000023a2') $$,
  '42501', 'mfa_step_up_required', 'granting yourself client access needs a recent verification');

-- Tokens that only look recent are not accepted.
select set_config('request.jwt.claims', json_build_object(
  'sub', '00000000-0000-4000-8000-0000000023a1', 'role', 'authenticated', 'aal', 'aal2',
  'amr', json_build_array(json_build_object('method', 'password', 'timestamp', extract(epoch from now())::bigint)))::text, true);
select ok(not private.mfa_recent(600), 'a fresh password sign-in is not a second-factor verification');
select set_config('request.jwt.claims', json_build_object(
  'sub', '00000000-0000-4000-8000-0000000023a1', 'role', 'authenticated', 'aal', 'aal1',
  'amr', json_build_array(json_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint)))::text, true);
select ok(not private.mfa_recent(600), 'an aal1 token is never recent enough');
select pg_temp.as_user(1, 'aal2', -3600);
select ok(not private.mfa_recent(600), 'a verification time in the future is refused');

-- With a recent verification the same changes go through.
select pg_temp.as_user(1, 'aal2', 30);
select lives_ok($$ update public.organization_members set role = 'finance'
                    where user_id = '00000000-0000-4000-8000-0000000023a6'
                      and organization_id = '00000000-0000-4000-8000-0000000023c1' $$,
  'with a recent verification, the owner changes a role');
select lives_ok($$ insert into public.organization_invitations (organization_id, email, role, token_hash, invited_by)
                   values ('00000000-0000-4000-8000-0000000023c1', 'invitee@example.test', 'viewer', encode(extensions.digest('mfa-inv', 'sha256'), 'hex'),
                           '00000000-0000-4000-8000-0000000023a1') $$,
  'and invites');
select lives_ok($$ select public.revoke_connection_access('00000000-0000-4000-8000-000000002301') $$,
  'and revokes an Azure credential');
-- A recent verification does not replace the permission check.
select pg_temp.as_user(6, 'aal2', 30);
select throws_ok($$ select public.revoke_connection_access('00000000-0000-4000-8000-000000002301') $$,
  '42501', 'Connection not found or not manageable', 'a recent verification does not give a viewer connections.manage');

-- Leaving a real organization needs aal2; leaving a demo workspace does not.
select pg_temp.as_user(4, 'aal1');
delete from public.organization_members
 where user_id = '00000000-0000-4000-8000-0000000023a4'
   and organization_id = '00000000-0000-4000-8000-0000000023c1';
reset role;
select is((select count(*)::int from public.organization_members
            where user_id = '00000000-0000-4000-8000-0000000023a4'), 1,
  'leaving a real organization needs aal2 (the membership is not visible at aal1)');
set local role authenticated;

-- Accepting an invitation (accept_invitation validates the token and email) needs no
-- verification, including the invited client access.
reset role;
select set_config('request.jwt.claims', '', true);
insert into public.organization_invitations
  (organization_id, email, role, client_access, client_ids, token_hash, invited_by)
values ('00000000-0000-4000-8000-0000000023c1', 'mfa-new@example.test', 'viewer', 'restricted',
        array['00000000-0000-4000-8000-0000000023b1']::uuid[],
        encode(extensions.digest('mfa-accept-token', 'sha256'), 'hex'),
        '00000000-0000-4000-8000-0000000023a1');
set local role authenticated;
select pg_temp.as_user(8, 'aal1');
select is((select outcome from public.accept_invitation('mfa-accept-token')), 'accepted',
  'an invitation is accepted at aal1 (before the invitee sets up an authenticator)');
reset role;
select is((select count(*)::int from public.client_members
            where user_id = '00000000-0000-4000-8000-0000000023a8'
              and client_id = '00000000-0000-4000-8000-0000000023b1'), 1,
  'and grants the invited client access without a step-up prompt');
set local role authenticated;

-- Downgraded sessions ---------------------------------------------------------------------------
select pg_temp.as_user(1);
select ok(private.jwt_session_active(), 'an aal2 token of an aal2 session passes');
select set_config('request.jwt.claims', json_build_object(
  'sub', '00000000-0000-4000-8000-0000000023a1', 'role', 'authenticated', 'aal', 'aal2',
  'session_id', '00000000-0000-4000-8000-0000000023d1')::text, true);
select ok(not private.jwt_session_active(),
  'an aal2 token of a session that is now aal1 (authenticator removed) is refused');
select set_config('request.jwt.claims', json_build_object(
  'sub', '00000000-0000-4000-8000-0000000023a1', 'role', 'authenticated', 'aal', 'aal1',
  'session_id', '00000000-0000-4000-8000-0000000023d1')::text, true);
select ok(private.jwt_session_active(), 'its aal1 token still passes (it can enroll again)');
reset role;

-- Service role (worker) is not affected.
select set_config('request.jwt.claims', '{"role":"service_role"}', true);
select ok(private.mfa_satisfied('00000000-0000-4000-8000-0000000023c1') and private.mfa_recent(600),
  'the service role is not subject to the user MFA gate');

select * from finish();
rollback;

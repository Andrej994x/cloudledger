-- pgTAP: R3a (A06-001, A06-003, OD-07, OD-13). Privileged work only for a live session;
-- maximum session age on every plan; sessions from before an email change get no data.
begin;
create extension if not exists pgtap with schema extensions;
select plan(30);

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000027a1', 'owner27@example.test'),
  ('00000000-0000-4000-8000-0000000027a2', 'other27@example.test');
insert into private.terms_acceptances (user_id, version, method)
select id, private.current_terms_version(), 'terms_screen' from auth.users
on conflict (user_id) do update set version = excluded.version;
insert into auth.sessions (id, user_id, created_at, aal) values
  ('00000000-0000-4000-8000-0000000027e1', '00000000-0000-4000-8000-0000000027a1', now() - interval '1 minute', 'aal2'),
  ('00000000-0000-4000-8000-0000000027e2', '00000000-0000-4000-8000-0000000027a1', now() - interval '8 days', 'aal2'),
  ('00000000-0000-4000-8000-0000000027e3', '00000000-0000-4000-8000-0000000027a1', now() - interval '1 minute', 'aal1'),
  ('00000000-0000-4000-8000-0000000027e4', '00000000-0000-4000-8000-0000000027a2', now() - interval '1 minute', 'aal2');

create function pg_temp.as_session(uid text, sid text, aal text default 'aal2') returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', uid, 'role', 'authenticated',
    'aal', aal, 'session_id', sid)::text, true);
$$;
grant execute on function pg_temp.as_session(text, text, text) to authenticated;

-- Privileges --------------------------------------------------------------------------------
select ok(not has_function_privilege('authenticated', 'private.lock_live_session(uuid, uuid, boolean)', 'execute'),
  'signed-in users cannot call lock_live_session');
select ok(not has_function_privilege('authenticated', 'private.session_live(uuid, uuid, boolean)', 'execute'),
  'signed-in users cannot call session_live');
select ok(not has_function_privilege('anon', 'public.current_session()', 'execute'), 'anon cannot call current_session');
select ok(not has_function_privilege('anon', 'public.reset_demo_workspace(uuid)', 'execute'), 'anon cannot reset a demo');
select ok(not has_function_privilege('authenticated', 'public.complete_consent_connection(text, uuid, text[], text, uuid)', 'execute'),
  'consent completion stays service-role only');
select hasnt_function('public', 'complete_consent_connection', array['text', 'uuid', 'text[]', 'text'],
  'the consent completion without a session is gone');
select hasnt_function('public', 'azure_consent_lookup', array['text', 'uuid'], 'the lookup without a session is gone');
select hasnt_function('public', 'azure_consent_begin', array['uuid', 'uuid', 'text', 'text'], 'begin without a session is gone');
select hasnt_function('public', 'azure_consent_verified', array['text', 'uuid', 'text', 'text', 'text[]', 'text'],
  'verified without a session is gone');

-- Maximum session age (OD-07) ---------------------------------------------------------------
select is(private.session_max_age(), interval '168 hours', 'the maximum session age is 7 days');
select ok(private.session_live('00000000-0000-4000-8000-0000000027e1', '00000000-0000-4000-8000-0000000027a1', true),
  'a fresh aal2 session is live');
select ok(not private.session_live('00000000-0000-4000-8000-0000000027e2', '00000000-0000-4000-8000-0000000027a1', false),
  'a session older than the maximum age is not live');
select ok(not private.session_live('00000000-0000-4000-8000-0000000027e3', '00000000-0000-4000-8000-0000000027a1', true),
  'an aal1 session is not live where aal2 is required');
select ok(private.session_live('00000000-0000-4000-8000-0000000027e3', '00000000-0000-4000-8000-0000000027a1', false),
  'but it is live where aal1 is enough');
select ok(not private.session_live('00000000-0000-4000-8000-0000000027e4', '00000000-0000-4000-8000-0000000027a1', false),
  'another user''s session never counts');

set local role authenticated;
select pg_temp.as_session('00000000-0000-4000-8000-0000000027a1', '00000000-0000-4000-8000-0000000027e2');
select ok(not private.jwt_session_active(), 'the Data API check refuses an over-age session');
select is((select count(*)::int from public.current_session()), 0, 'current_session: none for an over-age session');
select pg_temp.as_session('00000000-0000-4000-8000-0000000027a1', '00000000-0000-4000-8000-0000000027e1');
select ok(private.jwt_session_active(), 'the Data API check accepts a fresh session');
select is((select aal from public.current_session()), 'aal2', 'current_session reports the stored assurance level');
reset role;

-- Privileged steps re-check the session atomically (A06-001) --------------------------------
select throws_ok($$ select private.lock_live_session('00000000-0000-4000-8000-0000000027e3',
                     '00000000-0000-4000-8000-0000000027a1', true) $$, 'CL002', 'session_ended',
  'a downgraded session cannot do aal2 privileged work');
select throws_ok($$ select private.lock_live_session(null, '00000000-0000-4000-8000-0000000027a1', false) $$,
  'CL002', 'session_ended', 'no session, no privileged work');
select lives_ok($$ select private.lock_live_session('00000000-0000-4000-8000-0000000027e1',
                    '00000000-0000-4000-8000-0000000027a1', true) $$, 'a live aal2 session may');

-- Demo reset as the user (A06-003) -----------------------------------------------------------
insert into public.organizations (id, name, is_demo) values
  ('00000000-0000-4000-8000-0000000027c1', 'Demo 27', true),
  ('00000000-0000-4000-8000-0000000027c2', 'Real 27', false);
insert into public.organization_members (organization_id, user_id, role) values
  ('00000000-0000-4000-8000-0000000027c1', '00000000-0000-4000-8000-0000000027a1', 'owner'),
  ('00000000-0000-4000-8000-0000000027c2', '00000000-0000-4000-8000-0000000027a1', 'owner');

set local role authenticated;
select pg_temp.as_session('00000000-0000-4000-8000-0000000027a2', '00000000-0000-4000-8000-0000000027e4');
select throws_ok($$ select public.reset_demo_workspace('00000000-0000-4000-8000-0000000027c1') $$, '42501', null,
  'another user cannot reset the demo workspace');
select pg_temp.as_session('00000000-0000-4000-8000-0000000027a1', '00000000-0000-4000-8000-0000000027e2');
select throws_ok($$ select public.reset_demo_workspace('00000000-0000-4000-8000-0000000027c1') $$, 'CL002', 'session_ended',
  'an over-age session cannot reset it');
select pg_temp.as_session('00000000-0000-4000-8000-0000000027a1', '00000000-0000-4000-8000-0000000027e1');
select throws_ok($$ select public.reset_demo_workspace('00000000-0000-4000-8000-0000000027c2') $$, '42501', null,
  'a real organization is never deleted this way');
reset role;
select is((select count(*)::int from public.organizations
            where id in ('00000000-0000-4000-8000-0000000027c1', '00000000-0000-4000-8000-0000000027c2')), 2,
  'nothing was deleted by the refused calls');
set local role authenticated;
select pg_temp.as_session('00000000-0000-4000-8000-0000000027a1', '00000000-0000-4000-8000-0000000027e1');
select lives_ok($$ select public.reset_demo_workspace('00000000-0000-4000-8000-0000000027c1') $$,
  'the owner with a live session resets the demo workspace');
reset role;
select is((select count(*)::int from public.organizations where id = '00000000-0000-4000-8000-0000000027c1'), 0,
  'the demo workspace is gone');

-- Email change (OD-13) -----------------------------------------------------------------------
update auth.users set email = 'owner27-new@example.test' where id = '00000000-0000-4000-8000-0000000027a1';
select ok(not private.session_live('00000000-0000-4000-8000-0000000027e1', '00000000-0000-4000-8000-0000000027a1', false),
  'a session from before the email change is no longer live');
insert into auth.sessions (id, user_id, created_at, aal) values
  ('00000000-0000-4000-8000-0000000027e5', '00000000-0000-4000-8000-0000000027a1', clock_timestamp() + interval '1 second', 'aal1');
select ok(private.session_live('00000000-0000-4000-8000-0000000027e5', '00000000-0000-4000-8000-0000000027a1', false),
  'a session created after the change is live');

select * from finish();
rollback;

-- pgTAP: access tokens whose Auth session has ended are refused. A signed access token stays
-- valid until it expires; deleting the user or signing out deletes its `auth.sessions` row,
-- and the Data API pre-request check and the avatar Storage policies then refuse the token.
begin;
create extension if not exists pgtap with schema extensions;
select plan(20);

insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000022a1', 'session-live@example.test', 'x', now(), '{}'),
  ('00000000-0000-4000-8000-0000000022a2', 'session-other@example.test', 'x', now(), '{}');
insert into auth.sessions (id, user_id, not_after, created_at) values
  ('00000000-0000-4000-8000-0000000022e1', '00000000-0000-4000-8000-0000000022a1', null, now() - interval '2 minutes'),
  ('00000000-0000-4000-8000-0000000022e2', '00000000-0000-4000-8000-0000000022a2', null, now() - interval '2 minutes'),
  ('00000000-0000-4000-8000-0000000022e3', '00000000-0000-4000-8000-0000000022a1', now() - interval '1 minute', now() - interval '2 minutes');

create function pg_temp.claims(sub text, sid text, role text default 'authenticated') returns void
language sql as $$
  select set_config('request.jwt.claims',
    jsonb_strip_nulls(jsonb_build_object('sub', sub, 'role', role, 'session_id', sid))::text, true);
$$;
grant execute on function pg_temp.claims(text, text, text) to anon, authenticated;

-- Configuration ------------------------------------------------------------------------------
select ok((select 'pgrst.db_pre_request=public.check_request' = any(rolconfig)
             from pg_roles where rolname = 'authenticator'),
  'the Data API runs public.check_request before every request');
select ok((select prosecdef from pg_proc where oid = 'private.jwt_session_active()'::regprocedure),
  'the session check reads auth.sessions as its owner');
select ok(not has_function_privilege('anon', 'private.jwt_session_active()', 'execute'),
  'anon cannot call the private session check');
select ok(has_function_privilege('authenticated', 'public.check_request()', 'execute')
      and has_function_privilege('service_role', 'public.check_request()', 'execute')
      and not has_function_privilege('anon', 'public.check_request()', 'execute'),
  'signed-in and service requests run the check; anon has no Data API access at all');

-- Which tokens pass ---------------------------------------------------------------------------
set local role authenticated;
select pg_temp.claims('00000000-0000-4000-8000-0000000022a1', '00000000-0000-4000-8000-0000000022e1');
select ok(private.jwt_session_active(), 'a token whose session exists passes');
select lives_ok($$ select public.check_request() $$, 'the pre-request check lets it through');

select pg_temp.claims('00000000-0000-4000-8000-0000000022a1', null);
select ok(not private.jwt_session_active(), 'an authenticated token without session_id is refused');
select pg_temp.claims('00000000-0000-4000-8000-0000000022a1', 'not-a-uuid');
select ok(not private.jwt_session_active(), 'a malformed session_id is refused');
select pg_temp.claims('00000000-0000-4000-8000-0000000022a1', '00000000-0000-4000-8000-0000000022e2');
select ok(not private.jwt_session_active(), 'another user''s session does not count');
select pg_temp.claims('00000000-0000-4000-8000-0000000022a1', '00000000-0000-4000-8000-0000000022e3');
select ok(not private.jwt_session_active(), 'a session past its not_after time is refused');
select pg_temp.claims('00000000-0000-4000-8000-0000000022a1', '00000000-0000-4000-8000-0000000022e9');
select ok(not private.jwt_session_active(), 'a session that no longer exists is refused');
select throws_ok($$ select public.check_request() $$, 'PGRST',
  '{"code" : "session_ended", "message" : "Your session has ended. Sign in again."}',
  'the pre-request check answers session_ended');
reset role;

select pg_temp.claims(null, null, 'anon');
select ok(private.jwt_session_active(), 'tokens without the authenticated role are not session-checked');
select pg_temp.claims(null, null, 'service_role');
select ok(private.jwt_session_active(), 'service-role requests pass');

-- Signing out and deleting the user -------------------------------------------------------------
delete from auth.sessions where id = '00000000-0000-4000-8000-0000000022e2';
set local role authenticated;
select pg_temp.claims('00000000-0000-4000-8000-0000000022a2', '00000000-0000-4000-8000-0000000022e2');
select ok(not private.jwt_session_active(), 'a signed-out session is refused');
reset role;

delete from auth.users where id = '00000000-0000-4000-8000-0000000022a1';
select is((select count(*)::int from auth.sessions
            where user_id = '00000000-0000-4000-8000-0000000022a1'), 0,
  'deleting a user deletes its sessions');
set local role authenticated;
select pg_temp.claims('00000000-0000-4000-8000-0000000022a1', '00000000-0000-4000-8000-0000000022e1');
select ok(not private.jwt_session_active(), 'a deleted user''s token is refused');

-- Storage: the avatar policies apply the same check --------------------------------------------
select throws_ok($$ insert into storage.objects (bucket_id, name, owner_id)
  values ('avatars', '00000000-0000-4000-8000-0000000022a1/avatar-abcdefgh1234.webp',
          '00000000-0000-4000-8000-0000000022a1') $$, '42501', null,
  'a deleted user cannot upload a picture with an old token (no user can since R4)');
reset role;
insert into auth.sessions (id, user_id, created_at) values
  ('00000000-0000-4000-8000-0000000022e4', '00000000-0000-4000-8000-0000000022a2', now() - interval '1 minute');
set local role authenticated;
select pg_temp.claims('00000000-0000-4000-8000-0000000022a2', '00000000-0000-4000-8000-0000000022e4');
reset role;
insert into storage.objects (bucket_id, name, owner_id)
  values ('avatars', '00000000-0000-4000-8000-0000000022a2/avatar-abcdefgh1234.webp', null);
set local role authenticated;
select pg_temp.claims('00000000-0000-4000-8000-0000000022a2', '00000000-0000-4000-8000-0000000022e4');
select ok(private.jwt_session_active(), 'an active session passes the Storage check');
select is((select count(*)::int from storage.objects where bucket_id = 'avatars'
            and name like '00000000-0000-4000-8000-0000000022a2/%'), 1,
  'and reads it back');
reset role;

select * from finish();
rollback;

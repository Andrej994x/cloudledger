-- pgTAP: Phase 6 authentication hardening (migration 20261213000100_auth_hardening).
-- Per-account throttling hooks (temporary, enumeration-safe, never counted while paused),
-- who may call them, security events, rate-limit denials, the database invitation limit and
-- signing out one session.
begin;
create extension if not exists pgtap with schema extensions;
select plan(48);

-- Fixtures ---------------------------------------------------------------------------------
insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000024a1', 'harden-owner@example.test', 'x', now(), '{}'),
  ('00000000-0000-4000-8000-0000000024a2', 'harden-other@example.test', 'x', now(), '{}'),
  ('00000000-0000-4000-8000-0000000024a3', 'harden-mfa@example.test', 'x', now(), '{}');
-- Synthetic users accepted the current Terms (R2: organization data and joining need it).
insert into private.terms_acceptances (user_id, version, method)
select id, private.current_terms_version(), 'terms_screen' from auth.users
on conflict (user_id) do update set version = excluded.version;
insert into auth.sessions (id, user_id, aal) values
  ('00000000-0000-4000-8000-0000000024e1', '00000000-0000-4000-8000-0000000024a1', 'aal1'),
  ('00000000-0000-4000-8000-0000000024e2', '00000000-0000-4000-8000-0000000024a1', 'aal1'),
  ('00000000-0000-4000-8000-0000000024e3', '00000000-0000-4000-8000-0000000024a2', 'aal1'),
  ('00000000-0000-4000-8000-0000000024e4', '00000000-0000-4000-8000-0000000024a3', 'aal1');
insert into auth.refresh_tokens (instance_id, token, user_id, session_id, revoked) values
  ('00000000-0000-0000-0000-000000000000', 'TEST_ONLY_refresh_e2', '00000000-0000-4000-8000-0000000024a1',
   '00000000-0000-4000-8000-0000000024e2', false);
-- a3 has a verified authenticator and a real organization: two-step verification applies.
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, secret, created_at, updated_at) values
  ('00000000-0000-4000-8000-0000000024f3', '00000000-0000-4000-8000-0000000024a3', 'Phone', 'totp',
   'verified', 'TEST_ONLY_NOT_A_SECRET', now(), now());
insert into public.organizations (id, name, is_demo) values
  ('00000000-0000-4000-8000-0000000024c1', 'Hardening Org', true),
  ('00000000-0000-4000-8000-0000000024c3', 'Hardening Real Org', false);
insert into public.organization_members (organization_id, user_id, role) values
  ('00000000-0000-4000-8000-0000000024c1', '00000000-0000-4000-8000-0000000024a1', 'owner'),
  ('00000000-0000-4000-8000-0000000024c3', '00000000-0000-4000-8000-0000000024a3', 'owner');

create function pg_temp.claims(sub text, sid text, aal text default 'aal1') returns void
language sql as $$
  select set_config('request.jwt.claims', json_build_object(
    'sub', sub, 'role', 'authenticated', 'aal', aal, 'session_id', sid,
    'amr', case when aal = 'aal2'
                then json_build_array(
                       json_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint),
                       json_build_object('method', 'password', 'timestamp', extract(epoch from now())::bigint))
                else json_build_array(json_build_object('method', 'password',
                       'timestamp', extract(epoch from now())::bigint)) end)::text, true);
$$;
grant execute on function pg_temp.claims(text, text, text) to authenticated;

create function pg_temp.pwd(uid text, valid boolean) returns jsonb language sql as $$
  select private.password_verification_attempt(
    jsonb_build_object('user_id', uid, 'valid', valid));
$$;
create function pg_temp.mfa(uid text, valid boolean) returns jsonb language sql as $$
  select private.mfa_verification_attempt(jsonb_build_object(
    'user_id', uid, 'valid', valid, 'factor_id', '00000000-0000-4000-8000-0000000024f3',
    'factor_type', 'totp'));
$$;
create function pg_temp.events(uid text, k text) returns bigint language sql as $$
  select count(*) from private.security_events where user_id = uid::uuid and kind = k;
$$;

-- Who may call the hooks ---------------------------------------------------------------------
select ok(has_function_privilege('supabase_auth_admin', 'private.password_verification_attempt(jsonb)', 'execute'),
  'Supabase Auth may call the password hook');
select ok(has_function_privilege('supabase_auth_admin', 'private.mfa_verification_attempt(jsonb)', 'execute'),
  'Supabase Auth may call the MFA hook');
select ok(not has_function_privilege('authenticated', 'private.password_verification_attempt(jsonb)', 'execute')
      and not has_function_privilege('anon', 'private.password_verification_attempt(jsonb)', 'execute'),
  'clients cannot call the password hook (could clear or forge failures)');
select ok(not has_function_privilege('authenticated', 'private.mfa_verification_attempt(jsonb)', 'execute')
      and not has_function_privilege('anon', 'private.mfa_verification_attempt(jsonb)', 'execute'),
  'clients cannot call the MFA hook');
select ok(not has_table_privilege('authenticated', 'private.security_events', 'select')
      and not has_table_privilege('authenticated', 'private.security_events', 'insert')
      and not has_table_privilege('anon', 'private.security_events', 'select')
      and not has_table_privilege('supabase_auth_admin', 'private.security_events', 'select'),
  'security events are not readable or writable by clients (or directly by Supabase Auth)');
select is((select prosecdef from pg_proc where oid = 'private.password_verification_attempt(jsonb)'::regprocedure),
  true, 'the password hook is security definer');
select ok((select proconfig::text from pg_proc where oid = 'private.mfa_verification_attempt(jsonb)'::regprocedure) like '%search_path=%',
  'the MFA hook pins its search_path');
select is(private.auth_throttle_policy(),
  '{"window_seconds": 900, "mfa_max_failures": 5, "password_max_failures": 10}'::jsonb,
  'throttling policy: 10 passwords / 5 codes per 15 minutes');

-- Password hook ----------------------------------------------------------------------------
select is(pg_temp.pwd('00000000-0000-4000-8000-0000000024a2', true), '{"decision": "continue"}'::jsonb,
  'a correct password continues');
select is((select count(*) from (select pg_temp.pwd('00000000-0000-4000-8000-0000000024a2', false)
                                  from generate_series(1, 9)) x), 9::bigint, 'nine wrong passwords');
select is(pg_temp.pwd('00000000-0000-4000-8000-0000000024a2', false), '{"decision": "continue"}'::jsonb,
  'the tenth wrong password is still answered normally (Supabase Auth reports it as wrong)');
select is(pg_temp.events('00000000-0000-4000-8000-0000000024a2', 'password_failed'), 10::bigint,
  'each wrong password is recorded');
select is(pg_temp.pwd('00000000-0000-4000-8000-0000000024a2', true),
  '{"message": "Invalid login credentials", "decision": "reject", "should_logout_user": false}'::jsonb,
  'after ten failures even the correct password is refused, with the wrong-password wording');
select is(pg_temp.pwd('00000000-0000-4000-8000-0000000024a2', false) ->> 'decision', 'reject',
  'wrong passwords stay refused while paused');
select is(pg_temp.events('00000000-0000-4000-8000-0000000024a2', 'password_failed'), 10::bigint,
  'attempts while paused are not counted (the pause cannot be extended without new failures)');
select is(pg_temp.events('00000000-0000-4000-8000-0000000024a2', 'password_throttled'), 1::bigint,
  'the pause is recorded once per minute');
select ok((select bool_and(detail = '{}'::jsonb or not (detail ?| array['password', 'email', 'ip']))
             from private.security_events where user_id = '00000000-0000-4000-8000-0000000024a2'),
  'events store no password, email or IP address');
-- The pause is temporary: failures older than the window no longer count.
update private.security_events set occurred_at = now() - interval '16 minutes'
 where user_id = '00000000-0000-4000-8000-0000000024a2' and kind = 'password_failed';
select is(pg_temp.pwd('00000000-0000-4000-8000-0000000024a2', true), '{"decision": "continue"}'::jsonb,
  'the pause ends after 15 minutes (no permanent lockout)');
-- A successful sign-in clears earlier failures.
select pg_temp.pwd('00000000-0000-4000-8000-0000000024a1', false) from generate_series(1, 9);
select pg_temp.pwd('00000000-0000-4000-8000-0000000024a1', true);
select is((select count(*) from private.security_events
            where user_id = '00000000-0000-4000-8000-0000000024a1' and kind = 'password_failed' and not cleared),
  0::bigint, 'a correct password clears the failure count');
select is(pg_temp.pwd('00000000-0000-4000-8000-0000000024a1', false), '{"decision": "continue"}'::jsonb,
  'so one more typo after a successful sign-in does not pause the account');
select is(private.password_verification_attempt('{"valid": false}'::jsonb), '{"decision": "continue"}'::jsonb,
  'an event without a user is passed through');

-- MFA hook ---------------------------------------------------------------------------------
select pg_temp.mfa('00000000-0000-4000-8000-0000000024a3', false) from generate_series(1, 4);
select is(pg_temp.mfa('00000000-0000-4000-8000-0000000024a3', false), '{"decision": "continue"}'::jsonb,
  'five wrong codes are answered normally');
select is(pg_temp.mfa('00000000-0000-4000-8000-0000000024a3', true),
  '{"error": {"message": "Too many incorrect codes. Wait 15 minutes and try again.", "http_code": 429}}'::jsonb,
  'after five wrong codes even a correct code is refused with 429');
select is(pg_temp.events('00000000-0000-4000-8000-0000000024a3', 'mfa_failed'), 5::bigint,
  'refused codes while paused are not counted');
select is((select detail from private.security_events
            where user_id = '00000000-0000-4000-8000-0000000024a3' and kind = 'mfa_failed' limit 1),
  '{"factor_type": "totp"}'::jsonb, 'an MFA failure records only the factor type, never the code');
update private.security_events set occurred_at = now() - interval '16 minutes'
 where user_id = '00000000-0000-4000-8000-0000000024a3' and kind = 'mfa_failed';
select is(pg_temp.mfa('00000000-0000-4000-8000-0000000024a3', true), '{"decision": "continue"}'::jsonb,
  'code entry resumes after 15 minutes');

-- Rate-limit denials -----------------------------------------------------------------------
select ok(private.rate_limit_hit('pgtap_probe:24', 2, 3600) and private.rate_limit_hit('pgtap_probe:24', 2, 3600),
  'within the limit');
select ok(not private.rate_limit_hit('pgtap_probe:24', 2, 3600) and not private.rate_limit_hit('pgtap_probe:24', 2, 3600),
  'over the limit');
select is((select count(*) from private.security_events where kind = 'rate_limited'
            and detail ->> 'action' = 'pgtap_probe'), 1::bigint,
  'only the first denial of a window is recorded');

-- Invitation limit (every insert path) -----------------------------------------------------
select ok(exists (select 1 from pg_trigger where tgname = 'invitation_rate_limit'
                   and tgrelid = 'public.organization_invitations'::regclass and not tgisinternal),
  'organization_invitations has the rate-limit trigger');
-- An owner with a fresh authenticator code (inviting needs step-up).
select pg_temp.claims('00000000-0000-4000-8000-0000000024a1', '00000000-0000-4000-8000-0000000024e1', 'aal2');
set local role authenticated;
select lives_ok($$
  insert into public.organization_invitations (organization_id, email, role, token_hash, invited_by, expires_at)
  select '00000000-0000-4000-8000-0000000024c1', 'invitee' || g || '@example.test', 'viewer',
         md5('TEST_ONLY_' || g) || md5('x' || g), '00000000-0000-4000-8000-0000000024a1', now() + interval '7 days'
    from generate_series(1, 30) g
$$, 'thirty invitations in an hour are accepted (direct Data API insert)');
-- R5 (A07-001): refused without an exception, so the event is not rolled back with it.
select lives_ok($$
  insert into public.organization_invitations (organization_id, email, role, token_hash, invited_by, expires_at)
  values ('00000000-0000-4000-8000-0000000024c1', 'invitee31@example.test', 'viewer',
          md5('TEST_ONLY_31') || md5('x31'), '00000000-0000-4000-8000-0000000024a1', now() + interval '7 days')
$$, 'the 31st invitation in an hour is refused without an exception, also without the endpoint');
reset role;
select is((select count(*)::int from public.organization_invitations
            where organization_id = '00000000-0000-4000-8000-0000000024c1'), 30,
  'the refused invitation was not stored');
select is((select count(*)::int from private.security_events
            where user_id = '00000000-0000-4000-8000-0000000024a1' and kind = 'rate_limited'
              and detail ->> 'action' = 'invite_create'), 1,
  'the refusal is recorded as a security event in the same statement (A07-001)');

-- Signing out one session ------------------------------------------------------------------
select ok(has_function_privilege('authenticated', 'public.revoke_my_session(uuid)', 'execute')
      and not has_function_privilege('anon', 'public.revoke_my_session(uuid)', 'execute'),
  'revoke_my_session is for signed-in users only');
select pg_temp.claims('00000000-0000-4000-8000-0000000024a1', '00000000-0000-4000-8000-0000000024e1');
set local role authenticated;
select is(public.revoke_my_session('00000000-0000-4000-8000-0000000024e3'), false,
  'another user''s session cannot be signed out');
select throws_ok($$ select public.revoke_my_session('00000000-0000-4000-8000-0000000024e1') $$,
  '22023', 'current_session', 'the current session is not revoked this way');
select is(public.revoke_my_session('00000000-0000-4000-8000-0000000024e2'), true,
  'an own other session is signed out');
select is(public.revoke_my_session('00000000-0000-4000-8000-0000000024e2'), false,
  'a second revocation reports that it had already ended');
reset role;
select ok(not exists (select 1 from auth.sessions where id = '00000000-0000-4000-8000-0000000024e2'),
  'the session row is gone (public.check_request refuses its access token)');
select ok(not exists (select 1 from auth.refresh_tokens where session_id = '00000000-0000-4000-8000-0000000024e2'),
  'its refresh tokens are gone, so it cannot be refreshed');
select ok(exists (select 1 from auth.sessions where id = '00000000-0000-4000-8000-0000000024e3'),
  'the other user''s session is untouched');
select is(pg_temp.events('00000000-0000-4000-8000-0000000024a1', 'session_revoked'), 1::bigint,
  'the revocation is a security event');
-- With two-step verification, an aal1 session cannot sign out other sessions.
select pg_temp.claims('00000000-0000-4000-8000-0000000024a3', '00000000-0000-4000-8000-0000000024e4');
set local role authenticated;
select throws_ok($$ select public.revoke_my_session('00000000-0000-4000-8000-0000000024e1') $$,
  '42501', 'mfa_required', 'an unverified (aal1) session of an MFA account cannot revoke sessions');
reset role;
select pg_temp.claims(null, null);
set local role anon;
select throws_ok($$ select public.revoke_my_session('00000000-0000-4000-8000-0000000024e1') $$,
  '42501', null, 'anonymous callers cannot revoke sessions');
reset role;

-- Security activity --------------------------------------------------------------------------
select pg_temp.claims('00000000-0000-4000-8000-0000000024a2', '00000000-0000-4000-8000-0000000024e3');
set local role authenticated;
select ok((select count(*) from public.my_security_activity(100) where action = 'password_failed') = 10
      and exists (select 1 from public.my_security_activity(100) where action = 'password_throttled'),
  'the user sees their failed and paused sign-ins');
select is((select count(*) from public.my_security_activity(100) where action = 'session_revoked'), 0::bigint,
  'and never another user''s events');
reset role;

-- Retention --------------------------------------------------------------------------------
update private.security_events set occurred_at = now() - interval '91 days'
 where user_id = '00000000-0000-4000-8000-0000000024a2';
select public.apply_retention();
select is(pg_temp.events('00000000-0000-4000-8000-0000000024a2', 'password_failed'), 0::bigint,
  'security events older than 90 days are deleted');

select * from finish();
rollback;

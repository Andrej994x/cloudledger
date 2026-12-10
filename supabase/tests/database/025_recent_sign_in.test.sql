-- pgTAP (R1, OD-09 / A02-003): account deletion without MFA accepts only a recent password or
-- emailed-code sign-in (`amr` method `password` or `otp`), not a recent Google sign-in.
begin;
create extension if not exists pgtap with schema extensions;
select plan(12);

insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-4000-8000-0000000025a1', 'r1-google@example.test', now());

create function pg_temp.claims(amr jsonb) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object(
    'sub', '00000000-0000-4000-8000-0000000025a1', 'role', 'authenticated', 'aal', 'aal1',
    'session_id', '00000000-0000-4000-8000-0000000025e1', 'amr', amr)::text, true);
$$;
grant execute on function pg_temp.claims(jsonb) to authenticated;
create function pg_temp.entry(method text, age int) returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object('method', method,
    'timestamp', extract(epoch from now())::bigint - age));
$$;
grant execute on function pg_temp.entry(text, int) to authenticated;

select ok(not has_function_privilege('anon', 'private.recent_sign_in(integer)', 'execute'),
  'anonymous callers cannot run recent_sign_in');

set local role authenticated;
select pg_temp.claims(pg_temp.entry('password', 30));
select ok(private.recent_sign_in(600), 'a password sign-in 30 s ago counts');
select pg_temp.claims(pg_temp.entry('otp', 30));
select ok(private.recent_sign_in(600), 'an emailed-code sign-in 30 s ago counts');
select pg_temp.claims(pg_temp.entry('oauth', 30));
select ok(not private.recent_sign_in(600), 'a Google sign-in 30 s ago does not count');
select pg_temp.claims(pg_temp.entry('totp', 30));
select ok(not private.recent_sign_in(600), 'an authenticator code alone is not a sign-in method here');
select pg_temp.claims(pg_temp.entry('password', 900));
select ok(not private.recent_sign_in(600), 'a password sign-in 15 minutes ago does not count');
select pg_temp.claims(pg_temp.entry('otp', -600));
select ok(not private.recent_sign_in(600), 'a timestamp in the future does not count');
select pg_temp.claims(jsonb_build_array(jsonb_build_object('method', 'password', 'timestamp', 'now')));
select ok(not private.recent_sign_in(600), 'a non-numeric timestamp does not count');
select pg_temp.claims(pg_temp.entry('oauth', 10) || pg_temp.entry('password', 3600));
select ok(not private.recent_sign_in(600), 'a recent Google sign-in does not refresh an old password sign-in');
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-0000000025a1","role":"authenticated","aal":"aal1","session_id":"00000000-0000-4000-8000-0000000025e1"}', true);
select ok(not private.recent_sign_in(600), 'a token without amr does not count');

select pg_temp.claims(pg_temp.entry('oauth', 30));
select throws_ok($$ select public.delete_own_account('r1-google@example.test') $$, '42501',
  'reauthentication_required', 'a recent Google sign-in does not confirm a deletion');
reset role;
select is((select count(*)::int from auth.users where id = '00000000-0000-4000-8000-0000000025a1'), 1,
  'the account is still there');

select * from finish();
rollback;

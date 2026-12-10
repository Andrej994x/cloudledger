-- pgTAP: Account & profile settings (Phase 3) — profile pictures in the private `avatars`
-- bucket, the profile email following Auth, the caller's sign-in methods, and account
-- deletion with reauthentication and last-owner protection.
begin;
create extension if not exists pgtap with schema extensions;
select plan(44);

-- Fixtures ---------------------------------------------------------------------------------
-- a1: only member and owner of Solo Org       a2: only owner of Shared Org (a3 is a member)
-- a4, a5: both owners of Co Org                a6: Google-only (no password)
insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000021a1', 'solo@example.test', 'x', now(), '{}'),
  ('00000000-0000-4000-8000-0000000021a2', 'lastowner@example.test', 'x', now(), '{}'),
  ('00000000-0000-4000-8000-0000000021a3', 'member@example.test', 'x', now(), '{}'),
  ('00000000-0000-4000-8000-0000000021a4', 'coowner@example.test', 'x', now(), '{}'),
  ('00000000-0000-4000-8000-0000000021a5', 'otherowner@example.test', 'x', now(), '{}'),
  ('00000000-0000-4000-8000-0000000021a6', 'google@example.test', null, now(), '{}');
-- Synthetic users accepted the current Terms (R2: organization data and joining need it).
insert into private.terms_acceptances (user_id, version, method)
select id, private.current_terms_version(), 'terms_screen' from auth.users
on conflict (user_id) do update set version = excluded.version;
insert into auth.identities (provider_id, user_id, identity_data, provider) values
  ('00000000-0000-4000-8000-0000000021a1', '00000000-0000-4000-8000-0000000021a1', '{"sub":"a1"}', 'email'),
  ('google-a6', '00000000-0000-4000-8000-0000000021a6', '{"sub":"google-a6"}', 'google');
-- One Auth session per user (id ...21eN for user ...21aN): the avatar policies require the
-- token's session to exist (migration 20261211000200, test 022).
insert into auth.sessions (id, user_id, aal, created_at)
  select replace(u.id::text, '-0000000021a', '-0000000021e')::uuid, u.id, 'aal2', now() - interval '1 minute'
    from auth.users u where u.id::text like '00000000-0000-4000-8000-0000000021a_';
insert into public.organizations (id, name) values
  ('00000000-0000-4000-8000-0000000021c1', 'Solo Org'),
  ('00000000-0000-4000-8000-0000000021c2', 'Shared Org'),
  ('00000000-0000-4000-8000-0000000021c3', 'Co Org');
insert into public.organization_members (organization_id, user_id, role) values
  ('00000000-0000-4000-8000-0000000021c1', '00000000-0000-4000-8000-0000000021a1', 'owner'),
  ('00000000-0000-4000-8000-0000000021c2', '00000000-0000-4000-8000-0000000021a2', 'owner'),
  ('00000000-0000-4000-8000-0000000021c2', '00000000-0000-4000-8000-0000000021a3', 'viewer'),
  ('00000000-0000-4000-8000-0000000021c3', '00000000-0000-4000-8000-0000000021a4', 'owner'),
  ('00000000-0000-4000-8000-0000000021c3', '00000000-0000-4000-8000-0000000021a5', 'owner');

-- Signs in as `uid`, authenticated `age` seconds ago (the access token's `amr` timestamp).
-- Members of organizations with real data use aal2 tokens (TOTP verified `age` seconds ago,
-- migration 20261212000100); `aal1` signs in with the password only.
create function pg_temp.as_user(uid text, age int default 0, aal text default 'aal2') returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object(
    'sub', uid, 'role', 'authenticated', 'aal', aal,
    'session_id', replace(uid, '-0000000021a', '-0000000021e'),
    'amr', case when aal = 'aal2'
                then json_build_array(
                       json_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint - age),
                       json_build_object('method', 'password', 'timestamp', extract(epoch from now())::bigint - age))
                else json_build_array(json_build_object('method', 'password',
                       'timestamp', extract(epoch from now())::bigint - age)) end)::text, true);
$$;
grant execute on function pg_temp.as_user(text, int, text) to authenticated;

-- Bucket -------------------------------------------------------------------------------------
select is((select public from storage.buckets where id = 'avatars'), false,
  'the avatars bucket is private');
select is((select file_size_limit from storage.buckets where id = 'avatars'), 2097152::bigint,
  'the avatars bucket limits files to 2 MiB');
select is((select allowed_mime_types from storage.buckets where id = 'avatars'),
  array['image/png', 'image/jpeg', 'image/webp'], 'the avatars bucket accepts PNG, JPEG and WebP only');
select is((select count(*)::int from pg_policies where schemaname = 'storage' and tablename = 'objects'
            and policyname like 'avatars_%' and cmd = 'UPDATE'), 0,
  'there is no update policy: pictures are never overwritten');
select is((select count(*)::int from pg_policies where schemaname = 'storage' and tablename = 'objects'
            and policyname like 'avatars_%' and 'anon' = any(roles)), 0,
  'anonymous visitors have no access to pictures');

-- Storage RLS: own folder only ---------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-8000-0000000021a1');
select throws_ok($$ insert into storage.objects (bucket_id, name, owner_id)
  values ('avatars', '00000000-0000-4000-8000-0000000021a1/avatar-abcdefgh1234.webp',
          '00000000-0000-4000-8000-0000000021a1') $$,
  '42501', null, 'users cannot upload pictures, not even into their own folder (R4: the server stores them)');
select throws_ok($$ insert into storage.objects (bucket_id, name)
  values ('avatars', '00000000-0000-4000-8000-0000000021a2/avatar-abcdefgh1234.webp') $$,
  '42501', null, 'a user cannot upload into another user''s folder');
select throws_ok($$ insert into storage.objects (bucket_id, name)
  values ('avatars', '00000000-0000-4000-8000-0000000021a1/evil.svg') $$,
  '42501', null, 'object names outside the picture pattern are refused');
select throws_ok($$ insert into storage.objects (bucket_id, name)
  values ('avatars', '00000000-0000-4000-8000-0000000021a1/nested/avatar-abcdefgh1234.png') $$,
  '42501', null, 'nested folders are refused');
reset role;
insert into storage.objects (bucket_id, name, owner_id)
  values ('avatars', '00000000-0000-4000-8000-0000000021a1/avatar-abcdefgh1234.webp', null);
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-8000-0000000021a1');
select is((select count(*)::int from storage.objects where bucket_id = 'avatars'), 1,
  'the owner sees their own picture (stored by the server)');
reset role;
insert into storage.objects (bucket_id, name, owner_id)
  values ('avatars', '00000000-0000-4000-8000-0000000021a3/avatar-zyxwvuts9876.png',
          '00000000-0000-4000-8000-0000000021a3');
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-8000-0000000021a1');
select is((select count(*)::int from storage.objects
            where name like '00000000-0000-4000-8000-0000000021a3/%'), 0,
  'a user cannot see another user''s picture');
-- (Storage blocks SQL deletes by default; lift that so RLS is what is tested.)
set local storage.allow_delete_query = 'true';
with d as (delete from storage.objects
             where name like '00000000-0000-4000-8000-0000000021a3/%' returning 1)
select is(count(*)::int, 0, 'a user cannot delete another user''s picture') from d;
reset storage.allow_delete_query;
select pg_temp.as_user('00000000-0000-4000-8000-0000000021a2');
select is((select count(*)::int from storage.objects where bucket_id = 'avatars'), 0,
  'a member of another organization sees no pictures either');
reset role;

-- avatar_path -----------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-8000-0000000021a1');
select lives_ok($$ update public.profiles
  set avatar_path = '00000000-0000-4000-8000-0000000021a1/avatar-abcdefgh1234.webp'
  where id = '00000000-0000-4000-8000-0000000021a1' $$,
  'a user can point their profile at a picture in their folder');
select throws_ok($$ update public.profiles
  set avatar_path = '00000000-0000-4000-8000-0000000021a3/avatar-zyxwvuts9876.png'
  where id = '00000000-0000-4000-8000-0000000021a1' $$,
  '23514', null, 'a profile cannot point at another user''s picture');
select throws_ok($$ update public.profiles set avatar_path = 'https://evil.example/x.png'
  where id = '00000000-0000-4000-8000-0000000021a1' $$,
  '23514', null, 'a profile picture cannot be an external URL');
with u as (update public.profiles set avatar_path = null
             where id = '00000000-0000-4000-8000-0000000021a3' returning 1)
select is(count(*)::int, 0, 'a user cannot change another user''s picture') from u;
reset role;

-- Profile email follows Auth -----------------------------------------------------------------
update auth.users set email = 'Renamed@Example.test' where id = '00000000-0000-4000-8000-0000000021a5';
select is((select email from public.profiles where id = '00000000-0000-4000-8000-0000000021a5'),
  'renamed@example.test', 'a confirmed email change updates the profile email');
select ok(not has_function_privilege('authenticated', 'private.sync_profile_email()', 'execute'),
  'the email sync trigger function is not callable');

-- Sign-in methods ------------------------------------------------------------------------------
select ok(not has_function_privilege('anon', 'public.account_auth_methods()', 'execute'),
  'anon cannot call account_auth_methods');
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-8000-0000000021a1');
select results_eq($$ select has_password, email_confirmed, providers from public.account_auth_methods() $$,
  $$ values (true, true, array['email']) $$, 'a password user sees their password and email identity');
select pg_temp.as_user('00000000-0000-4000-8000-0000000021a6');
select results_eq($$ select has_password, providers from public.account_auth_methods() $$,
  $$ values (false, array['google']) $$, 'a Google-only user has no password');
select set_config('request.jwt.claims', '{}', true);
select is_empty($$ select * from public.account_auth_methods() $$,
  'without a session nothing is returned');
reset role;

-- Deletion check -----------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-8000-0000000021a2');
select results_eq($$ select name, other_members, blocking from public.account_deletion_check() $$,
  $$ values ('Shared Org'::text, 1, true) $$, 'the last owner of a shared organization is blocked');
select pg_temp.as_user('00000000-0000-4000-8000-0000000021a1');
select results_eq($$ select name, other_members, blocking from public.account_deletion_check() $$,
  $$ values ('Solo Org'::text, 0, false) $$, 'a sole member''s organization is listed for deletion');
select pg_temp.as_user('00000000-0000-4000-8000-0000000021a4');
select is_empty($$ select * from public.account_deletion_check() $$,
  'a co-owner has nothing blocking');
reset role;

-- delete_own_account ---------------------------------------------------------------------------
select ok(not has_function_privilege('anon', 'public.delete_own_account(text)', 'execute'),
  'anon cannot delete accounts');
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-8000-0000000021a4', 3600);
select throws_ok($$ select public.delete_own_account('coowner@example.test') $$, '42501',
  'mfa_step_up_required', 'with MFA, an authenticator verification older than 10 minutes is refused');
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-0000000021a4","role":"authenticated"}', true);
select throws_ok($$ select public.delete_own_account('coowner@example.test') $$, '42501',
  'mfa_step_up_required', 'a token without amr is refused');
select pg_temp.as_user('00000000-0000-4000-8000-0000000021a6', 3600, 'aal1');
select throws_ok($$ select public.delete_own_account('google@example.test') $$, '42501',
  'reauthentication_required', 'without MFA, a sign-in older than 10 minutes is refused');
select pg_temp.as_user('00000000-0000-4000-8000-0000000021a4');
select throws_ok($$ select public.delete_own_account('someone@example.test') $$, '22023',
  'confirmation_mismatch', 'the typed email must match the account');
select pg_temp.as_user('00000000-0000-4000-8000-0000000021a2');
select throws_ok($$ select public.delete_own_account('lastowner@example.test') $$, '23514',
  'last_owner', 'the last owner of an organization with other members cannot delete');
select pg_temp.as_user('00000000-0000-4000-8000-0000000021a1');
select throws_ok($$ select public.delete_own_account('solo@example.test') $$, '55000',
  'avatars_remaining', 'pictures must be removed through Storage first');
reset role;

-- Co-owner deletes: their membership goes (audited), the organization and its owner stay.
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-8000-0000000021a4');
select lives_ok($$ select public.delete_own_account(' CoOwner@Example.test ') $$,
  'a co-owner can delete their account (email compared case-insensitively)');
reset role;
select is((select count(*)::int from auth.users where id = '00000000-0000-4000-8000-0000000021a4'), 0,
  'the user is deleted');
select is((select count(*)::int from public.profiles where id = '00000000-0000-4000-8000-0000000021a4'), 0,
  'the profile is deleted');
select is((select count(*)::int from public.organization_members
            where organization_id = '00000000-0000-4000-8000-0000000021c3'), 1,
  'the other owner keeps the organization');
select ok(exists (select 1 from public.audit_logs
                   where organization_id = '00000000-0000-4000-8000-0000000021c3'
                     and action = 'member.deleted'),
  'the membership removal is in the organization''s audit log');

-- A plain member deletes: the shared organization is untouched.
set local storage.allow_delete_query = 'true';
delete from storage.objects where name like '00000000-0000-4000-8000-0000000021a3/%';
reset storage.allow_delete_query;
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-8000-0000000021a3', 30);
select lives_ok($$ select public.delete_own_account('member@example.test') $$,
  'a member can delete their account');
reset role;
select is((select count(*)::int from public.organizations where id = '00000000-0000-4000-8000-0000000021c2'), 1,
  'the shared organization remains');

-- Sole member: their organization is deleted with the account.
set local storage.allow_delete_query = 'true';
delete from storage.objects where name like '00000000-0000-4000-8000-0000000021a1/%';
reset storage.allow_delete_query;
set local role authenticated;
select pg_temp.as_user('00000000-0000-4000-8000-0000000021a1');
select lives_ok($$ select public.delete_own_account('solo@example.test') $$,
  'a sole member can delete their account');
reset role;
select is((select count(*)::int from public.organizations where id = '00000000-0000-4000-8000-0000000021c1'), 0,
  'their organization is deleted with it');
select is((select count(*)::int from auth.identities where user_id = '00000000-0000-4000-8000-0000000021a1'), 0,
  'their identities are deleted');

-- The other users are untouched.
select is((select count(*)::int from auth.users where id in (
  '00000000-0000-4000-8000-0000000021a2', '00000000-0000-4000-8000-0000000021a5',
  '00000000-0000-4000-8000-0000000021a6')), 3, 'no other account is affected');

select * from finish();
rollback;

-- pgTAP: profiles for OAuth (Google) users, identity linking that keeps memberships, and
-- invitation acceptance by a Google user (matched on the account email, no duplicates).
-- Supabase Auth creates an auth.users row for a new Google user (metadata carries `name`,
-- and possibly `full_name`) and only an auth.identities row when it links Google to an
-- existing user with the same email.
begin;
create extension if not exists pgtap with schema extensions;
select plan(15);

-- A new Google user: the name comes from the provider's `name` claim; email is lowercased.
insert into auth.users (id, email, raw_user_meta_data, raw_app_meta_data) values (
  '00000000-0000-4000-8000-0000000019a1', 'Grace.Hopper@Example.test',
  '{"iss": "https://accounts.google.com", "sub": "1001", "name": "Grace Hopper", "email_verified": true}',
  '{"provider": "google", "providers": ["google"]}');
select is((select full_name from public.profiles where id = '00000000-0000-4000-8000-0000000019a1'),
  'Grace Hopper', 'a Google user''s profile takes the provider name');
select is((select email from public.profiles where id = '00000000-0000-4000-8000-0000000019a1'),
  'grace.hopper@example.test', 'the profile email is lowercased');

-- `full_name` (email sign-up, or set by Supabase Auth) still wins over `name`.
insert into auth.users (id, email, raw_user_meta_data) values (
  '00000000-0000-4000-8000-0000000019a2', 'ada@example.test',
  '{"full_name": "Ada Lovelace", "name": "ada.l"}');
select is((select full_name from public.profiles where id = '00000000-0000-4000-8000-0000000019a2'),
  'Ada Lovelace', 'full_name takes precedence over name');

-- Blank or missing names give no name rather than an empty string; long names are cut.
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000019a3', 'blank@example.test', '{"full_name": "   ", "name": ""}'),
  ('00000000-0000-4000-8000-0000000019a4', 'long@example.test', jsonb_build_object('name', repeat('x', 200)));
select is((select full_name from public.profiles where id = '00000000-0000-4000-8000-0000000019a3'),
  null, 'blank names leave the profile name empty');
select is((select char_length(full_name) from public.profiles where id = '00000000-0000-4000-8000-0000000019a4'),
  120, 'names are cut to 120 characters');

-- Linking Google to an existing member (same email): no new user, profile or membership.
insert into auth.users (id, email, raw_user_meta_data) values (
  '00000000-0000-4000-8000-0000000019b1', 'member@example.test', '{"full_name": "Existing Member"}');
-- Synthetic users accepted the current Terms (R2: organization data and joining need it).
insert into private.terms_acceptances (user_id, version, method)
select id, private.current_terms_version(), 'terms_screen' from auth.users
on conflict (user_id) do update set version = excluded.version;
insert into public.organizations (id, name) values ('00000000-0000-4000-8000-0000000019c1', 'Linking Org');
insert into public.organization_members (organization_id, user_id, role) values
  ('00000000-0000-4000-8000-0000000019c1', '00000000-0000-4000-8000-0000000019b1', 'admin');

insert into auth.identities (provider_id, user_id, identity_data, provider) values (
  '2002', '00000000-0000-4000-8000-0000000019b1',
  '{"sub": "2002", "email": "member@example.test", "name": "Member Google Name", "email_verified": true}',
  'google');

select is((select count(*)::int from auth.users where lower(email) = 'member@example.test'),
  1, 'linking adds no second user for the same email');
select is((select count(*)::int from public.profiles where email = 'member@example.test'),
  1, 'linking adds no second profile');
select is((select full_name from public.profiles where id = '00000000-0000-4000-8000-0000000019b1'),
  'Existing Member', 'linking does not overwrite the existing profile');
select is((select role from public.organization_members
            where user_id = '00000000-0000-4000-8000-0000000019b1'
              and organization_id = '00000000-0000-4000-8000-0000000019c1'),
  'admin', 'the existing membership and role are kept');

-- Invitation acceptance by a Google user: matched on the (lower-cased) account email.
insert into public.organization_invitations (id, organization_id, email, role, token_hash) values
  ('00000000-0000-4000-8000-0000000019d1', '00000000-0000-4000-8000-0000000019c1',
   'grace.hopper@example.test', 'finance', encode(extensions.digest('invite-grace', 'sha256'), 'hex')),
  ('00000000-0000-4000-8000-0000000019d2', '00000000-0000-4000-8000-0000000019c1',
   'member@example.test', 'viewer', encode(extensions.digest('invite-member', 'sha256'), 'hex')),
  ('00000000-0000-4000-8000-0000000019d3', '00000000-0000-4000-8000-0000000019c1',
   'someone.else@example.test', 'viewer', encode(extensions.digest('invite-other', 'sha256'), 'hex'));

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000019a1","role":"authenticated"}', true);
select is((select outcome from public.accept_invitation('invite-grace')),
  'accepted', 'a Google user accepts an invitation sent to their (lower-cased) email');
select is((select outcome from public.accept_invitation('invite-grace')),
  'already_accepted', 'a repeated acceptance is reported and not applied twice');
select is((select outcome from public.accept_invitation('invite-other')),
  'wrong_account', 'an invitation for another email is refused');
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000019b1","role":"authenticated"}', true);
select is((select outcome from public.accept_invitation('invite-member')),
  'accepted', 'an existing member (linked Google account) can accept an invitation');
reset role;

select is((select string_agg(role, ',') from public.organization_members
            where user_id = '00000000-0000-4000-8000-0000000019a1'),
  'finance', 'the Google user has exactly one membership, with the invited role');
select is((select string_agg(role, ',') from public.organization_members
            where user_id = '00000000-0000-4000-8000-0000000019b1'),
  'admin', 'accepting again for an existing member adds no duplicate and keeps the role');

select * from finish();
rollback;

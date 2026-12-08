-- pgTAP: profiles for OAuth (Google) users, and identity linking that keeps memberships.
-- Supabase Auth creates an auth.users row for a new Google user (metadata carries `name`,
-- and possibly `full_name`) and only an auth.identities row when it links Google to an
-- existing user with the same email.
begin;
create extension if not exists pgtap with schema extensions;
select plan(9);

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

select * from finish();
rollback;

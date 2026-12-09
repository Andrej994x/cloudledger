-- pgTAP: Terms of Service acceptance records (email sign-up checkbox and Google notice) and
-- the specific invitation outcomes shown on the invitation page (Phase 2).
begin;
create extension if not exists pgtap with schema extensions;
select plan(24);

-- Terms acceptance ------------------------------------------------------------------------

-- Email sign-up sends the accepted version as user metadata; the trigger records it.
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000020a1', 'signup@example.test',
   '{"full_name": "Sign Up", "terms_version": "2026-12-09"}'),
  ('00000000-0000-4000-8000-0000000020a2', 'noterms@example.test', '{"full_name": "No Terms"}'),
  ('00000000-0000-4000-8000-0000000020a3', 'bogus@example.test',
   '{"full_name": "Bogus", "terms_version": "yes please"}');
select is((select version || '/' || method from private.terms_acceptances
            where user_id = '00000000-0000-4000-8000-0000000020a1'),
  '2026-12-09/signup_checkbox', 'email sign-up records the accepted Terms version');
select is((select full_name from public.profiles where id = '00000000-0000-4000-8000-0000000020a1'),
  'Sign Up', 'the profile is still created alongside the acceptance');
select is((select count(*)::int from private.terms_acceptances
            where user_id in ('00000000-0000-4000-8000-0000000020a2', '00000000-0000-4000-8000-0000000020a3')),
  0, 'no record without a well-formed version');
select is((select count(*)::int from public.profiles
            where id in ('00000000-0000-4000-8000-0000000020a2', '00000000-0000-4000-8000-0000000020a3')),
  2, 'sign-up never fails because of the Terms metadata');

-- The table is private: signed-in users cannot read or write it directly.
select ok(not has_table_privilege('authenticated', 'private.terms_acceptances', 'select'),
  'authenticated cannot read terms acceptances');
select ok(not has_table_privilege('authenticated', 'private.terms_acceptances', 'insert'),
  'authenticated cannot insert terms acceptances directly');
select ok(not has_function_privilege('anon', 'public.accept_terms(text, text)', 'execute'),
  'anon cannot call accept_terms');

-- Google sign-in records acceptance through accept_terms, as the signed-in user only.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000020a2","role":"authenticated"}', true);
select lives_ok($$ select public.accept_terms('2026-12-09', 'google') $$,
  'a signed-in Google user records acceptance');
select throws_ok($$ select public.accept_terms('latest', 'google') $$, '22023', null,
  'a malformed version is rejected');
select throws_ok($$ select public.accept_terms('2026-12-09', 'signup_checkbox') $$, '22023', null,
  'only the Google method can be recorded through the RPC');
reset role;
select is((select version || '/' || method from private.terms_acceptances
            where user_id = '00000000-0000-4000-8000-0000000020a2'),
  '2026-12-09/google', 'the Google acceptance is stored for the caller');

-- Repeating the same version keeps the original time; a newer version replaces it.
update private.terms_acceptances set accepted_at = '2026-01-01'
 where user_id = '00000000-0000-4000-8000-0000000020a2';
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000020a2","role":"authenticated"}', true);
select public.accept_terms('2026-12-09', 'google');
reset role;
select is((select accepted_at from private.terms_acceptances
            where user_id = '00000000-0000-4000-8000-0000000020a2'),
  '2026-01-01'::timestamptz, 'a repeated acceptance of the same version keeps the original time');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000020a2","role":"authenticated"}', true);
select public.accept_terms('2027-01-01', 'google');
reset role;
select is((select version from private.terms_acceptances
            where user_id = '00000000-0000-4000-8000-0000000020a2'),
  '2027-01-01', 'accepting a newer version updates the record');

set local role authenticated;
select set_config('request.jwt.claims', '{"role":"authenticated"}', true);
select throws_ok($$ select public.accept_terms('2026-12-09', 'google') $$, '42501', null,
  'accept_terms requires a signed-in user');
reset role;

-- Invitation outcomes ---------------------------------------------------------------------
-- (Expired and revoked are reported before the email check, so their addresses differ: only
-- one pending invitation per address and workspace is allowed.)

insert into public.organizations (id, name) values
  ('00000000-0000-4000-8000-0000000020c1', 'Outcome Org');
insert into public.organization_invitations
  (id, organization_id, email, role, token_hash, expires_at, revoked_at) values
  ('00000000-0000-4000-8000-0000000020d1', '00000000-0000-4000-8000-0000000020c1',
   'signup@example.test', 'viewer', encode(extensions.digest('inv-ok', 'sha256'), 'hex'),
   now() + interval '1 day', null),
  ('00000000-0000-4000-8000-0000000020d2', '00000000-0000-4000-8000-0000000020c1',
   'expired@example.test', 'admin', encode(extensions.digest('inv-expired', 'sha256'), 'hex'),
   now() - interval '1 minute', null),
  ('00000000-0000-4000-8000-0000000020d3', '00000000-0000-4000-8000-0000000020c1',
   'revoked@example.test', 'admin', encode(extensions.digest('inv-revoked', 'sha256'), 'hex'),
   now() + interval '1 day', now());

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000020a1","role":"authenticated"}', true);
select is((select outcome from public.accept_invitation('no-such-token')),
  'invalid', 'an unknown token is invalid');
select is((select outcome from public.accept_invitation('inv-expired')),
  'expired', 'an expired invitation says so');
select is((select outcome from public.accept_invitation('inv-revoked')),
  'revoked', 'a revoked invitation says so');
select is((select outcome || '/' || organization_id from public.accept_invitation('inv-ok')),
  'accepted/00000000-0000-4000-8000-0000000020c1', 'a valid invitation is accepted');
select is((select outcome || '/' || organization_id from public.accept_invitation('inv-ok')),
  'already_accepted/00000000-0000-4000-8000-0000000020c1',
  'the same user reopening it learns it was already accepted');
-- A second invitation for someone who is already a member keeps their role (no escalation,
-- no duplicate membership).
reset role;
select set_config('request.jwt.claims', '', true);
insert into public.organization_invitations (id, organization_id, email, role, token_hash) values
  ('00000000-0000-4000-8000-0000000020d4', '00000000-0000-4000-8000-0000000020c1',
   'signup@example.test', 'owner', encode(extensions.digest('inv-second', 'sha256'), 'hex'));
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000020a1","role":"authenticated"}', true);
select is((select outcome from public.accept_invitation('inv-second')),
  'accepted', 'a second invitation for an existing member is accepted');

-- Another account cannot learn more than "used" about an accepted invitation.
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000020a3","role":"authenticated"}', true);
select is((select outcome || '/' || coalesce(organization_id::text, '-') from public.accept_invitation('inv-ok')),
  'used/-', 'another account sees only that the invitation was used');
select is((select outcome from public.accept_invitation('inv-second')),
  'used', 'and gets no organization id');
reset role;

select is((select count(*)::int from public.organization_members
            where user_id = '00000000-0000-4000-8000-0000000020a1'
              and organization_id = '00000000-0000-4000-8000-0000000020c1'),
  1, 'exactly one membership after repeated acceptance');
select is((select role::text from public.organization_members
            where user_id = '00000000-0000-4000-8000-0000000020a1'
              and organization_id = '00000000-0000-4000-8000-0000000020c1'),
  'viewer', 'the existing role is kept (a later invitation does not escalate it)');

select * from finish();
rollback;

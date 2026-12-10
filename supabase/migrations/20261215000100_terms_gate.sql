-- R2 (OD-03; A01-001, A02-002): durable, server-enforced acceptance of the current Terms of
-- Service and Privacy Policy before any product access, for email, Google and existing users.
--
-- Before: email sign-up recorded whatever well-formed version the client sent as metadata, the
-- Google callback recorded acceptance from a client-supplied URL parameter and ignored failures,
-- and nothing checked that an acceptance existed. Now:
--   * private.current_terms_version() is the one server-side definition of the current version
--     (src/lib/legal.ts TERMS_VERSION mirrors it; tests/unit/legal.test.ts keeps them equal).
--   * Email sign-up records an acceptance only for exactly the current version, with the method
--     `signup_metadata`: the version the sign-up request asserted (the form sends it only after
--     the unchecked box is ticked). Missing, malformed, obsolete or future versions record
--     nothing; the user is then asked on the acceptance screen.
--   * accept_terms records `terms_screen`: the signed-in user ticked the box and pressed Accept
--     on /accept-terms. Only the current version is accepted. Nothing is ever recorded on a
--     user's behalf, and existing users without a current acceptance are asked, not migrated.
--   * private.terms_accepted() gates organization data in every permission helper (through
--     private.mfa_satisfied) and a trigger refuses a user's own new membership (creating an
--     organization, accepting an invitation) until the current version is accepted.
-- Existing rows are kept unchanged (methods `signup_checkbox` and `google` are historical).

create function private.current_terms_version()
returns text
language sql
immutable
set search_path = ''
as $$ select '2026-12-09'::text $$;

comment on function private.current_terms_version() is
  'Current Terms of Service / Privacy Policy version (mirrors TERMS_VERSION in src/lib/legal.ts).';

alter table private.terms_acceptances drop constraint terms_acceptances_method_check;
alter table private.terms_acceptances add constraint terms_acceptances_method_check
  check (method in ('signup_checkbox', 'google', 'signup_metadata', 'terms_screen'));

-- True when the caller has accepted the current version. Security definer: the acceptance
-- table is private.
create function private.terms_accepted()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from private.terms_acceptances t
     where t.user_id = (select auth.uid())
       and t.version = private.current_terms_version());
$$;

revoke all on function private.current_terms_version() from public, anon;
revoke all on function private.terms_accepted() from public, anon;
grant execute on function private.current_terms_version() to authenticated, service_role;
grant execute on function private.terms_accepted() to authenticated, service_role;

-- Organization data needs the current Terms accepted, as well as aal2 (or a demo workspace).
-- Every permission helper calls private.mfa_satisfied, so every RLS policy on organization data
-- applies both rules. Server-side callers (service role) are unaffected, as before. The
-- assurance-level rule alone stays available as private.mfa_level_satisfied: leaving an
-- organization (and deleting the account) must not depend on accepting new Terms.
create function private.mfa_level_satisfied(p_org uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(auth.jwt() ->> 'role', '') <> 'authenticated'
      or coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2'
      or exists (select 1 from public.organizations o where o.id = p_org and o.is_demo);
$$;

revoke all on function private.mfa_level_satisfied(uuid) from public, anon;
grant execute on function private.mfa_level_satisfied(uuid) to authenticated, service_role;

create or replace function private.mfa_satisfied(p_org uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(auth.jwt() ->> 'role', '') <> 'authenticated'
      or ((select private.terms_accepted()) and private.mfa_level_satisfied(p_org));
$$;

comment on function private.mfa_satisfied(uuid) is
  'Organization data needs the current Terms accepted and an aal2 token (demo workspaces: Terms only).';

-- Removing one's own membership keeps the assurance-level rule only (body otherwise unchanged
-- from 20261212000100_mfa_session_security).
create or replace function private.guard_membership_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := (select auth.uid());
  remaining_owners int;
begin
  -- Service role / migrations (no JWT subject) are trusted callers.
  if tg_op = 'UPDATE' then
    if actor is not null and old.user_id = actor and new.role is distinct from old.role then
      raise exception 'You cannot change your own role' using errcode = '42501';
    end if;
    if actor is not null and new.role = 'owner' and old.role <> 'owner'
       and not exists (
         select 1 from public.organization_members
         where organization_id = new.organization_id and user_id = actor and role = 'owner') then
      raise exception 'Only owners can grant the owner role' using errcode = '42501';
    end if;
    if actor is not null and pg_trigger_depth() = 1
       and (new.role is distinct from old.role
            or new.client_access is distinct from old.client_access) then
      perform private.require_recent_mfa();
    end if;
    if old.role = 'owner' and new.role <> 'owner' then
      -- Serialize with every other owner removal/demotion in this organization. The count
      -- below runs after the lock with a fresh snapshot, so it sees committed competitors.
      perform pg_advisory_xact_lock(
        hashtextextended('cloudledger.org_owners:' || old.organization_id::text, 0));
      select count(*) into remaining_owners from public.organization_members
      where organization_id = old.organization_id and role = 'owner' and user_id <> old.user_id;
      if remaining_owners = 0 then
        raise exception 'An organization must keep at least one owner' using errcode = '23514';
      end if;
    end if;
    return new;
  elsif tg_op = 'DELETE' then
    if actor is not null and pg_trigger_depth() = 1 then
      if old.user_id <> actor then
        perform private.require_recent_mfa();
      elsif not private.mfa_level_satisfied(old.organization_id) then
        raise exception 'mfa_required' using errcode = '42501',
          hint = 'Verify with your authenticator app first.';
      end if;
    end if;
    if old.role = 'owner'
       and exists (select 1 from public.organizations where id = old.organization_id) then
      perform pg_advisory_xact_lock(
        hashtextextended('cloudledger.org_owners:' || old.organization_id::text, 0));
      select count(*) into remaining_owners from public.organization_members
      where organization_id = old.organization_id and role = 'owner' and user_id <> old.user_id;
      if remaining_owners = 0 and pg_trigger_depth() = 1 then
        raise exception 'An organization must keep at least one owner' using errcode = '23514';
      end if;
    end if;
    return old;
  end if;
  return null;
end;
$$;


-- A signed-in user cannot join an organization (create one, accept an invitation) before
-- accepting the current Terms. Memberships for other users (added by an owner) and server-side
-- inserts are not affected; those users still see no data until they accept.
create function private.require_terms_for_own_membership()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.jwt() ->> 'role', '') = 'authenticated'
     and new.user_id = (select auth.uid())
     and not private.terms_accepted() then
    raise exception 'terms_not_accepted' using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function private.require_terms_for_own_membership() from public, anon, authenticated;

create trigger organization_members_require_terms
  before insert on public.organization_members
  for each row execute function private.require_terms_for_own_membership();

-- New-user trigger: profile (unchanged) plus an acceptance only for the current version.
create or replace function private.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email, full_name)
  values (
    new.id,
    lower(new.email),
    nullif(
      left(
        btrim(
          coalesce(
            nullif(btrim(new.raw_user_meta_data ->> 'full_name'), ''),
            nullif(btrim(new.raw_user_meta_data ->> 'name'), ''),
            ''
          )
        ),
        120
      ),
      ''
    )
  )
  on conflict (id) do nothing;

  if (new.raw_user_meta_data ->> 'terms_version') is not distinct from private.current_terms_version() then
    insert into private.terms_acceptances (user_id, version, method)
    values (new.id, private.current_terms_version(), 'signup_metadata')
    on conflict (user_id) do nothing;
  end if;
  return new;
end;
$$;

-- The acceptance screen: records the caller's acceptance of exactly the current version.
-- Idempotent: accepting the version already accepted keeps the original record and time.
drop function public.accept_terms(text, text);
create function public.accept_terms(p_version text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
begin
  if uid is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if p_version is distinct from private.current_terms_version() then
    raise exception 'terms_version_not_current' using errcode = '22023';
  end if;
  insert into private.terms_acceptances (user_id, version, method)
  values (uid, p_version, 'terms_screen')
  on conflict (user_id) do update
    set version = excluded.version, method = excluded.method, accepted_at = now()
    where private.terms_acceptances.version is distinct from excluded.version;
end;
$$;
revoke all on function public.accept_terms(text) from public, anon, authenticated;
grant execute on function public.accept_terms(text) to authenticated;

-- What the app needs to decide whether to show the acceptance screen (caller only).
create function public.terms_status()
returns table (current_version text, accepted boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select private.current_terms_version(), private.terms_accepted()
   where (select auth.uid()) is not null;
$$;
revoke all on function public.terms_status() from public, anon, authenticated;
grant execute on function public.terms_status() to authenticated;

-- Phase 4: multi-factor authentication (TOTP) and session security.
--
-- Supabase Auth issues `aal2` access tokens after a TOTP verification and records each
-- verification in the `amr` claim ({"method": "totp", "timestamp": ...}). This migration makes
-- the database the enforcement point:
--
--   * MFA gate. Every permission helper behind the Row Level Security policies and RPCs
--     (has_permission, accessible_client_ids, can_view_client, orgs_with_permission*,
--     shares_org_with, current_permissions) now also requires private.mfa_satisfied(org): an
--     `aal2` token for every organization with real cloud data. Demo workspaces (synthetic
--     data) stay available at `aal1`, as do onboarding (create_organization,
--     accept_invitation), the caller's own profile and own notifications state.
--     private.mfa_satisfied is the single place a future organization-level policy (for
--     example SSO-only, or MFA optional) plugs in.
--   * Step-up. Sensitive operations require a TOTP verification within the last 10 minutes
--     (private.require_recent_mfa): creating Azure connections, replacing or revoking
--     credentials, deleting connections, changing roles or client access, removing members,
--     inviting members, and deleting the account (which also deletes organizations the user is
--     the only member of).
--   * Session state. A token that still claims `aal2` after the session was downgraded (an
--     authenticator was removed) is refused like an ended session.
--   * Self-service views of the caller's own sessions and Supabase Auth audit events.
--
-- Service-role callers (the worker, server code that re-validates scope) carry no
-- `authenticated` role and are not affected; server code that acts for a user with the secret
-- key checks the user's assurance level through public.mfa_status() first.

-- -----------------------------------------------------------------------------
-- Assurance helpers
-- -----------------------------------------------------------------------------

-- True when the caller may use the organization's data at the current assurance level.
-- Not security definer, so it inlines into the (security definer) permission helpers.
create function private.mfa_satisfied(p_org uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(auth.jwt() ->> 'role', '') <> 'authenticated'
      or coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2'
      or exists (select 1 from public.organizations o where o.id = p_org and o.is_demo);
$$;

comment on function private.mfa_satisfied(uuid) is
  'Organization data needs an aal2 token, except demo workspaces. Hook for future per-organization security policies.';

-- True when a second factor was verified within p_seconds (step-up authentication).
create function private.mfa_recent(p_seconds integer default 600)
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(auth.jwt() ->> 'role', '') <> 'authenticated'
      or (coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2'
          and exists (
            select 1
              from jsonb_array_elements(coalesce(auth.jwt() -> 'amr', '[]'::jsonb)) e
             where e ->> 'method' in ('totp', 'webauthn', 'phone')
               and (e ->> 'timestamp') ~ '^[0-9]{1,12}$'
               and (e ->> 'timestamp')::bigint
                   between extract(epoch from now())::bigint - p_seconds
                       and extract(epoch from now())::bigint + 60));
$$;

create function private.require_recent_mfa()
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if not private.mfa_recent(600) then
    raise exception 'mfa_step_up_required' using errcode = '42501',
      hint = 'Confirm with your authenticator app, then try again.';
  end if;
end;
$$;

-- The caller has a verified second factor, or belongs to an organization with real data: MFA
-- is then mandatory for the account.
create function private.mfa_required_for_user()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from auth.mfa_factors f
                  where f.user_id = (select auth.uid()) and f.status = 'verified')
      or exists (select 1 from public.organization_members m
                   join public.organizations o on o.id = m.organization_id
                  where m.user_id = (select auth.uid()) and not o.is_demo);
$$;

-- Account-level data (sessions, security activity, deletion check) at aal2 when MFA applies.
create function private.require_account_mfa()
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.jwt() ->> 'role', '') = 'authenticated'
     and coalesce(auth.jwt() ->> 'aal', 'aal1') <> 'aal2'
     and private.mfa_required_for_user() then
    raise exception 'mfa_required' using errcode = '42501',
      hint = 'Verify with your authenticator app first.';
  end if;
end;
$$;

revoke all on function private.mfa_satisfied(uuid) from public, anon;
revoke all on function private.mfa_recent(integer) from public, anon;
revoke all on function private.require_recent_mfa() from public, anon;
revoke all on function private.mfa_required_for_user() from public, anon;
revoke all on function private.require_account_mfa() from public, anon;
grant execute on function private.mfa_satisfied(uuid) to authenticated, service_role;
grant execute on function private.mfa_recent(integer) to authenticated, service_role;
grant execute on function private.require_recent_mfa() to authenticated, service_role;
grant execute on function private.mfa_required_for_user() to authenticated, service_role;
grant execute on function private.require_account_mfa() to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- MFA gate in the permission helpers (bodies unchanged apart from the gate)
-- -----------------------------------------------------------------------------

create or replace function private.has_permission(p_org uuid, p_permission text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.organization_members m
    where m.organization_id = p_org
      and m.user_id = (select auth.uid())
      and p_permission = any (private.role_permissions(m.role))
      and private.mfa_satisfied(m.organization_id)
  );
$$;

create or replace function private.accessible_client_ids(p_permission text)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select c.id
  from public.clients c
  join public.organization_members m
    on m.organization_id = c.organization_id
   and m.user_id = (select auth.uid())
  where p_permission = any (private.role_permissions(m.role))
    and private.mfa_satisfied(m.organization_id)
    and (
      m.client_access = 'all'
      or exists (
        select 1 from public.client_members cm
        where cm.client_id = c.id and cm.user_id = m.user_id
      )
    );
$$;

create or replace function private.can_view_client(p_org uuid, p_client uuid, p_permission text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.organization_members m
     where m.organization_id = p_org
       and m.user_id = (select auth.uid())
       and p_permission = any (private.role_permissions(m.role))
       and private.mfa_satisfied(m.organization_id)
       and (
         m.client_access = 'all'
         or exists (
           select 1 from public.client_members cm
            where cm.client_id = p_client and cm.user_id = m.user_id)));
$$;

create or replace function private.orgs_with_permission(p_permission text)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select m.organization_id
  from public.organization_members m
  where m.user_id = (select auth.uid())
    and p_permission = any (private.role_permissions(m.role))
    and private.mfa_satisfied(m.organization_id);
$$;

create or replace function private.orgs_with_permission_all_clients(p_permission text)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select m.organization_id
  from public.organization_members m
  where m.user_id = (select auth.uid())
    and m.client_access = 'all'
    and p_permission = any (private.role_permissions(m.role))
    and private.mfa_satisfied(m.organization_id);
$$;

create or replace function private.shares_org_with(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.organization_members mine
    join public.organization_members theirs on theirs.organization_id = mine.organization_id
    where mine.user_id = (select auth.uid()) and theirs.user_id = p_user
      and private.mfa_satisfied(mine.organization_id)
  );
$$;

create or replace function public.current_permissions(p_org uuid)
returns text[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select private.role_permissions(m.role) from public.organization_members m
      where m.organization_id = p_org and m.user_id = (select auth.uid())
        and private.mfa_satisfied(m.organization_id)),
    array[]::text[]);
$$;

-- -----------------------------------------------------------------------------
-- Step-up for sensitive operations
-- -----------------------------------------------------------------------------

-- Azure connections and credentials: every user-initiated RPC (create_service_principal_
-- connection, start_consent_connection, replace_connection_credential,
-- revoke_connection_access) goes through one of these two wrappers.
create or replace function private.lock_client_for_connection_manager(p_client uuid)
returns public.clients
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  cl public.clients;
begin
  select * into cl from public.clients where id = p_client;
  if uid is null or not found then
    raise exception 'You cannot connect cloud accounts for this client' using errcode = '42501';
  end if;
  perform 1 from public.organization_members
   where organization_id = cl.organization_id and user_id = uid for share;
  perform 1 from public.client_members
   where organization_id = cl.organization_id and client_id = cl.id and user_id = uid for share;
  if not private.can_access_client(cl.id, 'connections.manage') then
    raise exception 'You cannot connect cloud accounts for this client' using errcode = '42501';
  end if;
  if (select is_demo from public.organizations where id = cl.organization_id) then
    raise exception 'Demo workspaces cannot hold real cloud connections' using errcode = '22023';
  end if;
  perform private.require_recent_mfa();
  return cl;
end;
$$;

create or replace function private.lock_manageable_connection(p_connection_id uuid)
returns public.cloud_connections
language plpgsql
security definer
set search_path = ''
as $$
declare
  conn public.cloud_connections;
begin
  conn := private.lock_manageable_connection_for(p_connection_id, (select auth.uid()));
  perform private.require_recent_mfa();
  return conn;
end;
$$;

-- Deleting a connection (table delete under connections.manage). A consent connection whose
-- tenant was never bound holds no credential and no access; discarding it (the consent flow does so
-- when the administrator declines) needs no step-up.
create function private.step_up_connection_delete()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if pg_trigger_depth() = 1
     and not (old.auth_method = 'multi_tenant_consent' and old.status = 'pending'
              and old.external_tenant_id is null) then
    perform private.require_recent_mfa();
  end if;
  return old;
end;
$$;

create trigger cloud_connections_step_up
  before delete on public.cloud_connections
  for each row execute function private.step_up_connection_delete();

-- Memberships: role and client-access changes, ownership transfers and removals need a recent
-- second factor; leaving an organization with real data needs an aal2 session. Changes made
-- inside another trigger or by a trusted caller (cascades, account deletion, service role) are
-- unchanged. All earlier rules are kept.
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
      elsif not private.mfa_satisfied(old.organization_id) then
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

-- Invitations grant a role; per-client access lists restrict one. Accepting an invitation
-- (the invited user adding their own client access) stays available during onboarding.
create function private.step_up_access_change()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  row_user uuid;
begin
  if pg_trigger_depth() = 1 and (select auth.uid()) is not null then
    if tg_table_name = 'client_members' then
      row_user := case when tg_op = 'DELETE' then old.user_id else new.user_id end;
      if row_user is distinct from (select auth.uid()) then
        perform private.require_recent_mfa();
      end if;
    else
      perform private.require_recent_mfa();
    end if;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

create trigger organization_invitations_step_up
  before insert on public.organization_invitations
  for each row execute function private.step_up_access_change();

create trigger client_members_step_up
  before insert or delete on public.client_members
  for each row execute function private.step_up_access_change();

-- Account deletion (and with it organizations the user is the only member of): a recent
-- second factor when MFA applies to the account, otherwise a recent sign-in as before.
create or replace function public.delete_own_account(p_confirm_email text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  last_auth bigint;
  user_email text;
begin
  if uid is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  if private.mfa_required_for_user() then
    perform private.require_recent_mfa();
  else
    select max((e ->> 'timestamp')::bigint) into last_auth
      from jsonb_array_elements(coalesce((select auth.jwt()) -> 'amr', '[]'::jsonb)) e;
    if last_auth is null or last_auth < extract(epoch from now())::bigint - 600 then
      raise exception 'reauthentication_required' using errcode = '42501';
    end if;
  end if;

  select lower(email) into user_email from auth.users where id = uid;
  if p_confirm_email is null or lower(btrim(p_confirm_email)) is distinct from user_email then
    raise exception 'confirmation_mismatch' using errcode = '22023';
  end if;

  if exists (select 1 from public.account_deletion_check() where blocking) then
    raise exception 'last_owner' using errcode = '23514';
  end if;

  if exists (
    select 1 from storage.objects
     where bucket_id = 'avatars' and (storage.foldername(name))[1] = uid::text) then
    raise exception 'avatars_remaining' using errcode = '55000';
  end if;

  delete from public.organizations o
   where exists (select 1 from public.organization_members m
                  where m.organization_id = o.id and m.user_id = uid)
     and not exists (select 1 from public.organization_members m
                      where m.organization_id = o.id and m.user_id <> uid);
  delete from public.organization_members where user_id = uid;
  delete from auth.users where id = uid;
end;
$$;

-- The deletion check lists organization names: aal2 when MFA applies.
create or replace function public.account_deletion_check()
returns table (organization_id uuid, name text, other_members integer, blocking boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_account_mfa();
  return query
    select o.id, o.name, c.n, c.n > 0
      from public.organization_members m
      join public.organizations o on o.id = m.organization_id
      cross join lateral (
        select count(*)::int as n from public.organization_members x
         where x.organization_id = m.organization_id and x.user_id <> m.user_id) c
     where m.user_id = (select auth.uid())
       and m.role = 'owner'
       and not exists (
         select 1 from public.organization_members x
          where x.organization_id = m.organization_id and x.role = 'owner'
            and x.user_id <> m.user_id)
     order by o.name;
end;
$$;

-- -----------------------------------------------------------------------------
-- Session state: a token that claims aal2 for a session that no longer is aal2
-- -----------------------------------------------------------------------------
create or replace function private.jwt_session_active()
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  claims jsonb := auth.jwt();
  sid text := claims ->> 'session_id';
begin
  if coalesce(claims ->> 'role', '') <> 'authenticated' then
    return true;
  end if;
  if sid is null
     or sid !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return false;
  end if;
  return exists (
    select 1
      from auth.sessions s
     where s.id = sid::uuid
       and s.user_id = auth.uid()
       and (s.not_after is null or s.not_after > now())
       -- Removing an authenticator downgrades the session to aal1 at once; its aal2 tokens stop
       -- working here instead of at their expiry.
       and (coalesce(claims ->> 'aal', 'aal1') <> 'aal2' or s.aal::text = 'aal2')
  );
end;
$$;

-- -----------------------------------------------------------------------------
-- Self-service: MFA status, own sessions, own security activity
-- -----------------------------------------------------------------------------

-- What the app needs before it can show any organization data. Callable at aal1.
create function public.mfa_status()
returns table (aal text, mfa_required boolean, has_verified_factor boolean, real_memberships integer)
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(auth.jwt() ->> 'aal', 'aal1'),
         private.mfa_required_for_user(),
         exists (select 1 from auth.mfa_factors f
                  where f.user_id = (select auth.uid()) and f.status = 'verified'),
         (select count(*)::int from public.organization_members m
            join public.organizations o on o.id = m.organization_id
           where m.user_id = (select auth.uid()) and not o.is_demo)
   where (select auth.uid()) is not null;
$$;

-- The caller's sessions (auth.sessions, read only). Revocation goes through Supabase Auth's
-- sign-out scopes; the Data API refuses ended sessions at once (public.check_request).
create function public.my_sessions()
returns table (id uuid, created_at timestamptz, last_active_at timestamptz, aal text,
               user_agent text, ip text, is_current boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_account_mfa();
  return query
    select s.id, s.created_at, coalesce(s.refreshed_at, s.updated_at, s.created_at),
           coalesce(s.aal::text, 'aal1'), left(s.user_agent, 300), host(s.ip),
           s.id::text = (auth.jwt() ->> 'session_id')
      from auth.sessions s
     where s.user_id = (select auth.uid())
       and (s.not_after is null or s.not_after > now())
     order by coalesce(s.refreshed_at, s.updated_at, s.created_at) desc
     limit 50;
end;
$$;

-- Security-relevant Supabase Auth audit events of the caller (auth.audit_log_entries, written
-- by Supabase Auth). Token refreshes are left out.
create function public.my_security_activity(p_limit integer default 30)
returns table (occurred_at timestamptz, action text, ip text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_account_mfa();
  return query
    select a.created_at, a.payload ->> 'action', nullif(a.ip_address, '')
      from auth.audit_log_entries a
     where a.payload ->> 'actor_id' = (select auth.uid())::text
       and a.payload ->> 'action' in (
         'login', 'logout', 'user_signedup', 'user_modified', 'user_updated_password',
         'user_recovery_requested', 'user_reauthenticate_requested', 'factor_in_progress',
         'verification_attempted', 'factor_unenrolled', 'factor_deleted', 'identity_unlinked',
         'user_deleted')
       and a.created_at > now() - interval '90 days'
     order by a.created_at desc
     limit least(greatest(coalesce(p_limit, 30), 1), 100);
end;
$$;

revoke all on function public.mfa_status() from public, anon;
revoke all on function public.my_sessions() from public, anon;
revoke all on function public.my_security_activity(integer) from public, anon;
grant execute on function public.mfa_status() to authenticated;
grant execute on function public.my_sessions() to authenticated;
grant execute on function public.my_security_activity(integer) to authenticated;

revoke all on function private.step_up_connection_delete() from public, anon;
revoke all on function private.step_up_access_change() from public, anon;

-- -----------------------------------------------------------------------------
-- Account-level writes (profile, profile picture in Storage) at aal2 when MFA applies
-- -----------------------------------------------------------------------------
create function private.account_mfa_ok()
returns boolean
language sql
stable
set search_path = ''
as $$
  select coalesce(auth.jwt() ->> 'role', '') <> 'authenticated'
      or coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2'
      or not private.mfa_required_for_user();
$$;
revoke all on function private.account_mfa_ok() from public, anon;
grant execute on function private.account_mfa_ok() to authenticated, service_role;

alter policy profiles_update on public.profiles
  using (id = (select auth.uid()) and (select private.account_mfa_ok()))
  with check (
    id = (select auth.uid())
    and (select private.account_mfa_ok())
    and (default_organization_id is null
         or default_organization_id in (select private.orgs_with_permission('org.view'))));

alter policy avatars_select_own on storage.objects
  using (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (select private.jwt_session_active())
    and (select private.account_mfa_ok()));

alter policy avatars_insert_own on storage.objects
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and name ~ '^[0-9a-f-]{36}/avatar-[A-Za-z0-9_-]{8,64}\.(png|jpeg|webp)$'
    and (select private.jwt_session_active())
    and (select private.account_mfa_ok()));

alter policy avatars_delete_own on storage.objects
  using (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (select private.jwt_session_active())
    and (select private.account_mfa_ok()));

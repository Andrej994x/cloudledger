-- R7 follow-ups from the independent re-check of 20261220000100.
--
-- R7-NEW-1 (residual): delete_own_account removes the user's memberships before the auth user,
-- so the `member.deleted` audit entries were still labelled with the deleting user's email
-- address. delete_own_account now marks the account as being deleted for the rest of its own
-- transaction (a transaction-local setting that only this function sets; the Data API exposes no
-- way to set custom settings), and write_audit treats a marked account like one that is gone.
--
-- R7-NEW-3: the governance actor trigger wrote auth.uid() back into `updated_by` during the
-- ON DELETE SET NULL cascade of the deleting user, leaving a reference to a deleted account
-- (PostgreSQL skips the foreign-key check on the cascade's own update). The trigger now stamps
-- only an account that still exists, and existing dangling references are cleared.
--
-- R7-NEW-4: my_sessions listed sessions past the 7-day maximum session age, which the database
-- already refuses (OD-07). They are no longer listed. Sessions past Supabase Auth's inactivity
-- timeout (paid plans) cannot be recognized in the database and remain listed until they expire.
--
-- Comment correction (R7-NEW-2 leftover): 20261218000100's note that Security activity carries
-- "no IP" is inaccurate; Supabase Auth's own audit events include the IP it recorded.

create or replace function private.write_audit(
  p_org uuid, p_action text, p_target_type text, p_target_id text,
  p_client uuid default null, p_metadata jsonb default '{}'::jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  gone boolean := uid is not null and (
    current_setting('cloudledger.deleting_account', true) = uid::text
    or not exists (select 1 from auth.users u where u.id = uid));
begin
  insert into public.audit_logs (organization_id, actor_id, actor_label, action, target_type, target_id, client_id, metadata)
  values (p_org,
          case when gone then null else uid end,
          case when gone then 'deleted account' else private.actor_label() end,
          p_action, p_target_type, p_target_id, p_client,
          coalesce(p_metadata, '{}'::jsonb));
end;
$$;
revoke all on function private.write_audit(uuid, text, text, text, uuid, jsonb) from public, anon, authenticated;

create or replace function public.delete_own_account(p_confirm_email text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  user_email text;
begin
  if uid is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  if private.mfa_required_for_user() then
    perform private.require_recent_mfa();
  elsif not private.recent_sign_in(600) then
    raise exception 'reauthentication_required' using errcode = '42501';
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

  -- Audit entries written from here on do not name the account (R7-NEW-1).
  perform set_config('cloudledger.deleting_account', uid::text, true);

  delete from public.organizations o
   where exists (select 1 from public.organization_members m
                  where m.organization_id = o.id and m.user_id = uid)
     and not exists (select 1 from public.organization_members m
                      where m.organization_id = o.id and m.user_id <> uid);
  delete from public.organization_members where user_id = uid;
  delete from auth.users where id = uid;
end;
$$;
revoke all on function public.delete_own_account(text) from public, anon;
grant execute on function public.delete_own_account(text) to authenticated;

create or replace function private.stamp_governance_actor()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
begin
  if uid is not null and exists (select 1 from auth.users u where u.id = uid) then
    new.updated_by := uid;
  elsif uid is null and new.updated_by is not null and not exists (
    select 1 from public.organization_members m
     where m.organization_id = new.organization_id and m.user_id = new.updated_by) then
    raise exception 'updated_by must be a member of the organization' using errcode = '23514';
  end if;
  -- An account deleting itself: keep the value the ON DELETE SET NULL cascade wrote.
  return new;
end;
$$;

-- Clear references left by R7-NEW-3 before this fix (only rows whose account no longer exists).
alter table public.governance_policies disable trigger user;
update public.governance_policies g set updated_by = null
 where g.updated_by is not null and not exists (select 1 from auth.users u where u.id = g.updated_by);
alter table public.governance_policies enable trigger user;

create or replace function public.my_sessions()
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
       and s.created_at > now() - private.session_max_age()
     order by coalesce(s.refreshed_at, s.updated_at, s.created_at) desc
     limit 50;
end;
$$;

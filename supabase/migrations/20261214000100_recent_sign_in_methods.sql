-- R1 (OD-09, A02-003): account deletion without MFA needs a recent sign-in with a method that
-- proves the user, not merely a recent session.
--
-- Supabase Auth records each sign-in in the access token's `amr` claim. A Google sign-in is
-- recorded when Supabase Auth completes it; Google may reuse an existing Google session without
-- asking for credentials, and Supabase Auth does not record Google's own authentication time.
-- So a recent Google sign-in no longer confirms a deletion. Accepted instead, within 10 minutes:
--   * `password`: a password sign-in (the user re-enters the password);
--   * `otp`: a sign-in with a code or link emailed to the account address. Supabase Auth
--     v2.197.0 records `otp` for email codes, magic links and recovery links
--     (docs/audit/authentication/remediation/r1-impl/amr-a.log).
-- With MFA the rule is unchanged: a recent authenticator verification (private.require_recent_mfa).

create or replace function private.recent_sign_in(p_seconds integer default 600)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1
      from jsonb_array_elements(coalesce((select auth.jwt()) -> 'amr', '[]'::jsonb)) e
     where e ->> 'method' in ('password', 'otp')
       and jsonb_typeof(e -> 'timestamp') = 'number'
       and (e ->> 'timestamp')::numeric >= extract(epoch from now()) - p_seconds
       and (e ->> 'timestamp')::numeric <= extract(epoch from now()) + 60);
$$;

comment on function private.recent_sign_in(integer) is
  'True when the caller''s token records a password or emailed-code sign-in within p_seconds (OD-09).';

revoke all on function private.recent_sign_in(integer) from public, anon;
grant execute on function private.recent_sign_in(integer) to authenticated, service_role;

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

  delete from public.organizations o
   where exists (select 1 from public.organization_members m
                  where m.organization_id = o.id and m.user_id = uid)
     and not exists (select 1 from public.organization_members m
                      where m.organization_id = o.id and m.user_id <> uid);
  delete from public.organization_members where user_id = uid;
  delete from auth.users where id = uid;
end;
$$;

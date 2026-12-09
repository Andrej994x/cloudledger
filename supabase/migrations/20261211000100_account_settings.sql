-- Account & profile settings (Phase 3): profile pictures in a private Storage bucket, the
-- profile email kept in sync with Supabase Auth, the caller's sign-in methods, and
-- self-service account deletion with reauthentication and last-owner protection.

-- Profile pictures ------------------------------------------------------------------------
-- Only the object path is stored. It must sit in the user's own folder of the `avatars`
-- bucket (`<user id>/avatar-<random>.<ext>`), so a profile can never point at someone else's
-- file.
alter table public.profiles add column avatar_path text;
alter table public.profiles add constraint profiles_avatar_path_own check (
  avatar_path is null or (
    avatar_path ~ '^[0-9a-f-]{36}/avatar-[A-Za-z0-9_-]{8,64}\.(png|jpeg|webp)$'
    and split_part(avatar_path, '/', 1) = id::text
  )
);
grant update (avatar_path) on public.profiles to authenticated;

-- Private bucket: files are served through short-lived signed URLs, never publicly. Size and
-- type limits are enforced by Storage itself.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('avatars', 'avatars', false, 2097152, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Each signed-in user can read, add and remove files in their own folder only. There is no
-- UPDATE policy: a new picture is a new object (no overwrites), the old one is removed.
create policy avatars_select_own on storage.objects for select to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy avatars_insert_own on storage.objects for insert to authenticated
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and name ~ '^[0-9a-f-]{36}/avatar-[A-Za-z0-9_-]{8,64}\.(png|jpeg|webp)$'
  );
create policy avatars_delete_own on storage.objects for delete to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- Profile email follows the verified Auth email ---------------------------------------------
-- Supabase Auth changes auth.users.email only after the change is confirmed (both addresses,
-- `double_confirm_changes`); the profile copy shown to other members follows it.
create function private.sync_profile_email()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.email is not null and new.email is distinct from old.email then
    update public.profiles set email = lower(new.email) where id = new.id;
  end if;
  return null;
end;
$$;
revoke all on function private.sync_profile_email() from public, anon, authenticated;
create trigger on_auth_user_email_changed after update of email on auth.users
  for each row execute function private.sync_profile_email();

-- The caller's sign-in methods ---------------------------------------------------------------
-- Whether a password is set is not part of the Auth user object; the Account page needs it
-- to offer "set" vs "change" and to refuse removing the last way to sign in.
create function public.account_auth_methods()
returns table (has_password boolean, email_confirmed boolean, providers text[])
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(u.encrypted_password, '') <> '',
         u.email_confirmed_at is not null,
         coalesce(
           (select array_agg(distinct i.provider order by i.provider)
              from auth.identities i where i.user_id = u.id),
           '{}')
    from auth.users u
   where u.id = (select auth.uid());
$$;
revoke all on function public.account_auth_methods() from public, anon, authenticated;
grant execute on function public.account_auth_methods() to authenticated;

-- Account deletion -----------------------------------------------------------------------------
-- Organizations in which the caller is the only owner. With other members the account cannot
-- be deleted (ownership must be transferred first); without them the organization is deleted
-- together with the account.
create function public.account_deletion_check()
returns table (organization_id uuid, name text, other_members integer, blocking boolean)
language sql
stable
security definer
set search_path = ''
as $$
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
$$;
revoke all on function public.account_deletion_check() from public, anon, authenticated;
grant execute on function public.account_deletion_check() to authenticated;

-- Deletes the caller's account. Requires:
--   * a sign-in within the last 10 minutes (newest `amr` timestamp in the access token), so
--     a stolen or long-lived session cannot delete the account;
--   * the account email typed as confirmation;
--   * no organization where the caller is the last owner and others remain;
--   * no profile pictures left (removed through the Storage API first; Storage forbids
--     deleting its rows with SQL).
-- Organizations where the caller is the only member are deleted; other memberships are
-- removed (audited) before the user row, whose deletion cascades sessions and identities.
create function public.delete_own_account(p_confirm_email text)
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

  select max((e ->> 'timestamp')::bigint) into last_auth
    from jsonb_array_elements(coalesce((select auth.jwt()) -> 'amr', '[]'::jsonb)) e;
  if last_auth is null or last_auth < extract(epoch from now())::bigint - 600 then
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
revoke all on function public.delete_own_account(text) from public, anon, authenticated;
grant execute on function public.delete_own_account(text) to authenticated;

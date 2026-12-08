-- Profiles for users who sign up with an OAuth provider (Google).
--
-- Email sign-up stores the name the visitor typed as user metadata `full_name`. OAuth
-- providers report the account name as `name` (Supabase Auth may also set `full_name`), so
-- the profile falls back to it instead of starting without a name. Everything else is
-- unchanged: one profile per auth user, created once, never overwritten.
--
-- No row is created when an OAuth identity is linked to an existing user with the same
-- email (Supabase Auth automatic identity linking adds an auth.identities row, not an
-- auth.users row), so memberships, roles and permissions stay with the existing user.
--
-- `create or replace` keeps the function's owner and privileges (see test 018).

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
  return new;
end;
$$;

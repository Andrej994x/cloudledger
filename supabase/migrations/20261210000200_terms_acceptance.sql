-- Terms of Service / Privacy Policy acceptance at registration (Phase 2).
--
-- One row per user: the document version accepted, when (server time) and how. Kept in the
-- private schema: it is not exposed through the Data API, colleagues cannot read it, and only
-- the functions below write it.
--   - Email sign-up: the form requires an explicit checkbox and sends `terms_version` as user
--     metadata; the new-user trigger records it at account creation.
--   - Google: the button is shown with "By continuing, you agree to …"; /auth/callback calls
--     accept_terms after the code exchange.

create table private.terms_acceptances (
  user_id uuid primary key references auth.users (id) on delete cascade,
  version text not null check (version ~ '^\d{4}-\d{2}-\d{2}$'),
  method text not null check (method in ('signup_checkbox', 'google')),
  accepted_at timestamptz not null default now()
);
revoke all on private.terms_acceptances from public, anon, authenticated;
grant select on private.terms_acceptances to service_role;

-- New-user trigger: profile (unchanged behaviour) plus the acceptance sent with an email sign-up.
create or replace function private.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  terms text := new.raw_user_meta_data ->> 'terms_version';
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

  if terms ~ '^\d{4}-\d{2}-\d{2}$' then
    insert into private.terms_acceptances (user_id, version, method)
    values (new.id, terms, 'signup_checkbox')
    on conflict (user_id) do nothing;
  end if;
  return new;
end;
$$;

-- Records (or updates to a newer version) the caller's acceptance. Idempotent for the same
-- version, so repeated Google sign-ins keep the original acceptance time.
create function public.accept_terms(p_version text, p_method text)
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
  if p_version is null or p_version !~ '^\d{4}-\d{2}-\d{2}$' or p_method is distinct from 'google' then
    raise exception 'Invalid terms acceptance' using errcode = '22023';
  end if;
  insert into private.terms_acceptances (user_id, version, method)
  values (uid, p_version, p_method)
  on conflict (user_id) do update
    set version = excluded.version, method = excluded.method, accepted_at = now()
    where private.terms_acceptances.version is distinct from excluded.version;
end;
$$;
revoke all on function public.accept_terms(text, text) from public, anon, authenticated;
grant execute on function public.accept_terms(text, text) to authenticated;

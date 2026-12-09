-- Reject access tokens whose Auth session no longer exists.
--
-- Supabase access tokens are self-contained JWTs: after a user is deleted or signs out, a token
-- already issued keeps a valid signature until it expires (`jwt_expiry`, 1 hour). Supabase's
-- session guide recommends checking that the token's `session_id` claim still names a row in
-- `auth.sessions`; deleting a user deletes its sessions, and signing out deletes the affected
-- ones. The check runs
--   * before every Data API request, as a PostgREST pre-request function (documented in
--     "Securing your API"), and
--   * in the avatar Storage policies, because the pre-request function does not run for Storage.
-- Only the `authenticated` role is checked: service-role requests carry no session.

create function private.jwt_session_active()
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
  );
end;
$$;

comment on function private.jwt_session_active() is
  'False when an authenticated request''s session has ended (user deleted or signed out).';

revoke all on function private.jwt_session_active() from public, anon;
grant execute on function private.jwt_session_active() to authenticated, service_role;

create function public.check_request()
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.jwt_session_active() then
    raise sqlstate 'PGRST' using
      message = json_build_object(
        'code', 'session_ended',
        'message', 'Your session has ended. Sign in again.')::text,
      detail = json_build_object('status', 401, 'headers', json_build_object())::text;
  end if;
end;
$$;

comment on function public.check_request() is
  'PostgREST pre-request check: rejects tokens whose Auth session has ended (HTTP 401).';

-- PostgREST runs the pre-request function as the request's role. `anon` has no Data API
-- access at all (no table or function grants, see 001_security_invariants), so it is not
-- granted this function either: anonymous requests stay refused with 42501, as before.
revoke all on function public.check_request() from public, anon;
grant execute on function public.check_request() to authenticated, service_role;

alter role authenticator set pgrst.db_pre_request = 'public.check_request';
notify pgrst, 'reload config';

-- Avatar objects: the same session check for Storage.
alter policy avatars_select_own on storage.objects
  using (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (select private.jwt_session_active())
  );

alter policy avatars_insert_own on storage.objects
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and name ~ '^[0-9a-f-]{36}/avatar-[A-Za-z0-9_-]{8,64}\.(png|jpeg|webp)$'
    and (select private.jwt_session_active())
  );

alter policy avatars_delete_own on storage.objects
  using (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (select private.jwt_session_active())
  );

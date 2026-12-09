-- Phase 4 final review: step-up for a user's own client access.
--
-- private.step_up_access_change() exempted client_members rows of the caller themselves, so
-- that accepting an invitation (which adds the invitee's own client access) works before the
-- invitee has set up two-step verification. The exemption was broader than that: an owner or
-- admin with restricted client access could add themselves to more clients through the Data
-- API without a recent verification (still aal2, but no step-up).
--
-- The exemption now depends on who runs the statement, not on whose row it is:
--   * direct writes from clients run as the `authenticated` role and always need step-up;
--   * writes made inside security-definer functions that validate the operation themselves
--     (accept_invitation checks the token, expiry and the invitee's email) run as the
--     function owner and are not prompted again.

create or replace function private.step_up_access_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if pg_trigger_depth() = 1
     and (select auth.uid()) is not null
     and current_user = 'authenticated' then
    perform private.require_recent_mfa();
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

revoke all on function private.step_up_access_change() from public, anon;

-- Invitation acceptance with specific outcomes (Phase 2), so the invitation page can say
-- what happened. Only someone signed in and holding the token learns them; an unknown
-- token is still just 'invalid', and the email check is unchanged.
--   accepted          joined (or was already a member: no duplicate, role kept)
--   already_accepted  this user accepted the invitation before (safe to continue)
--   used              accepted by another account
--   revoked           withdrawn by an admin
--   expired           past expires_at
--   wrong_account     sent to a different email than the signed-in account
--   invalid           unknown token
--   rate_limited      too many attempts (every attempt counts, as before)
-- Same signature and return type, so existing grants (authenticated only) are kept.

create or replace function public.accept_invitation(p_token text)
returns table (outcome text, organization_id uuid)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  uid uuid := (select auth.uid());
  user_email text;
  inv public.organization_invitations;
begin
  if uid is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if not private.rate_limit_hit('accept_invite:' || uid, 20, 3600) then
    return query select 'rate_limited'::text, null::uuid;
    return;
  end if;
  select lower(email) into user_email from auth.users where id = uid;
  select * into inv from public.organization_invitations
   where token_hash = encode(extensions.digest(coalesce(p_token, ''), 'sha256'), 'hex')
   for update;
  if not found then
    return query select 'invalid'::text, null::uuid;
    return;
  end if;
  if inv.accepted_at is not null then
    if inv.accepted_by = uid then
      return query select 'already_accepted'::text, inv.organization_id;
    else
      return query select 'used'::text, null::uuid;
    end if;
    return;
  end if;
  if inv.revoked_at is not null then
    return query select 'revoked'::text, null::uuid;
    return;
  end if;
  if inv.expires_at < now() then
    return query select 'expired'::text, null::uuid;
    return;
  end if;
  if inv.email <> user_email then
    return query select 'wrong_account'::text, null::uuid;
    return;
  end if;

  insert into public.organization_members (organization_id, user_id, role, client_access)
  values (inv.organization_id, uid, inv.role, inv.client_access)
  on conflict on constraint organization_members_pkey do nothing;

  insert into public.client_members (organization_id, client_id, user_id)
  select inv.organization_id, c.id, uid from public.clients c
  where c.organization_id = inv.organization_id and c.id = any (inv.client_ids)
  on conflict do nothing;

  update public.organization_invitations set accepted_at = now(), accepted_by = uid where id = inv.id;
  update public.profiles set default_organization_id = inv.organization_id
   where id = uid and default_organization_id is null;
  return query select 'accepted'::text, inv.organization_id;
end;
$$;

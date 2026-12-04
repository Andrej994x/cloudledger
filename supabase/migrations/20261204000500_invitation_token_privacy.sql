-- Invitation token hashes are only ever compared inside accept_invitation() (SECURITY
-- DEFINER). Administrators listing invitations do not need them, so remove the column from
-- the client-visible projection (defense in depth: the value is a SHA-256 of a random token).
revoke select on public.organization_invitations from authenticated;
grant select (id, organization_id, email, role, client_access, client_ids, invited_by, expires_at,
              accepted_at, accepted_by, revoked_at, created_at)
  on public.organization_invitations to authenticated;

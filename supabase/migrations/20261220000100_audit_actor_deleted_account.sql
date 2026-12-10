-- R7 (R7-NEW-1): self-service account deletion failed with 23503 for anyone who had created
-- rows in an organization that outlives the account (for example an organization creator who
-- shares it). Deleting the auth user sets those `created_by`-style references to null; that
-- update fires the audit trigger, which recorded `actor_id = auth.uid()`, the account whose row
-- had just been deleted, so `audit_logs_actor_id_fkey` rolled the whole deletion back.
-- Operator deletion was not affected (no auth.uid()).
--
-- An audit entry written for an account that no longer exists now records no actor id and the
-- label 'deleted account' (no email address: the account holder asked for deletion).
--
-- Correction to 20261219000100's header (R7-NEW-2): my_security_activity returns time, kind
-- and, for Supabase Auth's own audit events, the IP address it recorded (the caller's own).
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
  gone boolean := uid is not null and not exists (select 1 from auth.users u where u.id = uid);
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

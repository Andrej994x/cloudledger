-- Audits including or excluding a subscription from synchronization.
--
-- Members with `connections.manage` change `cloud_subscriptions.is_selected` directly (column
-- grant + RLS). The audit entry is written by the database so no client can skip it. The sync
-- engine never writes `is_selected`, so only user changes are recorded.

create or replace function private.audit_subscription_selection()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null then
    return null;
  end if;
  perform private.write_audit(
    new.organization_id, 'connection.subscriptions_selected', 'connection', new.connection_id::text,
    new.client_id,
    jsonb_build_object('subscription', new.display_name, 'subscription_id', new.external_id,
                       'selected', new.is_selected));
  return null;
end;
$$;

revoke all on function private.audit_subscription_selection() from public;

create trigger audit_subscription_selection
  after update of is_selected on public.cloud_subscriptions
  for each row
  when (old.is_selected is distinct from new.is_selected)
  execute function private.audit_subscription_selection();

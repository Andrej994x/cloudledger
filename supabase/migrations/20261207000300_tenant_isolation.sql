-- =============================================================================
-- Tenant isolation and actor binding (remediation B1-W3: F-203, F-20, F-09, F-270, F-271,
-- F-243, O-01). Existing rows are validated and repaired before each new constraint.
-- =============================================================================

-- ---------------------------------------------------------------------------------------
-- Explicit-user permission helpers (the auth.uid() versions are unchanged)
-- ---------------------------------------------------------------------------------------
create or replace function private.user_can_access_client(p_user uuid, p_client uuid, p_permission text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.clients c
      join public.organization_members m on m.organization_id = c.organization_id and m.user_id = p_user
     where c.id = p_client
       and p_permission = any (private.role_permissions(m.role))
       and (m.client_access = 'all'
            or exists (select 1 from public.client_members cm where cm.client_id = c.id and cm.user_id = p_user)));
$$;

-- Locks the connection and the given user's membership/grant rows, then checks that the user
-- may manage the connection (same rules as can_manage_connection). Raises 42501 otherwise.
create or replace function private.lock_manageable_connection_for(p_connection_id uuid, p_user uuid)
returns public.cloud_connections
language plpgsql
security definer
set search_path = ''
as $$
declare
  conn public.cloud_connections;
begin
  if p_user is null then
    raise exception 'Connection not found or not manageable' using errcode = '42501';
  end if;
  select * into conn from public.cloud_connections where id = p_connection_id for update;
  if not found then
    raise exception 'Connection not found or not manageable' using errcode = '42501';
  end if;
  perform 1 from public.organization_members
   where organization_id = conn.organization_id and user_id = p_user for share;
  perform 1 from public.client_members
   where organization_id = conn.organization_id and client_id = conn.client_id and user_id = p_user for share;
  if conn.is_synthetic
     or (select is_demo from public.organizations where id = conn.organization_id)
     or not private.user_can_access_client(p_user, conn.client_id, 'connections.manage') then
    raise exception 'Connection not found or not manageable' using errcode = '42501';
  end if;
  return conn;
end;
$$;

create or replace function private.lock_manageable_connection(p_connection_id uuid)
returns public.cloud_connections
language sql
security definer
set search_path = ''
as $$
  select private.lock_manageable_connection_for(p_connection_id, (select auth.uid()));
$$;

revoke all on function private.user_can_access_client(uuid, uuid, text) from public, anon, authenticated;
revoke all on function private.lock_manageable_connection_for(uuid, uuid) from public, anon, authenticated;
revoke all on function private.lock_manageable_connection(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------
-- F-203: saved views and notification preferences require current membership
-- ---------------------------------------------------------------------------------------
drop policy saved_views_select on public.saved_views;
drop policy saved_views_delete on public.saved_views;
create policy saved_views_select on public.saved_views for select to authenticated
  using (user_id = (select auth.uid()) and organization_id in (select private.orgs_with_permission('org.view')));
create policy saved_views_delete on public.saved_views for delete to authenticated
  using (user_id = (select auth.uid()) and organization_id in (select private.orgs_with_permission('org.view')));

drop policy notification_prefs_select on public.notification_preferences;
drop policy notification_prefs_update on public.notification_preferences;
create policy notification_prefs_select on public.notification_preferences for select to authenticated
  using (user_id = (select auth.uid()) and organization_id in (select private.orgs_with_permission('notifications.view')));
create policy notification_prefs_update on public.notification_preferences for update to authenticated
  using (user_id = (select auth.uid()) and organization_id in (select private.orgs_with_permission('notifications.view')))
  with check (user_id = (select auth.uid()) and organization_id in (select private.orgs_with_permission('notifications.view')));

-- Removing a member also removes their per-organization state and assignments, so a later
-- re-invitation starts clean and nothing stays assigned to a non-member (F-243).
create or replace function private.cleanup_removed_member()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.saved_views where organization_id = old.organization_id and user_id = old.user_id;
  delete from public.notification_preferences where organization_id = old.organization_id and user_id = old.user_id;
  update public.security_findings set assigned_to = null
   where organization_id = old.organization_id and assigned_to = old.user_id;
  update public.recommendations set assigned_to = null
   where organization_id = old.organization_id and assigned_to = old.user_id;
  return null;
end;
$$;
revoke all on function private.cleanup_removed_member() from public, anon, authenticated;
create trigger cleanup_removed_member after delete on public.organization_members
  for each row execute function private.cleanup_removed_member();

-- Repair: state of users who are no longer members.
delete from public.saved_views v
 where not exists (select 1 from public.organization_members m
                    where m.organization_id = v.organization_id and m.user_id = v.user_id);
delete from public.notification_preferences p
 where not exists (select 1 from public.organization_members m
                    where m.organization_id = p.organization_id and m.user_id = p.user_id);

-- ---------------------------------------------------------------------------------------
-- F-20: budget scopes are mutually exclusive and tenant-consistent
-- ---------------------------------------------------------------------------------------
-- Repair: clear references that do not belong to the budget's scope (the scope columns are
-- otherwise immutable, so the immutability trigger is suspended for these statements only).
alter table public.budgets disable trigger budgets_immutable;
update public.budgets set project_id = null, environment_id = null
 where scope_type = 'subscription' and (project_id is not null or environment_id is not null);
update public.budgets set subscription_id = null, environment_id = null
 where scope_type = 'project' and (subscription_id is not null or environment_id is not null);
update public.budgets set subscription_id = null, project_id = null
 where scope_type = 'environment' and (subscription_id is not null or project_id is not null);
alter table public.budgets enable trigger budgets_immutable;

do $$
declare
  c text;
begin
  for c in
    select conname from pg_constraint
     where conrelid = 'public.budgets'::regclass and contype = 'c'
       and pg_get_constraintdef(oid) like '%scope_type = ''organization''%'
  loop
    execute format('alter table public.budgets drop constraint %I', c);
  end loop;
end;
$$;

alter table public.budgets add constraint budgets_scope_exclusive check (
  (scope_type = 'organization' and client_id is null and subscription_id is null and project_id is null and environment_id is null)
  or (scope_type = 'client' and client_id is not null and subscription_id is null and project_id is null and environment_id is null)
  or (scope_type = 'subscription' and client_id is not null and subscription_id is not null and project_id is null and environment_id is null)
  or (scope_type = 'project' and client_id is not null and project_id is not null and subscription_id is null and environment_id is null)
  or (scope_type = 'environment' and environment_id is not null and subscription_id is null and project_id is null)
);
-- With subscription/project only allowed together with a client, the composite foreign keys
-- (client_id, subscription_id) and (client_id, project_id) always apply; client and
-- environment are bound to the organization by (organization_id, client_id) and
-- (organization_id, environment_id).

-- ---------------------------------------------------------------------------------------
-- F-09: no caller-chosen audit events. Every remaining event is written by the operation
-- that performs it (credential functions, report insert trigger, subscription selection
-- trigger, consent completion below).
-- ---------------------------------------------------------------------------------------
drop function public.record_audit_event(uuid, text, text, text, uuid, jsonb);

-- ---------------------------------------------------------------------------------------
-- F-271: connections are created only through functions; no caller-chosen system columns
-- ---------------------------------------------------------------------------------------
drop policy connections_insert on public.cloud_connections;
revoke insert on public.cloud_connections from authenticated;

-- Multi-tenant consent, step 1 (user session): creates the pending connection.
create or replace function public.start_consent_connection(
  p_client uuid, p_display_name text, p_application_id text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  cl public.clients;
  new_id uuid;
begin
  cl := private.lock_client_for_connection_manager(p_client);
  insert into public.cloud_connections (organization_id, client_id, provider, display_name, auth_method,
                                        application_id, status, status_message, created_by)
  values (cl.organization_id, cl.id, 'azure', p_display_name, 'multi_tenant_consent',
          lower(p_application_id), 'pending', 'Waiting for administrator consent in Microsoft Entra ID.',
          (select auth.uid()))
  returning id into new_id;
  return new_id;
end;
$$;
revoke all on function public.start_consent_connection(uuid, text, text) from public, anon;
grant execute on function public.start_consent_connection(uuid, text, text) to authenticated;

-- Multi-tenant consent, step 2 (server, service role): binds the tenant the SERVER verified,
-- re-checking in the same transaction that p_actor may still manage the connection, and
-- records the audit event attributed to p_actor.
create or replace function public.complete_consent_connection(
  p_connection_id uuid, p_actor uuid, p_tenant_id text, p_status_message text,
  p_subscription_count integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  conn public.cloud_connections;
begin
  conn := private.lock_manageable_connection_for(p_connection_id, p_actor);
  if conn.auth_method <> 'multi_tenant_consent' or conn.status <> 'pending'
     or conn.external_tenant_id is not null then
    raise exception 'This connection is not waiting for consent' using errcode = '22023';
  end if;
  update public.cloud_connections
     set external_tenant_id = lower(p_tenant_id), status_message = p_status_message,
         last_validated_at = now()
   where id = conn.id;
  insert into public.audit_logs (organization_id, actor_id, actor_label, action, target_type, target_id, client_id, metadata)
  values (conn.organization_id, p_actor,
          coalesce((select p.email from public.profiles p where p.id = p_actor), 'system'),
          'connection.validated', 'connection', conn.id::text, conn.client_id,
          jsonb_build_object('auth_method', 'multi_tenant_consent', 'subscriptions', coalesce(p_subscription_count, 0)));
end;
$$;
revoke all on function public.complete_consent_connection(uuid, uuid, text, text, integer) from public, anon, authenticated;
grant execute on function public.complete_consent_connection(uuid, uuid, text, text, integer) to service_role;

-- ---------------------------------------------------------------------------------------
-- F-270: attribution columns are derived from the session, never supplied
-- ---------------------------------------------------------------------------------------
create or replace function private.stamp_governance_actor()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is not null then
    new.updated_by := (select auth.uid());
  elsif new.updated_by is not null and not exists (
    select 1 from public.organization_members m
     where m.organization_id = new.organization_id and m.user_id = new.updated_by) then
    raise exception 'updated_by must be a member of the organization' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function private.stamp_governance_actor() from public, anon, authenticated;
create trigger stamp_governance_actor before insert or update on public.governance_policies
  for each row execute function private.stamp_governance_actor();

drop policy invitations_insert on public.organization_invitations;
create policy invitations_insert on public.organization_invitations for insert to authenticated
  with check (organization_id in (select private.orgs_with_permission('members.manage'))
              and invited_by = (select auth.uid()) and accepted_at is null and accepted_by is null
              and revoked_at is null and expires_at <= now() + interval '30 days');
revoke insert on public.organization_invitations from authenticated;
grant insert (id, organization_id, email, role, client_access, client_ids, token_hash, invited_by, expires_at)
  on public.organization_invitations to authenticated;

-- Repair existing attribution.
update public.governance_policies g set updated_by = null
 where updated_by is not null and not exists (
   select 1 from public.organization_members m where m.organization_id = g.organization_id and m.user_id = g.updated_by);
update public.organization_invitations set accepted_by = null
 where accepted_at is null and accepted_by is not null;

-- ---------------------------------------------------------------------------------------
-- F-243: assignees must be current members with access to the item's client
-- ---------------------------------------------------------------------------------------
create or replace function private.check_assignee()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.assigned_to is not null
     and (tg_op = 'INSERT' or new.assigned_to is distinct from old.assigned_to)
     and not private.user_can_access_client(new.assigned_to, new.client_id, tg_argv[0]) then
    raise exception 'The assignee must be a member with access to this client' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function private.check_assignee() from public, anon, authenticated;
create trigger check_assignee before insert or update of assigned_to on public.security_findings
  for each row execute function private.check_assignee('security.view');
create trigger check_assignee before insert or update of assigned_to on public.recommendations
  for each row execute function private.check_assignee('recommendations.view');

update public.security_findings f set assigned_to = null
 where assigned_to is not null and not private.user_can_access_client(assigned_to, client_id, 'security.view');
update public.recommendations r set assigned_to = null
 where assigned_to is not null and not private.user_can_access_client(assigned_to, client_id, 'recommendations.view');

-- ---------------------------------------------------------------------------------------
-- O-01: child rows reference their parent within the same organization
-- ---------------------------------------------------------------------------------------
alter table public.sync_jobs add constraint sync_jobs_org_id_key unique (organization_id, id);
alter table public.budgets add constraint budgets_org_id_key unique (organization_id, id);

-- Repair: a child takes its parent's organization (writers are service-only; no user data
-- moves between tenants), a change keeps no reference to another organization's job.
update public.sync_job_events e set organization_id = j.organization_id
  from public.sync_jobs j where j.id = e.job_id and j.organization_id <> e.organization_id;
update public.budget_alerts a set organization_id = b.organization_id
  from public.budgets b where b.id = a.budget_id and b.organization_id <> a.organization_id;
update public.resource_changes c set sync_job_id = null
  from public.sync_jobs j where j.id = c.sync_job_id and j.organization_id <> c.organization_id;

alter table public.sync_job_events drop constraint sync_job_events_job_id_fkey,
  add constraint sync_job_events_job_fkey foreign key (organization_id, job_id)
    references public.sync_jobs (organization_id, id) on delete cascade;
alter table public.budget_alerts drop constraint budget_alerts_budget_id_fkey,
  add constraint budget_alerts_budget_fkey foreign key (organization_id, budget_id)
    references public.budgets (organization_id, id) on delete cascade;
alter table public.resource_changes drop constraint resource_changes_sync_job_id_fkey,
  add constraint resource_changes_sync_job_fkey foreign key (organization_id, sync_job_id)
    references public.sync_jobs (organization_id, id) on delete set null (sync_job_id);

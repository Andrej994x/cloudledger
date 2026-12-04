-- =============================================================================
-- CloudLedger — Migration 0400: notifications, audit logging, reports, rate limiting,
-- application RPCs, analytics functions and worker functions.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Notifications
-- -----------------------------------------------------------------------------
create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  client_id uuid,
  user_id uuid not null references auth.users (id) on delete cascade,
  category text not null check (category in ('budget_threshold', 'cost_anomaly', 'security_finding', 'resource_health', 'sync_failed', 'credential_expiring', 'infrastructure_change', 'recommendation')),
  severity text not null check (severity in ('critical', 'high', 'medium', 'low', 'info')),
  title text not null check (char_length(title) <= 200),
  body text check (char_length(body) <= 1000),
  -- Application-relative path only (validated): never an absolute URL.
  link_path text check (link_path is null or link_path ~ '^/[A-Za-z0-9/_\-?=&.%]*$'),
  dedupe_key text not null check (char_length(dedupe_key) <= 300),
  read_at timestamptz,
  created_at timestamptz not null default now(),
  unique (user_id, organization_id, dedupe_key),
  foreign key (organization_id, client_id) references public.clients (organization_id, id) on delete cascade
);
create index notifications_user_idx on public.notifications (user_id, organization_id, created_at desc);
create index notifications_unread_idx on public.notifications (user_id, organization_id) where read_at is null;

create table public.notification_preferences (
  user_id uuid not null references auth.users (id) on delete cascade,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  category text not null check (category in ('budget_threshold', 'cost_anomaly', 'security_finding', 'resource_health', 'sync_failed', 'credential_expiring', 'infrastructure_change', 'recommendation')),
  in_app boolean not null default true,
  email boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, organization_id, category)
);

-- -----------------------------------------------------------------------------
-- Audit log (append-only for application users)
-- -----------------------------------------------------------------------------
create table public.audit_logs (
  id bigint generated always as identity primary key,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  actor_id uuid references auth.users (id) on delete set null,
  actor_label text not null check (char_length(actor_label) <= 320),
  action text not null check (action ~ '^[a-z_]+\.[a-z_]+$'),
  target_type text not null check (char_length(target_type) <= 60),
  target_id text check (char_length(target_id) <= 200),
  client_id uuid,
  metadata jsonb not null default '{}'::jsonb check (pg_column_size(metadata) < 8192),
  created_at timestamptz not null default now()
);
create index audit_logs_org_time_idx on public.audit_logs (organization_id, created_at desc);

-- Reports generated (metadata only; content is rendered on demand under authorization).
create table public.reports (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  client_id uuid,
  report_type text not null check (report_type in ('executive', 'client_infrastructure', 'monthly_cost', 'security_posture', 'operational_health', 'infrastructure_changes', 'optimization', 'governance')),
  scope jsonb not null default '{}'::jsonb,
  date_from date not null,
  date_to date not null,
  format text not null default 'html' check (format in ('html', 'csv', 'pdf')),
  generated_by uuid not null references auth.users (id) on delete cascade,
  generated_at timestamptz not null default now(),
  foreign key (organization_id, client_id) references public.clients (organization_id, id) on delete cascade,
  check (date_from <= date_to and date_to - date_from <= 400)
);
create index reports_org_idx on public.reports (organization_id, generated_at desc);

-- Fixed-window rate limiting for sensitive operations. Private, function access only.
create table private.rate_limits (
  key text not null,
  window_start timestamptz not null,
  hits integer not null default 0,
  primary key (key, window_start)
);
alter table private.rate_limits enable row level security;
revoke all on private.rate_limits from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- Private helpers: audit, notify, rate limit
-- -----------------------------------------------------------------------------
create or replace function private.actor_label()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select email from public.profiles where id = (select auth.uid())), 'system');
$$;

create or replace function private.write_audit(
  p_org uuid, p_action text, p_target_type text, p_target_id text,
  p_client uuid default null, p_metadata jsonb default '{}'::jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.audit_logs (organization_id, actor_id, actor_label, action, target_type, target_id, client_id, metadata)
  values (p_org, (select auth.uid()), private.actor_label(), p_action, p_target_type, p_target_id, p_client,
          coalesce(p_metadata, '{}'::jsonb));
end;
$$;

-- Fans a notification out to every member who may see it (permission + client access)
-- and has not disabled the category. Idempotent through (user, org, dedupe_key).
create or replace function private.notify(
  p_org uuid, p_client uuid, p_category text, p_severity text, p_title text, p_body text,
  p_link text, p_dedupe_key text, p_permission text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  inserted integer;
begin
  insert into public.notifications (organization_id, client_id, user_id, category, severity, title, body, link_path, dedupe_key)
  select p_org, p_client, m.user_id, p_category, p_severity, p_title, p_body, p_link, p_dedupe_key
  from public.organization_members m
  where m.organization_id = p_org
    and p_permission = any (private.role_permissions(m.role))
    and (p_client is null and m.client_access = 'all'
         or p_client is not null and (m.client_access = 'all'
              or exists (select 1 from public.client_members cm where cm.client_id = p_client and cm.user_id = m.user_id)))
    and coalesce((select np.in_app from public.notification_preferences np
                  where np.user_id = m.user_id and np.organization_id = p_org and np.category = p_category), true)
  on conflict (user_id, organization_id, dedupe_key) do nothing;
  get diagnostics inserted = row_count;
  return inserted;
end;
$$;

create or replace function private.rate_limit_hit(p_key text, p_limit integer, p_window_seconds integer)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  w timestamptz := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  current_hits integer;
begin
  insert into private.rate_limits (key, window_start, hits) values (p_key, w, 1)
  on conflict (key, window_start) do update set hits = private.rate_limits.hits + 1
  returning hits into current_hits;
  delete from private.rate_limits where window_start < now() - interval '1 day';
  return current_hits <= p_limit;
end;
$$;

-- -----------------------------------------------------------------------------
-- Audit and history triggers
-- -----------------------------------------------------------------------------
create or replace function private.audit_row_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  doc jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  prev jsonb := case when tg_op = 'INSERT' then '{}'::jsonb else to_jsonb(old) end;
  org uuid := coalesce((doc ->> 'organization_id')::uuid, (doc ->> 'id')::uuid);
  client uuid := (doc ->> 'client_id')::uuid;
  verb text := case tg_op when 'INSERT' then 'created' when 'UPDATE' then 'updated' else 'deleted' end;
  entity text := tg_argv[0];
  changed jsonb := '{}'::jsonb;
  k text;
begin
  -- The organization itself is being deleted (cascade): nothing to audit.
  if org is null or not exists (select 1 from public.organizations where id = org) then
    return null;
  end if;
  if tg_op = 'UPDATE' then
    for k in select jsonb_object_keys(doc) loop
      if k not in ('updated_at', 'last_sync_at', 'last_successful_sync_at', 'last_validated_at', 'capabilities', 'status_message')
         and (doc -> k) is distinct from (prev -> k) then
        changed := changed || jsonb_build_object(k, jsonb_build_object('from', prev -> k, 'to', doc -> k));
      end if;
    end loop;
    if changed = '{}'::jsonb then
      return null;
    end if;
    -- Never copy free-text notes or settings blobs wholesale into the audit trail.
    changed := changed - 'notes' - 'description' - 'settings';
  end if;
  if entity = 'organization' and tg_op = 'DELETE' then
    return null;
  end if;
  perform private.write_audit(
    org, entity || '.' || verb, entity, coalesce(doc ->> 'id', doc ->> 'user_id'), client,
    case when tg_op = 'UPDATE' then jsonb_build_object('changes', changed)
         else jsonb_strip_nulls(jsonb_build_object('name', coalesce(doc ->> 'name', doc ->> 'display_name'),
              'role', doc ->> 'role', 'email', doc ->> 'email', 'user_id', doc ->> 'user_id')) end
  );
  return null;
end;
$$;

create trigger audit_organizations after update on public.organizations
  for each row execute function private.audit_row_change('organization');
create trigger audit_clients after insert or update on public.clients
  for each row execute function private.audit_row_change('client');
create trigger audit_members after insert or update or delete on public.organization_members
  for each row execute function private.audit_row_change('member');
create trigger audit_invitations after insert or update on public.organization_invitations
  for each row execute function private.audit_row_change('invitation');
create trigger audit_connections after insert or delete on public.cloud_connections
  for each row execute function private.audit_row_change('connection');
create trigger audit_budgets after insert or update or delete on public.budgets
  for each row execute function private.audit_row_change('budget');
create trigger audit_governance after insert or update on public.governance_policies
  for each row execute function private.audit_row_change('governance_policy');
create trigger audit_projects after insert or update on public.projects
  for each row execute function private.audit_row_change('project');
create trigger audit_rules after insert or update or delete on public.classification_rules
  for each row execute function private.audit_row_change('classification_rule');

-- Finding / recommendation lifecycle history + audit, recorded by the database so that it
-- cannot be skipped by any client.
create or replace function private.track_finding_status()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status is distinct from old.status then
    if new.status = 'resolved' and old.status <> 'resolved' then
      new.resolved_at := now();
    elsif new.status <> 'resolved' then
      new.resolved_at := null;
    end if;
    insert into public.security_finding_history (organization_id, client_id, finding_id, event_type, from_status, to_status, actor_id)
    values (new.organization_id, new.client_id, new.id,
            case when (select auth.uid()) is null and new.status = 'resolved' then 'auto_resolved'
                 when (select auth.uid()) is null and old.status = 'resolved' then 'reopened'
                 else 'status_changed' end,
            old.status, new.status, (select auth.uid()));
    if (select auth.uid()) is not null then
      perform private.write_audit(new.organization_id, 'finding.status_changed', 'security_finding', new.id::text, new.client_id,
        jsonb_build_object('from', old.status, 'to', new.status, 'title', new.title));
    end if;
  end if;
  if new.assigned_to is distinct from old.assigned_to then
    insert into public.security_finding_history (organization_id, client_id, finding_id, event_type, actor_id, note)
    values (new.organization_id, new.client_id, new.id, 'assigned', (select auth.uid()), new.assigned_to::text);
  end if;
  return new;
end;
$$;
create trigger security_findings_status before update on public.security_findings
  for each row execute function private.track_finding_status();

create or replace function private.track_recommendation_status()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status is distinct from old.status then
    insert into public.recommendation_history (organization_id, client_id, recommendation_id, event_type, from_status, to_status, actor_id)
    values (new.organization_id, new.client_id, new.id,
            case when (select auth.uid()) is null and new.status = 'completed' then 'auto_resolved'
                 when (select auth.uid()) is null and new.status = 'open' then 'reopened'
                 else 'status_changed' end,
            old.status, new.status, (select auth.uid()));
    if (select auth.uid()) is not null then
      perform private.write_audit(new.organization_id, 'recommendation.status_changed', 'recommendation', new.id::text, new.client_id,
        jsonb_build_object('from', old.status, 'to', new.status, 'title', new.title));
    end if;
  end if;
  if new.assigned_to is distinct from old.assigned_to then
    insert into public.recommendation_history (organization_id, client_id, recommendation_id, event_type, actor_id, note)
    values (new.organization_id, new.client_id, new.id, 'assigned', (select auth.uid()), new.assigned_to::text);
  end if;
  return new;
end;
$$;
create trigger recommendations_status before update on public.recommendations
  for each row execute function private.track_recommendation_status();

-- Manual classification changes are recorded in the change history.
create or replace function private.track_classification_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  diff jsonb := '[]'::jsonb;
begin
  if new.project_id is distinct from old.project_id then
    diff := diff || jsonb_build_array(jsonb_build_object('path', 'project',
      'before', (select name from public.projects where id = old.project_id),
      'after', (select name from public.projects where id = new.project_id)));
  end if;
  if new.environment_id is distinct from old.environment_id then
    diff := diff || jsonb_build_array(jsonb_build_object('path', 'environment',
      'before', (select name from public.environments where id = old.environment_id),
      'after', (select name from public.environments where id = new.environment_id)));
  end if;
  if jsonb_array_length(diff) > 0 then
    insert into public.resource_changes (organization_id, client_id, resource_id, resource_name, resource_type, change_type, summary, diff, source, actor)
    values (new.organization_id, new.client_id, new.id, new.name, new.provider_type, 'classification_changed',
            case when new.project_source = 'manual' or new.environment_source = 'manual'
                 then 'Classification updated manually' else 'Classification updated by rule' end,
            diff,
            case when (select auth.uid()) is null then 'sync' else 'user' end,
            case when (select auth.uid()) is null then null else private.actor_label() end);
  end if;
  return new;
end;
$$;
create trigger resources_classification after update of project_id, environment_id on public.resources
  for each row execute function private.track_classification_change();

-- Validate project/environment manual assignment source values supplied by users.
create or replace function private.validate_classification_source()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.project_id is null then new.project_source := 'none'; end if;
  if new.environment_id is null then new.environment_source := 'none'; end if;
  if new.project_id is not null and new.project_source = 'none' then new.project_source := 'manual'; end if;
  if new.environment_id is not null and new.environment_source = 'none' then new.environment_source := 'manual'; end if;
  return new;
end;
$$;
create trigger resources_classification_source before insert or update on public.resources
  for each row execute function private.validate_classification_source();

create or replace function private.audit_report()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.write_audit(new.organization_id, 'report.generated', 'report', new.id::text, new.client_id,
    jsonb_build_object('report_type', new.report_type, 'format', new.format,
                       'date_from', new.date_from, 'date_to', new.date_to));
  return null;
end;
$$;

-- -----------------------------------------------------------------------------
-- RLS and grants
-- -----------------------------------------------------------------------------
alter table public.notifications enable row level security;
alter table public.notification_preferences enable row level security;
alter table public.audit_logs enable row level security;
alter table public.reports enable row level security;

grant select on public.notifications to authenticated;
grant update (read_at) on public.notifications to authenticated;
create policy notifications_select on public.notifications for select to authenticated
  using (user_id = (select auth.uid()) and organization_id in (select private.orgs_with_permission('notifications.view')));
create policy notifications_update on public.notifications for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

grant select, insert, update on public.notification_preferences to authenticated;
create policy notification_prefs_select on public.notification_preferences for select to authenticated
  using (user_id = (select auth.uid()));
create policy notification_prefs_insert on public.notification_preferences for insert to authenticated
  with check (user_id = (select auth.uid()) and organization_id in (select private.orgs_with_permission('notifications.view')));
create policy notification_prefs_update on public.notification_preferences for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()) and organization_id in (select private.orgs_with_permission('notifications.view')));

-- Audit logs: read-only for users with audit.view; no insert/update/delete grants at all.
grant select on public.audit_logs to authenticated;
create policy audit_logs_select on public.audit_logs for select to authenticated
  using (organization_id in (select private.orgs_with_permission('audit.view')));

grant select, insert on public.reports to authenticated;
create policy reports_select on public.reports for select to authenticated
  using (
    (client_id is null and organization_id in (select private.orgs_with_permission_all_clients('reports.generate')))
    or client_id in (select private.accessible_client_ids('reports.generate'))
  );
create policy reports_insert on public.reports for insert to authenticated
  with check (
    generated_by = (select auth.uid())
    and (
      (client_id is null and organization_id in (select private.orgs_with_permission_all_clients('reports.generate')))
      or client_id in (select private.accessible_client_ids('reports.generate'))
    )
  );
create trigger reports_audit after insert on public.reports
  for each row execute function private.audit_report();

grant all on public.notifications, public.notification_preferences, public.audit_logs, public.reports to service_role;

-- -----------------------------------------------------------------------------
-- Application RPCs (SECURITY DEFINER with explicit authorization checks)
-- -----------------------------------------------------------------------------
create or replace function public.create_organization(p_name text, p_type text default 'msp', p_is_demo boolean default false)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  org_id uuid;
  owned_count int;
begin
  if uid is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if not private.rate_limit_hit('create_org:' || uid, 10, 3600) then
    raise exception 'Too many organizations created recently. Try again later.' using errcode = '54000';
  end if;
  select count(*) into owned_count from public.organization_members m
    join public.organizations o on o.id = m.organization_id
    where m.user_id = uid and m.role = 'owner' and o.is_demo = p_is_demo;
  if p_is_demo and owned_count >= 1 then
    raise exception 'You already have a demo workspace' using errcode = '23505';
  end if;
  if not p_is_demo and owned_count >= 20 then
    raise exception 'Organization limit reached' using errcode = '54000';
  end if;

  insert into public.organizations (name, type, is_demo, created_by)
  values (trim(p_name), p_type, p_is_demo, uid)
  returning id into org_id;

  insert into public.organization_members (organization_id, user_id, role, client_access)
  values (org_id, uid, 'owner', 'all');

  insert into public.environments (organization_id, name, kind, color, sort_order) values
    (org_id, 'Production', 'production', '#e03131', 10),
    (org_id, 'Staging', 'staging', '#f08c00', 20),
    (org_id, 'UAT', 'uat', '#ae3ec9', 30),
    (org_id, 'Testing', 'testing', '#1c7ed6', 40),
    (org_id, 'Development', 'development', '#2f9e44', 50);

  insert into public.governance_policies (organization_id, client_id, updated_by) values (org_id, null, uid);

  update public.profiles set default_organization_id = org_id
  where id = uid and (default_organization_id is null or not p_is_demo);

  perform private.write_audit(org_id, 'organization.created', 'organization', org_id::text, null,
    jsonb_build_object('name', trim(p_name), 'type', p_type, 'is_demo', p_is_demo));
  return org_id;
end;
$$;

create or replace function public.accept_invitation(p_token text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  user_email text;
  inv public.organization_invitations;
begin
  if uid is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if not private.rate_limit_hit('accept_invite:' || uid, 20, 3600) then
    raise exception 'Too many attempts. Try again later.' using errcode = '54000';
  end if;
  select lower(email) into user_email from auth.users where id = uid;
  select * into inv from public.organization_invitations
   where token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
   for update;
  if not found or inv.revoked_at is not null or inv.accepted_at is not null or inv.expires_at < now() then
    raise exception 'This invitation is invalid or has expired' using errcode = '22023';
  end if;
  if inv.email <> user_email then
    raise exception 'This invitation was sent to a different email address' using errcode = '42501';
  end if;

  insert into public.organization_members (organization_id, user_id, role, client_access)
  values (inv.organization_id, uid, inv.role, inv.client_access)
  on conflict (organization_id, user_id) do nothing;

  insert into public.client_members (organization_id, client_id, user_id)
  select inv.organization_id, c.id, uid from public.clients c
  where c.organization_id = inv.organization_id and c.id = any (inv.client_ids)
  on conflict do nothing;

  update public.organization_invitations set accepted_at = now(), accepted_by = uid where id = inv.id;
  update public.profiles set default_organization_id = inv.organization_id
   where id = uid and default_organization_id is null;
  return inv.organization_id;
end;
$$;

create or replace function public.current_permissions(p_org uuid)
returns text[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select private.role_permissions(m.role) from public.organization_members m
      where m.organization_id = p_org and m.user_id = (select auth.uid())),
    array[]::text[]);
$$;

-- Records an audit event for actions that do not map to a table row (e.g. credential
-- replacement, report export, demo reset). Only a fixed allow-list of actions is accepted.
create or replace function public.record_audit_event(
  p_org uuid, p_action text, p_target_type text, p_target_id text,
  p_client uuid default null, p_metadata jsonb default '{}'::jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.has_permission(p_org, 'org.view') then
    raise exception 'Not a member of this organization' using errcode = '42501';
  end if;
  if p_client is not null and not private.can_access_client(p_client, 'clients.view') then
    raise exception 'No access to this client' using errcode = '42501';
  end if;
  if p_action not in ('connection.credentials_replaced', 'connection.credentials_revoked', 'connection.validated',
                      'connection.subscriptions_selected', 'report.exported', 'demo.reset', 'demo.seeded',
                      'classification.applied', 'settings.updated') then
    raise exception 'Unsupported audit action' using errcode = '22023';
  end if;
  perform private.write_audit(p_org, p_action, p_target_type, p_target_id, p_client,
    coalesce(p_metadata, '{}'::jsonb) - 'secret' - 'client_secret' - 'password' - 'token');
end;
$$;

-- Requests a synchronization. Idempotent: returns the already active job if one exists.
create or replace function public.request_sync(p_connection_id uuid, p_kind text default 'full')
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  conn public.cloud_connections;
  job_id uuid;
begin
  select * into conn from public.cloud_connections where id = p_connection_id;
  if not found or not private.can_access_client(conn.client_id, 'sync.trigger') then
    raise exception 'Connection not found or synchronization not permitted' using errcode = '42501';
  end if;
  if conn.is_synthetic then
    raise exception 'Synthetic demo connections cannot be synchronized' using errcode = '22023';
  end if;
  if conn.status = 'disabled' then
    raise exception 'This connection is disabled' using errcode = '22023';
  end if;
  if p_kind not in ('full', 'inventory', 'costs', 'security', 'metrics', 'activity', 'validate') then
    raise exception 'Unknown synchronization kind' using errcode = '22023';
  end if;
  select id into job_id from public.sync_jobs
   where connection_id = p_connection_id and kind = p_kind and status in ('queued', 'running');
  if found then
    return job_id;
  end if;
  if not private.rate_limit_hit('sync:' || p_connection_id, 12, 3600) then
    raise exception 'Synchronization was requested too often for this connection. Try again later.' using errcode = '54000';
  end if;
  insert into public.sync_jobs (organization_id, client_id, connection_id, kind, trigger, priority, requested_by)
  values (conn.organization_id, conn.client_id, conn.id, p_kind,
          case when conn.last_sync_at is null then 'initial' else 'manual' end, 2, (select auth.uid()))
  on conflict (connection_id, kind) where status in ('queued', 'running') do nothing
  returning id into job_id;
  if job_id is null then
    select id into job_id from public.sync_jobs
     where connection_id = p_connection_id and kind = p_kind and status in ('queued', 'running');
  else
    perform private.write_audit(conn.organization_id, 'sync.requested', 'connection', conn.id::text, conn.client_id,
      jsonb_build_object('kind', p_kind, 'job_id', job_id));
  end if;
  return job_id;
end;
$$;

create or replace function public.check_rate_limit(p_action text, p_limit integer default 20, p_window_seconds integer default 3600)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null then
    return false;
  end if;
  if p_action !~ '^[a-z_.]{1,40}$' or p_limit not between 1 and 1000 or p_window_seconds not between 10 and 86400 then
    raise exception 'Invalid rate limit request' using errcode = '22023';
  end if;
  return private.rate_limit_hit(p_action || ':' || (select auth.uid()), p_limit, p_window_seconds);
end;
$$;

-- Bulk application of rule-based classification. SECURITY INVOKER: RLS applies, so a user
-- can only reclassify resources they are allowed to classify. Manual assignments win.
create or replace function public.apply_classification(p_assignments jsonb)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  affected integer;
begin
  update public.resources r
     set project_id = case when r.project_source = 'manual' then r.project_id else a.project_id end,
         project_source = case when r.project_source = 'manual' then 'manual'
                               when a.project_id is null then 'none' else 'rule' end,
         environment_id = case when r.environment_source = 'manual' then r.environment_id else a.environment_id end,
         environment_source = case when r.environment_source = 'manual' then 'manual'
                                   when a.environment_id is null then 'none' else 'rule' end
    from jsonb_to_recordset(p_assignments) as a(id uuid, project_id uuid, environment_id uuid)
   where r.id = a.id
     and (r.project_id is distinct from a.project_id or r.environment_id is distinct from a.environment_id);
  get diagnostics affected = row_count;
  return affected;
end;
$$;

-- -----------------------------------------------------------------------------
-- Analytics (SECURITY INVOKER — every aggregate respects RLS)
-- -----------------------------------------------------------------------------
create or replace function public.cost_summary(
  p_org uuid,
  p_from date,
  p_to date,
  p_group text,
  p_client uuid default null,
  p_subscription uuid default null,
  p_project uuid default null,
  p_environment uuid default null,
  p_provider text default null)
returns table (key text, label text, currency text, amount numeric, resource_count bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    case p_group
      when 'day' then c.usage_date::text
      when 'month' then to_char(c.usage_date, 'YYYY-MM')
      when 'client' then c.client_id::text
      when 'subscription' then c.subscription_id::text
      when 'resource_group' then coalesce(lower(c.resource_group), '(none)')
      when 'resource' then coalesce(c.resource_id::text, '(unattributed)')
      when 'service' then c.service_name
      when 'region' then coalesce(c.region, '(none)')
      when 'project' then coalesce(r.project_id::text, '(unassigned)')
      when 'environment' then coalesce(r.environment_id::text, '(unassigned)')
      when 'category' then coalesce(r.category, '(unattributed)')
      when 'charge_type' then c.charge_type
      else 'total'
    end as key,
    max(case p_group
      when 'client' then cl.name
      when 'subscription' then s.display_name
      when 'resource' then r.name
      when 'project' then p.name
      when 'environment' then e.name
      when 'resource_group' then c.resource_group
      else null
    end) as label,
    c.currency,
    sum(c.cost) as amount,
    count(distinct c.resource_id) as resource_count
  from public.cost_records c
  join public.clients cl on cl.id = c.client_id
  join public.cloud_subscriptions s on s.id = c.subscription_id
  left join public.resources r on r.id = c.resource_id
  left join public.projects p on p.id = r.project_id
  left join public.environments e on e.id = r.environment_id
  where c.organization_id = p_org
    and c.usage_date between p_from and p_to
    and (p_client is null or c.client_id = p_client)
    and (p_subscription is null or c.subscription_id = p_subscription)
    and (p_project is null or r.project_id = p_project)
    and (p_environment is null or r.environment_id = p_environment)
    and (p_provider is null or s.provider = p_provider)
    and p_group in ('day', 'month', 'client', 'subscription', 'resource_group', 'resource', 'service', 'region', 'project', 'environment', 'category', 'charge_type', 'total')
  group by 1, c.currency
  order by 1;
$$;

create or replace function public.inventory_facets(p_org uuid, p_client uuid default null)
returns table (facet text, value text, count bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  with r as (
    select * from public.resources
    where organization_id = p_org and deleted_at is null and (p_client is null or client_id = p_client)
  )
  select 'category', category, count(*) from r group by category
  union all select 'region', coalesce(region, '(none)'), count(*) from r group by region
  union all select 'provider_type', provider_type, count(*) from r group by provider_type
  union all select 'health_state', health_state, count(*) from r group by health_state
  union all select 'resource_group', coalesce(lower(resource_group), '(none)'), count(*) from r group by lower(resource_group);
$$;

-- -----------------------------------------------------------------------------
-- Worker / system functions (service_role only)
-- -----------------------------------------------------------------------------
-- Atomic job claiming with SKIP LOCKED: safe with any number of concurrent workers.
create or replace function public.claim_sync_job(p_worker text)
returns setof public.sync_jobs
language plpgsql
security definer
set search_path = ''
as $$
begin
  return query
  update public.sync_jobs j
     set status = 'running', locked_by = p_worker, locked_at = now(), heartbeat_at = now(),
         started_at = coalesce(j.started_at, now()), attempts = j.attempts + 1, progress = 0,
         stage = 'starting'
   where j.id = (
     select q.id from public.sync_jobs q
      where q.status = 'queued' and q.run_after <= now()
      order by q.priority, q.run_after
      for update skip locked
      limit 1)
  returning j.*;
end;
$$;

-- Jobs whose worker stopped sending heartbeats are re-queued with exponential backoff, or
-- failed when attempts are exhausted. Previously synchronized data is left untouched.
create or replace function public.recover_stale_sync_jobs(p_stale_seconds integer default 600)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  recovered integer;
begin
  update public.sync_jobs
     set status = case when attempts >= max_attempts then 'failed' else 'queued' end,
         run_after = now() + make_interval(secs => least(3600, 60 * power(2, attempts))),
         locked_by = null, locked_at = null,
         finished_at = case when attempts >= max_attempts then now() else null end,
         error_summary = coalesce(error_summary, 'Worker stopped responding; job recovered automatically')
   where status = 'running' and coalesce(heartbeat_at, locked_at) < now() - make_interval(secs => p_stale_seconds);
  get diagnostics recovered = row_count;
  return recovered;
end;
$$;

-- Scheduling interface: enqueue a full sync for every active, non-synthetic connection whose
-- last sync is older than its organization's configured interval.
create or replace function public.enqueue_scheduled_syncs()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  queued integer;
begin
  insert into public.sync_jobs (organization_id, client_id, connection_id, kind, trigger, priority)
  select c.organization_id, c.client_id, c.id, 'full', 'scheduled', 6
  from public.cloud_connections c
  join public.organizations o on o.id = c.organization_id
  where not c.is_synthetic
    and c.status in ('active', 'degraded')
    and (c.last_sync_at is null or c.last_sync_at < now()
         - make_interval(hours => greatest(1, coalesce((o.settings ->> 'sync_interval_hours')::int, 24))))
  on conflict (connection_id, kind) where status in ('queued', 'running') do nothing;
  get diagnostics queued = row_count;
  return queued;
end;
$$;

create or replace function public.create_notification(
  p_org uuid, p_client uuid, p_category text, p_severity text, p_title text, p_body text,
  p_link text, p_dedupe_key text, p_permission text)
returns integer
language sql
security definer
set search_path = ''
as $$
  select private.notify(p_org, p_client, p_category, p_severity, p_title, p_body, p_link, p_dedupe_key, p_permission);
$$;

-- Bounded retention, driven by per-organization settings.
create or replace function public.apply_retention()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  o record;
  totals jsonb := jsonb_build_object('metrics', 0, 'changes', 0, 'sync_events', 0, 'notifications', 0);
  n integer;
begin
  for o in select id, settings from public.organizations loop
    delete from public.metric_records where organization_id = o.id
      and bucket_start < now() - make_interval(days => coalesce((o.settings #>> '{retention_days,metrics}')::int, 30));
    get diagnostics n = row_count; totals := jsonb_set(totals, '{metrics}', to_jsonb((totals ->> 'metrics')::int + n));
    delete from public.resource_changes where organization_id = o.id
      and detected_at < now() - make_interval(days => coalesce((o.settings #>> '{retention_days,changes}')::int, 180));
    get diagnostics n = row_count; totals := jsonb_set(totals, '{changes}', to_jsonb((totals ->> 'changes')::int + n));
    delete from public.sync_job_events where organization_id = o.id
      and created_at < now() - make_interval(days => coalesce((o.settings #>> '{retention_days,sync_events}')::int, 30));
    get diagnostics n = row_count; totals := jsonb_set(totals, '{sync_events}', to_jsonb((totals ->> 'sync_events')::int + n));
    delete from public.notifications where organization_id = o.id and read_at is not null
      and created_at < now() - make_interval(days => coalesce((o.settings #>> '{retention_days,notifications}')::int, 90));
    get diagnostics n = row_count; totals := jsonb_set(totals, '{notifications}', to_jsonb((totals ->> 'notifications')::int + n));
  end loop;
  delete from public.provider_activity_events where event_time < now() - interval '90 days';
  return totals;
end;
$$;

-- -----------------------------------------------------------------------------
-- Function privileges
-- -----------------------------------------------------------------------------
revoke all on function
  public.create_organization(text, text, boolean),
  public.accept_invitation(text),
  public.current_permissions(uuid),
  public.record_audit_event(uuid, text, text, text, uuid, jsonb),
  public.request_sync(uuid, text),
  public.check_rate_limit(text, integer, integer),
  public.apply_classification(jsonb),
  public.cost_summary(uuid, date, date, text, uuid, uuid, uuid, uuid, text),
  public.inventory_facets(uuid, uuid),
  public.claim_sync_job(text),
  public.recover_stale_sync_jobs(integer),
  public.enqueue_scheduled_syncs(),
  public.create_notification(uuid, uuid, text, text, text, text, text, text, text),
  public.apply_retention()
from public, anon, authenticated;

grant execute on function
  public.create_organization(text, text, boolean),
  public.accept_invitation(text),
  public.current_permissions(uuid),
  public.record_audit_event(uuid, text, text, text, uuid, jsonb),
  public.request_sync(uuid, text),
  public.check_rate_limit(text, integer, integer),
  public.apply_classification(jsonb),
  public.cost_summary(uuid, date, date, text, uuid, uuid, uuid, uuid, text),
  public.inventory_facets(uuid, uuid)
to authenticated;

grant execute on function
  public.claim_sync_job(text),
  public.recover_stale_sync_jobs(integer),
  public.enqueue_scheduled_syncs(),
  public.create_notification(uuid, uuid, text, text, text, text, text, text, text),
  public.apply_retention(),
  public.cost_summary(uuid, date, date, text, uuid, uuid, uuid, uuid, text),
  public.inventory_facets(uuid, uuid)
to service_role;

revoke all on all functions in schema private from public, anon;

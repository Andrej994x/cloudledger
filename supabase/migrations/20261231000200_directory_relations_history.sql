-- Relations and history of a directory (owner approval 2026-12-31; F-01, F-05, F-08, F-10 to F-12, L-02).
--
-- With the three permissions a Microsoft Graph connection already has:
--   * public.directory_links: owners of app registrations and enterprise applications, direct members
--     of groups, permissions granted to applications, permissions a registration asks for, and federated
--     credentials. Identifiers and Microsoft's own values only, no name of a person.
--   * public.directory_link_reads: per object and relation, whether and when it was read, and why not
--     completely. An object without a complete answer never passes as "no owner" or "no member".
--   * public.directory_api_permissions: names of the permissions that occur, as the API publishes them.
--   * public.directory_changes: what differed between two complete reads. The first read of a list, or of
--     an object, is the starting point and creates nothing.
--   * An object is "no longer returned" only after two complete reads without it (L-02). Reading a list
--     to its end does not make it a snapshot of one moment.
--
-- Additive. Stored objects, credentials, connections and jobs are not changed. A worker from before this
-- migration keeps working (contract 5); the worker that reads the relations uses contract 6, which the
-- database before this migration refuses.

begin;

lock table public.sync_jobs in exclusive mode;
do $$
begin
  if exists (select 1 from public.sync_jobs where status = 'running') then
    raise exception 'Directory relations migration: a synchronization job is running; stop the worker first';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Objects
-- ---------------------------------------------------------------------------------------------
alter table public.directory_objects add column missing_since timestamptz;
-- The last answers that held the application's list of secrets, and of certificates. Microsoft can leave one out.
alter table public.directory_objects add column secrets_read_at timestamptz;
alter table public.directory_objects add column certificates_read_at timestamptz;
comment on column public.directory_objects.missing_since is
  'The first complete read that did not return the object. A second one in a row sets not_returned_since; a read that returns it clears both.';
alter table public.directory_objects drop constraint directory_objects_properties_check;
alter table public.directory_objects add constraint directory_objects_properties_check
  check (jsonb_typeof(properties) = 'object' and pg_column_size(properties) < 65536
         -- Allowlist: anything else Microsoft returns is never stored.
         and properties - array['givenName', 'surname', 'description', 'groupTypes',
           'securityEnabled', 'mailEnabled', 'createdDateTime', 'signInAudience',
           'accountEnabled', 'appOwnerOrganizationId', 'odataType', 'secretsReturned',
           'certificatesReturned', 'notReturned',
           -- The Azure resource of a managed identity, and whether the requested permissions came.
           'azureResourceId', 'requestedReturned'] = '{}'::jsonb);
create index directory_objects_app_idx on public.directory_objects (connection_id, app_id)
  where app_id is not null;
create index directory_objects_azure_idx
  on public.directory_objects (client_id, (properties ->> 'azureResourceId'))
  where properties ? 'azureResourceId';

-- ---------------------------------------------------------------------------------------------
-- Relations
-- ---------------------------------------------------------------------------------------------
create table public.directory_links (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  connection_id uuid not null,
  relation text not null check (relation in ('application_owner', 'service_principal_owner', 'group_member',
                                             'granted_permission', 'requested_permission', 'federated_credential')),
  -- The object the relation belongs to.
  object_type text not null,
  object_id text not null,
  -- Identifies the relation within its object: the owner's or member's id, API and permission, or
  -- Microsoft's id of the federated credential.
  link_key text not null check (char_length(link_key) between 1 and 300),
  -- Microsoft's type of an owner or member, as returned ("user", "device"); servicePrincipal for an API.
  target_type text check (char_length(target_type) <= 100),
  target_id text check (char_length(target_id) <= 100 and target_id = lower(target_id)),
  details jsonb not null default '{}'::jsonb
    check (jsonb_typeof(details) = 'object' and pg_column_size(details) < 16384
           and details - array['roleId', 'resourceName', 'grantedAt', 'resourceAppId', 'permissionId',
                               'kind', 'name', 'issuer', 'subject', 'audiences'] = '{}'::jsonb),
  first_seen_at timestamptz not null,
  -- Only for a list of several pages: the first complete read without the entry (as for objects), and the
  -- read before it, which still had it.
  missing_since timestamptz,
  missing_after timestamptz,
  -- So far only in answers the history cannot compare. The next one it can compare records it as added.
  unconfirmed boolean not null default false,
  constraint directory_links_key unique (connection_id, object_id, relation, link_key),
  constraint directory_links_object_check check (object_type = case relation
    when 'group_member' then 'group'
    when 'service_principal_owner' then 'service_principal'
    when 'granted_permission' then 'service_principal'
    else 'application' end),
  foreign key (organization_id, client_id) references public.clients (organization_id, id) on delete cascade,
  foreign key (client_id, connection_id) references public.cloud_connections (client_id, id) on delete cascade,
  foreign key (connection_id, object_type, object_id)
    references public.directory_objects (connection_id, object_type, object_id) on delete cascade
);
create index directory_links_target_idx on public.directory_links (connection_id, target_id)
  where target_id is not null;
create index directory_links_client_idx on public.directory_links (client_id, relation);
create index directory_links_org_idx on public.directory_links (organization_id);

create table public.directory_link_reads (
  organization_id uuid not null,
  client_id uuid not null,
  connection_id uuid not null,
  relation text not null,
  object_type text not null,
  object_id text not null,
  -- complete: Microsoft returned all of it; partial: `reason` says what can be missing; not_read: the
  -- latest attempt brought nothing, and what is stored is from `read_at`.
  state text not null check (state in ('complete', 'partial', 'not_read')),
  reason text check (reason in ('service_principals_not_listed', 'hidden_membership',
                                'visibility_unknown', 'too_many', 'refused', 'failed', 'limit')),
  links integer not null default 0 check (links >= 0),
  read_at timestamptz,
  -- Starting points of the history, which compares only what both reads were able to show: the last read
  -- that listed every person and group, and the last one that listed everything. A longer list leaves
  -- out service principals; the one of a group that hides its members, or may hide them, proves nothing.
  listed_at timestamptz,
  complete_at timestamptz,
  checked_at timestamptz not null,
  primary key (connection_id, object_id, relation),
  check (state = 'complete' or reason is not null),
  check (state = 'not_read' or read_at is not null),
  foreign key (organization_id, client_id) references public.clients (organization_id, id) on delete cascade,
  foreign key (client_id, connection_id) references public.cloud_connections (client_id, id) on delete cascade,
  foreign key (connection_id, object_type, object_id)
    references public.directory_objects (connection_id, object_type, object_id) on delete cascade
);
create index directory_link_reads_client_idx on public.directory_link_reads (client_id, relation);
create index directory_link_reads_org_idx on public.directory_link_reads (organization_id);

create table public.directory_api_permissions (
  organization_id uuid not null,
  client_id uuid not null,
  connection_id uuid not null,
  -- The enterprise application of the API in this tenant.
  resource_id text not null check (char_length(resource_id) <= 100 and resource_id = lower(resource_id)),
  resource_app_id text check (char_length(resource_app_id) <= 100 and resource_app_id = lower(resource_app_id)),
  permission_id text not null check (char_length(permission_id) <= 100 and permission_id = lower(permission_id)),
  -- role: an application permission; scope: a delegated permission.
  kind text not null check (kind in ('role', 'scope')),
  value text check (char_length(value) <= 300),
  display_name text check (char_length(display_name) <= 1000),
  read_at timestamptz not null,
  primary key (connection_id, resource_id, kind, permission_id),
  foreign key (organization_id, client_id) references public.clients (organization_id, id) on delete cascade,
  foreign key (client_id, connection_id) references public.cloud_connections (client_id, id) on delete cascade
);
create index directory_api_permissions_client_idx on public.directory_api_permissions (client_id);
create index directory_api_permissions_org_idx on public.directory_api_permissions (organization_id);

-- ---------------------------------------------------------------------------------------------
-- History
-- ---------------------------------------------------------------------------------------------
create table public.directory_changes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  connection_id uuid not null,
  tenant_id text not null,
  area text not null check (area in ('object', 'owner', 'member', 'granted_permission',
                                     'requested_permission', 'credential', 'federated_credential')),
  -- not_returned: absent from two complete reads, which is not a statement of deletion.
  action text not null check (action in ('added', 'changed', 'removed', 'not_returned', 'returned_again')),
  object_type text not null check (object_type in ('user', 'group', 'application', 'service_principal')),
  -- Null for a summary of very many changes of one kind; details.count then says how many.
  object_id text,
  -- Name of a group or application at that time. Never of a user: a person's name is read from the
  -- directory while it is stored there, and is gone with it.
  object_name text check (char_length(object_name) <= 1000 and (object_type <> 'user' or object_name is null)),
  target_type text check (char_length(target_type) <= 100),
  target_id text check (char_length(target_id) <= 100),
  details jsonb not null default '{}'::jsonb
    check (jsonb_typeof(details) = 'object' and pg_column_size(details) < 32768
           and details - array['count', 'fields', 'added', 'removed', 'addedIds', 'removedIds', 'left',
                               'permission', 'permissionId', 'api', 'apiId', 'kind', 'keyId', 'name',
                               'startAt', 'endAt', 'issuer', 'subject', 'audiences', 'grantedAt'] = '{}'::jsonb),
  high_impact boolean not null default false,
  -- The two complete reads that differ: the change happened between them.
  read_from timestamptz not null,
  detected_at timestamptz not null,
  -- When members were notified, or when it was decided that nobody is.
  announced_at timestamptz,
  foreign key (organization_id, client_id) references public.clients (organization_id, id) on delete cascade,
  foreign key (client_id, connection_id) references public.cloud_connections (client_id, id) on delete cascade
);
create index directory_changes_client_idx on public.directory_changes (client_id, detected_at desc, id);
create index directory_changes_object_idx on public.directory_changes (connection_id, object_id, detected_at desc);
create index directory_changes_org_idx on public.directory_changes (organization_id, detected_at);
create index directory_changes_pending_idx on public.directory_changes (connection_id) where announced_at is null;
comment on table public.directory_changes is
  'Differences between two complete reads of a directory. Holds no name, address or profile value of a person.';

-- The complete read a list is compared with. `shape` changes when CloudLedger reads other properties, so
-- that a difference in what was asked for never passes as a change in the directory.
create table private.directory_baselines (
  connection_id uuid not null references public.cloud_connections (id) on delete cascade,
  capability text not null,
  shape integer not null,
  started_at timestamptz not null,
  read_at timestamptz not null,
  primary key (connection_id, capability)
);
alter table private.directory_baselines enable row level security;
revoke all on private.directory_baselines from public, anon, authenticated, service_role;

-- Written only by the functions below: nobody else, the worker's key included, writes these tables.
do $$
declare
  t text;
begin
  foreach t in array array['directory_links', 'directory_link_reads', 'directory_api_permissions',
                           'directory_changes'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', t);
    execute format('grant select on public.%I to authenticated, service_role', t);
    execute format('create policy %I on public.%I for select to authenticated using (client_id in (select private.accessible_client_ids(''identity.view'')))',
                   t || '_select', t);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Permissions with a high impact
-- ---------------------------------------------------------------------------------------------
-- Application permissions of Microsoft Graph that let an application act on a whole tenant, chosen by
-- Microsoft's published description of each (docs/progress/IDENTITY_V1_EXPANSION.md). A fact about the
-- permission, not a verdict about the application that holds it. The same list is in
-- src/lib/domain/high-impact-permissions.ts; a test compares them.
create function private.high_impact_permissions()
returns table (permission_id text, value text, reason text)
language sql
immutable
set search_path = ''
as $$
  values
    ('06b708a9-e830-4db3-a914-8e69da51d44f', 'AppRoleAssignment.ReadWrite.All', 'access'),
    ('9e3f62cf-ca93-4989-b6ce-bf83c28f9fe8', 'RoleManagement.ReadWrite.Directory', 'access'),
    ('dd199f4a-f148-40a4-a2ec-f0069cc799ec', 'RoleAssignmentSchedule.ReadWrite.Directory', 'access'),
    ('fee28b28-e1f3-4841-818e-2704dc62245f', 'RoleEligibilitySchedule.ReadWrite.Directory', 'access'),
    ('2f6817f8-7b12-4f0f-bc18-eeaf60705a9e', 'PrivilegedAccess.ReadWrite.AzureADGroup', 'access'),
    ('41202f2c-f7ab-45be-b001-85c9728b9d69', 'PrivilegedAssignmentSchedule.ReadWrite.AzureADGroup', 'access'),
    ('1bfefb4e-e0b5-418b-a88f-73c46d2cc8e9', 'Application.ReadWrite.All', 'access'),
    ('8e8e4742-1d95-4f68-9d56-6ee75648c72a', 'DelegatedPermissionGrant.ReadWrite.All', 'access'),
    ('a402ca1c-2696-4531-972d-6e5ee4aa11ea', 'Policy.ReadWrite.PermissionGrant', 'access'),
    ('01c0a623-fc9b-48e9-b794-0756f8e8f067', 'Policy.ReadWrite.ConditionalAccess', 'access'),
    ('50483e42-d915-4231-9639-7fdb7fd190e5', 'UserAuthenticationMethod.ReadWrite.All', 'access'),
    ('cc117bb9-00cf-4eb8-b580-ea2a878fe8f7', 'User-PasswordProfile.ReadWrite.All', 'access'),
    ('19dbc75e-c2e2-444c-a770-ec69d8559fc7', 'Directory.ReadWrite.All', 'directory'),
    ('741f803b-c850-494e-b5df-cde7c675a1ca', 'User.ReadWrite.All', 'directory'),
    ('62a82d76-70ea-41e2-9197-370581804d09', 'Group.ReadWrite.All', 'directory'),
    ('dbaae8cf-10b5-4b86-a4a1-f871c94c6695', 'GroupMember.ReadWrite.All', 'directory'),
    ('7e05723c-0bb0-42da-be95-ae9f08a6e53c', 'Domain.ReadWrite.All', 'directory'),
    ('810c84a8-4a9e-49e6-bf7d-12d183f40d01', 'Mail.Read', 'content'),
    ('e2a3a72e-5f79-4c64-b1b1-878b674786c9', 'Mail.ReadWrite', 'content'),
    ('b633e1c5-b582-4048-a93e-9f11b44c7e96', 'Mail.Send', 'content'),
    ('01d4889c-1287-42c6-ac1f-5d1e02578ef6', 'Files.Read.All', 'content'),
    ('75359482-378d-4052-8f01-80520e7db3cd', 'Files.ReadWrite.All', 'content'),
    ('332a536c-c7ef-4017-ab91-336970924f0d', 'Sites.Read.All', 'content'),
    ('9492366f-7969-46a4-8d15-ed1a20078fff', 'Sites.ReadWrite.All', 'content'),
    ('a82116e5-55eb-4c41-a434-62fe8a61c773', 'Sites.FullControl.All', 'content'),
    ('6b7d71aa-70aa-4810-a8d9-5d9fb2830017', 'Chat.Read.All', 'content'),
    ('294ce7c9-31ba-490a-ad7d-97a7d075e4ed', 'Chat.ReadWrite.All', 'content'),
    ('7b2449af-6ccd-4f4d-9f78-e550c193f0d1', 'ChannelMessage.Read.All', 'content'),
    ('9241abd9-d0e6-425a-bd4f-47ba86e767a4', 'DeviceManagementConfiguration.ReadWrite.All', 'devices'),
    ('5b07b0dd-2377-4e44-a38d-703f09a0dc3c', 'DeviceManagementManagedDevices.PrivilegedOperations.All', 'devices'),
    ('9255e99d-faf5-445e-bbf7-cb71482737c4', 'DeviceManagementScripts.ReadWrite.All', 'devices'),
    ('57f1cf28-c0c4-4ec3-9a30-19a2eaaf2f6e', 'BitlockerKey.Read.All', 'devices')
$$;
-- The application id of Microsoft Graph is the same in every tenant.
create function private.graph_application_id()
returns text
language sql
immutable
set search_path = ''
as $$ select '00000003-0000-0000-c000-000000000000' $$;
revoke all on function private.high_impact_permissions() from public, anon;
revoke all on function private.graph_application_id() from public, anon;
grant execute on function private.high_impact_permissions() to authenticated;
grant execute on function private.graph_application_id() to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Capabilities and the worker's version
-- ---------------------------------------------------------------------------------------------
create or replace function private.directory_capabilities()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array['directory_users', 'directory_groups', 'directory_applications',
               'directory_service_principals', 'directory_application_owners',
               'directory_service_principal_owners', 'directory_federated_credentials',
               'directory_granted_permissions', 'directory_group_members'];
$$;
create function private.relation_capability(p_relation text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_relation
    when 'application_owner' then 'directory_application_owners'
    when 'service_principal_owner' then 'directory_service_principal_owners'
    when 'federated_credential' then 'directory_federated_credentials'
    when 'granted_permission' then 'directory_granted_permissions'
    when 'group_member' then 'directory_group_members'
  end;
$$;
revoke all on function private.relation_capability(text) from public, anon, authenticated;

create or replace function private.capability_sync_kind(p_capability text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_capability
    when 'inventory' then 'inventory'
    when 'resource_health' then 'inventory'
    when 'service_health' then 'inventory'
    when 'secure_score' then 'security'
    when 'defender' then 'security'
    when 'defender_plans' then 'security'
    when 'costs' then 'costs'
    when 'cost_forecast' then 'costs'
    when 'metrics' then 'metrics'
    when 'activity' then 'activity'
    when 'change_history' then 'changes'
    when 'locks' then 'governance'
    when 'rbac' then 'governance'
    when 'policy' then 'governance'
    when 'monitor_alerts' then 'monitoring'
    when 'backup_items' then 'monitoring'
    when 'backup_jobs' then 'monitoring'
    when 'patch_assessment' then 'monitoring'
    when 'impacted_resources' then 'monitoring'
    when 'maintenance' then 'monitoring'
    else case when p_capability = any (private.directory_capabilities()) then 'identity' end
  end;
$$;

create or replace function public.claim_sync_job(p_worker text, p_contract integer)
returns setof public.sync_jobs
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_contract is null or p_contract not in (5, 6) then
    raise exception 'worker contract mismatch' using errcode = '22023';
  end if;
  return query select * from private.claim_sync_job_v0(p_worker);
end;
$$;
create or replace function public.claim_sync_job_scoped(p_worker text, p_connection_id uuid, p_contract integer)
returns setof public.sync_jobs
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_contract is null or p_contract not in (5, 6) then
    raise exception 'worker contract mismatch' using errcode = '22023';
  end if;
  return query select * from private.claim_sync_job_scoped_v0(p_worker, p_connection_id);
end;
$$;

-- A job of the earlier worker does not read relations, so its failure says nothing about them: only what
-- was read before, or belongs to the four lists, is marked.
create or replace function private.mark_directory_lists_unread(p_connection uuid, p_lists text[])
returns void
language sql
security definer
set search_path = ''
as $$
  update public.cloud_connections t
     set capabilities = coalesce(t.capabilities, '{}'::jsonb) || m.marks
    from (select jsonb_object_agg(l.cap, jsonb_strip_nulls(jsonb_build_object(
                   'status', 'error',
                   'message', 'The last synchronization stopped before this list was read.',
                   'checkedAt', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                   'lastCompleteAt', c.capabilities -> l.cap ->> 'lastCompleteAt'))) as marks
            from public.cloud_connections c, unnest(p_lists) as l(cap)
           where c.id = p_connection and c.status <> 'disabled'
             and (c.capabilities ? l.cap
                  or l.cap in ('directory_users', 'directory_groups', 'directory_applications',
                               'directory_service_principals'))
             and coalesce(c.capabilities -> l.cap ->> 'status', 'unknown') in ('available', 'partial', 'unknown')) m
   where t.id = p_connection and m.marks is not null;
$$;

-- ---------------------------------------------------------------------------------------------
-- Staging
-- ---------------------------------------------------------------------------------------------
alter table private.sync_snapshot_rows drop constraint sync_snapshot_rows_kind_check;
alter table private.sync_snapshot_rows add constraint sync_snapshot_rows_kind_check
  check (kind in ('resource', 'change', 'cost', 'provider_record', 'cost_forecast', 'monitor_alert',
                  'directory_object', 'directory_link', 'directory_api'));

create or replace function public.sync_stage_rows(p_job_id uuid, p_kind text, p_rows jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  j public.sync_jobs;
  n integer;
begin
  j := private.sync_job_for_write(p_job_id);
  if p_kind not in ('resource', 'change', 'cost', 'provider_record', 'cost_forecast', 'monitor_alert',
                    'directory_object', 'directory_link', 'directory_api') then
    raise exception 'Unknown snapshot row kind' using errcode = '22023';
  end if;
  if (p_kind in ('directory_object', 'directory_link', 'directory_api')) is distinct from (j.kind = 'identity') then
    raise exception 'Snapshot rows of this kind do not belong to a % job', j.kind using errcode = '42501';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'Snapshot rows must be an array' using errcode = '22023';
  end if;
  insert into private.sync_snapshot_rows (job_id, generation, kind, payload)
  select j.id, j.claim_generation, p_kind, e
    from jsonb_array_elements(p_rows) e;
  get diagnostics n = row_count;
  return n;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Writing the history
-- ---------------------------------------------------------------------------------------------
-- p_events: {area, action, object_type, object_id, object_name, target_type, target_id, details,
-- high_impact, read_from}. More than 1,000 of one kind in one read become one entry with their number.
create function private.record_directory_changes(
  p_conn public.cloud_connections, p_detected timestamptz, p_events jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  n integer;
begin
  if p_events is null or jsonb_array_length(p_events) = 0 then
    return 0;
  end if;
  with e as materialized (
    select x.*, count(*) over (partition by x.area, x.action, x.object_type) as of_kind
      from jsonb_to_recordset(p_events) x(area text, action text, object_type text, object_id text,
             object_name text, target_type text, target_id text, details jsonb, high_impact boolean,
             read_from timestamptz)
  )
  insert into public.directory_changes (organization_id, client_id, connection_id, tenant_id, area, action,
      object_type, object_id, object_name, target_type, target_id, details, high_impact, read_from, detected_at,
      announced_at)
  select p_conn.organization_id, p_conn.client_id, p_conn.id, lower(p_conn.external_tenant_id), e.area, e.action,
         e.object_type, e.object_id, case when e.object_type <> 'user' then e.object_name end,
         e.target_type, e.target_id, coalesce(e.details, '{}'::jsonb), coalesce(e.high_impact, false),
         e.read_from, p_detected,
         -- Only these two are announced (private.notify_directory_changes).
         case when (e.area = 'granted_permission' and e.action = 'added' and e.high_impact)
                or (e.area = 'owner' and e.action = 'removed' and e.object_type = 'application'
                    and e.details -> 'left' = '0'::jsonb)
              then null else now() end
    from e where e.of_kind <= 1000 or e.high_impact
  union all
  select p_conn.organization_id, p_conn.client_id, p_conn.id, lower(p_conn.external_tenant_id), e.area, e.action,
         e.object_type, null, null, null, null, jsonb_build_object('count', count(*)), false,
         min(e.read_from), p_detected, now()
    from e where e.of_kind > 1000 and not coalesce(e.high_impact, false)
   group by e.area, e.action, e.object_type;
  get diagnostics n = row_count;
  return n;
end;
$$;
revoke all on function private.record_directory_changes(public.cloud_connections, timestamptz, jsonb)
  from public, anon, authenticated, service_role;

-- What differs between a stored object and the one just returned: names of the properties, and both
-- values where they describe a group or an application. Properties Microsoft left out of either answer
-- are not compared.
create function private.directory_object_difference(o public.directory_objects, p jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_object_agg(f.name, case when f.shown then jsonb_build_array(f.old, f.new) else 'null'::jsonb end)
    from (values
      ('displayName', o.object_type <> 'user', to_jsonb(o.display_name), p -> 'display_name'),
      ('userPrincipalName', false, to_jsonb(o.user_principal_name), p -> 'user_principal_name'),
      ('mail', false, to_jsonb(o.mail), p -> 'mail'),
      ('givenName', false, o.properties -> 'givenName', p -> 'properties' -> 'givenName'),
      ('surname', false, o.properties -> 'surname', p -> 'properties' -> 'surname'),
      ('description', false, o.properties -> 'description', p -> 'properties' -> 'description'),
      ('groupTypes', true, o.properties -> 'groupTypes', p -> 'properties' -> 'groupTypes'),
      ('securityEnabled', true, o.properties -> 'securityEnabled', p -> 'properties' -> 'securityEnabled'),
      ('mailEnabled', true, o.properties -> 'mailEnabled', p -> 'properties' -> 'mailEnabled'),
      ('signInAudience', true, o.properties -> 'signInAudience', p -> 'properties' -> 'signInAudience'),
      ('accountEnabled', true, o.properties -> 'accountEnabled', p -> 'properties' -> 'accountEnabled'),
      ('appOwnerOrganizationId', true, o.properties -> 'appOwnerOrganizationId', p -> 'properties' -> 'appOwnerOrganizationId'),
      ('servicePrincipalType', true, to_jsonb(o.sub_type), p -> 'sub_type')
    ) f(name, shown, old, new)
   where coalesce(f.old, 'null'::jsonb) <> coalesce(f.new, 'null'::jsonb)
     and not coalesce(o.properties -> 'notReturned' ? f.name, false)
     and not coalesce(p -> 'properties' -> 'notReturned' ? f.name, false);
$$;
revoke all on function private.directory_object_difference(public.directory_objects, jsonb)
  from public, anon, authenticated, service_role;

-- One attempt of a job reads each list once. A second commit of the same attempt would count as a second
-- read, and so confirm that something is no longer returned.
create function private.assert_new_directory_read(j public.sync_jobs, p_capability text)
returns void
language plpgsql
set search_path = ''
as $$
begin
  if exists (select 1 from private.directory_reads r
              where r.connection_id = j.connection_id and r.capability = p_capability
                and r.job_id = j.id and r.claim_generation = j.claim_generation) then
    raise exception 'This list was already stored in this run' using errcode = '22023';
  end if;
end;
$$;
revoke all on function private.assert_new_directory_read(public.sync_jobs, text)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- One complete list of objects
-- ---------------------------------------------------------------------------------------------
create or replace function public.sync_commit_directory(
  p_job_id uuid, p_object_type text, p_expected integer, p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '300s'
as $$
declare
  -- Increase when CloudLedger asks Microsoft for other properties, or reads them differently.
  c_shape constant integer := 1;
  j public.sync_jobs;
  conn public.cloud_connections;
  staged integer;
  written integer := 0;
  missing integer := 0;
  marked integer := 0;
  creds integer := 0;
  creds_marked integer := 0;
  v_from timestamptz;
  v_start timestamptz;
  events jsonb := '[]'::jsonb;
  more jsonb;
  -- The format the engine writes at the end of the job.
  read_at text := to_char(p_now at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  cap text := case p_object_type when 'user' then 'directory_users'
                                 when 'group' then 'directory_groups'
                                 when 'application' then 'directory_applications'
                                 when 'service_principal' then 'directory_service_principals' end;
begin
  j := private.sync_job_for_write(p_job_id);
  if j.kind <> 'identity' then
    raise exception 'Only an identity job stores directory data' using errcode = '42501';
  end if;
  select * into conn from public.cloud_connections where id = j.connection_id;
  if p_object_type is null
     or p_object_type not in ('user', 'group', 'application', 'service_principal') then
    raise exception 'Unknown directory object type' using errcode = '22023';
  end if;
  if p_now is null or p_now > now() + interval '5 minutes' then
    raise exception 'Invalid observation time' using errcode = '22023';
  end if;
  select count(*) into staged from private.sync_snapshot_rows r
   where r.job_id = j.id and r.generation = j.claim_generation and r.kind = 'directory_object'
     and r.payload ->> 'object_type' = p_object_type;
  if staged is distinct from p_expected then
    raise exception 'The staged directory rows are incomplete' using errcode = '22023';
  end if;
  -- Every row of this read carries p_now, so what does not carry it was not returned.
  if exists (select 1 from public.directory_objects o
              where o.connection_id = j.connection_id and o.object_type = p_object_type
                and o.last_seen_at = p_now) then
    raise exception 'This observation time was already used' using errcode = '22023';
  end if;
  perform private.assert_new_directory_read(j, cap);
  -- The application that signed in belongs to this tenant, so a tenant without a single user is
  -- not plausible: it is never stored as a complete read.
  if p_object_type = 'user' and staged = 0 then
    raise exception 'An empty user list is not a complete read' using errcode = '22023';
  end if;

  -- The read this one is compared with. None: this read is the starting point.
  if private.try_timestamptz(conn.capabilities -> cap ->> 'lastCompleteAt') is not null then
    select b.read_at, b.started_at into v_from, v_start from private.directory_baselines b
     where b.connection_id = conn.id and b.capability = cap and b.shape = c_shape;
  end if;

  -- PRAGMA:TABLE describes a temporary table to the check of the functions in CI (plpgsql_check). It does nothing here.
  perform 'PRAGMA:TABLE:pg_temp.staged_objects (object_id text, p jsonb)';
  create temporary table if not exists staged_objects (object_id text, p jsonb) on commit drop;
  truncate pg_temp.staged_objects;
  insert into pg_temp.staged_objects
  select distinct on (lower(r.payload ->> 'object_id')) lower(r.payload ->> 'object_id'), r.payload
    from private.sync_snapshot_rows r
   where r.job_id = j.id and r.generation = j.claim_generation and r.kind = 'directory_object'
     and r.payload ->> 'object_type' = p_object_type
   order by lower(r.payload ->> 'object_id'), r.id desc;
  create index on pg_temp.staged_objects (object_id);
  analyze pg_temp.staged_objects;

  if v_from is not null then
    -- Before the write, while the stored values are still those of the earlier read.
    select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) into more from (
      select 'object' area,
             case when t.id is null then 'added' when t.not_returned_since is not null then 'returned_again'
                  else 'changed' end as action,
             p_object_type object_type, s.object_id, s.p ->> 'display_name' object_name,
             case when t.id is not null and t.not_returned_since is null
                  then jsonb_build_object('fields', d.fields) else '{}'::jsonb end details,
             -- Of an object that the last read lacked: since the one that still had it.
             case when t.id is not null and t.not_returned_since is null then t.last_seen_at else v_from end read_from
        from pg_temp.staged_objects s
        left join public.directory_objects t on t.connection_id = j.connection_id
         and t.object_type = p_object_type and t.object_id = s.object_id
        cross join lateral (select case when t.last_seen_at >= v_start then
               private.directory_object_difference(t, s.p) end) d(fields)
       where t.id is null or t.not_returned_since is not null or d.fields is not null) x;
    events := events || more;
  end if;

  if p_object_type in ('application', 'service_principal') and v_from is not null then
    -- Credentials of applications that were known before. What a new application came with is part of it.
    -- One that Microsoft lists twice is one credential, as in the table.
    select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) into more from (
      select distinct on (s.object_id, c.e ->> 'kind', c.e ->> 'credential_key') 'credential' area, 'added' as action, p_object_type object_type, s.object_id,
             s.p ->> 'display_name' object_name,
             jsonb_strip_nulls(jsonb_build_object('kind', c.e ->> 'kind', 'keyId', c.e ->> 'key_id',
               'name', c.e ->> 'display_name', 'startAt', c.e ->> 'start_at', 'endAt', c.e ->> 'end_at')) details,
             h.read_at read_from
        from pg_temp.staged_objects s
        join public.directory_objects t on t.connection_id = j.connection_id
         and t.object_type = p_object_type and t.object_id = s.object_id and t.not_returned_since is null
        cross join lateral jsonb_array_elements(case when jsonb_typeof(s.p -> 'credentials') = 'array'
                                                     then s.p -> 'credentials' else '[]'::jsonb end) c(e)
        cross join lateral (select case c.e ->> 'kind' when 'secret' then t.secrets_read_at
                                                       else t.certificates_read_at end) h(read_at)
       where coalesce(s.p ->> 'sub_type', '') <> 'ManagedIdentity'
         -- Compared with the last answer that held the list. Without one its content was not known.
         and h.read_at >= v_start
         and not exists (select 1 from public.directory_credentials k
                          where k.connection_id = j.connection_id and k.object_type = p_object_type
                            and k.object_id = s.object_id and k.kind = c.e ->> 'kind'
                            and k.credential_key = c.e ->> 'credential_key' and k.not_returned_since is null)
       order by s.object_id, c.e ->> 'kind', c.e ->> 'credential_key') x;
    events := events || more;
  end if;

  insert into public.directory_objects as t (organization_id, client_id, connection_id, tenant_id,
      object_type, object_id, display_name, user_principal_name, mail, app_id, sub_type, properties,
      first_seen_at, last_seen_at, secrets_read_at, certificates_read_at, missing_since, not_returned_since)
  select j.organization_id, j.client_id, j.connection_id, lower(conn.external_tenant_id),
         p_object_type, s.object_id, p ->> 'display_name', p ->> 'user_principal_name',
         p ->> 'mail', lower(p ->> 'app_id'), p ->> 'sub_type',
         coalesce(p -> 'properties', '{}'::jsonb), p_now, p_now,
         case when (p -> 'properties' ->> 'secretsReturned')::boolean then p_now end,
         case when (p -> 'properties' ->> 'certificatesReturned')::boolean then p_now end, null, null
    from pg_temp.staged_objects s
  on conflict (connection_id, object_type, object_id) do update
     set display_name = excluded.display_name,
         user_principal_name = excluded.user_principal_name,
         mail = excluded.mail,
         app_id = excluded.app_id,
         sub_type = excluded.sub_type,
         properties = excluded.properties,
         last_seen_at = excluded.last_seen_at,
         secrets_read_at = coalesce(excluded.secrets_read_at, t.secrets_read_at),
         certificates_read_at = coalesce(excluded.certificates_read_at, t.certificates_read_at),
         missing_since = null,
         not_returned_since = null;
  get diagnostics written = row_count;

  -- Missing a second time in a row: no longer returned, since the first time. Missing for the first
  -- time: remembered. The list can have changed while its pages were read.
  with gone as (
    update public.directory_objects t
       set not_returned_since = t.missing_since
     where t.connection_id = j.connection_id and t.object_type = p_object_type
       and t.not_returned_since is null and t.missing_since is not null and t.last_seen_at <> p_now
    returning t.object_id, t.display_name, t.last_seen_at
  )
  -- It happened after the read that still had the object, unless that was before the starting point.
  select count(*), coalesce(jsonb_agg(jsonb_build_object('area', 'object', 'action', 'not_returned',
           'object_type', p_object_type, 'object_id', g.object_id, 'object_name', g.display_name,
           'details', '{}'::jsonb, 'read_from', g.last_seen_at)) filter (where g.last_seen_at >= v_start), '[]'::jsonb)
    into marked, more from gone g;
  if v_from is not null then
    events := events || more;
  end if;
  update public.directory_objects t
     set missing_since = p_now
   where t.connection_id = j.connection_id and t.object_type = p_object_type
     and t.not_returned_since is null and t.missing_since is null and t.last_seen_at <> p_now;
  get diagnostics missing = row_count;

  if p_object_type in ('application', 'service_principal') then
    insert into public.directory_credentials as t (organization_id, client_id, connection_id,
        object_type, object_id, credential_key, key_id, kind, usage, display_name, start_at, end_at,
        renewed_by_microsoft, first_seen_at, last_seen_at, not_returned_since)
    select distinct on (s.object_id, c.e ->> 'kind', c.e ->> 'credential_key')
           j.organization_id, j.client_id, j.connection_id, p_object_type, s.object_id,
           c.e ->> 'credential_key', c.e ->> 'key_id', c.e ->> 'kind', c.e ->> 'usage',
           c.e ->> 'display_name', (c.e ->> 'start_at')::timestamptz, (c.e ->> 'end_at')::timestamptz,
           coalesce(p_object_type = 'service_principal' and s.p ->> 'sub_type' = 'ManagedIdentity', false),
           p_now, p_now, null
      from pg_temp.staged_objects s
      cross join lateral jsonb_array_elements(case when jsonb_typeof(s.p -> 'credentials') = 'array'
                                                   then s.p -> 'credentials' else '[]'::jsonb end) c(e)
     order by s.object_id, c.e ->> 'kind', c.e ->> 'credential_key'
    on conflict (connection_id, object_type, object_id, kind, credential_key) do update
       set key_id = excluded.key_id,
           usage = excluded.usage,
           display_name = excluded.display_name,
           start_at = excluded.start_at,
           end_at = excluded.end_at,
           renewed_by_microsoft = excluded.renewed_by_microsoft,
           last_seen_at = excluded.last_seen_at,
           not_returned_since = null;
    get diagnostics creds = row_count;

    -- A credential counts as no longer returned only if its object is, or if Microsoft did return the
    -- object's list of that kind. An application's credentials come in one piece with it, so one read
    -- is enough. A list Microsoft left out says nothing.
    with gone as (
      update public.directory_credentials t
         set not_returned_since = p_now
        from public.directory_objects o
       where t.connection_id = j.connection_id and t.object_type = p_object_type
         and t.not_returned_since is null and t.last_seen_at <> p_now
         and o.connection_id = t.connection_id and o.object_type = t.object_type
         and o.object_id = t.object_id
         and (o.not_returned_since is not null
              or (o.last_seen_at = p_now
                  and coalesce((o.properties ->> case t.kind when 'secret' then 'secretsReturned'
                                                 else 'certificatesReturned' end)::boolean, false)))
      returning t.object_id, o.display_name, t.kind, t.key_id, t.display_name credential_name, t.start_at,
                t.end_at, t.renewed_by_microsoft, t.last_seen_at, o.last_seen_at = p_now as object_returned
    )
    select count(*), coalesce(jsonb_agg(jsonb_build_object('area', 'credential', 'action', 'removed',
             'object_type', p_object_type, 'object_id', g.object_id, 'object_name', g.display_name,
             'details', jsonb_strip_nulls(jsonb_build_object('kind', g.kind, 'keyId', g.key_id,
               'name', g.credential_name, 'startAt', g.start_at, 'endAt', g.end_at)), 'read_from', g.last_seen_at))
             filter (where g.object_returned and not g.renewed_by_microsoft and g.last_seen_at >= v_start), '[]'::jsonb)
      into creds_marked, more from gone g;
    if v_from is not null then
      events := events || more;
    end if;
  end if;

  if p_object_type = 'application' then
    -- Permissions the registration asks for. They come with the application, in one piece.
    perform 'PRAGMA:TABLE:pg_temp.staged_requested (object_id text, object_name text, known boolean, link_key text, details jsonb)';
    create temporary table if not exists staged_requested
      (object_id text, object_name text, known boolean, link_key text, details jsonb) on commit drop;
    truncate pg_temp.staged_requested;
    insert into pg_temp.staged_requested
    select distinct on (s.object_id, q.e ->> 'key') s.object_id, s.p ->> 'display_name', false,
           q.e ->> 'key', q.e - 'key'
      from pg_temp.staged_objects s
      cross join lateral jsonb_array_elements(case when jsonb_typeof(s.p -> 'requested') = 'array'
                                                   then s.p -> 'requested' else '[]'::jsonb end) q(e)
     order by s.object_id, q.e ->> 'key';
    with ins as (
      insert into public.directory_links (organization_id, client_id, connection_id, relation, object_type,
          object_id, link_key, details, first_seen_at)
      select j.organization_id, j.client_id, j.connection_id, 'requested_permission', 'application',
             r.object_id, r.link_key, r.details, p_now
        from pg_temp.staged_requested r
      on conflict (connection_id, object_id, relation, link_key) do nothing
      returning object_id, details
    )
    select coalesce(jsonb_agg(jsonb_build_object('area', 'requested_permission', 'action', 'added',
             'object_type', 'application', 'object_id', i.object_id, 'object_name', o.display_name,
             'details', jsonb_strip_nulls(jsonb_build_object('permissionId', i.details -> 'permissionId',
               'apiId', i.details -> 'resourceAppId', 'kind', i.details -> 'kind')), 'read_from', k.read_at)), '[]'::jsonb)
      into more
      from ins i join public.directory_objects o on o.connection_id = j.connection_id
       and o.object_type = 'application' and o.object_id = i.object_id
      -- Known before this read, with its requested permissions: the last answer that held them.
      join public.directory_link_reads k on k.connection_id = j.connection_id and k.object_id = i.object_id
       and k.relation = 'requested_permission' and k.read_at >= v_start;
    if v_from is not null then
      events := events || more;
    end if;
    with gone as (
      delete from public.directory_links l
       using pg_temp.staged_objects s
       where l.connection_id = j.connection_id and l.relation = 'requested_permission'
         and l.object_id = s.object_id and jsonb_typeof(s.p -> 'requested') = 'array'
         and not exists (select 1 from pg_temp.staged_requested r
                          where r.object_id = l.object_id and r.link_key = l.link_key)
      returning l.object_id, l.details, s.p ->> 'display_name' object_name
    )
    select coalesce(jsonb_agg(jsonb_build_object('area', 'requested_permission', 'action', 'removed',
             'object_type', 'application', 'object_id', g.object_id, 'object_name', g.object_name,
             'details', jsonb_strip_nulls(jsonb_build_object('permissionId', g.details -> 'permissionId',
               'apiId', g.details -> 'resourceAppId', 'kind', g.details -> 'kind')), 'read_from', k.read_at)), '[]'::jsonb)
      into more
      from gone g join public.directory_link_reads k on k.connection_id = j.connection_id and k.object_id = g.object_id
       and k.relation = 'requested_permission' and k.read_at >= v_start;
    if v_from is not null then
      events := events || more;
    end if;
    insert into public.directory_link_reads as t (organization_id, client_id, connection_id, relation,
        object_type, object_id, state, links, read_at, checked_at)
    select j.organization_id, j.client_id, j.connection_id, 'requested_permission', 'application', s.object_id,
           'complete', (select count(*) from pg_temp.staged_requested r where r.object_id = s.object_id), p_now, p_now
      from pg_temp.staged_objects s where jsonb_typeof(s.p -> 'requested') = 'array'
    on conflict (connection_id, object_id, relation) do update
       set state = 'complete', reason = null, links = excluded.links, read_at = excluded.read_at,
           checked_at = excluded.checked_at;
  end if;

  perform private.record_directory_changes(conn, p_now, events);
  insert into private.directory_baselines (connection_id, capability, shape, started_at, read_at)
  values (j.connection_id, cap, c_shape, p_now, p_now)
  on conflict (connection_id, capability) do update
     set shape = excluded.shape, started_at = coalesce(v_start, excluded.started_at), read_at = excluded.read_at;

  -- The list and the date of its complete read belong together: a job that ends before its last
  -- step must not leave new rows beside an old date.
  update public.cloud_connections
     set capabilities = coalesce(capabilities, '{}'::jsonb) || jsonb_build_object(
           cap, jsonb_build_object('status', 'available', 'checkedAt', read_at, 'lastCompleteAt', read_at))
   where id = j.connection_id;
  insert into private.directory_reads (connection_id, capability, job_id, claim_generation)
  values (j.connection_id, cap, j.id, j.claim_generation)
  on conflict (connection_id, capability) do update
     set job_id = excluded.job_id, claim_generation = excluded.claim_generation;
  delete from private.directory_unmarked_lists u
   where u.connection_id = j.connection_id and u.capability = cap;

  delete from private.sync_snapshot_rows r
   where r.job_id = j.id and r.kind = 'directory_object' and r.payload ->> 'object_type' = p_object_type;
  return jsonb_build_object('written', written, 'missing', missing, 'not_returned', marked,
                            'credentials', creds, 'credentials_not_returned', creds_marked);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- One relation
-- ---------------------------------------------------------------------------------------------
-- Staged rows of kind 'directory_link', one or more per object: {relation, object_id, state, reason,
-- paged, links: [{key, target_type, target_id, details}]}. Every object says for itself how far it was
-- read; what is not staged stays as it is. p_incomplete: why objects are missing or were not read for a
-- passing reason, or null when every object got an answer.
create function public.sync_commit_directory_links(
  p_job_id uuid, p_relation text, p_expected integer, p_now timestamptz, p_incomplete text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '300s'
as $$
declare
  j public.sync_jobs;
  conn public.cloud_connections;
  cap text := private.relation_capability(p_relation);
  otype text := case p_relation when 'group_member' then 'group'
                                when 'service_principal_owner' then 'service_principal'
                                when 'granted_permission' then 'service_principal' else 'application' end;
  v_area text := case p_relation when 'group_member' then 'member' when 'application_owner' then 'owner'
                                 when 'service_principal_owner' then 'owner' else p_relation end;
  staged integer;
  n_added integer := 0;
  n_removed integer := 0;
  events jsonb := '[]'::jsonb;
  more jsonb;
  read_at text := to_char(p_now at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
begin
  j := private.sync_job_for_write(p_job_id);
  if j.kind <> 'identity' then
    raise exception 'Only an identity job stores directory data' using errcode = '42501';
  end if;
  if cap is null then
    raise exception 'Unknown directory relation' using errcode = '22023';
  end if;
  if p_now is null or p_now > now() + interval '5 minutes' then
    raise exception 'Invalid observation time' using errcode = '22023';
  end if;
  select * into conn from public.cloud_connections where id = j.connection_id;
  select count(*) into staged from private.sync_snapshot_rows r
   where r.job_id = j.id and r.generation = j.claim_generation and r.kind = 'directory_link'
     and r.payload ->> 'relation' = p_relation;
  if staged is distinct from p_expected then
    raise exception 'The staged directory rows are incomplete' using errcode = '22023';
  end if;
  if exists (select 1 from public.directory_link_reads r
              where r.connection_id = j.connection_id and r.relation = p_relation and r.checked_at = p_now) then
    raise exception 'This observation time was already used' using errcode = '22023';
  end if;
  perform private.assert_new_directory_read(j, cap);

  -- Objects of this read that the directory holds. One that appeared between the two lists waits for
  -- the next synchronization.
  perform 'PRAGMA:TABLE:pg_temp.link_objects (object_id text, object_name text, app_id text, state text, reason text, paged boolean, '
    'listed boolean, whole boolean, earlier timestamptz, earlier_listed timestamptz, '
    'earlier_whole timestamptz)';
  create temporary table if not exists link_objects (object_id text primary key, object_name text, app_id text,
    state text, reason text, paged boolean, listed boolean, whole boolean, earlier timestamptz,
    earlier_listed timestamptz, earlier_whole timestamptz) on commit drop;
  truncate pg_temp.link_objects;
  insert into pg_temp.link_objects
  select s.object_id, o.display_name, o.app_id, s.state, s.reason, s.paged,
         s.state <> 'not_read' and coalesce(s.reason, '') not in ('hidden_membership', 'visibility_unknown'),
         s.state = 'complete', k.read_at, k.listed_at, k.complete_at
    -- The rows of one object are read page by page; one that says "not read" holds for all of them.
    from (select lower(r.payload ->> 'object_id') object_id,
                 case when bool_or(r.payload ->> 'state' = 'not_read') then 'not_read'
                      when bool_or(r.payload ->> 'state' = 'partial') then 'partial' else 'complete' end state,
                 coalesce(max(r.payload ->> 'reason') filter (where r.payload ->> 'state' = 'not_read'),
                          max(r.payload ->> 'reason')) reason,
                 bool_or(coalesce((r.payload ->> 'paged')::boolean, false)) paged
            from private.sync_snapshot_rows r
           where r.job_id = j.id and r.generation = j.claim_generation and r.kind = 'directory_link'
             and r.payload ->> 'relation' = p_relation
           group by 1) s
    join public.directory_objects o on o.connection_id = j.connection_id and o.object_type = otype
     and o.object_id = s.object_id
    left join public.directory_link_reads k on k.connection_id = j.connection_id
     and k.object_id = s.object_id and k.relation = p_relation;
  perform 'PRAGMA:TABLE:pg_temp.links_in (object_id text, link_key text, target_type text, target_id text, details jsonb)';
  create temporary table if not exists links_in (object_id text, link_key text, target_type text, target_id text,
    details jsonb) on commit drop;
  truncate pg_temp.links_in;
  insert into pg_temp.links_in
  select distinct on (o.object_id, l.e ->> 'key') o.object_id, l.e ->> 'key', l.e ->> 'target_type',
         lower(l.e ->> 'target_id'), coalesce(l.e -> 'details', '{}'::jsonb)
    from private.sync_snapshot_rows r
    join pg_temp.link_objects o on o.object_id = lower(r.payload ->> 'object_id') and o.state <> 'not_read'
    cross join lateral jsonb_array_elements(case when jsonb_typeof(r.payload -> 'links') = 'array'
                                                 then r.payload -> 'links' else '[]'::jsonb end) l(e)
   where r.job_id = j.id and r.generation = j.claim_generation and r.kind = 'directory_link'
     and r.payload ->> 'relation' = p_relation
   order by o.object_id, l.e ->> 'key';
  create index if not exists links_in_key on pg_temp.links_in (object_id, link_key);
  analyze pg_temp.link_objects;
  analyze pg_temp.links_in;

  if p_relation = 'granted_permission' then
    -- Names of the permissions, as each API publishes them in this tenant.
    insert into public.directory_api_permissions as t (organization_id, client_id, connection_id, resource_id,
        resource_app_id, permission_id, kind, value, display_name, read_at)
    select distinct on (lower(r.payload ->> 'resource_id'), p.e ->> 'kind', lower(p.e ->> 'id'))
           j.organization_id, j.client_id, j.connection_id, lower(r.payload ->> 'resource_id'),
           lower(r.payload ->> 'resource_app_id'), lower(p.e ->> 'id'), p.e ->> 'kind', p.e ->> 'value',
           p.e ->> 'name', p_now
      from private.sync_snapshot_rows r
      cross join lateral jsonb_array_elements(r.payload -> 'permissions') p(e)
     where r.job_id = j.id and r.generation = j.claim_generation and r.kind = 'directory_api'
     order by lower(r.payload ->> 'resource_id'), p.e ->> 'kind', lower(p.e ->> 'id')
    on conflict (connection_id, resource_id, kind, permission_id) do update
       set resource_app_id = excluded.resource_app_id, value = excluded.value,
           display_name = excluded.display_name, read_at = excluded.read_at;
  end if;

  -- New entries. `listed` and `whole` say whether this answer was able to show an entry of its kind.
  perform 'PRAGMA:TABLE:pg_temp.link_events (object_id text, action text, target_type text, target_id text, details jsonb, '
    'read_from timestamptz)';
  create temporary table if not exists link_events (object_id text, action text, target_type text, target_id text,
    details jsonb, read_from timestamptz) on commit drop;
  truncate pg_temp.link_events;
  with ins as (
    insert into public.directory_links (organization_id, client_id, connection_id, relation, object_type,
        object_id, link_key, target_type, target_id, details, first_seen_at, unconfirmed)
    select j.organization_id, j.client_id, j.connection_id, p_relation, otype, i.object_id, i.link_key,
           i.target_type, i.target_id, i.details, p_now,
           not case when i.target_type = 'servicePrincipal' then o.whole else o.listed end
      from pg_temp.links_in i
      join pg_temp.link_objects o on o.object_id = i.object_id
     where not exists (select 1 from public.directory_links l
                        where l.connection_id = j.connection_id and l.object_id = i.object_id
                          and l.relation = p_relation and l.link_key = i.link_key)
    returning object_id, target_type, target_id, details, unconfirmed
  ), noted as (
    insert into pg_temp.link_events select object_id, 'added', target_type, target_id, details from ins
     where not unconfirmed
  )
  select count(*) into n_added from ins;

  -- Entries that differ, came back before their absence was confirmed, or can be compared now.
  with upd as (
    update public.directory_links l
       set details = i.details, target_type = i.target_type, target_id = i.target_id, missing_since = null,
           missing_after = null, unconfirmed = b.unconfirmed and not s.shown
      from pg_temp.links_in i
      join pg_temp.link_objects o on o.object_id = i.object_id
      cross join lateral (select case when i.target_type = 'servicePrincipal' then o.whole else o.listed end) s(shown)
      join public.directory_links b on b.connection_id = j.connection_id and b.object_id = i.object_id
       and b.relation = p_relation and b.link_key = i.link_key
     where l.id = b.id
       and (b.missing_since is not null or (b.unconfirmed and s.shown) or b.details is distinct from i.details
            or b.target_type is distinct from i.target_type)
    returning l.object_id, l.target_type, l.target_id, l.details,
      case when b.unconfirmed and s.shown then 'added'
           when p_relation = 'federated_credential' and b.details is distinct from i.details then 'changed' end action
  )
  insert into pg_temp.link_events
  select u.object_id, u.action, u.target_type, u.target_id, u.details from upd u where u.action is not null;

  -- Entries Microsoft no longer returned. From a list of one page at once; from a longer one after the
  -- second complete read in a row. An answer that was not able to show an entry says nothing about it.
  with gone as (
    delete from public.directory_links l
     using pg_temp.link_objects o
     where l.connection_id = j.connection_id and l.relation = p_relation and l.object_id = o.object_id
       and case when l.target_type = 'servicePrincipal' then o.whole else o.listed end
       and (not o.paged or l.missing_since is not null)
       and not exists (select 1 from pg_temp.links_in i
                        where i.object_id = l.object_id and i.link_key = l.link_key)
    returning l.object_id, l.target_type, l.target_id, l.details, l.unconfirmed, l.missing_after
  ), noted as (
    insert into pg_temp.link_events select object_id, 'removed', target_type, target_id, details, missing_after
      from gone where not unconfirmed
  )
  select count(*) into n_removed from gone;
  update public.directory_links l
     set missing_since = p_now,
         missing_after = case when l.target_type = 'servicePrincipal' then o.earlier_whole else o.earlier_listed end
    from pg_temp.link_objects o
   where l.connection_id = j.connection_id and l.relation = p_relation and l.object_id = o.object_id
     and o.paged and l.missing_since is null
     and case when l.target_type = 'servicePrincipal' then o.whole else o.listed end
     and not exists (select 1 from pg_temp.links_in i
                      where i.object_id = l.object_id and i.link_key = l.link_key);

  insert into public.directory_link_reads as t (organization_id, client_id, connection_id, relation, object_type,
      object_id, state, reason, links, read_at, listed_at, complete_at, checked_at)
  select j.organization_id, j.client_id, j.connection_id, p_relation, otype, o.object_id, o.state, o.reason,
         coalesce(n.links, 0), case when o.state = 'not_read' then o.earlier else p_now end,
         case when o.listed then p_now else o.earlier_listed end,
         case when o.whole then p_now else o.earlier_whole end, p_now
    from pg_temp.link_objects o
    left join (select l.object_id, count(*) links from public.directory_links l
                where l.connection_id = j.connection_id and l.relation = p_relation
                group by l.object_id) n on n.object_id = o.object_id
  on conflict (connection_id, object_id, relation) do update
     set state = excluded.state, reason = excluded.reason, links = excluded.links,
         read_at = excluded.read_at, listed_at = excluded.listed_at, complete_at = excluded.complete_at,
         checked_at = excluded.checked_at;

  -- History: since the last read that was able to show the entry. Without one, this read is the start.
  update pg_temp.link_events e
     set read_from = coalesce(e.read_from, case when e.target_type = 'servicePrincipal' then o.earlier_whole
                                                else o.earlier_listed end)
    from pg_temp.link_objects o where o.object_id = e.object_id;
  delete from pg_temp.link_events where read_from is null;
  if p_relation = 'group_member' then
    select coalesce(jsonb_agg(jsonb_build_object('area', 'member', 'action', 'changed', 'object_type', 'group',
             'object_id', x.object_id, 'object_name', x.object_name,
             'details', jsonb_build_object('added', x.added, 'removed', x.removed, 'left', x.links,
               'addedIds', x.added_ids, 'removedIds', x.removed_ids), 'read_from', x.read_from)), '[]'::jsonb)
      into more
      from (select o.object_id, o.object_name, min(e.read_from) read_from, k.links,
                   count(*) filter (where e.action = 'added') added,
                   count(*) filter (where e.action = 'removed') removed,
                   coalesce(to_jsonb((array_agg(e.target_type || ':' || e.target_id order by e.target_id)
                     filter (where e.action = 'added'))[1:50]), '[]'::jsonb) added_ids,
                   coalesce(to_jsonb((array_agg(e.target_type || ':' || e.target_id order by e.target_id)
                     filter (where e.action = 'removed'))[1:50]), '[]'::jsonb) removed_ids
              from pg_temp.link_events e
              join pg_temp.link_objects o on o.object_id = e.object_id
              join public.directory_link_reads k on k.connection_id = j.connection_id
               and k.object_id = o.object_id and k.relation = p_relation
             group by o.object_id, o.object_name, k.links) x;
  elsif p_relation = 'granted_permission' then
    select coalesce(jsonb_agg(jsonb_build_object('area', v_area, 'action', e.action, 'object_type', otype,
             'object_id', o.object_id, 'object_name', o.object_name, 'target_type', e.target_type,
             'target_id', e.target_id,
             'details', jsonb_strip_nulls(jsonb_build_object('permissionId', e.details -> 'roleId',
               'permission', a.value, 'api', coalesce(e.details ->> 'resourceName', api.display_name),
               'apiId', coalesce(api.app_id, a.resource_app_id), 'grantedAt', e.details -> 'grantedAt')),
             'high_impact', h.permission_id is not null, 'read_from', e.read_from)), '[]'::jsonb)
      into more
      from pg_temp.link_events e
      join pg_temp.link_objects o on o.object_id = e.object_id
      left join public.directory_api_permissions a on a.connection_id = j.connection_id
       and a.resource_id = e.target_id and a.kind = 'role' and a.permission_id = e.details ->> 'roleId'
      left join public.directory_objects api on api.connection_id = j.connection_id
       and api.object_type = 'service_principal' and api.object_id = e.target_id
      left join private.high_impact_permissions() h on h.permission_id = e.details ->> 'roleId'
       and coalesce(api.app_id, a.resource_app_id) = private.graph_application_id();
  else
    select coalesce(jsonb_agg(jsonb_build_object('area', v_area, 'action', e.action, 'object_type', otype,
             'object_id', o.object_id, 'object_name', o.object_name, 'target_type', e.target_type,
             'target_id', e.target_id,
             'details', case when v_area = 'owner'
               then case when o.state = 'complete' then jsonb_build_object('left', k.links) else '{}'::jsonb end
               else jsonb_strip_nulls(jsonb_build_object('name', e.details -> 'name', 'issuer', e.details -> 'issuer',
                      'subject', e.details -> 'subject', 'audiences', e.details -> 'audiences')) end,
             'read_from', e.read_from)), '[]'::jsonb)
      into more
      from pg_temp.link_events e
      join pg_temp.link_objects o on o.object_id = e.object_id
      join public.directory_link_reads k on k.connection_id = j.connection_id
       and k.object_id = o.object_id and k.relation = p_relation;
  end if;
  events := events || more;
  perform private.record_directory_changes(conn, p_now, events);

  update public.cloud_connections c
     set capabilities = coalesce(c.capabilities, '{}'::jsonb) || jsonb_build_object(cap,
           case when p_incomplete is null
             then jsonb_build_object('status', 'available', 'checkedAt', read_at, 'lastCompleteAt', read_at)
             else jsonb_strip_nulls(jsonb_build_object('status', 'partial', 'checkedAt', read_at,
                    'message', left(p_incomplete, 500),
                    'lastCompleteAt', c.capabilities -> cap ->> 'lastCompleteAt')) end)
   where c.id = j.connection_id;
  insert into private.directory_reads (connection_id, capability, job_id, claim_generation)
  values (j.connection_id, cap, j.id, j.claim_generation)
  on conflict (connection_id, capability) do update
     set job_id = excluded.job_id, claim_generation = excluded.claim_generation;
  delete from private.directory_unmarked_lists u
   where u.connection_id = j.connection_id and u.capability = cap;
  delete from private.sync_snapshot_rows r
   where r.job_id = j.id
     and ((r.kind = 'directory_link' and r.payload ->> 'relation' = p_relation)
          or (r.kind = 'directory_api' and p_relation = 'granted_permission'));
  return jsonb_build_object('added', n_added, 'removed', n_removed,
    'objects', (select count(*) from pg_temp.link_objects),
    'links', (select coalesce(sum(k.links), 0) from public.directory_link_reads k
               where k.connection_id = j.connection_id and k.relation = p_relation));
end;
$$;
revoke all on function public.sync_commit_directory_links(uuid, text, integer, timestamptz, text)
  from public, anon, authenticated;
grant execute on function public.sync_commit_directory_links(uuid, text, integer, timestamptz, text) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Settings: how long the history is kept (90 days when absent)
-- ---------------------------------------------------------------------------------------------
create or replace function private.valid_org_settings(p_settings jsonb)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  sync_hours integer;
  stale_hours integer;
begin
  if p_settings is null or jsonb_typeof(p_settings) <> 'object' then
    return false;
  end if;
  if (select array_agg(k order by k)
        from jsonb_object_keys(p_settings - 'credential_alert_days' - 'identity_history_days') k)
     is distinct from array['retention_days', 'stale_after_hours', 'sync_interval_hours'] then
    return false;
  end if;
  if jsonb_typeof(p_settings -> 'retention_days') <> 'object' then
    return false;
  end if;
  if (select array_agg(k order by k) from jsonb_object_keys(p_settings -> 'retention_days') k)
     is distinct from array['changes', 'metrics', 'notifications', 'sync_events'] then
    return false;
  end if;
  sync_hours := private.org_setting_int(p_settings, '{sync_interval_hours}', 1, 168);
  stale_hours := private.org_setting_int(p_settings, '{stale_after_hours}', 2, 336);
  return sync_hours is not null
    and stale_hours is not null
    and stale_hours > sync_hours
    and (not p_settings ? 'credential_alert_days'
         or private.org_setting_int(p_settings, '{credential_alert_days}', 8, 180) is not null)
    and (not p_settings ? 'identity_history_days'
         or private.org_setting_int(p_settings, '{identity_history_days}', 30, 365) is not null)
    and private.org_setting_int(p_settings, '{retention_days,metrics}', 7, 400) is not null
    and private.org_setting_int(p_settings, '{retention_days,changes}', 30, 730) is not null
    and private.org_setting_int(p_settings, '{retention_days,sync_events}', 7, 365) is not null
    and private.org_setting_int(p_settings, '{retention_days,notifications}', 7, 365) is not null;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Retention: the history in turns of its own; relations before the objects they belong to
-- ---------------------------------------------------------------------------------------------
create or replace function private.retention_kinds()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array['directory', 'staged', 'activity', 'metrics', 'changes', 'sync_events',
               'notifications', 'provider_records', 'monitor_alerts', 'directory_changes'];
$$;

create or replace function private.delete_expired(
  p_org uuid, p_kind text, p_days integer, p_limit integer,
  out deleted integer, out more boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  cutoff timestamptz := now() - make_interval(days => p_days);
  gone uuid[];
  n integer;
begin
  deleted := 0;
  more := false;
  case p_kind
  when 'directory' then
    -- The connection first: from its first deleted object on, a disconnected directory has no
    -- complete read any more, so nothing can present the rest of it as the whole or as "0".
    update public.cloud_connections c
       set capabilities = '{}'::jsonb, permission_check = null
     where c.id = any (array(
       select x.id from public.cloud_connections x
        where x.organization_id = p_org and x.provider = 'microsoft_graph' and not x.is_synthetic
          and x.status = 'disabled' and x.disconnected_at < cutoff
          and (x.capabilities <> '{}'::jsonb or x.permission_check is not null)
          for no key update skip locked));
    -- Held until the end of this portion: connecting it again waits, and then ends the deletion.
    gone := array(
      select x.id from public.cloud_connections x
       where x.organization_id = p_org and x.provider = 'microsoft_graph'
         and x.status = 'disabled' and x.disconnected_at < cutoff
         and (x.capabilities = '{}'::jsonb or x.is_synthetic)
         and (exists (select 1 from public.directory_objects o where o.connection_id = x.id)
              or exists (select 1 from public.directory_changes h where h.connection_id = x.id)
              or exists (select 1 from public.directory_api_permissions p where p.connection_id = x.id))
         for no key update skip locked);
    -- Relations before their objects: an object takes its relations with it, and one group can have
    -- very many.
    delete from public.directory_links t
     where t.id = any (array(
       select x.id from public.directory_links x
        where x.connection_id = any (gone)
           or exists (select 1 from public.directory_objects o
                       where o.organization_id = p_org and o.not_returned_since < cutoff
                         and o.connection_id = x.connection_id and o.object_type = x.object_type
                         and o.object_id = x.object_id and x.organization_id = p_org)
        limit p_limit for update skip locked));
    get diagnostics n = row_count;
    deleted := deleted + n;
    if n >= p_limit then
      more := true;
      return;
    end if;
    delete from public.directory_changes t
     where t.id = any (array(
       select x.id from public.directory_changes x
        where x.connection_id = any (gone) limit p_limit for update skip locked));
    get diagnostics n = row_count;
    deleted := deleted + n;
    more := more or n >= p_limit;
    delete from public.directory_api_permissions t
     where t.ctid = any (array(
       select x.ctid from public.directory_api_permissions x
        where x.organization_id = p_org and (x.connection_id = any (gone) or x.read_at < cutoff)
        limit p_limit for update skip locked));
    get diagnostics n = row_count;
    deleted := deleted + n;
    more := more or n >= p_limit;
    delete from public.directory_objects t
     where t.id = any (array(
       select x.id from public.directory_objects x
        where x.connection_id = any (gone) limit p_limit for update skip locked));
    get diagnostics n = row_count;
    deleted := deleted + n;
    more := more or n >= p_limit;
    delete from public.directory_credentials t
     where t.id = any (array(
       select x.id from public.directory_credentials x
        where x.organization_id = p_org and x.not_returned_since < cutoff
        limit p_limit for update skip locked));
    get diagnostics n = row_count;
    deleted := deleted + n;
    more := more or n >= p_limit;
    delete from public.directory_objects t
     where t.id = any (array(
       select x.id from public.directory_objects x
        where x.organization_id = p_org and x.not_returned_since < cutoff
        limit p_limit for update skip locked));
  when 'directory_changes' then
    delete from public.directory_changes t
     where t.id = any (array(
       select x.id from public.directory_changes x
        where x.organization_id = p_org and x.detected_at < cutoff
        limit p_limit for update skip locked));
  when 'staged' then
    -- Rows of an interrupted read, which nobody continues.
    delete from private.sync_snapshot_rows t
     where t.id = any (array(
       select r.id from private.sync_snapshot_rows r
         join public.sync_jobs s on s.id = r.job_id
        where s.organization_id = p_org and r.kind in ('directory_object', 'directory_link', 'directory_api')
          and s.status <> 'running'
        limit p_limit for update of r skip locked));
  when 'activity' then
    delete from public.provider_activity_events t
     where t.id = any (array(
       select e.id from public.provider_activity_events e
         join public.clients c on c.id = e.client_id
        where c.organization_id = p_org and e.event_time < cutoff
        limit p_limit for update of e skip locked));
  when 'metrics' then
    delete from public.metric_records t
     where t.id = any (array(
       select x.id from public.metric_records x
        where x.organization_id = p_org and x.bucket_start < cutoff
        limit p_limit for update skip locked));
  when 'changes' then
    delete from public.resource_changes t
     where t.id = any (array(
       select x.id from public.resource_changes x
        where x.organization_id = p_org and x.detected_at < cutoff
        limit p_limit for update skip locked));
  when 'sync_events' then
    delete from public.sync_job_events t
     where t.id = any (array(
       select x.id from public.sync_job_events x
        where x.organization_id = p_org and x.created_at < cutoff
        limit p_limit for update skip locked));
  when 'notifications' then
    delete from public.notifications t
     where t.id = any (array(
       select x.id from public.notifications x
        where x.organization_id = p_org and x.read_at is not null and x.created_at < cutoff
        limit p_limit for update skip locked));
  when 'provider_records' then
    -- Events by their Microsoft time; snapshot records once not returned for the period.
    delete from public.provider_records t
     where t.id = any (array(
       select x.id from public.provider_records x
        where x.organization_id = p_org and x.source in ('resource_change', 'backup_job')
          and coalesce(x.provider_time, x.observed_at) < cutoff
        limit p_limit for update skip locked));
    get diagnostics n = row_count;
    deleted := deleted + n;
    more := more or n >= p_limit;
    delete from public.provider_records t
     where t.id = any (array(
       select x.id from public.provider_records x
        where x.organization_id = p_org and x.not_returned_since < cutoff
        limit p_limit for update skip locked));
  when 'monitor_alerts' then
    delete from public.monitor_alerts t
     where t.id = any (array(
       select x.id from public.monitor_alerts x
        where x.organization_id = p_org and x.not_returned_since < cutoff
          and x.status in ('resolved', 'dismissed')
        limit p_limit for update skip locked));
  else
    raise exception 'Unknown kind of data' using errcode = '22023';
  end case;
  get diagnostics n = row_count;
  deleted := deleted + n;
  more := more or n >= p_limit;
end;
$$;

-- 90 days unless the organization chose another period; null when the setting cannot be read.
create function private.identity_history_days(p_settings jsonb)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case when coalesce(p_settings, '{}'::jsonb) ? 'identity_history_days'
              then private.org_setting_int(p_settings, '{identity_history_days}', 30, 365) else 90 end;
$$;
revoke all on function private.identity_history_days(jsonb) from public, anon, authenticated;

create or replace function public.run_maintenance_turn(p_task text, p_subject uuid, p_limit integer default 5000)
returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '20s'
set lock_timeout = '2s'
as $$
declare
  v_settings jsonb;
  days integer;
  r record;
begin
  if p_limit is null or p_limit not between 1 and 50000 or p_subject is null then
    raise exception 'Invalid maintenance request' using errcode = '22023';
  end if;
  if p_task = 'notices' then
    return jsonb_build_object('sent', private.announce_credentials(p_subject));
  elsif p_task = 'security_events' then
    delete from private.security_events t
     where t.id = any (array(
       select x.id from private.security_events x
        where x.occurred_at < now() - interval '90 days'
        limit p_limit for update skip locked));
    get diagnostics days = row_count;
    select days as deleted, days >= p_limit as more into r;
  elsif p_task = any (private.retention_kinds()) then
    select o.settings into v_settings from public.organizations o where o.id = p_subject;
    if not found then
      return jsonb_build_object('deleted', 0, 'more', false);
    end if;
    -- Periods that are not a setting hold also when the settings cannot be read, so unreadable
    -- settings never keep personal data longer.
    days := case p_task
      when 'directory' then 30
      when 'staged' then 0
      when 'activity' then 90
      when 'directory_changes' then private.identity_history_days(v_settings)
      when 'metrics' then private.org_setting_int(v_settings, '{retention_days,metrics}', 7, 400)
      when 'sync_events' then private.org_setting_int(v_settings, '{retention_days,sync_events}', 7, 365)
      when 'notifications' then private.org_setting_int(v_settings, '{retention_days,notifications}', 7, 365)
      else private.org_setting_int(v_settings, '{retention_days,changes}', 30, 730) end;
    if days is null then
      -- Nothing is deleted on a guessed period (F-22).
      return jsonb_build_object('deleted', 0, 'more', false, 'unreadable_settings', true);
    end if;
    select * into r from private.delete_expired(p_subject, p_task, days, p_limit);
  else
    raise exception 'Unknown maintenance task' using errcode = '22023';
  end if;
  if r.more then
    -- Behind everything that is still waiting.
    update private.maintenance_turns t set due_at = now()
     where t.task = p_task and t.subject_id = p_subject;
  end if;
  return jsonb_build_object('deleted', r.deleted, 'more', r.more);
end;
$$;

-- For a worker from before the maintenance turns, which deletes everything in one call.
create or replace function private.apply_directory_retention(p_org uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  n integer;
  total integer := 0;
begin
  delete from public.directory_credentials
   where organization_id = p_org and not_returned_since < now() - interval '30 days';
  delete from public.directory_objects
   where organization_id = p_org and not_returned_since < now() - interval '30 days';
  get diagnostics n = row_count;
  total := total + n;
  delete from public.directory_objects o
   using public.cloud_connections c
   where o.organization_id = p_org and c.id = o.connection_id and c.status = 'disabled'
     and c.disconnected_at < now() - interval '30 days';
  get diagnostics n = row_count;
  total := total + n;
  delete from public.directory_changes h
   using public.cloud_connections c
   where h.organization_id = p_org and c.id = h.connection_id
     and ((c.status = 'disabled' and c.disconnected_at < now() - interval '30 days')
          or h.detected_at < now() - make_interval(days => (
               select private.identity_history_days(o.settings) from public.organizations o where o.id = p_org)));
  delete from public.directory_api_permissions p
   using public.cloud_connections c
   where p.organization_id = p_org and c.id = p.connection_id
     and ((c.status = 'disabled' and c.disconnected_at < now() - interval '30 days')
          or p.read_at < now() - interval '30 days');
  -- Without its data the connection has no complete read any more, so nothing can present the
  -- removed directory as "0".
  update public.cloud_connections c
     set capabilities = '{}'::jsonb, permission_check = null
   where c.organization_id = p_org and c.provider = 'microsoft_graph' and not c.is_synthetic
     and c.status = 'disabled' and c.disconnected_at < now() - interval '30 days'
     and (c.capabilities <> '{}'::jsonb or c.permission_check is not null);
  -- Staged rows of an interrupted read.
  delete from private.sync_snapshot_rows r
   using public.sync_jobs s
   where r.job_id = s.id and s.organization_id = p_org
     and r.kind in ('directory_object', 'directory_link', 'directory_api')
     and s.status <> 'running';
  return total;
end;
$$;

commit;

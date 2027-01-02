-- Microsoft Graph Core, phase 1 (docs/progress/MICROSOFT_GRAPH_CORE_PLAN.md, GR-01, GR-03 to
-- GR-07 and GR-10; owner approval 2026-12-24).
--
-- A second, optional, read-only connection per client: Microsoft Entra ID through Microsoft
-- Graph, customer managed (`service_principal`) only. Additive: no existing row is changed and
-- no queued job is touched. New:
--   * cloud_connections.provider 'microsoft_graph', kept apart from Azure: one active Graph
--     connection per client and tenant, never the same application for Azure and Graph.
--   * public.directory_objects and public.directory_credentials: what Microsoft returned about
--     users, groups, app registrations and enterprise applications. No secret values.
--   * identity.view permission (owner, admin, cloud engineer, security analyst).
--   * sync_jobs.kind 'identity' and worker contract 4. An identity job can write only directory
--     data and its own connection; an Azure job can never write directory data.
--   * Controlled runs are checked per provider.
--   * Credential expiry notices, the 'identity' report type, 30-day directory retention.

begin;

-- Fence: no synchronization may run while the migration changes what synchronizations write.
lock table public.sync_jobs in exclusive mode;
do $$
begin
  if exists (select 1 from public.sync_jobs where status = 'running') then
    raise exception 'Microsoft Graph Core migration: a synchronization job is running; stop the worker first';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Permission: identity.view (GR-03)
-- ---------------------------------------------------------------------------------------------
create or replace function private.role_permissions(p_role text)
returns text[]
language sql
immutable
set search_path = ''
as $$
  select case p_role
    when 'owner' then array[
      'org.view','org.manage','members.manage','clients.view','clients.manage',
      'connections.view','connections.manage','sync.trigger','inventory.view',
      'classification.manage','projects.manage','costs.view','budgets.manage',
      'security.view','security.manage','identity.view','monitoring.view','monitoring.manage',
      'changes.view','recommendations.view','recommendations.manage','governance.view',
      'governance.manage','reports.generate','audit.view','notifications.view']
    when 'admin' then array[
      'org.view','org.manage','clients.view','clients.manage',
      'connections.view','connections.manage','sync.trigger','inventory.view',
      'classification.manage','projects.manage','costs.view','budgets.manage',
      'security.view','security.manage','identity.view','monitoring.view','monitoring.manage',
      'changes.view','recommendations.view','recommendations.manage','governance.view',
      'governance.manage','reports.generate','audit.view','notifications.view']
    when 'cloud_engineer' then array[
      'org.view','clients.view','connections.view','sync.trigger','inventory.view',
      'classification.manage','costs.view','security.view','security.manage','identity.view',
      'monitoring.view','monitoring.manage','changes.view','recommendations.view',
      'recommendations.manage','governance.view','reports.generate','notifications.view']
    when 'finance' then array[
      'org.view','clients.view','connections.view','inventory.view','costs.view',
      'budgets.manage','recommendations.view','governance.view','reports.generate',
      'notifications.view']
    when 'security_analyst' then array[
      'org.view','clients.view','connections.view','inventory.view','security.view',
      'security.manage','identity.view','monitoring.view','monitoring.manage','changes.view',
      'recommendations.view','governance.view','reports.generate','notifications.view']
    when 'viewer' then array[
      'org.view','clients.view','connections.view','inventory.view','costs.view',
      'security.view','monitoring.view','changes.view','recommendations.view',
      'governance.view','reports.generate','notifications.view']
    else array[]::text[]
  end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Connections: provider 'microsoft_graph'
-- ---------------------------------------------------------------------------------------------
alter table public.cloud_connections drop constraint cloud_connections_provider_check;
alter table public.cloud_connections add constraint cloud_connections_provider_check
  check (provider in ('azure', 'aws', 'gcp', 'digitalocean', 'hetzner', 'microsoft_graph'));

alter table public.cloud_connections
  add column permission_check jsonb
    check (permission_check is null
           or (jsonb_typeof(permission_check) = 'object' and pg_column_size(permission_check) < 16384)),
  add column disconnected_at timestamptz;
comment on column public.cloud_connections.permission_check is
  'Microsoft Graph only: what the last check of the connected application''s own Graph permissions could establish (GR-10). Permission names only; "not_verified" is never shown as read-only.';
comment on column public.cloud_connections.disconnected_at is
  'When the connection was disconnected (status disabled); set from the Microsoft Graph Core migration on. Starts the 30-day retention of a Graph connection''s directory data (GR-05).';

-- Phase 1 accepts a Graph connection only with the customer's own application. Phase 2 has to
-- lift this with its own migration, so a half-built CloudLedger-managed connection cannot exist.
create or replace function private.enforce_connection_mode()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  org_is_demo boolean;
begin
  select is_demo into org_is_demo from public.organizations where id = new.organization_id;
  if org_is_demo is distinct from new.is_synthetic then
    raise exception 'Synthetic connections are only allowed in demo organizations, and demo organizations only allow synthetic connections'
      using errcode = '23514';
  end if;
  if not new.is_synthetic and new.provider not in ('azure', 'microsoft_graph') then
    raise exception 'Provider % is not yet supported', new.provider using errcode = '22023';
  end if;
  if new.provider = 'microsoft_graph' and new.auth_method not in ('service_principal', 'synthetic') then
    raise exception 'A Microsoft Graph connection uses the customer''s own application'
      using errcode = '22023';
  end if;
  return new;
end;
$$;

-- At most one active Graph connection per client and tenant. It covers every connection model.
create unique index cloud_connections_one_graph_uidx
  on public.cloud_connections (client_id, lower(external_tenant_id))
  where provider = 'microsoft_graph' and status <> 'disabled';

create or replace function private.enforce_connection_identity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if new.provider is distinct from old.provider then
      raise exception 'Column provider is immutable' using errcode = '42501';
    end if;
    if new.provider = 'microsoft_graph'
       and (new.external_tenant_id is distinct from old.external_tenant_id
            or new.application_id is distinct from old.application_id
            or new.auth_method is distinct from old.auth_method) then
      raise exception 'The tenant and application of a Microsoft Graph connection are immutable'
        using errcode = '42501';
    end if;
    if new.status = 'disabled' and old.status <> 'disabled' then
      new.disconnected_at := now();
    elsif new.status <> 'disabled' then
      new.disconnected_at := null;
    end if;
  elsif new.status = 'disabled' then
    new.disconnected_at := coalesce(new.disconnected_at, now());
  end if;
  if new.provider = 'microsoft_graph' and (new.external_tenant_id is null
       or (new.application_id is null and not new.is_synthetic)) then
    raise exception 'A Microsoft Graph connection needs a tenant and an application'
      using errcode = '23514';
  end if;
  if new.is_synthetic or new.external_tenant_id is null or new.application_id is null
     or (tg_op = 'UPDATE' and new.external_tenant_id is not distinct from old.external_tenant_id
         and new.application_id is not distinct from old.application_id) then
    return new;
  end if;
  -- One application must never open both Azure and the directory of a tenant. Checked within the
  -- organization only: a wider check would tell one customer about another customer's connection.
  perform pg_advisory_xact_lock(hashtextextended(
    'connection-application|' || new.organization_id || '|' || lower(new.external_tenant_id)
      || '|' || lower(new.application_id), 0));
  if exists (
    select 1 from public.cloud_connections c
     where c.organization_id = new.organization_id and c.id <> new.id
       and lower(c.external_tenant_id) = lower(new.external_tenant_id)
       and lower(c.application_id) = lower(new.application_id)
       and c.provider <> new.provider
       and (c.provider = 'microsoft_graph' or new.provider = 'microsoft_graph')) then
    raise exception 'Azure and Microsoft Graph need two separate applications' using errcode = 'CLG01';
  end if;
  return new;
end;
$$;
revoke all on function private.enforce_connection_identity() from public, anon, authenticated;
create trigger cloud_connections_identity before insert or update on public.cloud_connections
  for each row execute function private.enforce_connection_identity();

-- ---------------------------------------------------------------------------------------------
-- Directory data
-- ---------------------------------------------------------------------------------------------
create table public.directory_objects (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  connection_id uuid not null,
  -- The connection's tenant (checked by trigger); directory data has no subscription.
  tenant_id text not null,
  object_type text not null check (object_type in ('user', 'group', 'application', 'service_principal')),
  -- Microsoft's object id, lower-cased. The application (client) id is a different value.
  object_id text not null check (char_length(object_id) between 1 and 100 and object_id = lower(object_id)),
  display_name text check (char_length(display_name) <= 1000),
  user_principal_name text check (char_length(user_principal_name) <= 1000),
  mail text check (char_length(mail) <= 1000),
  app_id text check (char_length(app_id) <= 100 and app_id = lower(app_id)),
  -- Microsoft's own type value, as returned.
  sub_type text check (char_length(sub_type) <= 200),
  properties jsonb not null default '{}'::jsonb
    check (jsonb_typeof(properties) = 'object' and pg_column_size(properties) < 65536
           -- Allowlist: anything else Microsoft returns is never stored.
           and properties - array['givenName', 'surname', 'description', 'groupTypes',
             'securityEnabled', 'mailEnabled', 'createdDateTime', 'signInAudience',
             'accountEnabled', 'appOwnerOrganizationId', 'odataType', 'secretsReturned',
             'certificatesReturned', 'notReturned'] = '{}'::jsonb),
  first_seen_at timestamptz not null,
  last_seen_at timestamptz not null,
  -- Set when a complete read no longer returned the object. Never a statement of deletion.
  not_returned_since timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (connection_id, object_type, object_id),
  foreign key (organization_id, client_id) references public.clients (organization_id, id) on delete cascade,
  foreign key (client_id, connection_id) references public.cloud_connections (client_id, id) on delete cascade
);
create index directory_objects_list_idx
  on public.directory_objects (connection_id, object_type, lower(display_name), object_id);
create index directory_objects_client_object_idx on public.directory_objects (client_id, object_id);
create index directory_objects_missing_idx on public.directory_objects (not_returned_since)
  where not_returned_since is not null;

create table public.directory_credentials (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  connection_id uuid not null,
  object_type text not null check (object_type in ('application', 'service_principal')),
  object_id text not null,
  -- Microsoft's key id, or a derived key when Microsoft returned none.
  credential_key text not null check (char_length(credential_key) between 1 and 200),
  key_id text check (char_length(key_id) <= 100),
  kind text not null check (kind in ('secret', 'certificate')),
  -- Microsoft's usage values of a certificate, for example "Sign, Verify".
  usage text check (char_length(usage) <= 200),
  display_name text check (char_length(display_name) <= 1000),
  start_at timestamptz,
  end_at timestamptz,
  -- Certificates of managed identities are renewed by Microsoft and never reported as expiring.
  renewed_by_microsoft boolean not null default false,
  first_seen_at timestamptz not null,
  last_seen_at timestamptz not null,
  not_returned_since timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (connection_id, object_type, object_id, kind, credential_key),
  foreign key (organization_id, client_id) references public.clients (organization_id, id) on delete cascade,
  foreign key (client_id, connection_id) references public.cloud_connections (client_id, id) on delete cascade,
  foreign key (connection_id, object_type, object_id)
    references public.directory_objects (connection_id, object_type, object_id) on delete cascade
);
create index directory_credentials_end_idx on public.directory_credentials (connection_id, end_at);
create index directory_credentials_client_idx on public.directory_credentials (client_id, end_at);

comment on table public.directory_objects is
  'Users, groups, app registrations and enterprise applications of one Microsoft Entra tenant as one Graph connection last read them. Absence from a later read sets not_returned_since and never implies deletion.';
comment on table public.directory_credentials is
  'Secrets and certificates of applications: ids, names and dates only. Microsoft Graph never returns secret values and hints, keys and thumbprints are dropped before storage.';

create or replace function private.enforce_directory_row()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  conn record;
  lease record;
begin
  if tg_op = 'UPDATE' and (new.object_id is distinct from old.object_id
                           or new.object_type is distinct from old.object_type) then
    raise exception 'The identity of a directory row is immutable' using errcode = '42501';
  end if;
  select c.provider, lower(c.external_tenant_id) tenant, c.organization_id into conn
    from public.cloud_connections c where c.id = new.connection_id;
  if conn.provider is distinct from 'microsoft_graph' then
    raise exception 'Directory data belongs to a Microsoft Graph connection' using errcode = '23514';
  end if;
  if conn.organization_id is distinct from new.organization_id then
    raise exception 'Directory data belongs to the connection''s organization' using errcode = '23514';
  end if;
  -- A synchronization job writes the directory of its own connection only.
  select * into lease from private.request_sync_lease();
  if lease.job_id is not null and not exists (
       select 1 from public.sync_jobs j
        where j.id = lease.job_id and j.connection_id = new.connection_id) then
    raise exception 'A synchronization job writes only the directory of its own connection'
      using errcode = '42501';
  end if;
  if tg_table_name = 'directory_objects' then
    if conn.tenant is distinct from (to_jsonb(new) ->> 'tenant_id') then
      raise exception 'Directory data belongs to the connection''s tenant' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function private.enforce_directory_row() from public, anon, authenticated;

-- The same boundary for deleting. Retention, disconnecting and cascades run without a lease.
create or replace function private.enforce_directory_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  lease record;
begin
  select * into lease from private.request_sync_lease();
  if lease.job_id is not null and not exists (
       select 1 from public.sync_jobs j
        where j.id = lease.job_id and j.connection_id = old.connection_id) then
    raise exception 'A synchronization job writes only the directory of its own connection'
      using errcode = '42501';
  end if;
  return old;
end;
$$;
revoke all on function private.enforce_directory_delete() from public, anon, authenticated;

do $$
declare
  t text;
begin
  foreach t in array array['directory_objects', 'directory_credentials'] loop
    execute format('create trigger %I before update on public.%I for each row execute function private.set_updated_at()',
                   t || '_updated_at', t);
    execute format('create trigger %I before update on public.%I for each row execute function private.forbid_tenant_change()',
                   t || '_immutable', t);
    execute format('create trigger %I before insert or update on public.%I for each row execute function private.enforce_directory_row()',
                   t || '_row', t);
    execute format('create trigger %I before delete on public.%I for each row execute function private.enforce_directory_delete()',
                   t || '_delete', t);
    execute format('create trigger enforce_sync_lease before insert or update or delete on public.%I for each statement execute function private.enforce_sync_lease()', t);
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
    execute format('create policy %I on public.%I for select to authenticated using (client_id in (select private.accessible_client_ids(''identity.view'')))',
                   t || '_select', t);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Jobs: kind 'identity', capabilities per provider, worker contract 4
-- ---------------------------------------------------------------------------------------------
alter table public.sync_jobs drop constraint sync_jobs_kind_check;
alter table public.sync_jobs add constraint sync_jobs_kind_check
  check (kind in ('full', 'inventory', 'costs', 'security', 'metrics', 'activity', 'validate',
                  'changes', 'governance', 'monitoring', 'identity'));

create or replace function private.enforce_job_provider()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  p text;
begin
  select provider into p from public.cloud_connections where id = new.connection_id;
  if (new.kind = 'identity') is distinct from (coalesce(p, '') = 'microsoft_graph') then
    raise exception 'A % job does not belong to a % connection', new.kind, coalesce(p, 'missing')
      using errcode = '22023';
  end if;
  return new;
end;
$$;
revoke all on function private.enforce_job_provider() from public, anon, authenticated;
create trigger sync_jobs_provider before insert or update of kind, connection_id on public.sync_jobs
  for each row execute function private.enforce_job_provider();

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
    when 'directory_users' then 'identity'
    when 'directory_groups' then 'identity'
    when 'directory_applications' then 'identity'
    when 'directory_service_principals' then 'identity'
  end;
$$;

-- `all_capabilities` keeps its meaning (the Azure sources a full synchronization reads); the
-- directory sources belong to Graph connections only.
create or replace function private.directory_capabilities()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array['directory_users', 'directory_groups', 'directory_applications',
               'directory_service_principals'];
$$;
create or replace function private.provider_capabilities(p_provider text)
returns text[]
language sql
immutable
set search_path = ''
as $$
  select case when p_provider = 'microsoft_graph' then private.directory_capabilities()
              else private.all_capabilities() end;
$$;
revoke all on function private.directory_capabilities() from public, anon, authenticated;
revoke all on function private.provider_capabilities(text) from public, anon, authenticated;
grant execute on function private.directory_capabilities() to authenticated;

-- Which attempt of which job last stored each list. The clocks of worker and database, and a
-- second attempt of the same job, make the dates alone unfit to tell.
create table private.directory_reads (
  connection_id uuid not null references public.cloud_connections (id) on delete cascade,
  capability text not null,
  job_id uuid not null,
  claim_generation integer not null,
  primary key (connection_id, capability)
);
-- Lists still to be marked as not read, because the connection was locked when their job failed.
-- Without a foreign key, which would have to wait for the same lock.
create table private.directory_unmarked_lists (
  connection_id uuid not null,
  capability text not null,
  primary key (connection_id, capability)
);
alter table private.directory_reads enable row level security;
alter table private.directory_unmarked_lists enable row level security;
revoke all on private.directory_reads, private.directory_unmarked_lists
  from public, anon, authenticated, service_role;

-- The lists keep their data and date, but no longer pass as read by the latest attempt. A list
-- that Microsoft refused stays as it is, and so does a disconnected connection.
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
             and coalesce(c.capabilities -> l.cap ->> 'status', 'unknown') in ('available', 'unknown')) m
   where t.id = p_connection and m.marks is not null;
$$;

-- A job can end without its engine: its worker stopped for good, or failed outside it. Then the
-- lists it was to read and its last attempt did not store are marked. Before the update, because
-- the job's own lease ends with it.
create or replace function private.sync_job_unread_lists()
returns trigger
language plpgsql
security definer
set search_path = ''
set lock_timeout = '500ms'
as $$
declare
  unread text[];
begin
  select coalesce(array_agg(l.cap), '{}'::text[]) into unread
    from unnest(private.directory_capabilities()) as l(cap)
   where (coalesce(cardinality(old.retry_capabilities), 0) = 0 or l.cap = any (old.retry_capabilities))
     and not exists (select 1 from private.directory_reads r
                      where r.connection_id = old.connection_id and r.capability = l.cap
                        and r.job_id = old.id and r.claim_generation = old.claim_generation);
  -- Disconnecting locks the connection first and its jobs afterwards, so waiting for it here
  -- would block both: after half a second the marking is left to maintenance.
  begin
    perform 1 from public.cloud_connections c
      where c.id = old.connection_id and c.status <> 'disabled' for update;
    -- The job of a disconnected connection may record its end, but write nothing else.
    if found then
      perform private.mark_directory_lists_unread(old.connection_id, unread);
    end if;
  exception when lock_not_available then
    insert into private.directory_unmarked_lists (connection_id, capability)
    select old.connection_id, u.cap from unnest(unread) as u(cap)
    on conflict do nothing;
  end;
  return new;
end;
$$;
create trigger sync_jobs_unread_lists before update of status on public.sync_jobs
  for each row when (new.kind = 'identity' and old.status = 'running' and new.status = 'failed')
  execute function private.sync_job_unread_lists();

-- Called by maintenance. A connection that is still locked waits for the next run; a list that
-- was read in the meantime is no longer here (sync_commit_directory).
create or replace function private.mark_remaining_directory_lists()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  conn uuid;
begin
  delete from private.directory_unmarked_lists u
   where not exists (select 1 from public.cloud_connections c where c.id = u.connection_id);
  for conn in
    select c.id from public.cloud_connections c
     where exists (select 1 from private.directory_unmarked_lists u where u.connection_id = c.id)
     for update of c skip locked
  loop
    perform private.mark_directory_lists_unread(conn,
      array(select u.capability from private.directory_unmarked_lists u where u.connection_id = conn));
    delete from private.directory_unmarked_lists where connection_id = conn;
  end loop;
end;
$$;
revoke all on function private.mark_directory_lists_unread(uuid, text[]) from public, anon, authenticated;
revoke all on function private.sync_job_unread_lists() from public, anon, authenticated;
revoke all on function private.mark_remaining_directory_lists() from public, anon, authenticated;
grant execute on function private.provider_capabilities(text) to authenticated;

create or replace function public.sync_retry_superseded(p_job_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  r public.sync_jobs;
  needed text[];
  c text;
  since timestamptz;
begin
  select * into r from public.sync_jobs where id = p_job_id;
  if not found or r.trigger <> 'retry' or r.follow_up_of is null then
    return false;
  end if;
  needed := case when cardinality(r.retry_capabilities) > 0 then r.retry_capabilities
                 else array(select x from unnest(private.all_capabilities()
                                                 || private.directory_capabilities()) x
                             where private.kind_reads_capability(r.kind, x)) end;
  if cardinality(needed) = 0 then
    return false;
  end if;
  foreach c in array needed loop
    select greatest(r.created_at, max(p.finished_at)) into since
      from public.sync_jobs p
     where p.connection_id = r.connection_id and p.id <> r.id
       and p.follow_up_state in ('pending', 'scheduled') and c = any (p.follow_up_capabilities);
    if not private.sync_capability_discharged(r.connection_id, since, c, r.id) then
      return false;
    end if;
  end loop;
  return true;
end;
$$;

create or replace function public.connection_sync_states(p_org uuid, p_client uuid default null)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with conns as (
    select c.id, c.provider from public.cloud_connections c
     where c.organization_id = p_org
       and (p_client is null or c.client_id = p_client)
  ),
  states as (
    select c.id,
      (select coalesce(jsonb_agg(jsonb_build_object(
                'id', q.id, 'kind', q.kind, 'trigger', q.trigger, 'status', q.status,
                'run_after', q.run_after, 'retry_capabilities', q.retry_capabilities,
                'stage', q.stage, 'progress', q.progress)
                order by q.created_at), '[]'::jsonb)
         from public.sync_jobs q
        where q.connection_id = c.id and q.status in ('queued', 'running')) as active,
      (select jsonb_build_object('id', f.id, 'kind', f.kind, 'status', f.status,
                                 'finished_at', f.finished_at, 'finish_seq', f.finish_seq,
                                 'error_summary', f.error_summary)
         from public.sync_jobs f
        where f.connection_id = c.id and f.finish_seq is not null
          and f.status in ('succeeded', 'partial', 'failed')
        order by f.finish_seq desc limit 1) as last_finished,
      (select max(f.finish_seq) from public.sync_jobs f
        where f.connection_id = c.id and f.finish_seq is not null) as max_seq,
      (select jsonb_object_agg(cap, jsonb_strip_nulls(jsonb_build_object(
                'last_read', (select jsonb_build_object('job_id', j.id, 'finished_at', j.finished_at,
                                                        'result', j.capability_results -> cap)
                                from public.sync_jobs j
                               where j.connection_id = c.id and j.finish_seq is not null
                                 and j.status in ('succeeded', 'partial', 'failed')
                                 and j.capability_results ? cap
                                 and (j.capability_results -> cap ->> 'status') <> 'skipped'
                               order by j.finish_seq desc limit 1),
                'skipped', (select case when (j.capability_results -> cap ->> 'status') = 'skipped'
                                        then jsonb_build_object('job_id', j.id,
                                               'finished_at', j.finished_at,
                                               'result', j.capability_results -> cap) end
                              from public.sync_jobs j
                             where j.connection_id = c.id and j.finish_seq is not null
                               and j.status in ('succeeded', 'partial', 'failed')
                               and j.capability_results ? cap
                             order by j.finish_seq desc limit 1),
                'retry', (select jsonb_build_object('job_id', q.id, 'run_after', q.run_after)
                            from public.sync_jobs q
                           where q.connection_id = c.id and q.status = 'queued'
                             and q.trigger = 'retry' and cap = any (q.retry_capabilities)
                           order by q.run_after limit 1))))
         from unnest(private.provider_capabilities(c.provider)) cap)
        as capabilities
      from conns c
  )
  select jsonb_build_object(
    'cursor', coalesce((select max(max_seq) from states), 0),
    'connections', coalesce(jsonb_agg(jsonb_build_object(
        'connection_id', s.id, 'active', s.active, 'last_finished', s.last_finished,
        'capabilities', s.capabilities)), '[]'::jsonb))
    from states s;
$$;

create or replace function public.record_connection_check(
  p_connection_id uuid, p_actor uuid, p_capabilities jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  conn public.cloud_connections;
  k text;
  v jsonb;
  merged jsonb;
begin
  conn := private.lock_manageable_connection_for(p_connection_id, p_actor);
  if p_capabilities is null or jsonb_typeof(p_capabilities) <> 'object' then
    raise exception 'The capability check must be an object' using errcode = '22023';
  end if;
  merged := coalesce(conn.capabilities, '{}'::jsonb);
  for k, v in select * from jsonb_each(p_capabilities) loop
    if not (k = any (private.provider_capabilities(conn.provider))) then
      raise exception 'Unknown capability' using errcode = '22023';
    end if;
    if jsonb_typeof(v) <> 'object'
       or exists (select 1 from jsonb_object_keys(v) x
                   where x not in ('status', 'message', 'checkedAt', 'source'))
       or v ->> 'source' is distinct from 'connection_check'
       or (v ->> 'status') is null
       or (v ->> 'status') not in ('available', 'partial', 'missing_permission', 'unsupported',
                                  'error', 'unknown')
       or jsonb_typeof(v -> 'status') <> 'string'
       or (v ? 'message' and (jsonb_typeof(v -> 'message') <> 'string'
                              or char_length(v ->> 'message') > 500))
       or jsonb_typeof(v -> 'checkedAt') is distinct from 'string' then
      raise exception 'Invalid capability check entry' using errcode = '22023';
    end if;
    begin
      perform (v ->> 'checkedAt')::timestamptz;
    exception when others then
      raise exception 'Invalid capability check time' using errcode = '22023';
    end;
    if (v ->> 'checkedAt')::timestamptz > now() + interval '5 minutes' then
      raise exception 'Invalid capability check time' using errcode = '22023';
    end if;
    -- A synchronization result (no source) is authoritative and newer information.
    if merged ? k and (merged -> k ->> 'source') is distinct from 'connection_check' then
      continue;
    end if;
    merged := merged || jsonb_build_object(k, v);
  end loop;
  update public.cloud_connections set capabilities = merged where id = conn.id;
end;
$$;

create or replace function public.claim_sync_job(p_worker text, p_contract integer)
returns setof public.sync_jobs
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_contract is distinct from 4 then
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
  if p_contract is distinct from 4 then
    raise exception 'worker contract mismatch' using errcode = '22023';
  end if;
  return query select * from private.claim_sync_job_scoped_v0(p_worker, p_connection_id);
end;
$$;

-- The kind follows the provider: a Graph connection has one kind only.
create or replace function public.request_sync(p_connection_id uuid, p_kind text default 'full')
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  conn public.cloud_connections;
  job_id uuid;
  blocker text;
  v_kind text := p_kind;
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
  blocker := private.connection_sync_blocker(conn);
  if blocker is not null then
    raise exception '%', blocker using errcode = '22023';
  end if;
  if conn.provider = 'microsoft_graph' then
    if p_kind not in ('full', 'identity') then
      raise exception 'Unknown synchronization kind' using errcode = '22023';
    end if;
    v_kind := 'identity';
  elsif p_kind not in ('full', 'inventory', 'costs', 'security', 'metrics', 'activity', 'validate') then
    raise exception 'Unknown synchronization kind' using errcode = '22023';
  end if;
  select id into job_id from public.sync_jobs
   where connection_id = p_connection_id and kind = v_kind and status in ('queued', 'running');
  if found then
    return job_id;
  end if;
  if not private.rate_limit_hit('sync:' || p_connection_id, 12, 3600) then
    raise exception 'Synchronization was requested too often for this connection. Try again later.' using errcode = '54000';
  end if;
  insert into public.sync_jobs (organization_id, client_id, connection_id, kind, trigger, priority, requested_by)
  values (conn.organization_id, conn.client_id, conn.id, v_kind,
          case when conn.last_sync_at is null then 'initial' else 'manual' end, 2, (select auth.uid()))
  on conflict (connection_id, kind) where status in ('queued', 'running') do nothing
  returning id into job_id;
  if job_id is null then
    select id into job_id from public.sync_jobs
     where connection_id = p_connection_id and kind = v_kind and status in ('queued', 'running');
  else
    perform private.write_audit(conn.organization_id, 'sync.requested', 'connection', conn.id::text, conn.client_id,
      jsonb_build_object('kind', v_kind, 'job_id', job_id, 'provider', conn.provider));
  end if;
  return job_id;
end;
$$;

create or replace function public.enqueue_scheduled_syncs()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  queued integer;
begin
  perform private.mark_remaining_directory_lists();

  update public.cloud_connections c
     set status = 'error',
         status_message = private.connection_sync_blocker(c)
   where not c.is_synthetic
     and c.status in ('active', 'degraded')
     and private.connection_sync_blocker(c) is not null;

  insert into public.sync_jobs (organization_id, client_id, connection_id, kind, trigger, priority)
  select c.organization_id, c.client_id, c.id,
         case when c.provider = 'microsoft_graph' then 'identity' else 'full' end, 'scheduled', 6
  from public.cloud_connections c
  join public.organizations o on o.id = c.organization_id
  where not c.is_synthetic
    and c.status in ('active', 'degraded')
    and private.connection_sync_blocker(c) is null
    and (c.last_sync_at is null or c.last_sync_at < now()
         - make_interval(hours => coalesce(
             private.org_setting_int(o.settings, '{sync_interval_hours}', 1, 168), 24)))
  on conflict (connection_id, kind) where status in ('queued', 'running') do nothing;
  get diagnostics queued = row_count;
  return queued;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Writes of a job: by provider, and only its own connection and job
-- ---------------------------------------------------------------------------------------------
create or replace function private.enforce_sync_lease()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  lease record;
  conn uuid;
  prov text;
  ok boolean;
begin
  select * into lease from private.request_sync_lease();
  if lease.job_id is null then
    return null;
  end if;
  select j.connection_id into conn
    from public.sync_jobs j
   where j.id = lease.job_id and j.claim_generation = lease.generation and j.status = 'running'
     for share of j;
  if conn is null then
    raise exception 'Synchronization lease lost for job %', lease.job_id using errcode = 'PT409';
  end if;
  select c.provider into prov from public.cloud_connections c where c.id = conn;
  if prov = 'microsoft_graph' then
    if tg_table_name not in ('directory_objects', 'directory_credentials', 'cloud_connections',
                             'notifications', 'sync_jobs', 'sync_job_events') then
      raise exception 'A Microsoft Graph job cannot write %', tg_table_name using errcode = '42501';
    end if;
  elsif tg_table_name in ('directory_objects', 'directory_credentials') then
    raise exception 'Only a Microsoft Graph job can write %', tg_table_name using errcode = '42501';
  end if;
  if coalesce(tg_argv[0], '') <> 'job_only' then
    select true into ok
      from public.cloud_connections c
     where c.id = conn and c.status <> 'disabled'
       for share of c;
    if ok is null then
      raise exception 'The connection of job % was disabled', lease.job_id using errcode = 'PT410';
    end if;
  end if;
  return null;
end;
$$;

-- A job's own requests may change only its own connection row and its own job row, so no job of
-- one connection can alter the status or the jobs of another.
create or replace function private.enforce_own_lease_row()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  lease record;
  own uuid;
begin
  select * into lease from private.request_sync_lease();
  if lease.job_id is not null then
    if tg_table_name = 'sync_jobs' then
      own := lease.job_id;
    else
      select j.connection_id into own from public.sync_jobs j where j.id = lease.job_id;
    end if;
    if own is distinct from old.id then
      raise exception 'A synchronization job can only change its own % row', tg_table_name
        using errcode = '42501';
    end if;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;
revoke all on function private.enforce_own_lease_row() from public, anon, authenticated;
create trigger cloud_connections_own_lease before update or delete on public.cloud_connections
  for each row execute function private.enforce_own_lease_row();
create trigger sync_jobs_own_lease before update or delete on public.sync_jobs
  for each row execute function private.enforce_own_lease_row();

-- Throttling waits of Microsoft Graph, per tenant and application.
alter table private.provider_quota_waits drop constraint provider_quota_waits_scope_check;
alter table private.provider_quota_waits add constraint provider_quota_waits_scope_check
  check (scope in ('resource_graph', 'cost_management', 'microsoft_graph'));

create or replace function private.job_quota_identity(j public.sync_jobs, p_scope text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select encode(extensions.digest(
           case when p_scope = 'cost_management' and c.external_tenant_id is not null
                  then 'tenant|' || lower(c.external_tenant_id)
                when p_scope in ('resource_graph', 'microsoft_graph') and c.external_tenant_id is not null
                     and c.application_id is not null
                  then lower(c.external_tenant_id) || '|' || lower(c.application_id)
                else 'connection|' || c.id::text end,
           'sha256'), 'hex')
    from public.cloud_connections c
   where c.id = j.connection_id;
$$;

create or replace function public.sync_record_quota_wait(p_job_id uuid, p_scope text, p_until timestamptz)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  j public.sync_jobs;
begin
  j := private.sync_job_for_write(p_job_id);
  if p_scope not in ('resource_graph', 'cost_management', 'microsoft_graph')
     or (p_scope = 'microsoft_graph') is distinct from (j.kind = 'identity') then
    raise exception 'Unknown quota scope' using errcode = '22023';
  end if;
  if p_until is null or p_until <= now() then
    return;
  end if;
  insert into private.provider_quota_waits (identity_key, scope, connection_id, wait_until)
  values (private.job_quota_identity(j, p_scope), p_scope, j.connection_id,
          least(p_until, now() + interval '24 hours'))
  on conflict (identity_key, scope, connection_id) do update
     set wait_until = greatest(private.provider_quota_waits.wait_until, excluded.wait_until),
         updated_at = now();
  delete from private.provider_quota_waits where wait_until < now() - interval '1 day';
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Staging and commit of one complete directory source
-- ---------------------------------------------------------------------------------------------
alter table private.sync_snapshot_rows drop constraint sync_snapshot_rows_kind_check;
alter table private.sync_snapshot_rows add constraint sync_snapshot_rows_kind_check
  check (kind in ('resource', 'change', 'cost', 'provider_record', 'cost_forecast', 'monitor_alert',
                  'directory_object'));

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
                    'directory_object') then
    raise exception 'Unknown snapshot row kind' using errcode = '22023';
  end if;
  if (p_kind = 'directory_object') is distinct from (j.kind = 'identity') then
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

-- Stores one source after a complete read, in one transaction. Called only for a complete read:
-- p_expected is the number of rows the reader returned, so a lost batch is never committed.
create or replace function public.sync_commit_directory(
  p_job_id uuid, p_object_type text, p_expected integer, p_now timestamptz)
returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '120s'
as $$
declare
  j public.sync_jobs;
  conn public.cloud_connections;
  staged integer;
  written integer := 0;
  marked integer := 0;
  creds integer := 0;
  creds_marked integer := 0;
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
  -- The application that signed in belongs to this tenant, so a tenant without a single user is
  -- not plausible: it is never stored as a complete read.
  if p_object_type = 'user' and staged = 0 then
    raise exception 'An empty user list is not a complete read' using errcode = '22023';
  end if;

  with s as (
    select distinct on (lower(r.payload ->> 'object_id')) r.payload p
      from private.sync_snapshot_rows r
     where r.job_id = j.id and r.generation = j.claim_generation and r.kind = 'directory_object'
       and r.payload ->> 'object_type' = p_object_type
     order by lower(r.payload ->> 'object_id'), r.id desc
  )
  insert into public.directory_objects as t (organization_id, client_id, connection_id, tenant_id,
      object_type, object_id, display_name, user_principal_name, mail, app_id, sub_type, properties,
      first_seen_at, last_seen_at, not_returned_since)
  select j.organization_id, j.client_id, j.connection_id, lower(conn.external_tenant_id),
         p_object_type, lower(p ->> 'object_id'), p ->> 'display_name', p ->> 'user_principal_name',
         p ->> 'mail', lower(p ->> 'app_id'), p ->> 'sub_type',
         coalesce(p -> 'properties', '{}'::jsonb), p_now, p_now, null
    from s
  on conflict (connection_id, object_type, object_id) do update
     set display_name = excluded.display_name,
         user_principal_name = excluded.user_principal_name,
         mail = excluded.mail,
         app_id = excluded.app_id,
         sub_type = excluded.sub_type,
         properties = excluded.properties,
         last_seen_at = excluded.last_seen_at,
         not_returned_since = null;
  get diagnostics written = row_count;

  update public.directory_objects t
     set not_returned_since = p_now
   where t.connection_id = j.connection_id and t.object_type = p_object_type
     and t.not_returned_since is null and t.last_seen_at <> p_now;
  get diagnostics marked = row_count;

  if p_object_type in ('application', 'service_principal') then
    with s as (
      select distinct on (lower(r.payload ->> 'object_id'), c.e ->> 'kind', c.e ->> 'credential_key')
             lower(r.payload ->> 'object_id') object_id, c.e, r.payload ->> 'sub_type' sub_type
        from private.sync_snapshot_rows r
        cross join lateral jsonb_array_elements(
          case when jsonb_typeof(r.payload -> 'credentials') = 'array'
               then r.payload -> 'credentials' else '[]'::jsonb end) c(e)
       where r.job_id = j.id and r.generation = j.claim_generation and r.kind = 'directory_object'
         and r.payload ->> 'object_type' = p_object_type
       order by lower(r.payload ->> 'object_id'), c.e ->> 'kind', c.e ->> 'credential_key', r.id desc
    )
    insert into public.directory_credentials as t (organization_id, client_id, connection_id,
        object_type, object_id, credential_key, key_id, kind, usage, display_name, start_at, end_at,
        renewed_by_microsoft, first_seen_at, last_seen_at, not_returned_since)
    select j.organization_id, j.client_id, j.connection_id, p_object_type, s.object_id,
           s.e ->> 'credential_key', s.e ->> 'key_id', s.e ->> 'kind', s.e ->> 'usage',
           s.e ->> 'display_name', (s.e ->> 'start_at')::timestamptz, (s.e ->> 'end_at')::timestamptz,
           coalesce(p_object_type = 'service_principal' and s.sub_type = 'ManagedIdentity', false),
           p_now, p_now, null
      from s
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

    -- A credential counts as no longer returned only if its object is, or if Microsoft did
    -- return the object's list of that kind. A list Microsoft left out says nothing.
    update public.directory_credentials t
       set not_returned_since = p_now
      from public.directory_objects o
     where t.connection_id = j.connection_id and t.object_type = p_object_type
       and t.not_returned_since is null and t.last_seen_at <> p_now
       and o.connection_id = t.connection_id and o.object_type = t.object_type
       and o.object_id = t.object_id
       and (o.not_returned_since is not null
            or coalesce((o.properties ->> case t.kind when 'secret' then 'secretsReturned'
                                              else 'certificatesReturned' end)::boolean, false));
    get diagnostics creds_marked = row_count;
  end if;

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
  return jsonb_build_object('written', written, 'not_returned', marked,
                            'credentials', creds, 'credentials_not_returned', creds_marked);
end;
$$;
revoke all on function public.sync_commit_directory(uuid, text, integer, timestamptz)
  from public, anon, authenticated;
grant execute on function public.sync_commit_directory(uuid, text, integer, timestamptz) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Connecting, replacing and disconnecting (audited with the provider)
-- ---------------------------------------------------------------------------------------------
create or replace function public.create_graph_connection(
  p_id uuid, p_client uuid, p_display_name text, p_tenant_id text, p_application_id text,
  p_key_version integer, p_iv text, p_auth_tag text, p_ciphertext text,
  p_expires_at timestamptz default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  cl public.clients;
begin
  cl := private.lock_client_for_connection_manager(p_client);
  insert into public.cloud_connections (id, organization_id, client_id, provider, display_name, auth_method,
                                        external_tenant_id, application_id, status, created_by,
                                        credential_updated_at, credential_expires_at)
  values (p_id, cl.organization_id, cl.id, 'microsoft_graph', p_display_name, 'service_principal',
          lower(p_tenant_id), lower(p_application_id), 'pending', (select auth.uid()),
          now(), p_expires_at);
  insert into private.cloud_credentials (connection_id, organization_id, key_version, iv, auth_tag, ciphertext)
  values (p_id, cl.organization_id, p_key_version, p_iv, p_auth_tag, p_ciphertext);
  perform private.write_audit(cl.organization_id, 'connection.validated', 'connection', p_id::text, cl.id,
    jsonb_build_object('auth_method', 'service_principal', 'provider', 'microsoft_graph'));
  return p_id;
end;
$$;
revoke all on function public.create_graph_connection(uuid, uuid, text, text, text, integer, text, text, text, timestamptz)
  from public, anon;
grant execute on function public.create_graph_connection(uuid, uuid, text, text, text, integer, text, text, text, timestamptz)
  to authenticated;

-- The permission check of a Graph connection made while connecting or replacing the secret. A
-- write permission once found counts until a check shows that it is gone (GR-10): a check that
-- could not be made never replaces it.
create or replace function public.record_permission_check(
  p_connection_id uuid, p_actor uuid, p_check jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  conn public.cloud_connections;
begin
  conn := private.lock_manageable_connection_for(p_connection_id, p_actor);
  if conn.provider <> 'microsoft_graph' or p_check is null or jsonb_typeof(p_check) <> 'object' then
    raise exception 'Invalid permission check' using errcode = '22023';
  end if;
  if conn.permission_check ->> 'result' = 'write' and p_check ->> 'result' = 'not_checked' then
    return;
  end if;
  update public.cloud_connections set permission_check = p_check where id = conn.id;
end;
$$;
revoke all on function public.record_permission_check(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.record_permission_check(uuid, uuid, jsonb) to service_role;

create or replace function public.replace_connection_credential(
  p_connection_id uuid, p_key_version integer, p_iv text, p_auth_tag text, p_ciphertext text,
  p_expires_at timestamptz default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  conn public.cloud_connections;
begin
  conn := private.lock_manageable_connection(p_connection_id);
  if conn.auth_method <> 'service_principal' then
    raise exception 'This connection does not use a stored credential' using errcode = '22023';
  end if;
  insert into private.cloud_credentials (connection_id, organization_id, key_version, iv, auth_tag, ciphertext)
  values (conn.id, conn.organization_id, p_key_version, p_iv, p_auth_tag, p_ciphertext)
  on conflict (connection_id) do update
    set key_version = excluded.key_version, iv = excluded.iv, auth_tag = excluded.auth_tag,
        ciphertext = excluded.ciphertext, rotated_at = null, created_at = now(),
        revision = nextval('private.credential_revision_seq');
  update public.cloud_connections
     set credential_updated_at = now(), credential_expires_at = p_expires_at,
         status = case when status in ('disabled', 'error') then 'pending' else status end,
         status_message = case when status in ('disabled', 'error') then null else status_message end
   where id = conn.id;
  perform private.write_audit(conn.organization_id, 'connection.credentials_replaced', 'connection',
    conn.id::text, conn.client_id, jsonb_build_object('provider', conn.provider));
end;
$$;

create or replace function public.revoke_connection_access(p_connection_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  conn public.cloud_connections;
  cancelled integer;
begin
  conn := private.lock_manageable_connection(p_connection_id);
  delete from private.cloud_credentials where connection_id = conn.id;
  update public.cloud_connections
     set status = 'disabled',
         status_message = 'Credential revoked. Provide a new secret to resume synchronization.',
         credential_expires_at = null
   where id = conn.id;
  update public.sync_jobs
     set status = 'cancelled', finished_at = now(), locked_by = null, locked_at = null,
         stage = 'cancelled', error_summary = 'Cancelled: the connection''s credential was revoked'
   where connection_id = conn.id and status in ('queued', 'running');
  get diagnostics cancelled = row_count;
  perform private.write_audit(conn.organization_id, 'connection.credentials_revoked', 'connection',
    conn.id::text, conn.client_id,
    jsonb_build_object('cancelled_jobs', cancelled, 'provider', conn.provider));
end;
$$;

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
              'role', doc ->> 'role', 'email', doc ->> 'email', 'user_id', doc ->> 'user_id',
              'provider', case when entity = 'connection' then doc ->> 'provider' end)) end
  );
  return null;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Controlled (scoped) synchronization, per provider (plan 5.6)
-- ---------------------------------------------------------------------------------------------
-- The scoped connection must be the only one of its provider in its client and organization,
-- now and in the audit trail. That is enough because enforce_sync_lease, sync_stage_rows and the
-- commit functions make it impossible for a job of one provider to write the other's data.
-- Audit entries without a provider are Azure: every other provider was refused until now.
create or replace function private.scoped_worker_connection(p_connection_id uuid)
returns public.cloud_connections
language plpgsql
stable
set search_path = ''
as $$
declare
  c public.cloud_connections;
begin
  if p_connection_id is null then
    raise exception 'scoped worker: a connection scope is required' using errcode = '22004';
  end if;
  select * into c from public.cloud_connections where id = p_connection_id;
  if not found then
    raise exception 'scoped worker: the scoped connection does not exist' using errcode = 'P0002';
  end if;
  if c.is_synthetic or c.auth_method = 'synthetic' then
    raise exception 'scoped worker: synthetic connections are never synchronized'
      using errcode = '22023';
  end if;
  if exists (select 1 from public.cloud_connections o
              where o.id <> c.id and o.provider = c.provider
                and (o.client_id = c.client_id or o.organization_id = c.organization_id)) then
    raise exception 'scoped worker: the scoped connection must be the only connection of its provider in its client and organization'
      using errcode = '55000';
  end if;
  if not exists (select 1 from public.audit_logs a
                  where a.organization_id = c.organization_id
                    and a.action = 'connection.created' and a.target_id = c.id::text
                    and coalesce(a.metadata ->> 'provider', 'azure') = c.provider)
     or exists (select 1 from public.audit_logs a
                 where a.organization_id = c.organization_id
                   and coalesce(a.metadata ->> 'provider', 'azure') = c.provider
                   and (a.action = 'connection.deleted'
                        or (a.action = 'connection.created' and a.target_id <> c.id::text))) then
    raise exception 'scoped worker: the organization''s data cannot be attributed to the scoped connection alone (another connection of the same provider existed there, or its creation is not recorded)'
      using errcode = '55000';
  end if;
  return c;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Settings: the first warning threshold for credentials (GR-06), optional, 30 days if absent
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
  if (select array_agg(k order by k) from jsonb_object_keys(p_settings - 'credential_alert_days') k)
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
    and private.org_setting_int(p_settings, '{retention_days,metrics}', 7, 400) is not null
    and private.org_setting_int(p_settings, '{retention_days,changes}', 30, 730) is not null
    and private.org_setting_int(p_settings, '{retention_days,sync_events}', 7, 365) is not null
    and private.org_setting_int(p_settings, '{retention_days,notifications}', 7, 365) is not null;
end;
$$;

-- The organization's first threshold in days. A signed-in caller learns it only for an
-- organization they belong to; jobs and maintenance call it without a user.
create or replace function private.credential_alert_days(p_org uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select private.org_setting_int(o.settings, '{credential_alert_days}', 8, 180)
                     from public.organizations o
                    where o.id = p_org
                      and ((select auth.uid()) is null
                           or o.id in (select private.orgs_with_permission('org.view')))), 30);
$$;
revoke all on function private.credential_alert_days(uuid) from public, anon, authenticated;
grant execute on function private.credential_alert_days(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Reading the directory (security invoker: row-level security decides)
-- ---------------------------------------------------------------------------------------------
-- Stored counts per Graph connection. A count says nothing by itself: the caller shows it only
-- for a source with a complete read, with that read's date.
create or replace function public.directory_summary(p_org uuid, p_client uuid default null)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_object_agg(c.id, jsonb_build_object(
    'users', (select count(*) from public.directory_objects o where o.connection_id = c.id
               and o.object_type = 'user' and o.not_returned_since is null),
    'groups', (select count(*) from public.directory_objects o where o.connection_id = c.id
               and o.object_type = 'group' and o.not_returned_since is null),
    'applications', (select count(*) from public.directory_objects o where o.connection_id = c.id
               and o.object_type = 'application' and o.not_returned_since is null),
    'service_principals', (select count(*) from public.directory_objects o where o.connection_id = c.id
               and o.object_type = 'service_principal' and o.not_returned_since is null))), '{}'::jsonb)
    from public.cloud_connections c
   where c.organization_id = p_org and c.provider = 'microsoft_graph'
     and (p_client is null or c.client_id = p_client)
     and c.client_id in (select private.accessible_client_ids('identity.view'));
$$;

-- One entry per application (app registration and enterprise application with the same
-- application id together) with a credential that expires within the organization's threshold or
-- expired within the same period. Dates as Microsoft returned them. `confirmed` is false when the
-- last complete read returned the application but left out its list of that kind.
create or replace function public.directory_credential_alerts(p_org uuid, p_client uuid default null)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with due as (
    select k.connection_id, k.client_id, coalesce(o.app_id, o.object_id) app_key, o.app_id,
           o.object_type, o.object_id, o.display_name, k.kind, k.key_id, k.credential_key,
           k.display_name credential_name, k.end_at, k.last_seen_at,
           k.last_seen_at >= o.last_seen_at confirmed
      from public.directory_credentials k
      join public.directory_objects o on o.connection_id = k.connection_id
       and o.object_type = k.object_type and o.object_id = k.object_id
     where k.organization_id = p_org and (p_client is null or k.client_id = p_client)
       and k.not_returned_since is null and o.not_returned_since is null
       and not k.renewed_by_microsoft
       and k.end_at <= now() + make_interval(days => private.credential_alert_days(p_org))
       and k.end_at >= now() - make_interval(days => private.credential_alert_days(p_org))
  ), apps as (
    select connection_id, client_id, app_key, max(app_id) app_id,
           (array_agg(display_name order by case object_type when 'application' then 0 else 1 end,
                                            display_name))[1] display_name,
           (array_agg(object_type order by case object_type when 'application' then 0 else 1 end))[1] object_type,
           (array_agg(object_id order by case object_type when 'application' then 0 else 1 end,
                                         object_id))[1] object_id,
           min(end_at) first_end_at, min(last_seen_at) last_seen_at,
           jsonb_agg(jsonb_build_object('object_type', object_type, 'kind', kind, 'key_id', key_id,
                                        'display_name', credential_name, 'end_at', end_at,
                                        'confirmed', confirmed)
                     order by end_at, credential_key) credentials
      from due group by connection_id, client_id, app_key
  )
  select coalesce(jsonb_agg(to_jsonb(a) order by a.first_end_at, a.connection_id, a.app_key), '[]'::jsonb)
    from apps a;
$$;

-- One page of one list of one connection. `total` counts the rows that match the search.
create or replace function public.directory_search(
  p_connection uuid, p_type text, p_query text default null, p_filter text default null,
  p_limit integer default 50, p_offset integer default 0)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  q text := lower(nullif(btrim(p_query), ''));
  f text := coalesce(nullif(p_filter, ''), 'returned');
  v_org uuid;
  days integer;
  result jsonb;
begin
  if p_type is null or p_type not in ('user', 'group', 'application', 'service_principal') then
    raise exception 'Unknown directory list' using errcode = '22023';
  end if;
  if f not in ('returned', 'not_returned', 'expired', 'expiring', 'no_end_date', 'no_credentials',
               'credentials_not_returned', 'security', 'microsoft365', 'managed_identity') then
    raise exception 'Unknown directory filter' using errcode = '22023';
  end if;
  if char_length(coalesce(q, '')) > 200 then
    raise exception 'The search text is too long' using errcode = '22023';
  end if;
  select c.organization_id into v_org from public.cloud_connections c
   where c.id = p_connection and c.provider = 'microsoft_graph'
     and c.client_id in (select private.accessible_client_ids('identity.view'));
  if v_org is null then
    return null;
  end if;
  days := private.credential_alert_days(v_org);
  with matched as materialized (
    select o.*
      from public.directory_objects o
     where o.connection_id = p_connection and o.object_type = p_type
       and (f = 'not_returned') = (o.not_returned_since is not null)
       and (q is null
            or strpos(lower(coalesce(o.display_name, '')), q) > 0
            or strpos(lower(coalesce(o.user_principal_name, '')), q) > 0
            or strpos(lower(coalesce(o.mail, '')), q) > 0
            or o.object_id = q or o.app_id = q)
       and case f
         when 'security' then o.properties -> 'securityEnabled' = 'true'::jsonb
         when 'microsoft365' then o.properties -> 'groupTypes' ? 'Unified'
         when 'managed_identity' then o.sub_type = 'ManagedIdentity'
         when 'no_credentials' then
           o.properties -> 'secretsReturned' = 'true'::jsonb
           and o.properties -> 'certificatesReturned' = 'true'::jsonb
           and not exists (select 1 from public.directory_credentials k
                            where k.connection_id = o.connection_id and k.object_type = o.object_type
                              and k.object_id = o.object_id and k.not_returned_since is null)
         when 'credentials_not_returned' then
           not (coalesce(o.properties -> 'secretsReturned' = 'true'::jsonb, false)
                and coalesce(o.properties -> 'certificatesReturned' = 'true'::jsonb, false))
         when 'expired' then exists (select 1 from public.directory_credentials k
                            where k.connection_id = o.connection_id and k.object_type = o.object_type
                              and k.object_id = o.object_id and k.not_returned_since is null
                              and not k.renewed_by_microsoft and k.end_at <= now())
         when 'expiring' then exists (select 1 from public.directory_credentials k
                            where k.connection_id = o.connection_id and k.object_type = o.object_type
                              and k.object_id = o.object_id and k.not_returned_since is null
                              and not k.renewed_by_microsoft and k.end_at > now()
                              and k.end_at <= now() + make_interval(days => days))
         when 'no_end_date' then exists (select 1 from public.directory_credentials k
                            where k.connection_id = o.connection_id and k.object_type = o.object_type
                              and k.object_id = o.object_id and k.not_returned_since is null
                              and k.end_at is null)
         else true end
  ), page as (
    select m.* from matched m
     order by lower(m.display_name) nulls last, m.object_id
     limit least(greatest(coalesce(p_limit, 50), 1), 1000) offset greatest(coalesce(p_offset, 0), 0)
  )
  select jsonb_build_object(
    'total', (select count(*) from matched),
    'rows', coalesce((select jsonb_agg(
        (to_jsonb(p) - 'organization_id' - 'created_at' - 'updated_at')
        || jsonb_build_object('credentials', coalesce((
             select jsonb_agg(jsonb_build_object('kind', k.kind, 'key_id', k.key_id,
                      'display_name', k.display_name, 'usage', k.usage, 'start_at', k.start_at,
                      'end_at', k.end_at, 'renewed_by_microsoft', k.renewed_by_microsoft,
                      'not_returned_since', k.not_returned_since)
                      order by k.end_at nulls last, k.credential_key)
               from public.directory_credentials k
              where k.connection_id = p.connection_id and k.object_type = p.object_type
                and k.object_id = p.object_id
                and (k.not_returned_since is null or p.not_returned_since is not null)), '[]'::jsonb))
        order by lower(p.display_name) nulls last, p.object_id) from page p), '[]'::jsonb))
    into result;
  return result;
end;
$$;

-- Names for Azure RBAC principals of one client. The caller compares tenant, connection and type.
create or replace function public.directory_names(p_client uuid, p_object_ids text[])
returns table (connection_id uuid, tenant_id text, object_type text, object_id text,
               display_name text, user_principal_name text, sub_type text,
               last_seen_at timestamptz, not_returned_since timestamptz)
language sql
stable
set search_path = ''
as $$
  select o.connection_id, o.tenant_id, o.object_type, o.object_id, o.display_name,
         o.user_principal_name, o.sub_type, o.last_seen_at, o.not_returned_since
    from public.directory_objects o
   where o.client_id = p_client
     and o.object_type in ('user', 'group', 'service_principal')
     and o.object_id in (select lower(x) from unnest(p_object_ids[1:1000]) x);
$$;

revoke all on function public.directory_summary(uuid, uuid) from public, anon;
revoke all on function public.directory_credential_alerts(uuid, uuid) from public, anon;
revoke all on function public.directory_search(uuid, text, text, text, integer, integer) from public, anon;
revoke all on function public.directory_names(uuid, text[]) from public, anon;
grant execute on function public.directory_summary(uuid, uuid) to authenticated;
grant execute on function public.directory_credential_alerts(uuid, uuid) to authenticated;
grant execute on function public.directory_search(uuid, text, text, text, integer, integer) to authenticated;
grant execute on function public.directory_names(uuid, text[]) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Credential expiry notices (GR-06)
-- ---------------------------------------------------------------------------------------------
alter table public.notifications drop constraint notifications_category_check;
alter table public.notifications add constraint notifications_category_check
  check (category in ('budget_threshold', 'cost_anomaly', 'security_finding', 'resource_health',
                      'sync_failed', 'credential_expiring', 'infrastructure_change',
                      'recommendation', 'monitor_alert', 'app_credential_expiry'));
alter table public.notification_preferences drop constraint notification_preferences_category_check;
alter table public.notification_preferences add constraint notification_preferences_category_check
  check (category in ('budget_threshold', 'cost_anomaly', 'security_finding', 'resource_health',
                      'sync_failed', 'credential_expiring', 'infrastructure_change',
                      'recommendation', 'monitor_alert', 'app_credential_expiry'));

-- These notices name an application of the directory, so they follow the directory itself: whoever
-- loses the role or the client no longer reads the ones they already received. Every other
-- category keeps its rule.
alter policy notifications_select on public.notifications
  using (user_id = (select auth.uid())
         and organization_id in (select private.orgs_with_permission('notifications.view'))
         and (category <> 'app_credential_expiry'
              or client_id in (select private.accessible_client_ids('identity.view'))));

-- What was announced, so that every stage of a credential is announced once, whatever happens to
-- the notifications themselves. Holds identifiers only.
create table private.credential_notices (
  connection_id uuid not null references public.cloud_connections (id) on delete cascade,
  subject text not null check (char_length(subject) <= 500),
  end_at timestamptz not null,
  stage text not null check (stage in ('first', 'week', 'expired')),
  created_at timestamptz not null default now(),
  primary key (connection_id, subject, end_at, stage)
);
-- Sources whose first complete read was already summarized.
create table private.credential_notice_baselines (
  connection_id uuid not null references public.cloud_connections (id) on delete cascade,
  object_type text not null,
  created_at timestamptz not null default now(),
  primary key (connection_id, object_type)
);
alter table private.credential_notices enable row level security;
alter table private.credential_notice_baselines enable row level security;
revoke all on private.credential_notices, private.credential_notice_baselines
  from public, anon, authenticated, service_role;

create or replace function private.credential_stage(p_end timestamptz)
returns text
language sql
stable
set search_path = ''
as $$
  select case when p_end <= now() then 'expired'
              when p_end <= now() + interval '7 days' then 'week' else 'first' end;
$$;
revoke all on function private.credential_stage(timestamptz) from public, anon, authenticated;

-- Announces the application credentials of one Graph connection. The first complete read of a
-- source creates one summary; afterwards one notice per application and stage. A credential
-- first seen at a later stage is announced at that stage only.
create or replace function private.notify_directory_credentials(p_connection_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  conn public.cloud_connections;
  days integer;
  fresh text[] := '{}'::text[];
  known text[] := '{}'::text[];
  t text;
  cap text;
  summary_apps integer := 0;
  sent integer := 0;
  due jsonb;
  r record;
begin
  perform pg_advisory_xact_lock(hashtextextended('credential-notices|' || p_connection_id, 0));
  select * into conn from public.cloud_connections where id = p_connection_id;
  if not found or conn.provider <> 'microsoft_graph' or conn.is_synthetic or conn.status = 'disabled' then
    return 0;
  end if;
  days := private.credential_alert_days(conn.organization_id);
  foreach t in array array['application', 'service_principal'] loop
    cap := case t when 'application' then 'directory_applications' else 'directory_service_principals' end;
    -- Only dates from a complete read are ever announced.
    continue when private.try_timestamptz(conn.capabilities -> cap ->> 'lastCompleteAt') is null;
    if exists (select 1 from private.credential_notice_baselines b
                where b.connection_id = conn.id and b.object_type = t) then
      known := known || t;
    else
      fresh := fresh || t;
      insert into private.credential_notice_baselines (connection_id, object_type) values (conn.id, t);
    end if;
  end loop;

  select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) into due
    from (
      select coalesce(o.app_id, o.object_id) app_key, o.display_name app_name, k.object_type,
             k.object_type || ':' || k.object_id || ':' || k.kind || ':' || k.credential_key subject,
             k.end_at, private.credential_stage(k.end_at) stage, k.last_seen_at seen,
             k.last_seen_at >= o.last_seen_at confirmed
        from public.directory_credentials k
        join public.directory_objects o on o.connection_id = k.connection_id
         and o.object_type = k.object_type and o.object_id = k.object_id
       where k.connection_id = conn.id and k.object_type = any (fresh || known)
         and k.not_returned_since is null and o.not_returned_since is null
         and not k.renewed_by_microsoft
         and k.end_at <= now() + make_interval(days => days)
         and k.end_at >= now() - make_interval(days => days)) x
   where not exists (
     select 1 from private.credential_notices n
      where n.connection_id = conn.id and n.subject = x.subject and n.end_at = x.end_at
        and n.stage = x.stage);
  -- The stage reached, and every stage before it, is settled.
  insert into private.credential_notices (connection_id, subject, end_at, stage)
  select conn.id, d.subject, d.end_at, s.stage
    from jsonb_to_recordset(due) d(subject text, end_at timestamptz, stage text)
    cross join (values ('first', 1), ('week', 2), ('expired', 3)) s(stage, n)
   where s.n <= case d.stage when 'first' then 1 when 'week' then 2 else 3 end
  on conflict do nothing;

  select count(distinct d.app_key) into summary_apps
    from jsonb_to_recordset(due) d(app_key text, object_type text)
   where d.object_type = any (fresh);
  if summary_apps > 0 then
    sent := sent + private.notify(conn.organization_id, conn.client_id, 'app_credential_expiry', 'info',
      left(case when summary_apps = 1 then '1 application has a credential that expired or expires soon'
                else summary_apps || ' applications have credentials that expired or expire soon' end, 200),
      left('First read of ' || conn.display_name || '. Counted: credentials that expire within ' || days
           || ' days or expired in the last ' || days || ' days, by the dates Microsoft returned.', 1000),
      '/identity?tab=applications',
      'app-credentials:first:' || conn.id || ':' || array_to_string(fresh, '+'), 'identity.view');
  end if;

  for r in
    select d.app_key, max(d.app_name) app_name, d.stage, min(d.end_at) end_at, count(*) n, min(d.seen) seen,
           bool_and(d.confirmed) confirmed
      from jsonb_to_recordset(due) d(app_key text, app_name text, object_type text, stage text,
                                     end_at timestamptz, seen timestamptz, confirmed boolean)
     where d.object_type = any (known)
     group by d.app_key, d.stage
     order by min(d.end_at), d.app_key
  loop
    sent := sent + private.notify(conn.organization_id, conn.client_id, 'app_credential_expiry', 'info',
      left(coalesce(left(r.app_name, 120), 'An application') || ': '
           || case when r.n = 1 then 'a credential ' else r.n || ' credentials ' end
           || case r.stage when 'expired' then case when r.n = 1 then 'has expired' else 'have expired' end
                           when 'week' then case when r.n = 1 then 'expires within 7 days' else 'expire within 7 days' end
                           else case when r.n = 1 then 'expires' else 'expire' end || ' within ' || days || ' days' end, 200),
      left('Microsoft returned ' || to_char(r.end_at at time zone 'UTC', 'DD Mon YYYY HH24:MI')
           || ' UTC as the ' || case when r.n = 1 then '' else 'earliest ' end || 'end date ('
           || case when r.confirmed then 'last complete read ' else 'last returned ' end
           || to_char(r.seen at time zone 'UTC', 'DD Mon YYYY HH24:MI') || ' UTC).'
           || case when r.confirmed then ''
                   else ' The latest read left out this list, so whether the date still applies is not known.' end, 1000),
      '/identity?tab=applications',
      'app-credential:' || conn.id || ':' || r.app_key || ':' || r.stage || ':'
        || extract(epoch from r.end_at)::bigint, 'identity.view');
  end loop;
  return sent;
end;
$$;
revoke all on function private.notify_directory_credentials(uuid) from public, anon, authenticated;

-- Called by the identity job after its result is stored.
create or replace function public.sync_notify_credentials(p_job_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  j public.sync_jobs;
begin
  j := private.sync_job_for_write(p_job_id);
  if j.kind <> 'identity' then
    raise exception 'Only an identity job announces application credentials' using errcode = '42501';
  end if;
  return private.notify_directory_credentials(j.connection_id);
end;
$$;

-- Worker maintenance: application credentials that reached a threshold since the last read, and
-- CloudLedger's own stored connection credentials (Azure and Graph), which were only visible in
-- the Action Center before.
create or replace function public.notify_expiring_credentials()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
  sent integer := 0;
  v_stage text;
  days integer;
  added integer;
begin
  for r in select c.id from public.cloud_connections c
            where c.provider = 'microsoft_graph' and not c.is_synthetic and c.status <> 'disabled'
            order by c.id
  loop
    sent := sent + private.notify_directory_credentials(r.id);
  end loop;
  for r in select c.* from public.cloud_connections c
            where not c.is_synthetic and c.status <> 'disabled' and c.credential_expires_at is not null
              and c.credential_expires_at <= now()
                  + make_interval(days => private.credential_alert_days(c.organization_id))
            order by c.id
  loop
    v_stage := private.credential_stage(r.credential_expires_at);
    days := private.credential_alert_days(r.organization_id);
    with ins as (
      insert into private.credential_notices (connection_id, subject, end_at, stage)
      select r.id, 'connection', r.credential_expires_at, s.stage
        from (values ('first', 1), ('week', 2), ('expired', 3)) s(stage, n)
       where s.n <= case v_stage when 'first' then 1 when 'week' then 2 else 3 end
      on conflict do nothing
      returning stage)
    select count(*) into added from ins where ins.stage = v_stage;
    continue when added = 0;
    sent := sent + private.notify(r.organization_id, r.client_id, 'credential_expiring', 'info',
      left('Credential of ' || r.display_name || case v_stage when 'expired' then ' has expired'
             when 'week' then ' expires within 7 days' else ' expires within ' || days || ' days' end, 200),
      left('End date entered in CloudLedger: '
           || to_char(r.credential_expires_at at time zone 'UTC', 'DD Mon YYYY')
           || '. Synchronization stops when Microsoft no longer accepts the credential.', 1000),
      '/connections',
      'connection-credential:' || r.id || ':' || v_stage || ':'
        || extract(epoch from r.credential_expires_at)::bigint, 'connections.view');
  end loop;
  return sent;
end;
$$;
revoke all on function public.sync_notify_credentials(uuid) from public, anon, authenticated;
revoke all on function public.notify_expiring_credentials() from public, anon, authenticated;
grant execute on function public.sync_notify_credentials(uuid) to service_role;
grant execute on function public.notify_expiring_credentials() to service_role;

-- ---------------------------------------------------------------------------------------------
-- Report type 'identity' requires identity.view
-- ---------------------------------------------------------------------------------------------
alter table public.reports drop constraint reports_report_type_check;
alter table public.reports add constraint reports_report_type_check
  check (report_type in ('executive', 'client_infrastructure', 'monthly_cost', 'security_posture',
                         'operational_health', 'infrastructure_changes', 'optimization', 'governance',
                         'identity'));
drop policy reports_insert on public.reports;
create policy reports_insert on public.reports for insert to authenticated
  with check (
    generated_by = (select auth.uid())
    and ((client_id is null
          and organization_id in (select private.orgs_with_permission_all_clients('reports.generate')))
         or client_id in (select private.accessible_client_ids('reports.generate')))
    and (report_type <> 'identity'
         or (client_id is null
             and organization_id in (select private.orgs_with_permission_all_clients('identity.view')))
         or client_id in (select private.accessible_client_ids('identity.view'))));

-- ---------------------------------------------------------------------------------------------
-- Retention (GR-05): 30 days for objects no longer returned and for a disconnected connection
-- ---------------------------------------------------------------------------------------------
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
  -- Without its data the connection has no complete read any more, so nothing can present the
  -- removed directory as "0".
  update public.cloud_connections c
     set capabilities = '{}'::jsonb, permission_check = null
   where c.organization_id = p_org and c.provider = 'microsoft_graph' and not c.is_synthetic
     and c.status = 'disabled' and c.disconnected_at < now() - interval '30 days'
     and (c.capabilities <> '{}'::jsonb or c.permission_check is not null);
  -- Staged names of an interrupted read.
  delete from private.sync_snapshot_rows r
   using public.sync_jobs s
   where r.job_id = s.id and s.organization_id = p_org and r.kind = 'directory_object'
     and s.status <> 'running';
  return total;
end;
$$;
revoke all on function private.apply_directory_retention(uuid) from public, anon, authenticated;

create or replace function public.apply_retention()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  o record;
  totals jsonb := jsonb_build_object('metrics', 0, 'changes', 0, 'sync_events', 0, 'notifications', 0,
                                     'provider_records', 0, 'monitor_alerts', 0, 'directory_objects', 0);
  failed uuid[] := array[]::uuid[];
  metrics_d integer;
  changes_d integer;
  events_d integer;
  notifications_d integer;
  n_metrics integer;
  n_changes integer;
  n_events integer;
  n_notifications integer;
  n_records integer;
  n_alerts integer;
  n_directory integer;
begin
  for o in select id, settings from public.organizations order by id loop
    -- A fixed period, independent of the organization's settings, so unreadable settings never
    -- keep personal data longer.
    begin
      n_directory := private.apply_directory_retention(o.id);
      totals := totals || jsonb_build_object('directory_objects',
        (totals ->> 'directory_objects')::int + n_directory);
    exception when others then
      failed := failed || o.id;
    end;
    metrics_d := private.org_setting_int(o.settings, '{retention_days,metrics}', 7, 400);
    changes_d := private.org_setting_int(o.settings, '{retention_days,changes}', 30, 730);
    events_d := private.org_setting_int(o.settings, '{retention_days,sync_events}', 7, 365);
    notifications_d := private.org_setting_int(o.settings, '{retention_days,notifications}', 7, 365);
    if metrics_d is null or changes_d is null or events_d is null or notifications_d is null then
      if not (o.id = any (failed)) then
        failed := failed || o.id;
      end if;
      continue;
    end if;
    begin
      delete from public.metric_records where organization_id = o.id
        and bucket_start < now() - make_interval(days => metrics_d);
      get diagnostics n_metrics = row_count;
      delete from public.resource_changes where organization_id = o.id
        and detected_at < now() - make_interval(days => changes_d);
      get diagnostics n_changes = row_count;
      delete from public.sync_job_events where organization_id = o.id
        and created_at < now() - make_interval(days => events_d);
      get diagnostics n_events = row_count;
      delete from public.notifications where organization_id = o.id and read_at is not null
        and created_at < now() - make_interval(days => notifications_d);
      get diagnostics n_notifications = row_count;
      -- Events by their Microsoft time; snapshot records once not returned for the period.
      delete from public.provider_records where organization_id = o.id
        and ((source in ('resource_change', 'backup_job')
              and coalesce(provider_time, observed_at) < now() - make_interval(days => changes_d))
          or (not_returned_since is not null
              and not_returned_since < now() - make_interval(days => changes_d)));
      get diagnostics n_records = row_count;
      delete from public.monitor_alerts where organization_id = o.id
        and not_returned_since is not null
        and not_returned_since < now() - make_interval(days => changes_d)
        and status in ('resolved', 'dismissed');
      get diagnostics n_alerts = row_count;
      totals := totals || jsonb_build_object(
        'metrics', (totals ->> 'metrics')::int + n_metrics,
        'changes', (totals ->> 'changes')::int + n_changes,
        'sync_events', (totals ->> 'sync_events')::int + n_events,
        'notifications', (totals ->> 'notifications')::int + n_notifications,
        'provider_records', (totals ->> 'provider_records')::int + n_records,
        'monitor_alerts', (totals ->> 'monitor_alerts')::int + n_alerts);
    exception when others then
      if not (o.id = any (failed)) then
        failed := failed || o.id;
      end if;
    end;
  end loop;
  delete from public.provider_activity_events where event_time < now() - interval '90 days';
  delete from private.security_events where occurred_at < now() - interval '90 days';
  return totals || jsonb_build_object('failed_organizations', to_jsonb(failed));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Demo workspaces: synthetic directory data
-- ---------------------------------------------------------------------------------------------
create or replace function public.seed_demo_workspace(p_org uuid, p_owner uuid, p_seed jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  t text;
begin
  if not exists (
    select 1 from public.organizations o
      join public.organization_members m on m.organization_id = o.id
     where o.id = p_org and o.is_demo and m.user_id = p_owner and m.role = 'owner') then
    raise exception 'Not a demo organization owned by this user' using errcode = '42501';
  end if;
  -- Every row must belong to the demo organization.
  if exists (select 1 from jsonb_each(p_seed) s, jsonb_array_elements(
               case when jsonb_typeof(s.value) = 'array' then s.value else '[]'::jsonb end) r
             where (r ->> 'organization_id')::uuid is distinct from p_org) then
    raise exception 'Seed rows must belong to the demo organization' using errcode = '22023';
  end if;
  foreach t in array array[
    'clients', 'environments', 'cloud_connections', 'cloud_subscriptions', 'projects',
    'classification_rules', 'resources', 'resource_relationships', 'cost_records', 'budgets',
    'budget_alerts', 'security_findings', 'security_finding_history', 'secure_scores',
    'recommendations', 'recommendation_history', 'metric_records', 'health_events', 'sync_jobs',
    'resource_changes', 'provider_activity_events', 'provider_records', 'cost_forecasts',
    'monitor_alerts', 'directory_objects', 'directory_credentials']
  loop
    perform private.seed_rows(t, p_seed -> t);
  end loop;
  if p_seed ? 'org_policy' and jsonb_typeof(p_seed -> 'org_policy') = 'object' then
    update public.governance_policies g
       set (required_tags, require_environment, require_project, require_budget, enabled, updated_at) =
           (select r.required_tags, r.require_environment, r.require_project, r.require_budget, r.enabled, now()
              from jsonb_populate_record(g, p_seed -> 'org_policy') r)
     where g.organization_id = p_org and g.client_id is null;
  end if;
  foreach t in array array[
    'governance_policies', 'notifications', 'notification_preferences', 'audit_logs', 'reports']
  loop
    perform private.seed_rows(t, p_seed -> t);
  end loop;
end;
$$;

revoke all on function public.seed_demo_workspace(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.seed_demo_workspace(uuid, uuid, jsonb) to service_role;

commit;

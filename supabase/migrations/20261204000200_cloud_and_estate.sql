-- =============================================================================
-- CloudLedger — Migration 0200: cloud connections, credentials, synchronization jobs,
-- projects, environments, classification and the resource inventory.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Cloud connections
-- A connection is one authenticated identity in one external identity tenant
-- (e.g. a Microsoft Entra service principal in tenant X). It belongs to exactly one client.
-- -----------------------------------------------------------------------------
create table public.cloud_connections (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  provider text not null check (provider in ('azure', 'aws', 'gcp', 'digitalocean', 'hetzner')),
  display_name text not null check (char_length(display_name) between 2 and 100),
  auth_method text not null check (auth_method in ('service_principal', 'multi_tenant_consent', 'synthetic')),
  -- External identity tenant (Microsoft Entra directory id). NOT a CloudLedger organization.
  external_tenant_id text check (external_tenant_id is null or external_tenant_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  external_tenant_name text check (char_length(external_tenant_name) <= 200),
  application_id text check (application_id is null or application_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  status text not null default 'pending' check (status in ('pending', 'active', 'degraded', 'error', 'disabled')),
  status_message text check (char_length(status_message) <= 1000),
  -- Per-capability status: { "<capability>": { "status": "available|missing_permission|unsupported|error|unknown", "message": "...", "checked_at": "..." } }
  capabilities jsonb not null default '{}'::jsonb,
  is_synthetic boolean not null default false,
  credential_expires_at timestamptz,
  credential_updated_at timestamptz,
  last_validated_at timestamptz,
  last_sync_at timestamptz,
  last_successful_sync_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (client_id, id),
  foreign key (organization_id, client_id) references public.clients (organization_id, id) on delete cascade,
  check (is_synthetic = (auth_method = 'synthetic'))
);
create index cloud_connections_client_idx on public.cloud_connections (client_id);
create unique index cloud_connections_identity_uidx
  on public.cloud_connections (client_id, provider, external_tenant_id, application_id)
  where external_tenant_id is not null;
create trigger cloud_connections_updated_at before update on public.cloud_connections
  for each row execute function private.set_updated_at();
create trigger cloud_connections_immutable before update on public.cloud_connections
  for each row execute function private.forbid_tenant_change();

-- Demo/real isolation: synthetic connections may only exist in demo organizations and
-- demo organizations may only contain synthetic connections.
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
  if not new.is_synthetic and new.provider <> 'azure' then
    raise exception 'Provider % is not yet supported', new.provider using errcode = '22023';
  end if;
  return new;
end;
$$;
create trigger cloud_connections_mode before insert on public.cloud_connections
  for each row execute function private.enforce_connection_mode();

-- Encrypted credential material. Lives in the private schema: no grants to anon or
-- authenticated, not exposed through the Data API, readable only by server-side code
-- holding the secret key. Ciphertext is AES-256-GCM produced by the application.
create table private.cloud_credentials (
  connection_id uuid primary key references public.cloud_connections (id) on delete cascade,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  key_version integer not null check (key_version > 0),
  algorithm text not null default 'aes-256-gcm' check (algorithm = 'aes-256-gcm'),
  iv text not null,
  auth_tag text not null,
  ciphertext text not null,
  created_at timestamptz not null default now(),
  rotated_at timestamptz,
  revoked_at timestamptz
);
alter table private.cloud_credentials enable row level security;
revoke all on private.cloud_credentials from public, anon, authenticated;
grant select, insert, update, delete on private.cloud_credentials to service_role;

create or replace function private.forbid_synthetic_credentials()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.cloud_connections where id = new.connection_id and is_synthetic) then
    raise exception 'Synthetic connections cannot hold credentials' using errcode = '23514';
  end if;
  if not exists (select 1 from public.cloud_connections where id = new.connection_id and organization_id = new.organization_id) then
    raise exception 'Credential organization mismatch' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger cloud_credentials_guard before insert or update on private.cloud_credentials
  for each row execute function private.forbid_synthetic_credentials();

-- Subscriptions / accounts discovered through a connection.
create table public.cloud_subscriptions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  connection_id uuid not null,
  provider text not null check (provider in ('azure', 'aws', 'gcp', 'digitalocean', 'hetzner')),
  external_id text not null check (char_length(external_id) between 1 and 200),
  display_name text not null check (char_length(display_name) <= 200),
  state text,
  offer_type text,
  is_selected boolean not null default true,
  last_sync_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (connection_id, external_id),
  unique (client_id, id),
  unique (organization_id, id),
  foreign key (client_id, connection_id) references public.cloud_connections (client_id, id) on delete cascade,
  foreign key (organization_id, client_id) references public.clients (organization_id, id) on delete cascade
);
create index cloud_subscriptions_client_idx on public.cloud_subscriptions (client_id);
create trigger cloud_subscriptions_updated_at before update on public.cloud_subscriptions
  for each row execute function private.set_updated_at();
create trigger cloud_subscriptions_immutable before update on public.cloud_subscriptions
  for each row execute function private.forbid_tenant_change();

-- -----------------------------------------------------------------------------
-- Synchronization jobs
-- -----------------------------------------------------------------------------
create table public.sync_jobs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  connection_id uuid not null,
  kind text not null check (kind in ('full', 'inventory', 'costs', 'security', 'metrics', 'activity', 'validate')),
  trigger text not null check (trigger in ('initial', 'manual', 'scheduled', 'retry')),
  status text not null default 'queued' check (status in ('queued', 'running', 'succeeded', 'partial', 'failed', 'cancelled')),
  priority smallint not null default 5 check (priority between 0 and 9),
  attempts smallint not null default 0,
  max_attempts smallint not null default 3 check (max_attempts between 1 and 10),
  run_after timestamptz not null default now(),
  locked_by text,
  locked_at timestamptz,
  heartbeat_at timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  progress smallint not null default 0 check (progress between 0 and 100),
  stage text,
  capability_results jsonb not null default '{}'::jsonb,
  stats jsonb not null default '{}'::jsonb,
  error_summary text check (char_length(error_summary) <= 2000),
  requested_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  foreign key (client_id, connection_id) references public.cloud_connections (client_id, id) on delete cascade,
  foreign key (organization_id, client_id) references public.clients (organization_id, id) on delete cascade
);
-- Duplicate job prevention: at most one active job per connection and kind.
create unique index sync_jobs_active_uidx on public.sync_jobs (connection_id, kind)
  where status in ('queued', 'running');
create index sync_jobs_claim_idx on public.sync_jobs (priority, run_after) where status = 'queued';
create index sync_jobs_connection_idx on public.sync_jobs (connection_id, created_at desc);
create index sync_jobs_org_idx on public.sync_jobs (organization_id, created_at desc);

create table public.sync_job_events (
  id bigint generated always as identity primary key,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  job_id uuid not null references public.sync_jobs (id) on delete cascade,
  level text not null check (level in ('info', 'warn', 'error')),
  message text not null check (char_length(message) <= 2000),
  data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index sync_job_events_job_idx on public.sync_job_events (job_id, id);

-- -----------------------------------------------------------------------------
-- Environments and projects
-- -----------------------------------------------------------------------------
create table public.environments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  kind text not null check (kind in ('production', 'staging', 'uat', 'testing', 'development', 'custom')),
  color text not null default '#64748b' check (color ~ '^#[0-9a-fA-F]{6}$'),
  sort_order smallint not null default 100,
  created_at timestamptz not null default now(),
  unique (organization_id, id)
);
create unique index environments_org_name_uidx on public.environments (organization_id, lower(name));

create table public.projects (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  name text not null check (char_length(name) between 2 and 100),
  description text check (char_length(description) <= 1000),
  owner_name text check (char_length(owner_name) <= 120),
  color text not null default '#7048e8' check (color ~ '^#[0-9a-fA-F]{6}$'),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (client_id, id),
  foreign key (organization_id, client_id) references public.clients (organization_id, id) on delete cascade
);
create unique index projects_client_name_uidx on public.projects (client_id, lower(name));
create trigger projects_updated_at before update on public.projects
  for each row execute function private.set_updated_at();
create trigger projects_immutable before update on public.projects
  for each row execute function private.forbid_tenant_change();

-- Classification rules. Precedence (documented in docs/DATABASE.md and implemented in
-- src/lib/domain/classification.ts): manual assignment > tag > resource_group >
-- subscription > name_pattern; ties broken by ascending priority, then creation time.
create table public.classification_rules (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  client_id uuid,
  name text not null check (char_length(name) between 2 and 100),
  match_type text not null check (match_type in ('tag', 'resource_group', 'subscription', 'name_pattern')),
  match_key text check (char_length(match_key) <= 128),
  match_value text not null check (char_length(match_value) between 1 and 256),
  project_id uuid,
  environment_id uuid,
  priority smallint not null default 100,
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  foreign key (organization_id, client_id) references public.clients (organization_id, id) on delete cascade,
  foreign key (organization_id, environment_id) references public.environments (organization_id, id) on delete cascade,
  foreign key (client_id, project_id) references public.projects (client_id, id) on delete cascade,
  check (project_id is not null or environment_id is not null),
  check (project_id is null or client_id is not null),
  check (match_type <> 'tag' or match_key is not null)
);
create index classification_rules_org_idx on public.classification_rules (organization_id);

-- -----------------------------------------------------------------------------
-- Resources (normalized inventory)
-- -----------------------------------------------------------------------------
create table public.resources (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  connection_id uuid not null,
  subscription_id uuid not null,
  provider text not null check (provider in ('azure', 'aws', 'gcp', 'digitalocean', 'hetzner')),
  -- Original provider identifier (e.g. ARM resource id), preserved verbatim.
  external_id text not null check (char_length(external_id) between 1 and 1024),
  external_id_key text generated always as (lower(external_id)) stored,
  name text not null check (char_length(name) between 1 and 260),
  provider_type text not null check (char_length(provider_type) <= 200),
  category text not null check (category in ('compute', 'containers', 'networking', 'storage', 'databases', 'identity', 'security', 'monitoring', 'app_hosting', 'messaging', 'ai', 'other')),
  region text,
  resource_group text,
  sku text,
  kind text,
  status text,
  health_state text not null default 'unknown' check (health_state in ('healthy', 'warning', 'unhealthy', 'unknown')),
  health_checked_at timestamptz,
  tags jsonb not null default '{}'::jsonb check (jsonb_typeof(tags) = 'object'),
  -- Normalized, secret-free configuration subset used for rules and change detection.
  properties jsonb not null default '{}'::jsonb check (jsonb_typeof(properties) = 'object'),
  config_hash text,
  project_id uuid,
  project_source text not null default 'none' check (project_source in ('manual', 'rule', 'none')),
  environment_id uuid,
  environment_source text not null default 'none' check (environment_source in ('manual', 'rule', 'none')),
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  last_synced_at timestamptz not null default now(),
  -- Set only after a *verified complete* inventory sync no longer returns the resource.
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (subscription_id, external_id_key),
  unique (client_id, id),
  unique (organization_id, id),
  foreign key (client_id, subscription_id) references public.cloud_subscriptions (client_id, id) on delete cascade,
  foreign key (client_id, connection_id) references public.cloud_connections (client_id, id) on delete cascade,
  foreign key (organization_id, client_id) references public.clients (organization_id, id) on delete cascade,
  foreign key (client_id, project_id) references public.projects (client_id, id) on delete set null (project_id),
  foreign key (organization_id, environment_id) references public.environments (organization_id, id) on delete set null (environment_id)
);
create index resources_client_idx on public.resources (client_id) where deleted_at is null;
create index resources_org_category_idx on public.resources (organization_id, category) where deleted_at is null;
create index resources_subscription_idx on public.resources (subscription_id);
create index resources_project_idx on public.resources (project_id) where project_id is not null;
create index resources_environment_idx on public.resources (environment_id) where environment_id is not null;
create index resources_name_trgm_idx on public.resources using gin (name extensions.gin_trgm_ops);
create index resources_tags_idx on public.resources using gin (tags jsonb_path_ops);
create trigger resources_updated_at before update on public.resources
  for each row execute function private.set_updated_at();
create trigger resources_immutable before update on public.resources
  for each row execute function private.forbid_tenant_change();

create table public.resource_relationships (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  source_resource_id uuid not null,
  target_resource_id uuid not null,
  relation_type text not null check (relation_type in ('hosted_on', 'attached_to', 'member_of', 'secured_by', 'exposes', 'connects_to', 'uses_identity', 'private_link', 'monitors', 'depends_on', 'contains')),
  -- verified: read from provider configuration; inferred: derived by a documented rule;
  -- manual: defined by a CloudLedger user.
  origin text not null check (origin in ('verified', 'inferred', 'manual')),
  evidence text check (char_length(evidence) <= 500),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (source_resource_id, target_resource_id, relation_type),
  check (source_resource_id <> target_resource_id),
  foreign key (client_id, source_resource_id) references public.resources (client_id, id) on delete cascade,
  foreign key (client_id, target_resource_id) references public.resources (client_id, id) on delete cascade,
  foreign key (organization_id, client_id) references public.clients (organization_id, id) on delete cascade
);
create index resource_relationships_target_idx on public.resource_relationships (target_resource_id);
create index resource_relationships_client_idx on public.resource_relationships (client_id);

-- Change history. Bounded by organization retention settings (see apply_retention()).
create table public.resource_changes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  resource_id uuid,
  resource_name text not null,
  resource_type text,
  change_type text not null check (change_type in ('created', 'deleted', 'config_changed', 'tags_changed', 'status_changed', 'classification_changed', 'finding_opened', 'finding_resolved')),
  summary text not null check (char_length(summary) <= 500),
  -- [{ "path": "properties.minTlsVersion", "before": "TLS1_0", "after": "TLS1_2" }]
  diff jsonb not null default '[]'::jsonb check (jsonb_typeof(diff) = 'array'),
  detected_at timestamptz not null default now(),
  provider_event_at timestamptz,
  -- Only populated when reliably reported by the provider (e.g. Activity Log caller) or
  -- when the change was made by a CloudLedger user. Never guessed.
  actor text check (char_length(actor) <= 320),
  source text not null check (source in ('sync', 'activity_log', 'user')),
  sync_job_id uuid references public.sync_jobs (id) on delete set null,
  foreign key (client_id, resource_id) references public.resources (client_id, id) on delete set null (resource_id),
  foreign key (organization_id, client_id) references public.clients (organization_id, id) on delete cascade
);
create index resource_changes_org_time_idx on public.resource_changes (organization_id, detected_at desc);
create index resource_changes_client_time_idx on public.resource_changes (client_id, detected_at desc);
create index resource_changes_resource_idx on public.resource_changes (resource_id, detected_at desc);

create table public.provider_activity_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  client_id uuid not null,
  connection_id uuid not null,
  subscription_id uuid not null,
  resource_id uuid,
  external_event_id text not null check (char_length(external_event_id) <= 300),
  operation_name text not null check (char_length(operation_name) <= 300),
  status text,
  caller text check (char_length(caller) <= 320),
  level text,
  category text,
  resource_external_id text,
  event_time timestamptz not null,
  ingested_at timestamptz not null default now(),
  unique (connection_id, external_event_id),
  foreign key (client_id, subscription_id) references public.cloud_subscriptions (client_id, id) on delete cascade,
  foreign key (client_id, resource_id) references public.resources (client_id, id) on delete set null (resource_id),
  foreign key (organization_id, client_id) references public.clients (organization_id, id) on delete cascade
);
create index provider_activity_events_client_time_idx on public.provider_activity_events (client_id, event_time desc);

create table public.saved_views (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  page text not null check (page in ('inventory', 'security', 'recommendations', 'changes')),
  name text not null check (char_length(name) between 1 and 60),
  state jsonb not null check (jsonb_typeof(state) = 'object' and pg_column_size(state) < 8192),
  created_at timestamptz not null default now()
);
create index saved_views_user_idx on public.saved_views (user_id, organization_id, page);

-- -----------------------------------------------------------------------------
-- RLS and grants
-- -----------------------------------------------------------------------------
alter table public.cloud_connections enable row level security;
alter table public.cloud_subscriptions enable row level security;
alter table public.sync_jobs enable row level security;
alter table public.sync_job_events enable row level security;
alter table public.environments enable row level security;
alter table public.projects enable row level security;
alter table public.classification_rules enable row level security;
alter table public.resources enable row level security;
alter table public.resource_relationships enable row level security;
alter table public.resource_changes enable row level security;
alter table public.provider_activity_events enable row level security;
alter table public.saved_views enable row level security;

-- cloud_connections: metadata only. Credentials are in private.cloud_credentials.
grant select, insert, delete on public.cloud_connections to authenticated;
grant update (display_name) on public.cloud_connections to authenticated;
create policy connections_select on public.cloud_connections for select to authenticated
  using (client_id in (select private.accessible_client_ids('connections.view')));
create policy connections_insert on public.cloud_connections for insert to authenticated
  with check (
    client_id in (select private.accessible_client_ids('connections.manage'))
    and created_by = (select auth.uid())
    and status = 'pending'
    and capabilities = '{}'::jsonb
    and last_sync_at is null and last_successful_sync_at is null
  );
create policy connections_update on public.cloud_connections for update to authenticated
  using (client_id in (select private.accessible_client_ids('connections.manage')))
  with check (client_id in (select private.accessible_client_ids('connections.manage')));
-- Removing a connection deletes CloudLedger's copy of the data only; nothing is changed in
-- the cloud provider.
create policy connections_delete on public.cloud_connections for delete to authenticated
  using (client_id in (select private.accessible_client_ids('connections.manage')));

grant select on public.cloud_subscriptions to authenticated;
grant update (is_selected) on public.cloud_subscriptions to authenticated;
create policy subscriptions_select on public.cloud_subscriptions for select to authenticated
  using (client_id in (select private.accessible_client_ids('inventory.view')));
create policy subscriptions_update on public.cloud_subscriptions for update to authenticated
  using (client_id in (select private.accessible_client_ids('connections.manage')))
  with check (client_id in (select private.accessible_client_ids('connections.manage')));

grant select on public.sync_jobs, public.sync_job_events to authenticated;
create policy sync_jobs_select on public.sync_jobs for select to authenticated
  using (client_id in (select private.accessible_client_ids('connections.view')));
create policy sync_job_events_select on public.sync_job_events for select to authenticated
  using (exists (
    select 1 from public.sync_jobs j
    where j.id = job_id and j.client_id in (select private.accessible_client_ids('connections.view'))
  ));

grant select, insert, delete on public.environments to authenticated;
grant update (name, kind, color, sort_order) on public.environments to authenticated;
create policy environments_select on public.environments for select to authenticated
  using (organization_id in (select private.orgs_with_permission('org.view')));
create policy environments_insert on public.environments for insert to authenticated
  with check (organization_id in (select private.orgs_with_permission('projects.manage')));
create policy environments_update on public.environments for update to authenticated
  using (organization_id in (select private.orgs_with_permission('projects.manage')))
  with check (organization_id in (select private.orgs_with_permission('projects.manage')));
create policy environments_delete on public.environments for delete to authenticated
  using (organization_id in (select private.orgs_with_permission('projects.manage')));

grant select, insert on public.projects to authenticated;
grant update (name, description, owner_name, color, archived_at) on public.projects to authenticated;
create policy projects_select on public.projects for select to authenticated
  using (client_id in (select private.accessible_client_ids('inventory.view')));
create policy projects_insert on public.projects for insert to authenticated
  with check (client_id in (select private.accessible_client_ids('projects.manage')));
create policy projects_update on public.projects for update to authenticated
  using (client_id in (select private.accessible_client_ids('projects.manage')))
  with check (client_id in (select private.accessible_client_ids('projects.manage')));

grant select, insert, delete on public.classification_rules to authenticated;
grant update (name, match_type, match_key, match_value, project_id, environment_id, priority, enabled)
  on public.classification_rules to authenticated;
create policy rules_select on public.classification_rules for select to authenticated
  using (
    (client_id is null and organization_id in (select private.orgs_with_permission('inventory.view')))
    or client_id in (select private.accessible_client_ids('inventory.view'))
  );
create policy rules_insert on public.classification_rules for insert to authenticated
  with check (
    (client_id is null and organization_id in (select private.orgs_with_permission_all_clients('classification.manage')))
    or client_id in (select private.accessible_client_ids('classification.manage'))
  );
create policy rules_update on public.classification_rules for update to authenticated
  using (
    (client_id is null and organization_id in (select private.orgs_with_permission_all_clients('classification.manage')))
    or client_id in (select private.accessible_client_ids('classification.manage'))
  )
  with check (
    (client_id is null and organization_id in (select private.orgs_with_permission_all_clients('classification.manage')))
    or client_id in (select private.accessible_client_ids('classification.manage'))
  );
create policy rules_delete on public.classification_rules for delete to authenticated
  using (
    (client_id is null and organization_id in (select private.orgs_with_permission_all_clients('classification.manage')))
    or client_id in (select private.accessible_client_ids('classification.manage'))
  );

grant select on public.resources to authenticated;
grant update (project_id, project_source, environment_id, environment_source) on public.resources to authenticated;
create policy resources_select on public.resources for select to authenticated
  using (client_id in (select private.accessible_client_ids('inventory.view')));
create policy resources_update on public.resources for update to authenticated
  using (client_id in (select private.accessible_client_ids('classification.manage')))
  with check (client_id in (select private.accessible_client_ids('classification.manage')));

grant select, insert, delete on public.resource_relationships to authenticated;
create policy relationships_select on public.resource_relationships for select to authenticated
  using (client_id in (select private.accessible_client_ids('inventory.view')));
create policy relationships_insert on public.resource_relationships for insert to authenticated
  with check (
    client_id in (select private.accessible_client_ids('classification.manage'))
    and origin = 'manual'
    and created_by = (select auth.uid())
  );
create policy relationships_delete on public.resource_relationships for delete to authenticated
  using (client_id in (select private.accessible_client_ids('classification.manage')) and origin = 'manual');

grant select on public.resource_changes, public.provider_activity_events to authenticated;
create policy changes_select on public.resource_changes for select to authenticated
  using (client_id in (select private.accessible_client_ids('changes.view')));
create policy activity_select on public.provider_activity_events for select to authenticated
  using (client_id in (select private.accessible_client_ids('changes.view')));

grant select, insert, delete on public.saved_views to authenticated;
create policy saved_views_select on public.saved_views for select to authenticated
  using (user_id = (select auth.uid()));
create policy saved_views_insert on public.saved_views for insert to authenticated
  with check (user_id = (select auth.uid()) and organization_id in (select private.orgs_with_permission('org.view')));
create policy saved_views_delete on public.saved_views for delete to authenticated
  using (user_id = (select auth.uid()));

grant all on public.cloud_connections, public.cloud_subscriptions, public.sync_jobs, public.environments,
  public.projects, public.classification_rules, public.resources, public.resource_relationships,
  public.resource_changes, public.provider_activity_events, public.saved_views, public.sync_job_events
  to service_role;

-- -----------------------------------------------------------------------------
-- Credential storage interface (service_role only).
-- The private schema is not reachable through the Data API, so server-side code uses
-- these narrowly scoped functions. They are NOT executable by anon or authenticated.
-- Callers must validate the user's authorization for the connection beforehand.
-- -----------------------------------------------------------------------------
create or replace function public.store_connection_credential(
  p_connection_id uuid, p_key_version integer, p_iv text, p_auth_tag text, p_ciphertext text,
  p_expires_at timestamptz default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  org uuid;
begin
  select organization_id into org from public.cloud_connections where id = p_connection_id;
  if org is null then
    raise exception 'Connection not found' using errcode = '22023';
  end if;
  insert into private.cloud_credentials (connection_id, organization_id, key_version, iv, auth_tag, ciphertext)
  values (p_connection_id, org, p_key_version, p_iv, p_auth_tag, p_ciphertext)
  on conflict (connection_id) do update
    set key_version = excluded.key_version, iv = excluded.iv, auth_tag = excluded.auth_tag,
        ciphertext = excluded.ciphertext, rotated_at = now(), revoked_at = null;
  update public.cloud_connections
     set credential_updated_at = now(), credential_expires_at = p_expires_at
   where id = p_connection_id;
end;
$$;

create or replace function public.get_connection_credential(p_connection_id uuid)
returns table (key_version integer, iv text, auth_tag text, ciphertext text)
language sql
stable
security definer
set search_path = ''
as $$
  select c.key_version, c.iv, c.auth_tag, c.ciphertext
  from private.cloud_credentials c
  where c.connection_id = p_connection_id and c.revoked_at is null;
$$;

-- Revocation destroys the ciphertext and disables the connection. Synchronized data is kept.
create or replace function public.revoke_connection_credential(p_connection_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from private.cloud_credentials where connection_id = p_connection_id;
  update public.cloud_connections
     set status = 'disabled', status_message = 'Credentials revoked', credential_expires_at = null
   where id = p_connection_id;
end;
$$;

-- Key rotation support: lists ciphertext encrypted with an older key version.
create or replace function public.list_credentials_for_rotation(p_current_version integer)
returns table (connection_id uuid, key_version integer, iv text, auth_tag text, ciphertext text)
language sql
stable
security definer
set search_path = ''
as $$
  select c.connection_id, c.key_version, c.iv, c.auth_tag, c.ciphertext
  from private.cloud_credentials c
  where c.key_version <> p_current_version and c.revoked_at is null;
$$;

revoke all on function
  public.store_connection_credential(uuid, integer, text, text, text, timestamptz),
  public.get_connection_credential(uuid),
  public.revoke_connection_credential(uuid),
  public.list_credentials_for_rotation(integer)
from public, anon, authenticated;
grant execute on function
  public.store_connection_credential(uuid, integer, text, text, text, timestamptz),
  public.get_connection_credential(uuid),
  public.revoke_connection_credential(uuid),
  public.list_credentials_for_rotation(integer)
to service_role;

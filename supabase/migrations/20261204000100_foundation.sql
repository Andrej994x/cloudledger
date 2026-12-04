-- =============================================================================
-- CloudLedger — Migration 0100: foundation, identity and tenancy
--
-- Security model (see docs/SECURITY.md and docs/DATABASE.md):
--   * Every application table lives in `public` with RLS enabled and NO default grants.
--     Privileges are granted explicitly, per table and (for updates) per column.
--   * Authorization helpers live in the `private` schema, which is NOT exposed through
--     the Data API. They are SECURITY DEFINER with an empty search_path so that RLS
--     policies can consult membership tables without recursive policy evaluation.
--   * Tenant isolation is enforced by RLS *and* by composite foreign keys that make it
--     impossible to reference a row belonging to another organization or client.
-- =============================================================================

create extension if not exists pg_trgm with schema extensions;

create schema if not exists private;
revoke all on schema private from public;
-- `authenticated` needs USAGE so policies can call helper functions. The schema stays
-- unexposed through PostgREST because it is not listed in the API's `schemas` setting.
grant usage on schema private to authenticated, service_role;

-- Mirror the hosted project's "automatic API grants disabled" setting locally so that
-- migrations are validated under identical conditions.
alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on functions from anon, authenticated, public;
alter default privileges for role postgres in schema private revoke all on functions from public;

-- -----------------------------------------------------------------------------
-- Generic helpers
-- -----------------------------------------------------------------------------
create or replace function private.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- Prevents changing ownership columns after insert. A row can never be moved to a
-- different organization or client, which closes "update my row into your tenant"
-- attacks even if a policy were misconfigured.
create or replace function private.forbid_tenant_change()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  old_doc jsonb := to_jsonb(old);
  new_doc jsonb := to_jsonb(new);
  col text;
begin
  foreach col in array array['organization_id', 'client_id', 'connection_id', 'subscription_id', 'user_id']
  loop
    if old_doc ? col and (old_doc ->> col) is distinct from (new_doc ->> col) then
      raise exception 'Column % is immutable', col using errcode = '42501';
    end if;
  end loop;
  return new;
end;
$$;

-- -----------------------------------------------------------------------------
-- Permission matrix (single source of truth, mirrored in src/lib/permissions)
-- -----------------------------------------------------------------------------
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
      'security.view','security.manage','monitoring.view','changes.view',
      'recommendations.view','recommendations.manage','governance.view',
      'governance.manage','reports.generate','audit.view','notifications.view']
    when 'admin' then array[
      'org.view','org.manage','clients.view','clients.manage',
      'connections.view','connections.manage','sync.trigger','inventory.view',
      'classification.manage','projects.manage','costs.view','budgets.manage',
      'security.view','security.manage','monitoring.view','changes.view',
      'recommendations.view','recommendations.manage','governance.view',
      'governance.manage','reports.generate','audit.view','notifications.view']
    when 'cloud_engineer' then array[
      'org.view','clients.view','connections.view','sync.trigger','inventory.view',
      'classification.manage','costs.view','security.view','security.manage',
      'monitoring.view','changes.view','recommendations.view','recommendations.manage',
      'governance.view','reports.generate','notifications.view']
    when 'finance' then array[
      'org.view','clients.view','connections.view','inventory.view','costs.view',
      'budgets.manage','recommendations.view','governance.view','reports.generate',
      'notifications.view']
    when 'security_analyst' then array[
      'org.view','clients.view','connections.view','inventory.view','security.view',
      'security.manage','monitoring.view','changes.view','recommendations.view',
      'governance.view','reports.generate','notifications.view']
    when 'viewer' then array[
      'org.view','clients.view','connections.view','inventory.view','costs.view',
      'security.view','monitoring.view','changes.view','recommendations.view',
      'governance.view','reports.generate','notifications.view']
    else array[]::text[]
  end;
$$;

-- -----------------------------------------------------------------------------
-- Profiles
-- -----------------------------------------------------------------------------
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  full_name text check (char_length(full_name) <= 120),
  default_organization_id uuid,
  theme text not null default 'system' check (theme in ('system', 'light', 'dark')),
  timezone text not null default 'UTC' check (char_length(timezone) <= 64),
  currency text not null default 'EUR' check (currency ~ '^[A-Z]{3}$'),
  onboarding_completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger profiles_updated_at before update on public.profiles
  for each row execute function private.set_updated_at();

create or replace function private.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email, full_name)
  values (
    new.id,
    lower(new.email),
    nullif(left(coalesce(new.raw_user_meta_data ->> 'full_name', ''), 120), '')
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function private.handle_new_user();

-- -----------------------------------------------------------------------------
-- Organizations and membership
-- -----------------------------------------------------------------------------
create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 2 and 80),
  type text not null default 'msp' check (type in ('msp', 'consulting', 'internal_it', 'other')),
  is_demo boolean not null default false,
  default_currency text not null default 'EUR' check (default_currency ~ '^[A-Z]{3}$'),
  timezone text not null default 'UTC' check (char_length(timezone) <= 64),
  -- Sync frequency, data retention and other tunables. Validated in the application.
  settings jsonb not null default jsonb_build_object(
    'sync_interval_hours', 24,
    'retention_days', jsonb_build_object('metrics', 30, 'changes', 180, 'sync_events', 30, 'notifications', 90),
    'stale_after_hours', 48
  ),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger organizations_updated_at before update on public.organizations
  for each row execute function private.set_updated_at();

alter table public.profiles
  add constraint profiles_default_org_fk foreign key (default_organization_id)
  references public.organizations (id) on delete set null;

create table public.organization_members (
  organization_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null check (role in ('owner', 'admin', 'cloud_engineer', 'finance', 'security_analyst', 'viewer')),
  -- 'all': every client of the organization. 'restricted': only clients listed in client_members.
  client_access text not null default 'all' check (client_access in ('all', 'restricted')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (organization_id, user_id)
);

create index organization_members_user_idx on public.organization_members (user_id);
create trigger organization_members_updated_at before update on public.organization_members
  for each row execute function private.set_updated_at();
create trigger organization_members_immutable before update on public.organization_members
  for each row execute function private.forbid_tenant_change();

create table public.clients (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (char_length(name) between 2 and 100),
  description text check (char_length(description) <= 1000),
  industry text check (char_length(industry) <= 80),
  color text not null default '#3b5bdb' check (color ~ '^#[0-9a-fA-F]{6}$'),
  contact_name text check (char_length(contact_name) <= 120),
  contact_email text check (contact_email is null or contact_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  contact_phone text check (char_length(contact_phone) <= 40),
  website text check (website is null or website ~* '^https?://'),
  tags text[] not null default '{}' check (cardinality(tags) <= 20),
  notes text check (char_length(notes) <= 5000),
  archived_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Target of composite foreign keys: guarantees a child row's client belongs to the
  -- same organization as the child row itself.
  unique (organization_id, id)
);

create unique index clients_org_name_uidx on public.clients (organization_id, lower(name));
create trigger clients_updated_at before update on public.clients
  for each row execute function private.set_updated_at();
create trigger clients_immutable before update on public.clients
  for each row execute function private.forbid_tenant_change();

-- Assigned team members. For members with client_access = 'restricted' this table is
-- the allow-list; for unrestricted members it records who is assigned to the client.
create table public.client_members (
  organization_id uuid not null,
  client_id uuid not null,
  user_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (client_id, user_id),
  foreign key (organization_id, client_id) references public.clients (organization_id, id) on delete cascade,
  foreign key (organization_id, user_id) references public.organization_members (organization_id, user_id) on delete cascade
);
create index client_members_user_idx on public.client_members (user_id);

create table public.organization_invitations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  email text not null check (email = lower(email) and email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  role text not null check (role in ('owner', 'admin', 'cloud_engineer', 'finance', 'security_analyst', 'viewer')),
  client_access text not null default 'all' check (client_access in ('all', 'restricted')),
  client_ids uuid[] not null default '{}',
  -- Only a SHA-256 hash of the invitation token is stored.
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  invited_by uuid references auth.users (id) on delete set null,
  expires_at timestamptz not null default (now() + interval '7 days'),
  accepted_at timestamptz,
  accepted_by uuid references auth.users (id) on delete set null,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index organization_invitations_org_idx on public.organization_invitations (organization_id);
create unique index organization_invitations_pending_uidx
  on public.organization_invitations (organization_id, email)
  where accepted_at is null and revoked_at is null;

-- -----------------------------------------------------------------------------
-- Authorization helpers (SECURITY DEFINER, private schema)
-- -----------------------------------------------------------------------------
create or replace function private.orgs_with_permission(p_permission text)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select m.organization_id
  from public.organization_members m
  where m.user_id = (select auth.uid())
    and p_permission = any (private.role_permissions(m.role));
$$;

-- Organizations where the user holds the permission AND can see every client. Used for
-- organization-wide aggregates (e.g. organization-level budgets).
create or replace function private.orgs_with_permission_all_clients(p_permission text)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select m.organization_id
  from public.organization_members m
  where m.user_id = (select auth.uid())
    and m.client_access = 'all'
    and p_permission = any (private.role_permissions(m.role));
$$;

create or replace function private.accessible_client_ids(p_permission text)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select c.id
  from public.clients c
  join public.organization_members m
    on m.organization_id = c.organization_id
   and m.user_id = (select auth.uid())
  where p_permission = any (private.role_permissions(m.role))
    and (
      m.client_access = 'all'
      or exists (
        select 1 from public.client_members cm
        where cm.client_id = c.id and cm.user_id = m.user_id
      )
    );
$$;

create or replace function private.has_permission(p_org uuid, p_permission text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.organization_members m
    where m.organization_id = p_org
      and m.user_id = (select auth.uid())
      and p_permission = any (private.role_permissions(m.role))
  );
$$;

create or replace function private.can_access_client(p_client uuid, p_permission text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from private.accessible_client_ids(p_permission) id where id = p_client);
$$;

create or replace function private.shares_org_with(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.organization_members mine
    join public.organization_members theirs on theirs.organization_id = mine.organization_id
    where mine.user_id = (select auth.uid()) and theirs.user_id = p_user
  );
$$;

revoke all on all functions in schema private from public;
grant execute on function
  private.role_permissions(text),
  private.orgs_with_permission(text),
  private.orgs_with_permission_all_clients(text),
  private.accessible_client_ids(text),
  private.has_permission(uuid, text),
  private.can_access_client(uuid, text),
  private.shares_org_with(uuid)
to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- Membership guards
-- -----------------------------------------------------------------------------
create or replace function private.guard_membership_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := (select auth.uid());
  remaining_owners int;
begin
  -- Service role / migrations (no JWT subject) are trusted callers.
  if tg_op = 'UPDATE' then
    if actor is not null and old.user_id = actor and new.role is distinct from old.role then
      raise exception 'You cannot change your own role' using errcode = '42501';
    end if;
    if actor is not null and new.role = 'owner' and old.role <> 'owner'
       and not exists (
         select 1 from public.organization_members
         where organization_id = new.organization_id and user_id = actor and role = 'owner') then
      raise exception 'Only owners can grant the owner role' using errcode = '42501';
    end if;
    if old.role = 'owner' and new.role <> 'owner' then
      select count(*) into remaining_owners from public.organization_members
      where organization_id = old.organization_id and role = 'owner' and user_id <> old.user_id;
      if remaining_owners = 0 then
        raise exception 'An organization must keep at least one owner' using errcode = '23514';
      end if;
    end if;
    return new;
  elsif tg_op = 'DELETE' then
    if old.role = 'owner'
       and exists (select 1 from public.organizations where id = old.organization_id) then
      select count(*) into remaining_owners from public.organization_members
      where organization_id = old.organization_id and role = 'owner' and user_id <> old.user_id;
      if remaining_owners = 0 and pg_trigger_depth() = 1 then
        raise exception 'An organization must keep at least one owner' using errcode = '23514';
      end if;
    end if;
    return old;
  end if;
  return null;
end;
$$;

create trigger organization_members_guard
  before update or delete on public.organization_members
  for each row execute function private.guard_membership_change();

-- -----------------------------------------------------------------------------
-- RLS and grants
-- -----------------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.organizations enable row level security;
alter table public.organization_members enable row level security;
alter table public.clients enable row level security;
alter table public.client_members enable row level security;
alter table public.organization_invitations enable row level security;

-- profiles
grant select on public.profiles to authenticated;
grant update (full_name, default_organization_id, theme, timezone, currency, onboarding_completed_at)
  on public.profiles to authenticated;
create policy profiles_select on public.profiles for select to authenticated
  using (id = (select auth.uid()) or private.shares_org_with(id));
create policy profiles_update on public.profiles for update to authenticated
  using (id = (select auth.uid()))
  with check (
    id = (select auth.uid())
    and (default_organization_id is null
         or default_organization_id in (select private.orgs_with_permission('org.view')))
  );

-- organizations
grant select on public.organizations to authenticated;
grant update (name, type, default_currency, timezone, settings) on public.organizations to authenticated;
create policy organizations_select on public.organizations for select to authenticated
  using (id in (select private.orgs_with_permission('org.view')));
create policy organizations_update on public.organizations for update to authenticated
  using (id in (select private.orgs_with_permission('org.manage')))
  with check (id in (select private.orgs_with_permission('org.manage')));

-- organization_members (inserts only through create_organization / accept_invitation)
grant select, delete on public.organization_members to authenticated;
grant update (role, client_access) on public.organization_members to authenticated;
create policy members_select on public.organization_members for select to authenticated
  using (organization_id in (select private.orgs_with_permission('org.view')));
create policy members_update on public.organization_members for update to authenticated
  using (organization_id in (select private.orgs_with_permission('members.manage')))
  with check (organization_id in (select private.orgs_with_permission('members.manage')));
create policy members_delete on public.organization_members for delete to authenticated
  using (
    organization_id in (select private.orgs_with_permission('members.manage'))
    or user_id = (select auth.uid())
  );

-- clients (archival instead of deletion)
grant select, insert on public.clients to authenticated;
grant update (name, description, industry, color, contact_name, contact_email, contact_phone, website, tags, notes, archived_at)
  on public.clients to authenticated;
create policy clients_select on public.clients for select to authenticated
  using (id in (select private.accessible_client_ids('clients.view')));
create policy clients_insert on public.clients for insert to authenticated
  with check (
    organization_id in (select private.orgs_with_permission('clients.manage'))
    and created_by = (select auth.uid())
  );
create policy clients_update on public.clients for update to authenticated
  using (id in (select private.accessible_client_ids('clients.manage')))
  with check (id in (select private.accessible_client_ids('clients.manage')));

-- client_members
grant select, insert, delete on public.client_members to authenticated;
create policy client_members_select on public.client_members for select to authenticated
  using (client_id in (select private.accessible_client_ids('clients.view')));
create policy client_members_insert on public.client_members for insert to authenticated
  with check (organization_id in (select private.orgs_with_permission('members.manage')));
create policy client_members_delete on public.client_members for delete to authenticated
  using (organization_id in (select private.orgs_with_permission('members.manage')));

-- organization_invitations
grant select, insert on public.organization_invitations to authenticated;
grant update (revoked_at) on public.organization_invitations to authenticated;
create policy invitations_select on public.organization_invitations for select to authenticated
  using (organization_id in (select private.orgs_with_permission('members.manage')));
create policy invitations_insert on public.organization_invitations for insert to authenticated
  with check (
    organization_id in (select private.orgs_with_permission('members.manage'))
    and invited_by = (select auth.uid())
    and accepted_at is null and revoked_at is null
    and expires_at <= now() + interval '30 days'
  );
create policy invitations_update on public.organization_invitations for update to authenticated
  using (organization_id in (select private.orgs_with_permission('members.manage')))
  with check (organization_id in (select private.orgs_with_permission('members.manage')));

grant all on public.profiles, public.organizations, public.organization_members, public.clients,
  public.client_members, public.organization_invitations to service_role;

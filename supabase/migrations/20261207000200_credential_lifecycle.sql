-- =============================================================================
-- Credential lifecycle integrity (remediation B1-W2: F-201, F-242, F-254, F-255)
--
-- F-242  Credential mutations were authorized by a user-scoped check, then performed later by
--        service-role RPCs that trusted their caller. A member removed (or downgraded) in
--        between could still complete the mutation. Credential changes are now made by
--        SECURITY DEFINER functions called with the user's own session. Each re-checks
--        `connections.manage` for auth.uid() in the same transaction as the write, holding
--        the caller's membership (and client grant) rows FOR SHARE, so a removal either
--        commits first (the mutation is rejected) or waits until the mutation committed.
-- F-201  Key rotation re-encrypted a snapshot and upserted it unconditionally, overwriting a
--        newer replacement or resurrecting a revoked credential. Every stored envelope now has
--        a revision drawn from a global sequence (never reused); rotation is a
--        compare-and-swap on that revision and never re-creates a deleted credential.
-- F-254  Status, credential and audit writes of connect/replace/revoke were separate requests
--        with unchecked results. Each operation is now one transaction including its audit
--        event; revocation also cancels queued and running sync jobs of the connection.
-- F-255  Demo seeding was ~30 sequential privileged inserts. It is now one transactional
--        function: the synthetic estate is written completely or not at all.
-- =============================================================================

-- ---------------------------------------------------------------------------------------
-- Credential revisions
-- ---------------------------------------------------------------------------------------
create sequence private.credential_revision_seq;
revoke all on sequence private.credential_revision_seq from public, anon, authenticated;
grant usage on sequence private.credential_revision_seq to service_role;

alter table private.cloud_credentials
  add column revision bigint not null default nextval('private.credential_revision_seq');

-- Revoked rows were always deleted; the column is no longer meaningful.
alter table private.cloud_credentials drop column revoked_at;

-- ---------------------------------------------------------------------------------------
-- Transactional authorization of the caller for one connection
-- ---------------------------------------------------------------------------------------
-- Locks the connection FOR UPDATE and the caller's membership/client grant FOR SHARE, then
-- evaluates `can_manage_connection` with the caller's identity. Raises 42501 otherwise.
create or replace function private.lock_manageable_connection(p_connection_id uuid)
returns public.cloud_connections
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  conn public.cloud_connections;
  mem public.organization_members;
begin
  if uid is null then
    raise exception 'Connection not found or not manageable' using errcode = '42501';
  end if;
  select * into conn from public.cloud_connections where id = p_connection_id for update;
  if not found then
    raise exception 'Connection not found or not manageable' using errcode = '42501';
  end if;
  select * into mem from public.organization_members
   where organization_id = conn.organization_id and user_id = uid
     for share;
  if not found then
    raise exception 'Connection not found or not manageable' using errcode = '42501';
  end if;
  perform 1 from public.client_members
   where organization_id = conn.organization_id and client_id = conn.client_id and user_id = uid
     for share;
  if not public.can_manage_connection(p_connection_id) then
    raise exception 'Connection not found or not manageable' using errcode = '42501';
  end if;
  return conn;
end;
$$;

-- Same for creating a connection on a client: locks the caller's membership/grant rows.
create or replace function private.lock_client_for_connection_manager(p_client uuid)
returns public.clients
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  cl public.clients;
begin
  select * into cl from public.clients where id = p_client;
  if uid is null or not found then
    raise exception 'You cannot connect cloud accounts for this client' using errcode = '42501';
  end if;
  perform 1 from public.organization_members
   where organization_id = cl.organization_id and user_id = uid for share;
  perform 1 from public.client_members
   where organization_id = cl.organization_id and client_id = cl.id and user_id = uid for share;
  if not private.can_access_client(cl.id, 'connections.manage') then
    raise exception 'You cannot connect cloud accounts for this client' using errcode = '42501';
  end if;
  if (select is_demo from public.organizations where id = cl.organization_id) then
    raise exception 'Demo workspaces cannot hold real cloud connections' using errcode = '22023';
  end if;
  return cl;
end;
$$;

revoke all on function private.lock_manageable_connection(uuid) from public, anon, authenticated;
revoke all on function private.lock_client_for_connection_manager(uuid) from public, anon, authenticated;

-- Cheap pre-check used before contacting Azure (the binding check happens at write time).
create or replace function public.can_create_connection(p_client uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.clients c
      join public.organizations o on o.id = c.organization_id
     where c.id = p_client and not o.is_demo
       and private.can_access_client(c.id, 'connections.manage'));
$$;

-- ---------------------------------------------------------------------------------------
-- Connect, replace, revoke (called with the user's session)
-- ---------------------------------------------------------------------------------------
-- Creates a service-principal connection together with its sealed credential and audit
-- event. The id is chosen by the server because the envelope is bound to it (AAD).
create or replace function public.create_service_principal_connection(
  p_id uuid, p_client uuid, p_display_name text, p_tenant_id text, p_application_id text,
  p_key_version integer, p_iv text, p_auth_tag text, p_ciphertext text,
  p_expires_at timestamptz default null, p_subscription_count integer default null)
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
  values (p_id, cl.organization_id, cl.id, 'azure', p_display_name, 'service_principal',
          lower(p_tenant_id), lower(p_application_id), 'pending', (select auth.uid()),
          now(), p_expires_at);
  insert into private.cloud_credentials (connection_id, organization_id, key_version, iv, auth_tag, ciphertext)
  values (p_id, cl.organization_id, p_key_version, p_iv, p_auth_tag, p_ciphertext);
  perform private.write_audit(cl.organization_id, 'connection.validated', 'connection', p_id::text, cl.id,
    jsonb_strip_nulls(jsonb_build_object('auth_method', 'service_principal',
                                         'subscriptions', p_subscription_count)));
  return p_id;
end;
$$;

-- Replaces the credential of a service-principal connection; re-enables a connection that
-- was disabled by revocation or failed with an error.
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
    conn.id::text, conn.client_id);
end;
$$;

-- Destroys the stored credential, disables the connection and cancels its queued and running
-- sync jobs (a running job's lease dies with it). Synchronized data is kept.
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
    conn.id::text, conn.client_id, jsonb_build_object('cancelled_jobs', cancelled));
end;
$$;

revoke all on function
  public.can_create_connection(uuid),
  public.create_service_principal_connection(uuid, uuid, text, text, text, integer, text, text, text, timestamptz, integer),
  public.replace_connection_credential(uuid, integer, text, text, text, timestamptz),
  public.revoke_connection_access(uuid)
from public, anon;
grant execute on function
  public.can_create_connection(uuid),
  public.create_service_principal_connection(uuid, uuid, text, text, text, integer, text, text, text, timestamptz, integer),
  public.replace_connection_credential(uuid, integer, text, text, text, timestamptz),
  public.revoke_connection_access(uuid)
to authenticated;

-- The service-role store/revoke functions trusted their caller; they have no callers left.
drop function public.store_connection_credential(uuid, integer, text, text, text, timestamptz);
drop function public.revoke_connection_credential(uuid);

-- ---------------------------------------------------------------------------------------
-- Reading and key rotation (service role)
-- ---------------------------------------------------------------------------------------
create or replace function public.get_connection_credential(p_connection_id uuid)
returns table (key_version integer, iv text, auth_tag text, ciphertext text)
language sql
stable
security definer
set search_path = ''
as $$
  select c.key_version, c.iv, c.auth_tag, c.ciphertext
  from private.cloud_credentials c
  where c.connection_id = p_connection_id;
$$;

drop function public.list_credentials_for_rotation(integer);
create function public.list_credentials_for_rotation(p_current_version integer)
returns table (connection_id uuid, revision bigint, key_version integer, iv text, auth_tag text, ciphertext text)
language sql
stable
security definer
set search_path = ''
as $$
  select c.connection_id, c.revision, c.key_version, c.iv, c.auth_tag, c.ciphertext
  from private.cloud_credentials c
  where c.key_version <> p_current_version;
$$;

-- Compare-and-swap: re-wraps the envelope only if it is still the listed revision. Returns
-- false (and changes nothing) when the credential was replaced, rotated or revoked meanwhile.
-- Expiry metadata is not touched.
create or replace function public.rotate_connection_credential(
  p_connection_id uuid, p_expected_revision bigint, p_key_version integer, p_iv text,
  p_auth_tag text, p_ciphertext text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  n integer;
begin
  update private.cloud_credentials
     set key_version = p_key_version, iv = p_iv, auth_tag = p_auth_tag, ciphertext = p_ciphertext,
         rotated_at = now(), revision = nextval('private.credential_revision_seq')
   where connection_id = p_connection_id and revision = p_expected_revision;
  get diagnostics n = row_count;
  return n = 1;
end;
$$;

revoke all on function
  public.list_credentials_for_rotation(integer),
  public.rotate_connection_credential(uuid, bigint, integer, text, text, text)
from public, anon, authenticated;
grant execute on function
  public.list_credentials_for_rotation(integer),
  public.rotate_connection_credential(uuid, bigint, integer, text, text, text)
to service_role;

-- ---------------------------------------------------------------------------------------
-- Atomic demo seeding (service role)
-- ---------------------------------------------------------------------------------------
create or replace function private.seed_rows(p_table text, p_rows jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  cols text;
begin
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then
    return;
  end if;
  -- Union of the keys present, restricted to real columns of the table.
  select string_agg(format('%I', a.attname), ', ' order by a.attnum) into cols
    from pg_attribute a
   where a.attrelid = format('public.%I', p_table)::regclass and a.attnum > 0 and not a.attisdropped
     and exists (select 1 from jsonb_array_elements(p_rows) e where e ? a.attname);
  execute format('insert into public.%I (%s) select %s from jsonb_populate_recordset(null::public.%I, $1)',
                 p_table, cols, cols, p_table)
    using p_rows;
end;
$$;

-- Writes the complete synthetic estate of a demo workspace in ONE transaction: either every
-- row is written or none is. The caller (src/server/demo-workspace.ts) has verified that the
-- organization is a demo organization owned by p_owner; this is re-checked here.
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
    'budget_alerts', 'security_findings', 'security_finding_history', 'recommendations',
    'recommendation_history', 'metric_records', 'health_events', 'sync_jobs', 'resource_changes']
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

revoke all on function private.seed_rows(text, jsonb) from public, anon, authenticated;
revoke all on function public.seed_demo_workspace(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.seed_demo_workspace(uuid, uuid, jsonb) to service_role;

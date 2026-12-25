-- One App Registration for Azure and Microsoft Graph (GR-11, owner decision 2026-12-25;
-- docs/progress/MICROSOFT_GRAPH_CORE_PLAN.md 3.9).
--
-- A customer chooses between two applications (as before) and one application for both. With one
-- application nothing is merged: Azure and Graph stay two connections with their own status, jobs,
-- data and sealed copy of the secret. What is shared is the identity in Microsoft Entra. So:
--   * the database accepts one application for both only inside one client and only when it was
--     chosen for that (`shared_application`); every other case is refused as before (CLG01);
--   * the secret of the two connections is replaced in one transaction, for both or for neither
--     (CLG02 when the two changed meanwhile), and never for one of them alone;
--   * disconnecting or deleting one connection destroys only its own copy.
-- Additive: no existing row and no job is changed.

begin;

alter table public.cloud_connections
  add column shared_application boolean not null default false,
  add constraint cloud_connections_shared_application_check
    check (not shared_application or auth_method = 'service_principal');
comment on column public.cloud_connections.shared_application is
  'The customer chose one application for the Azure and the Microsoft Graph connection of this client (GR-11). Set only by connect_shared_application. Whether the other connection exists now is derived from the rows.';

-- ---------------------------------------------------------------------------------------------
-- The other connection that uses the same application
-- ---------------------------------------------------------------------------------------------
-- One row per client, provider, tenant and application, so there is at most one. The first index for
-- it (cloud_connections_identity_uidx) compares letter case. Every function stores the ids in lower
-- case, but members could once insert rows directly. If two such rows exist, this statement stops
-- the migration and nothing of it is applied: which of them to keep is the customer's decision.
create unique index cloud_connections_identity_ci_uidx
  on public.cloud_connections (client_id, provider, lower(external_tenant_id), lower(application_id))
  where external_tenant_id is not null;

create or replace function private.application_partner(c public.cloud_connections)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select o.id
    from public.cloud_connections o
   where o.client_id = c.client_id and o.id <> c.id
     and c.auth_method = 'service_principal' and o.auth_method = 'service_principal'
     and ((c.provider = 'azure' and o.provider = 'microsoft_graph')
          or (c.provider = 'microsoft_graph' and o.provider = 'azure'))
     and lower(o.external_tenant_id) = lower(c.external_tenant_id)
     and lower(o.application_id) = lower(c.application_id)
   order by o.id
   limit 1;
$$;

-- Changes to the credentials of one application in one client run one after the other. Taken
-- before any connection row is locked, so two of them can never wait for each other's row.
create or replace function private.lock_application(p_connection_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  c public.cloud_connections;
begin
  select * into c from public.cloud_connections where id = p_connection_id;
  if found and c.external_tenant_id is not null and c.application_id is not null then
    perform pg_advisory_xact_lock(hashtextextended(
      'application-credential|' || c.client_id || '|' || lower(c.external_tenant_id)
        || '|' || lower(c.application_id), 0));
  end if;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- One application for both only inside one client, and only by choice
-- ---------------------------------------------------------------------------------------------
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
         and new.application_id is not distinct from old.application_id
         -- Taking the choice back while both connections exist is checked again.
         and new.shared_application is not distinct from old.shared_application) then
    return new;
  end if;
  -- One application opens both Azure and the directory of a tenant only when the customer chose
  -- that for one client (GR-11). Checked within the organization only: a wider check would tell one
  -- customer about another customer's connection.
  perform pg_advisory_xact_lock(hashtextextended(
    'connection-application|' || new.organization_id || '|' || lower(new.external_tenant_id)
      || '|' || lower(new.application_id), 0));
  if exists (
    select 1 from public.cloud_connections c
     where c.organization_id = new.organization_id and c.id <> new.id
       and lower(c.external_tenant_id) = lower(new.external_tenant_id)
       and lower(c.application_id) = lower(new.application_id)
       and c.provider <> new.provider
       and (c.provider = 'microsoft_graph' or new.provider = 'microsoft_graph')
       and not (new.shared_application and c.shared_application and c.client_id = new.client_id)) then
    raise exception 'This application is already used for the other Microsoft connection' using errcode = 'CLG01';
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Storing one sealed copy
-- ---------------------------------------------------------------------------------------------
-- Internal: the caller of the public functions below was authorized with the row locked.
create or replace function private.store_connection_credential(
  c public.cloud_connections, p_key_version integer, p_iv text, p_auth_tag text,
  p_ciphertext text, p_expires_at timestamptz)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into private.cloud_credentials (connection_id, organization_id, key_version, iv, auth_tag, ciphertext)
  values (c.id, c.organization_id, p_key_version, p_iv, p_auth_tag, p_ciphertext)
  on conflict (connection_id) do update
    set key_version = excluded.key_version, iv = excluded.iv, auth_tag = excluded.auth_tag,
        ciphertext = excluded.ciphertext, rotated_at = null, created_at = now(),
        revision = nextval('private.credential_revision_seq');
  update public.cloud_connections
     -- Later than the time before it, whatever the clock says: replace_shared_credential recognizes
     -- a replaced secret by it.
     set credential_updated_at = greatest(clock_timestamp(), credential_updated_at + interval '1 microsecond'),
         credential_expires_at = p_expires_at,
         status = case when status in ('disabled', 'error') then 'pending' else status end,
         status_message = case when status in ('disabled', 'error') then null else status_message end
   where id = c.id;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- The stored secret, for checking it against the other service
-- ---------------------------------------------------------------------------------------------
-- The only way a request of a signed-in user reaches a stored envelope: the server calls it with
-- the secret key while the user adds or resumes the other connection of the same application. The
-- session is locked and must be live and aal2, and the user must be able to manage the connection
-- now. The envelope is opened in memory, never returned. `revision` ties the later write to it.
create or replace function public.get_shareable_credential(
  p_connection_id uuid, p_actor uuid, p_session_id uuid)
returns table (revision bigint, key_version integer, iv text, auth_tag text, ciphertext text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  conn public.cloud_connections;
begin
  perform private.lock_live_session(p_session_id, p_actor, true);
  conn := private.lock_manageable_connection_for(p_connection_id, p_actor);
  if conn.auth_method <> 'service_principal' or conn.provider not in ('azure', 'microsoft_graph') then
    raise exception 'The application of this connection cannot be shared' using errcode = '22023';
  end if;
  return query
    select c.revision, c.key_version, c.iv, c.auth_tag, c.ciphertext
      from private.cloud_credentials c
     where c.connection_id = conn.id;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Adding or resuming the other connection of an application
-- ---------------------------------------------------------------------------------------------
-- Tenant, application, client and organization come from the source connection, never from the
-- caller. The secret must still be the one that was checked (compare-and-swap on its revision). A
-- disconnected connection of the same application is resumed with its data; it is never doubled.
create or replace function public.connect_shared_application(
  p_source uuid, p_source_revision bigint, p_id uuid, p_display_name text,
  p_key_version integer, p_iv text, p_auth_tag text, p_ciphertext text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  src public.cloud_connections;
  other public.cloud_connections;
  stored bigint;
  resumed boolean := false;
begin
  perform private.lock_application(p_source);
  src := private.lock_manageable_connection(p_source);
  if src.auth_method <> 'service_principal' or src.provider not in ('azure', 'microsoft_graph')
     or src.external_tenant_id is null or src.application_id is null then
    raise exception 'The application of this connection cannot be shared' using errcode = '22023';
  end if;
  select c.revision into stored from private.cloud_credentials c where c.connection_id = src.id;
  if stored is null or stored is distinct from p_source_revision then
    raise exception 'The stored credential changed' using errcode = 'CLG02';
  end if;
  if not src.shared_application then
    update public.cloud_connections set shared_application = true where id = src.id;
  end if;

  select * into other from public.cloud_connections
   where id = private.application_partner(src) for update;
  if found then
    if exists (select 1 from private.cloud_credentials c where c.connection_id = other.id) then
      raise exception 'Both connections of this application exist' using errcode = '23505';
    end if;
    if other.id <> p_id then
      raise exception 'The connections of this application changed' using errcode = 'CLG02';
    end if;
    resumed := true;
  else
    insert into public.cloud_connections (id, organization_id, client_id, provider, display_name, auth_method,
                                          external_tenant_id, application_id, status, created_by,
                                          shared_application)
    values (p_id, src.organization_id, src.client_id,
            case src.provider when 'azure' then 'microsoft_graph' else 'azure' end,
            p_display_name, 'service_principal', lower(src.external_tenant_id),
            lower(src.application_id), 'pending', (select auth.uid()), true)
    returning * into other;
  end if;
  perform private.store_connection_credential(other, p_key_version, p_iv, p_auth_tag, p_ciphertext,
                                              src.credential_expires_at);
  perform private.write_audit(src.organization_id, 'connection.application_shared', 'connection',
    other.id::text, src.client_id,
    jsonb_build_object('provider', other.provider, 'shared_with', src.id, 'resumed', resumed));
  return other.id;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Replacing the secret
-- ---------------------------------------------------------------------------------------------
-- One connection. Refused while the other connection of the same application also holds the secret:
-- one copy would go on with the old one and stop when that is deleted in Microsoft Entra. A
-- disconnected connection is not resumed this way either, while the other one holds the secret.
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
  perform private.lock_application(p_connection_id);
  conn := private.lock_manageable_connection(p_connection_id);
  if conn.auth_method <> 'service_principal' then
    raise exception 'This connection does not use a stored credential' using errcode = '22023';
  end if;
  if exists (select 1 from private.cloud_credentials c
              where c.connection_id = private.application_partner(conn)) then
    raise exception 'The secret of a shared application is replaced for both connections'
      using errcode = 'CLG02';
  end if;
  perform private.store_connection_credential(conn, p_key_version, p_iv, p_auth_tag, p_ciphertext, p_expires_at);
  perform private.write_audit(conn.organization_id, 'connection.credentials_replaced', 'connection',
    conn.id::text, conn.client_id, jsonb_build_object('provider', conn.provider));
end;
$$;

-- Both connections of one application, or neither. Both must hold a secret now: a connection that
-- was disconnected meanwhile is never switched on again by replacing the secret of the other.
-- `p_updated_at` and `p_other_updated_at` are the times of the two stored secrets as they were
-- before the new one was checked with Microsoft: of two replacements at the same moment, the later
-- one is refused, so an older secret never silently takes the place of a newer one.
create or replace function public.replace_shared_credential(
  p_connection_id uuid, p_updated_at timestamptz, p_key_version integer, p_iv text, p_auth_tag text,
  p_ciphertext text, p_other_id uuid, p_other_updated_at timestamptz, p_other_key_version integer, p_other_iv text, p_other_auth_tag text,
  p_other_ciphertext text, p_expires_at timestamptz default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  conn public.cloud_connections;
  other public.cloud_connections;
begin
  perform private.lock_application(p_connection_id);
  conn := private.lock_manageable_connection(p_connection_id);
  select * into other from public.cloud_connections
   where id = private.application_partner(conn) for update;
  if not found or p_other_id is null or other.id <> p_other_id
     or conn.credential_updated_at is distinct from p_updated_at
     or other.credential_updated_at is distinct from p_other_updated_at
     or (select count(*) from private.cloud_credentials c where c.connection_id in (conn.id, other.id)) <> 2 then
    raise exception 'The connections of this application changed' using errcode = 'CLG02';
  end if;
  perform private.store_connection_credential(conn, p_key_version, p_iv, p_auth_tag, p_ciphertext, p_expires_at);
  perform private.store_connection_credential(other, p_other_key_version, p_other_iv, p_other_auth_tag,
                                              p_other_ciphertext, p_expires_at);
  perform private.write_audit(conn.organization_id, 'connection.credentials_replaced', 'connection',
    conn.id::text, conn.client_id, jsonb_build_object('provider', conn.provider, 'shared_with', other.id));
  perform private.write_audit(other.organization_id, 'connection.credentials_replaced', 'connection',
    other.id::text, other.client_id, jsonb_build_object('provider', other.provider, 'shared_with', conn.id));
end;
$$;

-- Disconnecting one service of a shared application: as before, only this connection's copy of the
-- secret and its own jobs are touched. The message differs, because this service is connected again
-- with the secret the application already has, not with a new one.
create or replace function public.revoke_connection_access(p_connection_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  conn public.cloud_connections;
  shared boolean;
  cancelled integer;
begin
  perform private.lock_application(p_connection_id);
  conn := private.lock_manageable_connection(p_connection_id);
  shared := exists (select 1 from private.cloud_credentials c
                     where c.connection_id = private.application_partner(conn));
  delete from private.cloud_credentials where connection_id = conn.id;
  update public.cloud_connections
     set status = 'disabled',
         status_message = case when shared
           then 'Disconnected. CloudLedger no longer holds a secret for it. Connect it again to resume synchronization.'
           else 'Credential revoked. Provide a new secret to resume synchronization.' end,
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

revoke all on function
  private.application_partner(public.cloud_connections),
  private.lock_application(uuid),
  private.store_connection_credential(public.cloud_connections, integer, text, text, text, timestamptz)
from public, anon, authenticated, service_role;
revoke all on function public.get_shareable_credential(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.get_shareable_credential(uuid, uuid, uuid) to service_role;
revoke all on function
  public.connect_shared_application(uuid, bigint, uuid, text, integer, text, text, text),
  public.replace_shared_credential(uuid, timestamptz, integer, text, text, text, uuid, timestamptz, integer, text, text, text, timestamptz)
from public, anon;
grant execute on function
  public.connect_shared_application(uuid, bigint, uuid, text, integer, text, text, text),
  public.replace_shared_credential(uuid, timestamptz, integer, text, text, text, uuid, timestamptz, integer, text, text, text, timestamptz)
to authenticated;

commit;

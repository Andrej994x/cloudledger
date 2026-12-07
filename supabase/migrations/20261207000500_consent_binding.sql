-- B1-W8 / F-155: a multi-tenant consent connection is bound only to a tenant the server
-- verified from a Microsoft identity, through a one-time, server-side transaction.
--
-- Microsoft states that the `tenant` value returned by the admin-consent endpoint can be
-- altered and must never be used to authorize users
-- (https://learn.microsoft.com/en-us/entra/identity-platform/v2-admin-consent). The flow is:
--   1. start      — the user (connections.manage) creates the pending connection; the server
--                   opens a consent transaction (state + nonce hashes, 15 minutes).
--   2. sign-in    — a Microsoft work account signs in with the authorization-code flow + PKCE.
--                   The server redeems the code, validates the ID token (signature, issuer,
--                   audience, nonce, lifetime) and reads, with the user's own delegated token,
--                   the subscriptions that user can read in the token's tenant (`tid`). Those
--                   facts are stored on the transaction, which moves to the consent phase
--                   under a new one-time state.
--   3. consent    — Microsoft admin consent provisions the shared application in THAT tenant.
--                   The callback's `tenant`/`admin_consent` values are not trusted: the tenant
--                   bound to the connection is the verified one stored on the transaction.
--                   Binding requires that every subscription the shared application can read
--                   is one the verifying user could read, consumes the transaction (one use),
--                   and re-checks connections.manage in the same database transaction.

alter table public.cloud_connections
  add column consent_verified_at timestamptz;

comment on column public.cloud_connections.consent_verified_at is
  'Multi-tenant consent only: when the bound tenant was verified from a Microsoft identity '
  '(F-155). Connections without it are never synchronized.';

-- Existing consent connections were bound from the unverified callback parameter. They are not
-- trusted: the worker refuses them and the user must connect the tenant again.
update public.cloud_connections
   set status = 'error',
       status_message = 'The Azure tenant of this connection was never verified. Remove the connection and connect the tenant again; the administrator must sign in with Microsoft.'
 where auth_method = 'multi_tenant_consent'
   and external_tenant_id is not null
   and consent_verified_at is null;

create table private.azure_consent_transactions (
  id uuid primary key default gen_random_uuid(),
  connection_id uuid not null references public.cloud_connections (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  phase text not null check (phase in ('sign_in', 'consent')),
  state_hash text not null unique check (state_hash ~ '^[0-9a-f]{64}$'),
  nonce_hash text not null check (nonce_hash ~ '^[0-9a-f]{64}$'),
  tenant_id text check (tenant_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  verified_subject text,
  verified_subscription_ids text[],
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  check ((phase = 'sign_in') = (tenant_id is null)),
  check ((phase = 'sign_in') = (verified_subscription_ids is null))
);
create index azure_consent_transactions_connection_idx
  on private.azure_consent_transactions (connection_id);

alter table private.azure_consent_transactions enable row level security;
revoke all on private.azure_consent_transactions from public, anon, authenticated;

-- Step 1 (server, service role, after start_consent_connection): opens the transaction.
create or replace function public.azure_consent_begin(
  p_connection_id uuid, p_actor uuid, p_state_hash text, p_nonce_hash text)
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
  delete from private.azure_consent_transactions
   where connection_id = conn.id or expires_at < now();
  insert into private.azure_consent_transactions (connection_id, user_id, phase, state_hash, nonce_hash, expires_at)
  values (conn.id, p_actor, 'sign_in', lower(p_state_hash), lower(p_nonce_hash), now() + interval '15 minutes');
end;
$$;

-- Read-only lookup of the caller's own live transaction by its one-time state.
create or replace function public.azure_consent_lookup(p_state_hash text, p_actor uuid)
returns table (connection_id uuid, phase text, nonce_hash text, tenant_id text)
language sql
stable
security definer
set search_path = ''
as $$
  select t.connection_id, t.phase, t.nonce_hash, t.tenant_id
    from private.azure_consent_transactions t
   where t.state_hash = lower(p_state_hash)
     and t.user_id = p_actor
     and t.expires_at > now();
$$;

-- Step 2 (server, service role): records the identity the server verified and moves the
-- transaction to the consent phase under a new one-time state. Exactly one caller wins.
create or replace function public.azure_consent_verified(
  p_state_hash text, p_actor uuid, p_tenant_id text, p_subject text,
  p_subscription_ids text[], p_next_state_hash text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  tx private.azure_consent_transactions;
begin
  select * into tx from private.azure_consent_transactions
   where state_hash = lower(p_state_hash) and user_id = p_actor
     and phase = 'sign_in' and expires_at > now()
   for update;
  if not found then
    raise exception 'The consent request is invalid or has expired' using errcode = '22023';
  end if;
  perform private.lock_manageable_connection_for(tx.connection_id, p_actor);
  if p_tenant_id is null or p_subject is null or coalesce(cardinality(p_subscription_ids), 0) = 0 then
    raise exception 'A verified tenant, subject and readable subscription are required' using errcode = '22023';
  end if;
  update private.azure_consent_transactions
     set phase = 'consent', state_hash = lower(p_next_state_hash),
         tenant_id = lower(p_tenant_id), verified_subject = p_subject,
         verified_subscription_ids = (select array_agg(distinct lower(s)) from unnest(p_subscription_ids) s),
         expires_at = now() + interval '15 minutes'
   where id = tx.id;
end;
$$;

-- Step 3 (server, service role): consumes the transaction and binds the VERIFIED tenant.
-- p_subscription_ids are the subscriptions the shared application can read there; each must
-- be readable by the verifying user. Re-checks connections.manage for p_actor.
drop function public.complete_consent_connection(uuid, uuid, text, text, integer);
create function public.complete_consent_connection(
  p_state_hash text, p_actor uuid, p_subscription_ids text[], p_status_message text)
returns table (connection_id uuid, tenant_id text)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  tx private.azure_consent_transactions;
  conn public.cloud_connections;
  app_subs text[] := coalesce((select array_agg(distinct lower(s)) from unnest(p_subscription_ids) s), array[]::text[]);
begin
  delete from private.azure_consent_transactions t
   where t.state_hash = lower(p_state_hash) and t.user_id = p_actor
     and t.phase = 'consent' and t.expires_at > now()
  returning * into tx;
  if tx.id is null then
    raise exception 'The consent request is invalid or has expired' using errcode = '22023';
  end if;
  conn := private.lock_manageable_connection_for(tx.connection_id, p_actor);
  if conn.auth_method <> 'multi_tenant_consent' or conn.status <> 'pending'
     or conn.external_tenant_id is not null then
    raise exception 'This connection is not waiting for consent' using errcode = '22023';
  end if;
  if not (app_subs <@ tx.verified_subscription_ids) then
    -- CL001: application-defined SQLSTATE so the caller can tell this apart from 42501.
    raise exception 'The application can read subscriptions the verifying user cannot read'
      using errcode = 'CL001';
  end if;
  update public.cloud_connections
     set external_tenant_id = tx.tenant_id, status_message = p_status_message,
         last_validated_at = now(), consent_verified_at = now()
   where id = conn.id;
  insert into public.audit_logs (organization_id, actor_id, actor_label, action, target_type, target_id, client_id, metadata)
  values (conn.organization_id, p_actor,
          coalesce((select p.email from public.profiles p where p.id = p_actor), 'system'),
          'connection.validated', 'connection', conn.id::text, conn.client_id,
          jsonb_build_object('auth_method', 'multi_tenant_consent',
                             'subscriptions', cardinality(app_subs),
                             'tenant_id', tx.tenant_id,
                             'verified_by_object_id', tx.verified_subject));
  return query select conn.id, tx.tenant_id;
end;
$$;

revoke all on function public.azure_consent_begin(uuid, uuid, text, text) from public, anon, authenticated;
revoke all on function public.azure_consent_lookup(text, uuid) from public, anon, authenticated;
revoke all on function public.azure_consent_verified(text, uuid, text, text, text[], text) from public, anon, authenticated;
revoke all on function public.complete_consent_connection(text, uuid, text[], text) from public, anon, authenticated;
grant execute on function public.azure_consent_begin(uuid, uuid, text, text) to service_role;
grant execute on function public.azure_consent_lookup(text, uuid) to service_role;
grant execute on function public.azure_consent_verified(text, uuid, text, text, text[], text) to service_role;
grant execute on function public.complete_consent_connection(text, uuid, text[], text) to service_role;

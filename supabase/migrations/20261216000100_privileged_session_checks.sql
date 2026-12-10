-- R3a (A06-001, A06-003, A06-NV-1/2/5, IR-05; OD-07): privileged work only for a live session.
--
-- 1. Maximum session age on every plan (OD-07). Team/Pro projects end sessions after
--    `[auth.sessions] timebox`; the Free plan has no time-box. private.jwt_session_active() (the
--    Data API pre-request check and the avatar Storage policies) now also refuses a session
--    created more than private.session_max_age() ago, the same 7 days as the configured
--    time-box (tests/unit/session-max-age.test.ts keeps them equal). The Auth API itself is not
--    affected on Free: it still refreshes such a session, but no data is served with it.
-- 2. Service-role steps of the Azure consent flow (A06-001) are bound to the session that
--    started the transaction and re-check, inside their own transaction and with the session
--    row locked, that it is still live and aal2. A signed-out, expired, over-age or downgraded
--    session, or another session of the same user, cannot continue the flow.
-- 3. Demo reset (A06-003) no longer deletes with the secret key after claims-only checks:
--    public.reset_demo_workspace runs as the signed-in user (so the pre-request check applies)
--    and re-checks live session, ownership and demo status atomically before deleting.
-- 4. public.current_session(): the caller's live session id and its stored assurance level,
--    for server code that must confirm the session before secret-key work.
-- 5. Email change (OD-13, A10-002, A04-NV-3): when an account's email address changes, every
--    session created before the change stops receiving data (Data API and Storage). A trigger
--    records the time in private.session_cutoffs; nothing in the auth schema is modified. The
--    session that completes the change through the emailed link is new and keeps working, and
--    the app also asks Supabase Auth to sign the other sessions out (`signOut({ scope:
--    "others" })`) so their refresh tokens are revoked as well.

create function private.session_max_age()
returns interval
language sql
immutable
set search_path = ''
as $$ select interval '168 hours' $$;

comment on function private.session_max_age() is
  'Maximum session age enforced by the database on every plan (mirrors [auth.sessions] timebox).';

-- Sessions created before this time no longer receive data (email change, OD-13).
create table private.session_cutoffs (
  user_id uuid primary key references auth.users (id) on delete cascade,
  not_before timestamptz not null
);
revoke all on private.session_cutoffs from public, anon, authenticated;

create function private.record_email_change_cutoff()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into private.session_cutoffs (user_id, not_before)
  values (new.id, now())
  on conflict (user_id) do update set not_before = excluded.not_before;
  return new;
end;
$$;
revoke all on function private.record_email_change_cutoff() from public, anon, authenticated;

create trigger on_auth_user_email_changed_session_cutoff
  after update of email on auth.users
  for each row
  when (old.email is distinct from new.email and old.email is not null)
  execute function private.record_email_change_cutoff();

-- True when the session named by p_session_id belongs to p_user, has not ended, is younger
-- than the maximum age and (when p_require_aal2) is aal2. Security definer: reads auth.sessions.
create function private.session_live(p_session_id uuid, p_user uuid, p_require_aal2 boolean)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from auth.sessions s
     where s.id = p_session_id
       and s.user_id = p_user
       and (s.not_after is null or s.not_after > now())
       and s.created_at > now() - private.session_max_age()
       and not exists (select 1 from private.session_cutoffs c
                        where c.user_id = s.user_id and s.created_at < c.not_before)
       and (not p_require_aal2 or s.aal::text = 'aal2'));
$$;

-- The same, locking the session row until the caller's transaction ends, so a concurrent
-- sign-out waits for (or is ordered before) the privileged change. Raises session_ended.
create function private.lock_live_session(p_session_id uuid, p_user uuid, p_require_aal2 boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform 1 from auth.sessions s where s.id = p_session_id and s.user_id = p_user for share;
  if p_session_id is null or not private.session_live(p_session_id, p_user, p_require_aal2) then
    raise exception 'session_ended' using errcode = 'CL002',
      hint = 'The session has ended or no longer has the required assurance. Sign in again.';
  end if;
end;
$$;

revoke all on function private.session_max_age() from public, anon;
revoke all on function private.session_live(uuid, uuid, boolean) from public, anon, authenticated;
revoke all on function private.lock_live_session(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function private.session_max_age() to authenticated, service_role;
grant execute on function private.session_live(uuid, uuid, boolean) to service_role;
grant execute on function private.lock_live_session(uuid, uuid, boolean) to service_role;

-- Data API and Storage: the session must also be younger than the maximum age and created
-- after the account's last email change (body otherwise
-- unchanged from 20261212000100_mfa_session_security).
create or replace function private.jwt_session_active()
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  claims jsonb := auth.jwt();
  sid text := claims ->> 'session_id';
begin
  if coalesce(claims ->> 'role', '') <> 'authenticated' then
    return true;
  end if;
  if sid is null
     or sid !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return false;
  end if;
  return exists (
    select 1
      from auth.sessions s
     where s.id = sid::uuid
       and s.user_id = auth.uid()
       and (s.not_after is null or s.not_after > now())
       and s.created_at > now() - private.session_max_age()
       and not exists (select 1 from private.session_cutoffs c
                        where c.user_id = s.user_id and s.created_at < c.not_before)
       -- Removing an authenticator downgrades the session to aal1 at once; its aal2 tokens stop
       -- working here instead of at their expiry.
       and (coalesce(claims ->> 'aal', 'aal1') <> 'aal2' or s.aal::text = 'aal2')
  );
end;
$$;

-- The caller's live session (none when it has ended; the pre-request check refuses the request
-- before this runs in that case anyway).
create function public.current_session()
returns table (session_id uuid, aal text)
language sql
stable
security definer
set search_path = ''
as $$
  select s.id, coalesce(s.aal::text, 'aal1')
    from auth.sessions s
   where s.id::text = auth.jwt() ->> 'session_id'
     and private.session_live(s.id, (select auth.uid()), false);
$$;
revoke all on function public.current_session() from public, anon, authenticated;
grant execute on function public.current_session() to authenticated;

-- Consent transactions remember the session that started them.
alter table private.azure_consent_transactions add column session_id uuid;
-- Transactions started before this migration have no session and can no longer continue.
delete from private.azure_consent_transactions;
alter table private.azure_consent_transactions alter column session_id set not null;

drop function public.azure_consent_begin(uuid, uuid, text, text);
create function public.azure_consent_begin(
  p_connection_id uuid, p_actor uuid, p_state_hash text, p_nonce_hash text, p_session_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  conn public.cloud_connections;
begin
  perform private.lock_live_session(p_session_id, p_actor, true);
  conn := private.lock_manageable_connection_for(p_connection_id, p_actor);
  if conn.auth_method <> 'multi_tenant_consent' or conn.status <> 'pending'
     or conn.external_tenant_id is not null then
    raise exception 'This connection is not waiting for consent' using errcode = '22023';
  end if;
  delete from private.azure_consent_transactions
   where connection_id = conn.id or expires_at < now();
  insert into private.azure_consent_transactions
    (connection_id, user_id, session_id, phase, state_hash, nonce_hash, expires_at)
  values (conn.id, p_actor, p_session_id, 'sign_in', lower(p_state_hash), lower(p_nonce_hash),
          now() + interval '15 minutes');
end;
$$;

drop function public.azure_consent_lookup(text, uuid);
create function public.azure_consent_lookup(p_state_hash text, p_actor uuid, p_session_id uuid)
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
     and t.session_id = p_session_id
     and t.expires_at > now()
     and private.session_live(p_session_id, p_actor, true);
$$;

drop function public.azure_consent_verified(text, uuid, text, text, text[], text);
create function public.azure_consent_verified(
  p_state_hash text, p_actor uuid, p_tenant_id text, p_subject text,
  p_subscription_ids text[], p_next_state_hash text, p_session_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  tx private.azure_consent_transactions;
begin
  perform private.lock_live_session(p_session_id, p_actor, true);
  select * into tx from private.azure_consent_transactions
   where state_hash = lower(p_state_hash) and user_id = p_actor and session_id = p_session_id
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

drop function public.complete_consent_connection(text, uuid, text[], text);
create function public.complete_consent_connection(
  p_state_hash text, p_actor uuid, p_subscription_ids text[], p_status_message text,
  p_session_id uuid)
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
  perform private.lock_live_session(p_session_id, p_actor, true);
  delete from private.azure_consent_transactions t
   where t.state_hash = lower(p_state_hash) and t.user_id = p_actor
     and t.session_id = p_session_id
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

revoke all on function public.azure_consent_begin(uuid, uuid, text, text, uuid) from public, anon, authenticated;
revoke all on function public.azure_consent_lookup(text, uuid, uuid) from public, anon, authenticated;
revoke all on function public.azure_consent_verified(text, uuid, text, text, text[], text, uuid) from public, anon, authenticated;
revoke all on function public.complete_consent_connection(text, uuid, text[], text, uuid) from public, anon, authenticated;
grant execute on function public.azure_consent_begin(uuid, uuid, text, text, uuid) to service_role;
grant execute on function public.azure_consent_lookup(text, uuid, uuid) to service_role;
grant execute on function public.azure_consent_verified(text, uuid, text, text, text[], text, uuid) to service_role;
grant execute on function public.complete_consent_connection(text, uuid, text[], text, uuid) to service_role;

-- Demo reset as the signed-in user: live session (pre-request check, and re-checked here with
-- the session row locked), ownership and demo status, then the deletion, in one transaction.
create function public.reset_demo_workspace(p_org uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  sid uuid;
begin
  if uid is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  begin
    sid := (auth.jwt() ->> 'session_id')::uuid;
  exception when others then
    sid := null;
  end;
  perform private.lock_live_session(sid, uid, false);
  perform 1 from public.organizations o where o.id = p_org and o.is_demo for update;
  if not exists (
    select 1 from public.organization_members m
      join public.organizations o on o.id = m.organization_id
     where m.organization_id = p_org and m.user_id = uid and m.role = 'owner' and o.is_demo) then
    raise exception 'Only the owner of a demo workspace can reset it' using errcode = '42501';
  end if;
  delete from public.organizations where id = p_org and is_demo;
end;
$$;
revoke all on function public.reset_demo_workspace(uuid) from public, anon, authenticated;
grant execute on function public.reset_demo_workspace(uuid) to authenticated;

-- Phase 6: authentication hardening (docs/AUTH_HARDENING.md).
--
-- 1. private.security_events: authentication failures, throttling, rate-limit denials and
--    session revocations, without passwords, codes, tokens, email addresses or IP addresses.
-- 2. Supabase Auth hooks (Password Verification Attempt, MFA Verification Attempt): per-account
--    throttling stored in Postgres, so it holds across every Auth server instance (Supabase
--    Auth's own IP limits are kept in each instance's memory). Temporary, never permanent.
-- 3. Invitation creation is rate-limited in the database, so direct Data API inserts cannot
--    bypass the limit the invitation endpoint applied.
-- 4. public.revoke_my_session: sign out one specific session of the caller.
-- 5. Rate-limit denials are recorded; security events are kept for 90 days.

-- -----------------------------------------------------------------------------
-- Security events
-- -----------------------------------------------------------------------------
create table private.security_events (
  id bigint generated always as identity primary key,
  occurred_at timestamptz not null default now(),
  user_id uuid references auth.users (id) on delete cascade,
  kind text not null check (kind in (
    'password_failed', 'password_throttled', 'mfa_failed', 'mfa_throttled',
    'rate_limited', 'session_revoked')),
  -- Failures already followed by a successful verification no longer count towards throttling.
  cleared boolean not null default false,
  detail jsonb not null default '{}'::jsonb
    check (jsonb_typeof(detail) = 'object' and pg_column_size(detail) <= 512)
);
create index security_events_user_kind_idx
  on private.security_events (user_id, kind, occurred_at desc);
create index security_events_time_idx on private.security_events (occurred_at);
alter table private.security_events enable row level security;
revoke all on private.security_events from public, anon, authenticated;

-- Throttling thresholds (one place, read by the hooks and by pgTAP).
create function private.auth_throttle_policy()
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object(
    'password_max_failures', 10,
    'mfa_max_failures', 5,
    'window_seconds', 900);
$$;

-- -----------------------------------------------------------------------------
-- Password Verification Attempt hook
-- -----------------------------------------------------------------------------
-- Supabase Auth calls this after checking a password of an existing user and before answering.
-- After `password_max_failures` wrong passwords within the window the account's password
-- sign-in is paused until the oldest of those failures leaves the window (at most 15 minutes
-- after the last counted failure): every password, correct or not, is refused meanwhile, so
-- guessing cannot continue. Refusals during the pause are not counted, so an attacker cannot
-- extend it indefinitely without new failures, and the pause is never permanent.
-- The refusal uses Supabase Auth's own wording for a wrong password ("Invalid login
-- credentials", HTTP 400, invalid_credentials), so it does not reveal that the account exists.
create function private.password_verification_attempt(event jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (event ->> 'user_id')::uuid;
  valid boolean := coalesce((event ->> 'valid')::boolean, false);
  policy jsonb := private.auth_throttle_policy();
  failures integer;
begin
  if uid is null then
    return jsonb_build_object('decision', 'continue');
  end if;
  -- Serialize attempts per account so concurrent guesses cannot all pass the count.
  perform pg_advisory_xact_lock(hashtextextended('auth_password:' || uid::text, 0));
  select count(*) into failures
    from private.security_events
   where user_id = uid and kind = 'password_failed' and not cleared
     and occurred_at > now() - make_interval(secs => (policy ->> 'window_seconds')::int);
  if failures >= (policy ->> 'password_max_failures')::int then
    -- One record per minute is enough to see the pause in the activity list.
    if not exists (
      select 1 from private.security_events
       where user_id = uid and kind = 'password_throttled'
         and occurred_at > now() - interval '1 minute') then
      insert into private.security_events (user_id, kind, detail)
      values (uid, 'password_throttled', jsonb_build_object('failures', failures));
    end if;
    return jsonb_build_object(
      'decision', 'reject',
      'message', 'Invalid login credentials',
      'should_logout_user', false);
  end if;
  if valid then
    update private.security_events set cleared = true
     where user_id = uid and kind = 'password_failed' and not cleared;
  else
    insert into private.security_events (user_id, kind) values (uid, 'password_failed');
  end if;
  return jsonb_build_object('decision', 'continue');
end;
$$;

-- -----------------------------------------------------------------------------
-- MFA Verification Attempt hook
-- -----------------------------------------------------------------------------
-- Called after a TOTP code was checked. After `mfa_max_failures` wrong codes within the window
-- further codes are refused with 429 until the oldest counted failure leaves the window. The
-- session is kept (a "reject" decision would sign the user out everywhere), so a mistyping
-- user is not logged out; Supabase Auth's per-IP limit (15/minute) applies as well.
create function private.mfa_verification_attempt(event jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (event ->> 'user_id')::uuid;
  valid boolean := coalesce((event ->> 'valid')::boolean, false);
  policy jsonb := private.auth_throttle_policy();
  failures integer;
begin
  if uid is null then
    return jsonb_build_object('decision', 'continue');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('auth_mfa:' || uid::text, 0));
  select count(*) into failures
    from private.security_events
   where user_id = uid and kind = 'mfa_failed' and not cleared
     and occurred_at > now() - make_interval(secs => (policy ->> 'window_seconds')::int);
  if failures >= (policy ->> 'mfa_max_failures')::int then
    if not exists (
      select 1 from private.security_events
       where user_id = uid and kind = 'mfa_throttled'
         and occurred_at > now() - interval '1 minute') then
      insert into private.security_events (user_id, kind, detail)
      values (uid, 'mfa_throttled', jsonb_build_object('failures', failures));
    end if;
    return jsonb_build_object('error', jsonb_build_object(
      'http_code', 429,
      'message', 'Too many incorrect codes. Wait 15 minutes and try again.'));
  end if;
  if valid then
    update private.security_events set cleared = true
     where user_id = uid and kind = 'mfa_failed' and not cleared;
  else
    insert into private.security_events (user_id, kind, detail)
    values (uid, 'mfa_failed', jsonb_build_object('factor_type', left(event ->> 'factor_type', 16)));
  end if;
  return jsonb_build_object('decision', 'continue');
end;
$$;

-- Only Supabase Auth may call the hooks.
grant usage on schema private to supabase_auth_admin;
revoke all on function private.password_verification_attempt(jsonb) from public, anon, authenticated;
revoke all on function private.mfa_verification_attempt(jsonb) from public, anon, authenticated;
revoke all on function private.auth_throttle_policy() from public, anon, authenticated;
grant execute on function private.password_verification_attempt(jsonb) to supabase_auth_admin;
grant execute on function private.mfa_verification_attempt(jsonb) to supabase_auth_admin;

-- -----------------------------------------------------------------------------
-- Rate-limit denials become security events (the first denial of each window only)
-- -----------------------------------------------------------------------------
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
  if current_hits = p_limit + 1 then
    insert into private.security_events (user_id, kind, detail)
    values ((select auth.uid()), 'rate_limited',
            jsonb_build_object('action', left(split_part(p_key, ':', 1), 40), 'limit', p_limit,
                               'window_seconds', p_window_seconds));
  end if;
  return current_hits <= p_limit;
end;
$$;

-- -----------------------------------------------------------------------------
-- Invitation creation limits, enforced for every insert path
-- -----------------------------------------------------------------------------
-- 30 per inviter and 100 per organization per hour. Runs before RLS checks the row, but a
-- refused insert rolls the counters back with it, so only accepted invitations count.
create function private.invitation_rate_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.rate_limit_hit('invite_create:' || coalesce((select auth.uid())::text, 'service'), 30, 3600) then
    raise exception 'rate_limited' using errcode = '54000', hint = 'Too many invitations. Try again later.';
  end if;
  if not private.rate_limit_hit('invite_org:' || new.organization_id::text, 100, 3600) then
    raise exception 'rate_limited' using errcode = '54000', hint = 'Too many invitations. Try again later.';
  end if;
  return new;
end;
$$;
revoke all on function private.invitation_rate_limit() from public, anon, authenticated;

create trigger invitation_rate_limit
  before insert on public.organization_invitations
  for each row execute function private.invitation_rate_limit();

-- -----------------------------------------------------------------------------
-- Sign out one session
-- -----------------------------------------------------------------------------
-- Supabase Auth can only sign out the current session, all other sessions or all sessions.
-- Deleting the session row ends it: its refresh tokens are deleted with it (foreign key
-- cascade), so it cannot be refreshed, and public.check_request() / the Storage policies refuse
-- its still-unexpired access token at once. Only the caller's own sessions, never the current
-- one (that is an ordinary sign-out), and only at aal2 when two-step verification applies.
create function public.revoke_my_session(p_session_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
begin
  if uid is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;
  perform private.require_account_mfa();
  if p_session_id is null or p_session_id::text = coalesce(auth.jwt() ->> 'session_id', '') then
    raise exception 'current_session' using errcode = '22023',
      hint = 'Sign out to end the current session.';
  end if;
  delete from auth.sessions where id = p_session_id and user_id = uid;
  if not found then
    return false;
  end if;
  insert into private.security_events (user_id, kind) values (uid, 'session_revoked');
  return true;
end;
$$;
revoke all on function public.revoke_my_session(uuid) from public, anon;
grant execute on function public.revoke_my_session(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- Security activity: Supabase Auth audit events plus CloudLedger's own security events
-- -----------------------------------------------------------------------------
create or replace function public.my_security_activity(p_limit integer default 30)
returns table (occurred_at timestamptz, action text, ip text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  n integer := least(greatest(coalesce(p_limit, 30), 1), 100);
begin
  perform private.require_account_mfa();
  return query
    select * from (
      select a.created_at, a.payload ->> 'action', nullif(a.ip_address, '')
        from auth.audit_log_entries a
       where a.payload ->> 'actor_id' = (select auth.uid())::text
         and a.payload ->> 'action' in (
           'login', 'logout', 'user_signedup', 'user_modified', 'user_updated_password',
           'user_recovery_requested', 'user_reauthenticate_requested', 'factor_in_progress',
           'verification_attempted', 'factor_unenrolled', 'factor_deleted', 'identity_unlinked',
           'user_deleted')
         and a.created_at > now() - interval '90 days'
      union all
      select e.occurred_at, e.kind, null::text
        from private.security_events e
       where e.user_id = (select auth.uid())
         and e.kind in ('password_failed', 'password_throttled', 'mfa_failed', 'mfa_throttled',
                        'session_revoked')
         and e.occurred_at > now() - interval '90 days'
    ) activity (occurred_at, action, ip)
    order by 1 desc
    limit n;
end;
$$;
revoke all on function public.my_security_activity(integer) from public, anon;
grant execute on function public.my_security_activity(integer) to authenticated;

-- -----------------------------------------------------------------------------
-- Retention: security events are kept for 90 days
-- -----------------------------------------------------------------------------
create or replace function public.apply_retention()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  o record;
  totals jsonb := jsonb_build_object('metrics', 0, 'changes', 0, 'sync_events', 0, 'notifications', 0);
  failed uuid[] := array[]::uuid[];
  metrics_d integer;
  changes_d integer;
  events_d integer;
  notifications_d integer;
  n_metrics integer;
  n_changes integer;
  n_events integer;
  n_notifications integer;
begin
  for o in select id, settings from public.organizations order by id loop
    metrics_d := private.org_setting_int(o.settings, '{retention_days,metrics}', 7, 400);
    changes_d := private.org_setting_int(o.settings, '{retention_days,changes}', 30, 730);
    events_d := private.org_setting_int(o.settings, '{retention_days,sync_events}', 7, 365);
    notifications_d := private.org_setting_int(o.settings, '{retention_days,notifications}', 7, 365);
    if metrics_d is null or changes_d is null or events_d is null or notifications_d is null then
      failed := failed || o.id;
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
      totals := jsonb_build_object(
        'metrics', (totals ->> 'metrics')::int + n_metrics,
        'changes', (totals ->> 'changes')::int + n_changes,
        'sync_events', (totals ->> 'sync_events')::int + n_events,
        'notifications', (totals ->> 'notifications')::int + n_notifications);
    exception when others then
      failed := failed || o.id;
    end;
  end loop;
  delete from public.provider_activity_events where event_time < now() - interval '90 days';
  delete from private.security_events where occurred_at < now() - interval '90 days';
  return totals || jsonb_build_object('failed_organizations', to_jsonb(failed));
end;
$$;

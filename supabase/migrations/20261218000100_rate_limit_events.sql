-- R5 (A07-001, A07-002): invitation refusals are recorded durably, and account holders see
-- their own rate-limit events.
--
-- A07-001: the invitation limit trigger raised an exception, which rolled back the security
-- event it had just written (and the counter increment) together with the refused insert, so no
-- refusal was ever retained. PostgreSQL has no autonomous transactions, so the refusal now
-- happens without an exception: the BEFORE INSERT trigger returns no row. The insert is still
-- refused (nothing is stored), the counter increment of the refused attempt is undone in the
-- same statement (limits count accepted invitations only, exactly, under concurrency because
-- the counter row is locked), and one `rate_limited` event per limit and window commits with the
-- statement. Callers that RLS would refuse anyway (no `members.manage` in the organization, or
-- an `invited_by` other than themselves) are left to RLS: they touch no counter and learn
-- nothing about another organization's quota.
--
-- Callers see a refused insert as zero inserted rows instead of error 54000. The application
-- route asks for the inserted row and answers 429 when there is none.

-- One counted attempt against p_key. Returns true when it is within p_limit. A refused attempt
-- is not counted, and the first refusal per window records one `rate_limited` event.
create function private.rate_limit_try(p_key text, p_limit integer, p_window_seconds integer)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  w timestamptz := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  current_hits integer;
  first_refusal boolean;
begin
  insert into private.rate_limits (key, window_start, hits) values (p_key, w, 1)
  on conflict (key, window_start) do update set hits = private.rate_limits.hits + 1
  returning hits into current_hits;
  if current_hits <= p_limit then
    return true;
  end if;
  update private.rate_limits set hits = hits - 1 where key = p_key and window_start = w;
  -- A marker row makes the event once per key and window, even under concurrency.
  insert into private.rate_limits (key, window_start, hits) values ('refused:' || p_key, w, 1)
  on conflict (key, window_start) do nothing;
  get diagnostics current_hits = row_count;
  first_refusal := current_hits = 1;
  if first_refusal then
    insert into private.security_events (user_id, kind, detail)
    values ((select auth.uid()), 'rate_limited',
            jsonb_build_object('action', left(split_part(p_key, ':', 1), 40), 'limit', p_limit,
                               'window_seconds', p_window_seconds));
  end if;
  return false;
end;
$$;
revoke all on function private.rate_limit_try(text, integer, integer) from public, anon, authenticated;

create or replace function private.invitation_rate_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
begin
  -- Rows RLS will refuse are not counted (and reveal nothing about the quota).
  if uid is not null and (
       new.invited_by is distinct from uid
       or new.organization_id not in (select private.orgs_with_permission('members.manage'))) then
    return new;
  end if;
  if not private.rate_limit_try('invite_create:' || coalesce(uid::text, 'service'), 30, 3600) then
    return null;
  end if;
  if not private.rate_limit_try('invite_org:' || new.organization_id::text, 100, 3600) then
    -- The inviter's own attempt was counted above; this one was not accepted after all.
    update private.rate_limits
       set hits = hits - 1
     where key = 'invite_create:' || coalesce(uid::text, 'service')
       and window_start = to_timestamp(floor(extract(epoch from now()) / 3600) * 3600);
    return null;
  end if;
  return new;
end;
$$;
revoke all on function private.invitation_rate_limit() from public, anon, authenticated;

-- A07-002: rate-limit events are part of the account holder's security activity. The RPC
-- returns only the time and the event kind for the caller's own events (no detail, no IP).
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
                        'session_revoked', 'rate_limited')
         and e.occurred_at > now() - interval '90 days'
    ) activity (occurred_at, action, ip)
    order by 1 desc
    limit n;
end;
$$;
revoke all on function public.my_security_activity(integer) from public, anon;
grant execute on function public.my_security_activity(integer) to authenticated;

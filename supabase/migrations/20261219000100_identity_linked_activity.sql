-- R6 (R6-001): Supabase Auth v2.197.0 records `identity_linked` when it links a provider
-- identity automatically (same verified email; manual linking is off, OD-06), but sends the
-- identity-linked email only for manual linking. So the account holder was told nothing when,
-- for example, Google was added to their email/password account. The event is now part of the
-- account holder's Security activity. Only the time and the kind are returned, as before.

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
           'verification_attempted', 'factor_unenrolled', 'factor_deleted', 'identity_linked', 'identity_unlinked',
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

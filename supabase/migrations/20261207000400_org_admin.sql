-- Remediation B1-W4: organization administration and abuse resistance.
--
-- F-10  Concurrent owner removals/demotions could each see "another owner remains" and
--       together leave an organization without an owner. Owner-affecting changes are now
--       serialized per organization and the owner count is re-read after the lock.
-- F-22  organizations.settings was free-form JSON cast inside the global retention and
--       scheduling jobs, so one tenant's malformed value aborted the run for everyone.
--       Settings are now validated by a CHECK constraint (same bounds as the settings form),
--       existing values are repaired, and both maintenance functions read settings through a
--       non-raising accessor and isolate failures per organization.
-- F-21  accept_invitation raised on an invalid token, which rolled back the rate-limit hit
--       recorded at the start of the same transaction, so failed guesses were never counted.
--       Failures are now reported as an outcome instead of an exception, so the attempt
--       commits together with its rate-limit hit.

-- -----------------------------------------------------------------------------
-- F-10: serialize owner-affecting membership changes per organization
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
      -- Serialize with every other owner removal/demotion in this organization. The count
      -- below runs after the lock with a fresh snapshot, so it sees committed competitors.
      perform pg_advisory_xact_lock(
        hashtextextended('cloudledger.org_owners:' || old.organization_id::text, 0));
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
      perform pg_advisory_xact_lock(
        hashtextextended('cloudledger.org_owners:' || old.organization_id::text, 0));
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

-- -----------------------------------------------------------------------------
-- F-22: validated organization settings
-- -----------------------------------------------------------------------------

-- The integer at `p_path` when it is a whole JSON number within [p_min, p_max], else null.
-- Never raises, whatever the input.
create or replace function private.org_setting_int(p_settings jsonb, p_path text[], p_min integer, p_max integer)
returns integer
language plpgsql
immutable
set search_path = ''
as $$
declare
  v jsonb := p_settings #> p_path;
  n numeric;
begin
  if v is null or jsonb_typeof(v) <> 'number' then
    return null;
  end if;
  n := v::text::numeric;
  if n <> trunc(n) or n < p_min or n > p_max then
    return null;
  end if;
  return n::integer;
exception when others then
  return null;
end;
$$;

-- Bounds match src/lib/validation/settings.ts (dataSettingsSchema).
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
  if (select array_agg(k order by k) from jsonb_object_keys(p_settings) k)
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
    and private.org_setting_int(p_settings, '{retention_days,metrics}', 7, 400) is not null
    and private.org_setting_int(p_settings, '{retention_days,changes}', 30, 730) is not null
    and private.org_setting_int(p_settings, '{retention_days,sync_events}', 7, 365) is not null
    and private.org_setting_int(p_settings, '{retention_days,notifications}', 7, 365) is not null;
end;
$$;

-- CHECK constraints run with the caller's privileges.
grant execute on function
  private.org_setting_int(jsonb, text[], integer, integer),
  private.valid_org_settings(jsonb)
to authenticated, service_role;

-- Repair: keep every valid value, replace invalid or missing ones with the column default,
-- and drop unknown keys. Nothing reads unknown keys; the application already merged missing
-- values with these same defaults when displaying settings.
do $$
declare
  repaired integer;
begin
  with fixed as (
    select id,
      coalesce(private.org_setting_int(settings, '{sync_interval_hours}', 1, 168), 24) as sync_h,
      coalesce(private.org_setting_int(settings, '{stale_after_hours}', 2, 336), 48) as stale_h,
      coalesce(private.org_setting_int(settings, '{retention_days,metrics}', 7, 400), 30) as metrics,
      coalesce(private.org_setting_int(settings, '{retention_days,changes}', 30, 730), 180) as changes,
      coalesce(private.org_setting_int(settings, '{retention_days,sync_events}', 7, 365), 30) as sync_events,
      coalesce(private.org_setting_int(settings, '{retention_days,notifications}', 7, 365), 90) as notifications
    from public.organizations
    where not private.valid_org_settings(settings)
  )
  update public.organizations o
     set settings = jsonb_build_object(
       'sync_interval_hours', f.sync_h,
       'stale_after_hours', case when f.stale_h > f.sync_h then f.stale_h else least(336, greatest(48, f.sync_h + 1)) end,
       'retention_days', jsonb_build_object(
         'metrics', f.metrics, 'changes', f.changes,
         'sync_events', f.sync_events, 'notifications', f.notifications))
    from fixed f
   where o.id = f.id;
  get diagnostics repaired = row_count;
  if repaired > 0 then
    raise notice 'Repaired settings of % organization(s)', repaired;
  end if;
end;
$$;

alter table public.organizations
  add constraint organizations_settings_valid check (private.valid_org_settings(settings));

comment on column public.organizations.settings is
  'Sync interval, staleness threshold and retention periods. Shape and bounds enforced by organizations_settings_valid (private.valid_org_settings).';

-- Scheduling reads the interval through the non-raising accessor; a value that is somehow
-- unreadable falls back to the documented default instead of aborting every tenant.
create or replace function public.enqueue_scheduled_syncs()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  queued integer;
begin
  insert into public.sync_jobs (organization_id, client_id, connection_id, kind, trigger, priority)
  select c.organization_id, c.client_id, c.id, 'full', 'scheduled', 6
  from public.cloud_connections c
  join public.organizations o on o.id = c.organization_id
  where not c.is_synthetic
    and c.status in ('active', 'degraded')
    and (c.last_sync_at is null or c.last_sync_at < now()
         - make_interval(hours => coalesce(
             private.org_setting_int(o.settings, '{sync_interval_hours}', 1, 168), 24)))
  on conflict (connection_id, kind) where status in ('queued', 'running') do nothing;
  get diagnostics queued = row_count;
  return queued;
end;
$$;

-- Retention is applied per organization in its own subtransaction. An organization whose
-- retention settings cannot be read is skipped (nothing is deleted on a guessed period) and
-- reported in `failed_organizations`, together with any organization whose deletes failed.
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
  return totals || jsonb_build_object('failed_organizations', to_jsonb(failed));
end;
$$;

-- -----------------------------------------------------------------------------
-- F-21: failed invitation attempts count against the rate limit
-- -----------------------------------------------------------------------------
drop function public.accept_invitation(text);

-- Outcomes: accepted | invalid (unknown, revoked, used or expired) | wrong_account |
-- rate_limited. Only a missing session raises. Every authenticated attempt, successful or
-- not, records its rate-limit hit and commits it, because nothing after the hit raises.
create function public.accept_invitation(p_token text)
returns table (outcome text, organization_id uuid)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  uid uuid := (select auth.uid());
  user_email text;
  inv public.organization_invitations;
begin
  if uid is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if not private.rate_limit_hit('accept_invite:' || uid, 20, 3600) then
    return query select 'rate_limited'::text, null::uuid;
    return;
  end if;
  select lower(email) into user_email from auth.users where id = uid;
  select * into inv from public.organization_invitations
   where token_hash = encode(extensions.digest(coalesce(p_token, ''), 'sha256'), 'hex')
   for update;
  if not found or inv.revoked_at is not null or inv.accepted_at is not null or inv.expires_at < now() then
    return query select 'invalid'::text, null::uuid;
    return;
  end if;
  if inv.email <> user_email then
    return query select 'wrong_account'::text, null::uuid;
    return;
  end if;

  insert into public.organization_members (organization_id, user_id, role, client_access)
  values (inv.organization_id, uid, inv.role, inv.client_access)
  on conflict on constraint organization_members_pkey do nothing;

  insert into public.client_members (organization_id, client_id, user_id)
  select inv.organization_id, c.id, uid from public.clients c
  where c.organization_id = inv.organization_id and c.id = any (inv.client_ids)
  on conflict do nothing;

  update public.organization_invitations set accepted_at = now(), accepted_by = uid where id = inv.id;
  update public.profiles set default_organization_id = inv.organization_id
   where id = uid and default_organization_id is null;
  return query select 'accepted'::text, inv.organization_id;
end;
$$;

revoke all on function public.accept_invitation(text) from public, anon, authenticated;
grant execute on function public.accept_invitation(text) to authenticated;

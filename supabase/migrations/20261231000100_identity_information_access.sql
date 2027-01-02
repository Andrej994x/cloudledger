-- Who may read information derived from a directory (Graph usage audit, C-16 and L-07; owner
-- decision 2026-12-31: identity.view is required for identity counts and identity-derived information).
--
--   * Synchronization jobs are readable with connections.view. The numbers of rows, requests and
--     milliseconds per directory list therefore move from the job to public.directory_read_results,
--     which needs identity.view. A trigger keeps it that way, whichever worker writes the job.
--   * The events of a directory job (which can name numbers) need identity.view as well. The job, its
--     state and the reason of a failure stay readable for everybody who may see the connection.
--   * The name a customer gave to an API no longer stands in a connection's permission check.
--   * A notification follows the access of its reader today: whoever loses the client or the
--     permission no longer reads the title, the text or the link of what they once received.
--
-- Nothing is lost: numbers of earlier jobs are moved, not deleted.

begin;

lock table public.sync_jobs in exclusive mode;
do $$
begin
  if exists (select 1 from public.sync_jobs where status = 'running') then
    raise exception 'Identity access migration: a synchronization job is running; stop the worker first';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Numbers of a directory job
-- ---------------------------------------------------------------------------------------------
create table public.directory_read_results (
  job_id uuid not null references public.sync_jobs (id) on delete cascade deferrable initially deferred,
  capability text not null check (char_length(capability) <= 60),
  organization_id uuid not null,
  client_id uuid not null,
  connection_id uuid not null,
  -- Rows Microsoft returned; null when the list was not read.
  returned integer,
  requests integer,
  duration_ms integer,
  primary key (job_id, capability),
  foreign key (organization_id, client_id) references public.clients (organization_id, id) on delete cascade,
  foreign key (client_id, connection_id) references public.cloud_connections (client_id, id) on delete cascade
);
create index directory_read_results_connection_idx on public.directory_read_results (connection_id);
alter table public.directory_read_results enable row level security;
revoke all on public.directory_read_results from public, anon, authenticated;
grant select on public.directory_read_results to authenticated, service_role;
create policy directory_read_results_select on public.directory_read_results for select to authenticated
  using (client_id in (select private.accessible_client_ids('identity.view')));
comment on table public.directory_read_results is
  'Rows, requests and time per directory list of a job. Kept apart from sync_jobs, which is readable without identity.view.';

-- What a directory job must not carry: a number per list in its results and in its statistics.
create function private.without_directory_numbers(p_results jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select coalesce(jsonb_object_agg(e.key, case when jsonb_typeof(e.value) = 'object'
                                               then e.value - 'count' else e.value end), '{}'::jsonb)
    from jsonb_each(coalesce(p_results, '{}'::jsonb)) e;
$$;

create function private.directory_numbers(p_results jsonb, p_stats jsonb)
returns table (capability text, returned integer, requests integer, duration_ms integer)
language sql
immutable
set search_path = ''
as $$
  select c.cap,
         case when jsonb_typeof(p_results -> c.cap -> 'count') = 'number'
              then (p_results -> c.cap ->> 'count')::numeric::integer end,
         case when jsonb_typeof(p_stats -> ('requests_' || c.cap)) = 'number'
              then (p_stats ->> ('requests_' || c.cap))::numeric::integer end,
         case when jsonb_typeof(p_stats -> ('ms_' || c.cap)) = 'number'
              then (p_stats ->> ('ms_' || c.cap))::numeric::integer end
    from (select k as cap from jsonb_object_keys(coalesce(p_results, '{}'::jsonb)) k
           where k like 'directory\_%'
          union
          select regexp_replace(k, '^(requests|ms)_', '') from jsonb_object_keys(coalesce(p_stats, '{}'::jsonb)) k
           where k ~ '^(requests|ms)_directory_') c;
$$;

create function private.separate_directory_numbers()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.directory_read_results as t
         (job_id, capability, organization_id, client_id, connection_id, returned, requests, duration_ms)
  select new.id, n.capability, new.organization_id, new.client_id, new.connection_id,
         n.returned, n.requests, n.duration_ms
    from private.directory_numbers(new.capability_results, new.stats) n
   where n.returned is not null or n.requests is not null or n.duration_ms is not null
  on conflict (job_id, capability) do update
     set returned = coalesce(excluded.returned, t.returned),
         requests = coalesce(excluded.requests, t.requests),
         duration_ms = coalesce(excluded.duration_ms, t.duration_ms);
  new.capability_results := private.without_directory_numbers(new.capability_results);
  new.stats := coalesce((select jsonb_object_agg(e.key, e.value) from jsonb_each(new.stats) e
                          where e.key !~ '^(requests|ms)_directory_'), '{}'::jsonb);
  return new;
end;
$$;
revoke all on function private.without_directory_numbers(jsonb) from public, anon, authenticated;
revoke all on function private.directory_numbers(jsonb, jsonb) from public, anon, authenticated;
revoke all on function private.separate_directory_numbers() from public, anon, authenticated;

-- Earlier jobs: the numbers move, nothing else about them changes (no trigger, no new date).
insert into public.directory_read_results
       (job_id, capability, organization_id, client_id, connection_id, returned, requests, duration_ms)
select j.id, n.capability, j.organization_id, j.client_id, j.connection_id, n.returned, n.requests, n.duration_ms
  from public.sync_jobs j
  cross join lateral private.directory_numbers(j.capability_results, j.stats) n
 where j.kind = 'identity'
   and (n.returned is not null or n.requests is not null or n.duration_ms is not null);
alter table public.sync_jobs disable trigger user;
update public.sync_jobs j
   set capability_results = private.without_directory_numbers(j.capability_results),
       stats = coalesce((select jsonb_object_agg(e.key, e.value) from jsonb_each(j.stats) e
                          where e.key !~ '^(requests|ms)_directory_'), '{}'::jsonb)
 where j.kind = 'identity'
   and exists (select 1 from public.directory_read_results r where r.job_id = j.id);
alter table public.sync_jobs enable trigger user;

create trigger sync_jobs_directory_numbers before insert or update of capability_results, stats
  on public.sync_jobs for each row when (new.kind = 'identity')
  execute function private.separate_directory_numbers();

drop policy sync_job_events_select on public.sync_job_events;
create policy sync_job_events_select on public.sync_job_events for select to authenticated
  using (exists (
    select 1 from public.sync_jobs j
     where j.id = job_id
       and j.client_id in (select private.accessible_client_ids('connections.view'))
       and (j.kind <> 'identity'
            or j.client_id in (select private.accessible_client_ids('identity.view')))));

-- ---------------------------------------------------------------------------------------------
-- Names of the customer's APIs in the permission check
-- ---------------------------------------------------------------------------------------------
create function private.permission_check_without_names(p_check jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case when jsonb_typeof(p_check -> 'unclear') is distinct from 'array' then p_check
    else p_check || jsonb_build_object('unclear', coalesce((
      select jsonb_agg(to_jsonb(
               case when u.v !~ '^A permission of ' then u.v
                    else 'A permission of another API'
                         || coalesce(' ' || substring(u.v from '\(same id as Microsoft Graph''s [A-Za-z0-9.\-]+\)$'), '')
               end) order by u.n)
        from jsonb_array_elements_text(p_check -> 'unclear') with ordinality u(v, n)), '[]'::jsonb)) end;
$$;
revoke all on function private.permission_check_without_names(jsonb) from public, anon, authenticated;

create function private.keep_permission_check_unnamed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.permission_check := private.permission_check_without_names(new.permission_check);
  return new;
end;
$$;
revoke all on function private.keep_permission_check_unnamed() from public, anon, authenticated;

alter table public.cloud_connections disable trigger user;
update public.cloud_connections c
   set permission_check = private.permission_check_without_names(c.permission_check)
 where c.permission_check is not null
   and c.permission_check is distinct from private.permission_check_without_names(c.permission_check);
alter table public.cloud_connections enable trigger user;
create trigger cloud_connections_permission_names before insert or update of permission_check
  on public.cloud_connections for each row when (new.permission_check is not null)
  execute function private.keep_permission_check_unnamed();

-- ---------------------------------------------------------------------------------------------
-- Notifications follow the reader's access today (L-07)
-- ---------------------------------------------------------------------------------------------
-- The permission the notice was sent under. Null for a category that is not known.
alter table public.notifications add column permission text check (char_length(permission) <= 60);
create function private.notification_permission(p_category text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_category
    when 'budget_threshold' then 'costs.view'
    when 'cost_anomaly' then 'costs.view'
    when 'security_finding' then 'security.view'
    when 'resource_health' then 'monitoring.view'
    when 'monitor_alert' then 'monitoring.view'
    when 'infrastructure_change' then 'changes.view'
    when 'recommendation' then 'recommendations.view'
    when 'sync_failed' then 'connections.view'
    when 'credential_expiring' then 'connections.view'
    when 'app_credential_expiry' then 'identity.view'
    when 'identity_alert' then 'identity.view'
  end;
$$;
alter table public.notifications disable trigger user;
update public.notifications n set permission = private.notification_permission(n.category);
alter table public.notifications enable trigger user;

create function private.set_notification_permission()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.permission := coalesce(new.permission, private.notification_permission(new.category), 'notifications.view');
  return new;
end;
$$;
create trigger notifications_permission before insert on public.notifications
  for each row execute function private.set_notification_permission();
revoke all on function private.notification_permission(text) from public, anon, authenticated;
revoke all on function private.set_notification_permission() from public, anon, authenticated;

-- What the signed-in user may read now: every permission in every client, and for records of a
-- whole organization every permission of a member who has access to all of its clients.
create function private.notification_scopes()
returns table (organization_id uuid, client_id uuid, permission text)
language sql
stable
security definer
set search_path = ''
as $$
  with mine as (
    select m.organization_id, m.user_id, m.client_access, p.permission
      from public.organization_members m
      cross join lateral unnest(private.role_permissions(m.role)) p(permission)
     where m.user_id = (select auth.uid()) and private.mfa_satisfied(m.organization_id)
  )
  select m.organization_id, null::uuid, m.permission from mine m where m.client_access = 'all'
  union all
  select m.organization_id, c.id, m.permission
    from mine m join public.clients c on c.organization_id = m.organization_id
   where m.client_access = 'all'
      or exists (select 1 from public.client_members cm
                  where cm.client_id = c.id and cm.user_id = m.user_id);
$$;
revoke all on function private.notification_scopes() from public, anon;
grant execute on function private.notification_scopes() to authenticated;

alter policy notifications_select on public.notifications
  using (user_id = (select auth.uid())
         and organization_id in (select private.orgs_with_permission('notifications.view'))
         and case when client_id is null
             then (organization_id, coalesce(permission, 'notifications.view')) in
                  (select s.organization_id, s.permission from private.notification_scopes() s where s.client_id is null)
             else (client_id, coalesce(permission, 'notifications.view')) in
                  (select s.client_id, s.permission from private.notification_scopes() s where s.client_id is not null) end);

-- The permission a notice is sent under is stored with it.
create or replace function private.notify(
  p_org uuid, p_client uuid, p_category text, p_severity text, p_title text, p_body text,
  p_link text, p_dedupe_key text, p_permission text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  inserted integer;
begin
  insert into public.notifications (organization_id, client_id, user_id, category, severity, title, body, link_path, dedupe_key, permission)
  select p_org, p_client, m.user_id, p_category, p_severity, p_title, p_body, p_link, p_dedupe_key, p_permission
  from public.organization_members m
  where m.organization_id = p_org
    and private.notification_recipient_ok(p_org, p_client, m.user_id, p_permission)
    and coalesce((select np.in_app from public.notification_preferences np
                  where np.user_id = m.user_id and np.organization_id = p_org and np.category = p_category), true)
  on conflict (user_id, organization_id, dedupe_key) do nothing;
  get diagnostics inserted = row_count;

  insert into private.notification_email_outbox (organization_id, client_id, user_id, category,
    severity, title, body, link_path, dedupe_key, permission)
  select p_org, p_client, m.user_id, p_category, p_severity, p_title, nullif(p_body, ''), p_link,
         p_dedupe_key, p_permission
  from public.organization_members m
  where m.organization_id = p_org
    and private.notification_recipient_ok(p_org, p_client, m.user_id, p_permission)
    and coalesce((select np.email from public.notification_preferences np
                  where np.user_id = m.user_id and np.organization_id = p_org and np.category = p_category), false)
  on conflict (user_id, organization_id, dedupe_key) do nothing;
  return inserted;
end;
$$;

commit;

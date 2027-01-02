-- Several Microsoft Entra directories for one client (owner request 2026-12-25;
-- docs/progress/MICROSOFT_GRAPH_CORE_PLAN.md 3.10).
--
-- The schema already allows it: every Microsoft Graph connection is one directory with its own
-- secret, jobs, status, data and notices, and a client can have several (one per tenant). Two
-- functions still assumed one directory:
--   * the controlled (scoped) synchronization refused a Graph connection as soon as the
--     organization had another one;
--   * the notices about application credentials did not say which directory they are about.
-- Only these two function bodies change. No table, row, job, policy or grant is changed.

begin;

-- ---------------------------------------------------------------------------------------------
-- Controlled (scoped) synchronization
-- ---------------------------------------------------------------------------------------------
-- Azure is unchanged: an Azure job also writes records of the whole client, so its connection must
-- be the only Azure one in its client and organization, now and in the audit trail. A Microsoft
-- Graph job writes only rows of its own connection and tenant (sync_stage_rows,
-- sync_commit_directory and the foreign keys to (connection, organization, client) and
-- directory_objects enforce it), so further directories are no risk. Its own creation must still
-- be recorded, and no connection can join the organization while a scoped job runs.
create or replace function private.scoped_worker_connection(p_connection_id uuid)
returns public.cloud_connections
language plpgsql
stable
set search_path = ''
as $$
declare
  c public.cloud_connections;
begin
  if p_connection_id is null then
    raise exception 'scoped worker: a connection scope is required' using errcode = '22004';
  end if;
  select * into c from public.cloud_connections where id = p_connection_id;
  if not found then
    raise exception 'scoped worker: the scoped connection does not exist' using errcode = 'P0002';
  end if;
  if c.is_synthetic or c.auth_method = 'synthetic' then
    raise exception 'scoped worker: synthetic connections are never synchronized'
      using errcode = '22023';
  end if;
  if c.provider <> 'microsoft_graph' and exists (
             select 1 from public.cloud_connections o
              where o.id <> c.id and o.provider = c.provider
                and (o.client_id = c.client_id or o.organization_id = c.organization_id)) then
    raise exception 'scoped worker: the scoped connection must be the only connection of its provider in its client and organization'
      using errcode = '55000';
  end if;
  if not exists (select 1 from public.audit_logs a
                  where a.organization_id = c.organization_id
                    and a.action = 'connection.created' and a.target_id = c.id::text
                    and coalesce(a.metadata ->> 'provider', 'azure') = c.provider)
     or c.provider <> 'microsoft_graph' and exists (
                select 1 from public.audit_logs a
                 where a.organization_id = c.organization_id
                   and coalesce(a.metadata ->> 'provider', 'azure') = c.provider
                   and (a.action = 'connection.deleted'
                        or (a.action = 'connection.created' and a.target_id <> c.id::text))) then
    raise exception 'scoped worker: the organization''s data cannot be attributed to the scoped connection alone (another connection of the same provider existed there, or its creation is not recorded)'
      using errcode = '55000';
  end if;
  return c;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Notices about application credentials
-- ---------------------------------------------------------------------------------------------
-- As before, plus the name of the directory in the text and a link that opens that directory (and
-- the list the application is in). Who is notified, when and how often does not change.
create or replace function private.notify_directory_credentials(p_connection_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  conn public.cloud_connections;
  days integer;
  fresh text[] := '{}'::text[];
  known text[] := '{}'::text[];
  t text;
  cap text;
  summary_apps integer := 0;
  sent integer := 0;
  due jsonb;
  r record;
  link text;
  view text;
begin
  perform pg_advisory_xact_lock(hashtextextended('credential-notices|' || p_connection_id, 0));
  select * into conn from public.cloud_connections where id = p_connection_id;
  if not found or conn.provider <> 'microsoft_graph' or conn.is_synthetic or conn.status = 'disabled' then
    return 0;
  end if;
  days := private.credential_alert_days(conn.organization_id);
  link := 'connection=' || conn.id;
  foreach t in array array['application', 'service_principal'] loop
    cap := case t when 'application' then 'directory_applications' else 'directory_service_principals' end;
    -- Only dates from a complete read are ever announced.
    continue when private.try_timestamptz(conn.capabilities -> cap ->> 'lastCompleteAt') is null;
    if exists (select 1 from private.credential_notice_baselines b
                where b.connection_id = conn.id and b.object_type = t) then
      known := known || t;
    else
      fresh := fresh || t;
      insert into private.credential_notice_baselines (connection_id, object_type) values (conn.id, t);
    end if;
  end loop;

  select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) into due
    from (
      select coalesce(o.app_id, o.object_id) app_key, o.display_name app_name, k.object_type,
             k.object_type || ':' || k.object_id || ':' || k.kind || ':' || k.credential_key subject,
             k.end_at, private.credential_stage(k.end_at) stage, k.last_seen_at seen,
             k.last_seen_at >= o.last_seen_at confirmed
        from public.directory_credentials k
        join public.directory_objects o on o.connection_id = k.connection_id
         and o.object_type = k.object_type and o.object_id = k.object_id
       where k.connection_id = conn.id and k.object_type = any (fresh || known)
         and k.not_returned_since is null and o.not_returned_since is null
         and not k.renewed_by_microsoft
         and k.end_at <= now() + make_interval(days => days)
         and k.end_at >= now() - make_interval(days => days)) x
   where not exists (
     select 1 from private.credential_notices n
      where n.connection_id = conn.id and n.subject = x.subject and n.end_at = x.end_at
        and n.stage = x.stage);
  -- The stage reached, and every stage before it, is settled.
  insert into private.credential_notices (connection_id, subject, end_at, stage)
  select conn.id, d.subject, d.end_at, s.stage
    from jsonb_to_recordset(due) d(subject text, end_at timestamptz, stage text)
    cross join (values ('first', 1), ('week', 2), ('expired', 3)) s(stage, n)
   where s.n <= case d.stage when 'first' then 1 when 'week' then 2 else 3 end
  on conflict do nothing;

  select count(distinct d.app_key) into summary_apps
    from jsonb_to_recordset(due) d(app_key text, object_type text)
   where d.object_type = any (fresh);
  if summary_apps > 0 then
    -- Credentials of both lists: the overview of the directory shows them together.
    select case when bool_and(d.object_type = 'service_principal') then 'tab=applications&view=enterprise&'
                when bool_or(d.object_type = 'service_principal') then '' else 'tab=applications&' end into view
      from jsonb_to_recordset(due) d(object_type text) where d.object_type = any (fresh);
    sent := sent + private.notify(conn.organization_id, conn.client_id, 'app_credential_expiry', 'info',
      left(case when summary_apps = 1 then '1 application has a credential that expired or expires soon'
                else summary_apps || ' applications have credentials that expired or expire soon' end, 200),
      left('First read of ' || conn.display_name || '. Counted: credentials that expire within ' || days
           || ' days or expired in the last ' || days || ' days, by the dates Microsoft returned.', 1000),
      '/identity?' || view || link,
      'app-credentials:first:' || conn.id || ':' || array_to_string(fresh, '+'), 'identity.view');
  end if;

  for r in
    select d.app_key, max(d.app_name) app_name, d.stage, min(d.end_at) end_at, count(*) n, min(d.seen) seen,
           bool_and(d.confirmed) confirmed,
           case when bool_and(d.object_type = 'service_principal') then 'tab=applications&view=enterprise&'
                when bool_or(d.object_type = 'service_principal') then '' else 'tab=applications&' end target
      from jsonb_to_recordset(due) d(app_key text, app_name text, object_type text, stage text,
                                     end_at timestamptz, seen timestamptz, confirmed boolean)
     where d.object_type = any (known)
     group by d.app_key, d.stage
     order by min(d.end_at), d.app_key
  loop
    sent := sent + private.notify(conn.organization_id, conn.client_id, 'app_credential_expiry', 'info',
      left(coalesce(left(r.app_name, 120), 'An application') || ': '
           || case when r.n = 1 then 'a credential ' else r.n || ' credentials ' end
           || case r.stage when 'expired' then case when r.n = 1 then 'has expired' else 'have expired' end
                           when 'week' then case when r.n = 1 then 'expires within 7 days' else 'expire within 7 days' end
                           else case when r.n = 1 then 'expires' else 'expire' end || ' within ' || days || ' days' end, 200),
      left('Directory: ' || conn.display_name || '. Microsoft returned ' || to_char(r.end_at at time zone 'UTC', 'DD Mon YYYY HH24:MI')
           || ' UTC as the ' || case when r.n = 1 then '' else 'earliest ' end || 'end date ('
           || case when r.confirmed then 'last complete read ' else 'last returned ' end
           || to_char(r.seen at time zone 'UTC', 'DD Mon YYYY HH24:MI') || ' UTC).'
           || case when r.confirmed then ''
                   else ' The latest read left out this list, so whether the date still applies is not known.' end, 1000),
      '/identity?' || r.target || link,
      'app-credential:' || conn.id || ':' || r.app_key || ':' || r.stage || ':'
        || extract(epoch from r.end_at)::bigint, 'identity.view');
  end loop;
  return sent;
end;
$$;

commit;

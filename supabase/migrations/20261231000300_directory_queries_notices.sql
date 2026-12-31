-- Reading relations, checks and history of a directory; notices that open the application they name;
-- identity reports of one directory (owner approval 2026-12-31).
--
-- Every function that returns directory data is security invoker: row-level security (identity.view in
-- the client) decides, as for the tables. No row is changed by this migration.

begin;

-- ---------------------------------------------------------------------------------------------
-- What an object is, from identifiers Microsoft documents
-- ---------------------------------------------------------------------------------------------
-- Where an application comes from (F-05). By appOwnerOrganizationId only, never by a name:
--   tenant     its registration belongs to this tenant, or it is a managed identity of an Azure resource
--   microsoft  its registration belongs to one of the two tenants Microsoft documents as its own
--   external   its registration belongs to another tenant (not a finding by itself)
--   unknown    Microsoft returned no owner
create function private.directory_origin(p_type text, p_sub_type text, p_properties jsonb, p_tenant text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_type not in ('application', 'service_principal') then null
    when p_type = 'application' or p_sub_type = 'ManagedIdentity' then 'tenant'
    when p_properties ->> 'appOwnerOrganizationId' is null then 'unknown'
    when lower(p_properties ->> 'appOwnerOrganizationId') = lower(p_tenant) then 'tenant'
    when lower(p_properties ->> 'appOwnerOrganizationId') in
         ('f8cdef31-a31e-4b4a-93e4-5f571e91255a', '72f988bf-86f1-41af-91ab-2d7cd011db47') then 'microsoft'
    else 'external' end;
$$;
-- Microsoft's type of an owner or member as a list of this directory.
create function private.directory_type(p_target text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_target when 'servicePrincipal' then 'service_principal' when 'user' then 'user'
                       when 'group' then 'group' when 'application' then 'application' end;
$$;
revoke all on function private.directory_origin(text, text, jsonb, text) from public, anon;
revoke all on function private.directory_type(text) from public, anon;
grant execute on function private.directory_origin(text, text, jsonb, text) to authenticated;
grant execute on function private.directory_type(text) to authenticated;

-- High-impact permissions granted to one enterprise application, by name.
create function private.high_impact_of(p_connection uuid, p_object text)
returns text[]
language sql
stable
set search_path = ''
as $$
  select array_agg(h.value order by h.value)
    from public.directory_links l
    join private.high_impact_permissions() h on h.permission_id = l.details ->> 'roleId'
    join public.directory_objects api on api.connection_id = l.connection_id
     and api.object_type = 'service_principal' and api.object_id = l.target_id
     and api.app_id = private.graph_application_id()
   where l.connection_id = p_connection and l.object_id = p_object and l.relation = 'granted_permission';
$$;
revoke all on function private.high_impact_of(uuid, text) from public, anon;
grant execute on function private.high_impact_of(uuid, text) to authenticated;

-- One object as every list and detail view shows it.
create function private.directory_row(o public.directory_objects)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select (to_jsonb(o) - 'organization_id' - 'created_at' - 'updated_at' - 'secrets_read_at' - 'certificates_read_at')
    || jsonb_build_object(
      'origin', private.directory_origin(o.object_type, o.sub_type, o.properties, o.tenant_id),
      'credentials', coalesce((
        select jsonb_agg(jsonb_build_object('kind', k.kind, 'key_id', k.key_id,
                 'display_name', k.display_name, 'usage', k.usage, 'start_at', k.start_at,
                 'end_at', k.end_at, 'renewed_by_microsoft', k.renewed_by_microsoft,
                 'not_returned_since', k.not_returned_since)
                 order by k.end_at nulls last, k.credential_key)
          from public.directory_credentials k
         where k.connection_id = o.connection_id and k.object_type = o.object_type
           and k.object_id = o.object_id
           and (k.not_returned_since is null or o.not_returned_since is not null)), '[]'::jsonb),
      'reads', coalesce((
        select jsonb_object_agg(r.relation, jsonb_strip_nulls(jsonb_build_object('state', r.state,
                 'reason', r.reason, 'links', r.links, 'read_at', r.read_at, 'checked_at', r.checked_at)))
          from public.directory_link_reads r
         where r.connection_id = o.connection_id and r.object_id = o.object_id
           and r.object_type = o.object_type), '{}'::jsonb),
      'high_impact', case when o.object_type = 'service_principal'
        then coalesce(to_jsonb(private.high_impact_of(o.connection_id, o.object_id)), '[]'::jsonb)
        else '[]'::jsonb end);
$$;
revoke all on function private.directory_row(public.directory_objects) from public, anon;
grant execute on function private.directory_row(public.directory_objects) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Lists
-- ---------------------------------------------------------------------------------------------
create or replace function public.directory_summary(p_org uuid, p_client uuid default null)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_object_agg(c.id, jsonb_build_object(
      'users', coalesce(n.users, 0), 'groups', coalesce(n.groups, 0),
      'applications', coalesce(n.applications, 0),
      'service_principals', coalesce(n.service_principals, 0))), '{}'::jsonb)
    from public.cloud_connections c
    left join lateral (
      select count(*) filter (where o.object_type = 'user') users,
             count(*) filter (where o.object_type = 'group') groups,
             count(*) filter (where o.object_type = 'application') applications,
             count(*) filter (where o.object_type = 'service_principal') service_principals
        from public.directory_objects o
       where o.connection_id = c.id and o.not_returned_since is null) n on true
   where c.organization_id = p_org and c.provider = 'microsoft_graph'
     and (p_client is null or c.client_id = p_client)
     and c.client_id in (select private.accessible_client_ids('identity.view'));
$$;
create index directory_objects_current_idx on public.directory_objects (connection_id, object_type)
  where not_returned_since is null;

-- One page of one list of one connection. `total` counts the rows that match. Only names and ids are
-- collected for the whole list; the rest is read for the page.
create or replace function public.directory_search(
  p_connection uuid, p_type text, p_query text default null, p_filter text default null,
  p_limit integer default 50, p_offset integer default 0)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  q text := lower(nullif(btrim(p_query), ''));
  f text := coalesce(nullif(p_filter, ''), 'returned');
  owners text := case p_type when 'application' then 'application_owner' else 'service_principal_owner' end;
  v_org uuid;
  v_tenant text;
  days integer;
  result jsonb;
begin
  if p_type is null or p_type not in ('user', 'group', 'application', 'service_principal') then
    raise exception 'Unknown directory list' using errcode = '22023';
  end if;
  if f not in ('returned', 'not_returned', 'missing', 'expired', 'expiring', 'not_yet_valid', 'no_end_date',
               'no_valid_credential', 'no_credentials', 'credentials_not_returned', 'security', 'microsoft365',
               'mail_enabled', 'dynamic', 'no_members', 'members_incomplete', 'managed_identity',
               'no_owner', 'one_owner', 'several_owners', 'owners_unknown', 'high_impact', 'federated',
               'origin_tenant', 'origin_microsoft', 'origin_external', 'origin_unknown', 'registered_here',
               'other_organizations', 'sign_in_disabled') then
    raise exception 'Unknown directory filter' using errcode = '22023';
  end if;
  if char_length(coalesce(q, '')) > 200 then
    raise exception 'The search text is too long' using errcode = '22023';
  end if;
  select c.organization_id, lower(c.external_tenant_id) into v_org, v_tenant from public.cloud_connections c
   where c.id = p_connection and c.provider = 'microsoft_graph'
     and c.client_id in (select private.accessible_client_ids('identity.view'));
  if v_org is null then
    return null;
  end if;
  days := private.credential_alert_days(v_org);
  with matched as materialized (
    select o.id, lower(o.display_name) sort_name, o.object_id
      from public.directory_objects o
     where o.connection_id = p_connection and o.object_type = p_type
       and (f = 'not_returned') = (o.not_returned_since is not null)
       and (q is null
            or strpos(lower(coalesce(o.display_name, '')), q) > 0
            or strpos(lower(coalesce(o.user_principal_name, '')), q) > 0
            or strpos(lower(coalesce(o.mail, '')), q) > 0
            or o.object_id = q or o.app_id = q)
       and case f
         when 'missing' then o.missing_since is not null
         when 'security' then o.properties -> 'securityEnabled' = 'true'::jsonb
         when 'mail_enabled' then o.properties -> 'mailEnabled' = 'true'::jsonb
         when 'microsoft365' then o.properties -> 'groupTypes' ? 'Unified'
         when 'dynamic' then o.properties -> 'groupTypes' ? 'DynamicMembership'
         when 'managed_identity' then o.sub_type = 'ManagedIdentity'
         when 'sign_in_disabled' then o.properties -> 'accountEnabled' = 'false'::jsonb
         -- Microsoft's values for "accounts of other organizations can sign in".
         when 'other_organizations' then o.properties ->> 'signInAudience' in
              ('AzureADMultipleOrgs', 'AzureADandPersonalMicrosoftAccount', 'PersonalMicrosoftAccount')
         when 'origin_tenant' then private.directory_origin(p_type, o.sub_type, o.properties, v_tenant) = 'tenant'
         when 'origin_microsoft' then private.directory_origin(p_type, o.sub_type, o.properties, v_tenant) = 'microsoft'
         when 'origin_external' then private.directory_origin(p_type, o.sub_type, o.properties, v_tenant) = 'external'
         when 'origin_unknown' then private.directory_origin(p_type, o.sub_type, o.properties, v_tenant) = 'unknown'
         when 'registered_here' then lower(o.properties ->> 'appOwnerOrganizationId') = v_tenant
         -- One question for the whole list, not one for each application.
         when 'high_impact' then o.object_id in (select l.object_id from public.directory_links l
                            join private.high_impact_permissions() h on h.permission_id = l.details ->> 'roleId'
                            join public.directory_objects api on api.connection_id = l.connection_id
                             and api.object_type = 'service_principal' and api.object_id = l.target_id
                             and api.app_id = private.graph_application_id()
                            where l.connection_id = p_connection and l.relation = 'granted_permission')
         when 'federated' then exists (select 1 from public.directory_links l
                            where l.connection_id = o.connection_id and l.object_id = o.object_id
                              and l.relation = 'federated_credential')
         -- "No owner" and "one owner" only after a complete answer for this very object.
         when 'no_owner' then exists (select 1 from public.directory_link_reads r
                            where r.connection_id = o.connection_id and r.object_id = o.object_id
                              and r.relation = owners and r.state = 'complete' and r.links = 0)
         when 'one_owner' then exists (select 1 from public.directory_link_reads r
                            where r.connection_id = o.connection_id and r.object_id = o.object_id
                              and r.relation = owners and r.state = 'complete' and r.links = 1)
         when 'several_owners' then exists (select 1 from public.directory_link_reads r
                            where r.connection_id = o.connection_id and r.object_id = o.object_id
                              and r.relation = owners and r.links > 1)
         when 'owners_unknown' then not exists (select 1 from public.directory_link_reads r
                            where r.connection_id = o.connection_id and r.object_id = o.object_id
                              and r.relation = owners and r.state = 'complete')
         when 'no_members' then exists (select 1 from public.directory_link_reads r
                            where r.connection_id = o.connection_id and r.object_id = o.object_id
                              and r.relation = 'group_member' and r.state = 'complete' and r.links = 0)
         when 'members_incomplete' then not exists (select 1 from public.directory_link_reads r
                            where r.connection_id = o.connection_id and r.object_id = o.object_id
                              and r.relation = 'group_member' and r.state = 'complete')
         when 'no_credentials' then
           o.properties -> 'secretsReturned' = 'true'::jsonb
           and o.properties -> 'certificatesReturned' = 'true'::jsonb
           and not exists (select 1 from public.directory_credentials k
                            where k.connection_id = o.connection_id and k.object_type = o.object_type
                              and k.object_id = o.object_id and k.not_returned_since is null)
         when 'credentials_not_returned' then
           not (coalesce(o.properties -> 'secretsReturned' = 'true'::jsonb, false)
                and coalesce(o.properties -> 'certificatesReturned' = 'true'::jsonb, false))
         when 'expired' then exists (select 1 from public.directory_credentials k
                            where k.connection_id = o.connection_id and k.object_type = o.object_type
                              and k.object_id = o.object_id and k.not_returned_since is null
                              and not k.renewed_by_microsoft and k.end_at <= now())
         when 'expiring' then exists (select 1 from public.directory_credentials k
                            where k.connection_id = o.connection_id and k.object_type = o.object_type
                              and k.object_id = o.object_id and k.not_returned_since is null
                              and not k.renewed_by_microsoft and k.end_at > now()
                              and k.end_at <= now() + make_interval(days => days))
         when 'not_yet_valid' then exists (select 1 from public.directory_credentials k
                            where k.connection_id = o.connection_id and k.object_type = o.object_type
                              and k.object_id = o.object_id and k.not_returned_since is null
                              and k.start_at > now())
         -- Has credentials, both lists were returned, and by their dates none is valid now.
         when 'no_valid_credential' then
           o.properties -> 'secretsReturned' = 'true'::jsonb
           and o.properties -> 'certificatesReturned' = 'true'::jsonb
           and (select count(*) > 0 and bool_and(coalesce(k.end_at <= now(), false) or coalesce(k.start_at > now(), false))
                       and not bool_or(k.renewed_by_microsoft)
                  from public.directory_credentials k
                 where k.connection_id = o.connection_id and k.object_type = o.object_type
                   and k.object_id = o.object_id and k.not_returned_since is null)
         when 'no_end_date' then exists (select 1 from public.directory_credentials k
                            where k.connection_id = o.connection_id and k.object_type = o.object_type
                              and k.object_id = o.object_id and k.not_returned_since is null
                              and k.end_at is null)
         else true end
  ), page as (
    select m.* from matched m
     order by m.sort_name nulls last, m.object_id
     limit least(greatest(coalesce(p_limit, 50), 1), 1000) offset greatest(coalesce(p_offset, 0), 0)
  )
  select jsonb_build_object(
    'total', (select count(*) from matched),
    'rows', coalesce((select jsonb_agg(private.directory_row(o) order by p.sort_name nulls last, p.object_id)
                        from page p join public.directory_objects o on o.id = p.id), '[]'::jsonb))
    into result;
  return result;
end;
$$;

-- One object by its id, for a link to it. Null when it is not stored or not readable.
create function public.directory_object(p_connection uuid, p_type text, p_object_id text)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select private.directory_row(o) from public.directory_objects o
   where o.connection_id = p_connection and o.object_type = p_type and o.object_id = lower(p_object_id)
     and o.client_id in (select private.accessible_client_ids('identity.view'));
$$;

-- App registrations and enterprise applications of every directory the caller may see, for the global
-- search (F-09): name, or the exact application or object id. Applications of the tenant first.
create function public.directory_application_search(p_org uuid, p_query text, p_limit integer default 8)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with q as (select lower(btrim(p_query)) v where char_length(btrim(p_query)) between 2 and 200),
  hit as (
    select o.id, o.connection_id, o.client_id, o.object_type, o.object_id, o.app_id, o.display_name,
           private.directory_origin(o.object_type, o.sub_type, o.properties, o.tenant_id) origin,
           case when o.object_id = q.v or o.app_id = q.v then 0
                when starts_with(lower(o.display_name), q.v) then 1 else 2 end as rank
      from q join public.directory_objects o
        on o.organization_id = p_org and o.object_type in ('application', 'service_principal')
       and o.not_returned_since is null
       and (strpos(lower(coalesce(o.display_name, '')), q.v) > 0 or o.object_id = q.v or o.app_id = q.v)
      join public.cloud_connections c on c.id = o.connection_id and c.status <> 'disabled'
     where o.client_id in (select private.accessible_client_ids('identity.view'))
     order by rank, case private.directory_origin(o.object_type, o.sub_type, o.properties, o.tenant_id)
                      when 'tenant' then 0 when 'external' then 1 when 'unknown' then 2 else 3 end,
              lower(o.display_name), o.object_type, o.object_id
     limit least(greatest(coalesce(p_limit, 8), 1), 50)
  )
  select coalesce(jsonb_agg(to_jsonb(h) - 'rank' order by h.rank,
           case h.origin when 'tenant' then 0 when 'external' then 1 when 'unknown' then 2 else 3 end,
           lower(h.display_name), h.object_type, h.object_id), '[]'::jsonb) from hit h;
$$;

-- Applications with an expired credential of any age, of every directory the caller may see, a page at a
-- time: one question for an organization with many directories instead of two for each of them.
create function public.directory_expired_applications(
  p_org uuid, p_client uuid default null, p_limit integer default 500, p_offset integer default 0)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with hit as materialized (
    select o.id, o.connection_id, o.object_type, o.object_id
      from (select distinct k.connection_id, k.object_type, k.object_id from public.directory_credentials k
             where k.organization_id = p_org and (p_client is null or k.client_id = p_client)
               and k.client_id in (select private.accessible_client_ids('identity.view'))
               and k.not_returned_since is null and not k.renewed_by_microsoft and k.end_at <= now()) e
      join public.directory_objects o on o.connection_id = e.connection_id and o.object_type = e.object_type
       and o.object_id = e.object_id and o.not_returned_since is null
  ), page as (
    select h.* from hit h order by h.connection_id, h.object_type, h.object_id
     limit least(greatest(coalesce(p_limit, 500), 1), 1000) offset greatest(coalesce(p_offset, 0), 0)
  )
  select jsonb_build_object('total', (select count(*) from hit),
    'rows', coalesce((select jsonb_agg(private.directory_row(o) order by p.connection_id, p.object_type, p.object_id)
                        from page p join public.directory_objects o on o.id = p.id), '[]'::jsonb));
$$;

-- Credentials near or past their end date, one entry per application, as before, plus the day on which
-- the last client secret of the app registration ends (F-03): null when one of them has no end date or
-- was not confirmed by the latest answer. For the application CloudLedger itself signs in with it is the
-- only certain statement, because nothing tells which of the secrets is the stored one (L-03).
create or replace function public.directory_credential_alerts(p_org uuid, p_client uuid default null)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with due as (
    select k.connection_id, k.client_id, coalesce(o.app_id, o.object_id) app_key, o.app_id,
           o.object_type, o.object_id, o.display_name, k.kind, k.key_id, k.credential_key,
           k.display_name credential_name, k.end_at, k.last_seen_at,
           k.last_seen_at >= o.last_seen_at confirmed
      from public.directory_credentials k
      join public.directory_objects o on o.connection_id = k.connection_id
       and o.object_type = k.object_type and o.object_id = k.object_id
     where k.organization_id = p_org and (p_client is null or k.client_id = p_client)
       and k.not_returned_since is null and o.not_returned_since is null
       and not k.renewed_by_microsoft
       and k.end_at <= now() + make_interval(days => private.credential_alert_days(p_org))
       and k.end_at >= now() - make_interval(days => private.credential_alert_days(p_org))
  ), apps as (
    select connection_id, client_id, app_key, max(app_id) app_id,
           (array_agg(display_name order by case object_type when 'application' then 0 else 1 end,
                                            display_name))[1] display_name,
           (array_agg(object_type order by case object_type when 'application' then 0 else 1 end))[1] object_type,
           (array_agg(object_id order by case object_type when 'application' then 0 else 1 end,
                                         object_id))[1] object_id,
           min(end_at) first_end_at, min(last_seen_at) last_seen_at,
           jsonb_agg(jsonb_build_object('object_type', object_type, 'kind', kind, 'key_id', key_id,
                                        'display_name', credential_name, 'end_at', end_at,
                                        'confirmed', confirmed)
                     order by end_at, credential_key) credentials
      from due group by connection_id, client_id, app_key
  ), known as (
    select a.*, s.last_secret_end_at
      from apps a
      left join lateral (
        select case when bool_and(k.end_at is not null and k.last_seen_at >= r.last_seen_at)
                    then max(k.end_at) end last_secret_end_at
          from public.directory_objects r
          join public.directory_credentials k on k.connection_id = r.connection_id
           and k.object_type = r.object_type and k.object_id = r.object_id
         where r.connection_id = a.connection_id and r.object_type = 'application'
           and r.app_id = a.app_id and r.not_returned_since is null
           and k.kind = 'secret' and k.not_returned_since is null) s on true
  )
  select coalesce(jsonb_agg(to_jsonb(a) order by a.first_end_at, a.connection_id, a.app_key), '[]'::jsonb)
    from known a;
$$;

-- ---------------------------------------------------------------------------------------------
-- Relations of one object
-- ---------------------------------------------------------------------------------------------
-- p_object_id: what belongs to this object (its owners, members, permissions, federated credentials).
-- p_target_id instead: the objects that name this one (the groups it is in, the applications it owns).
-- `enable_nestloop = off`: right after a first large read the statistics do not know the new rows yet, and a
-- nested loop over thousands of objects would run into the time limit of a statement.
create function public.directory_relations(
  p_connection uuid, p_relation text, p_object_id text default null, p_target_id text default null,
  p_query text default null, p_limit integer default 50, p_offset integer default 0)
returns jsonb
language plpgsql
stable
set search_path = ''
set enable_nestloop = off
as $$
declare
  q text := lower(nullif(btrim(p_query), ''));
  n integer := least(greatest(coalesce(p_limit, 50), 1), 1000);
  skip integer := greatest(coalesce(p_offset, 0), 0);
  result jsonb;
begin
  if p_relation is null or p_relation not in ('application_owner', 'service_principal_owner', 'group_member',
       'granted_permission', 'requested_permission', 'federated_credential')
     or (p_object_id is null) = (p_target_id is null) then
    raise exception 'Unknown directory relation' using errcode = '22023';
  end if;
  if char_length(coalesce(q, '')) > 200 then
    raise exception 'The search text is too long' using errcode = '22023';
  end if;
  if not exists (select 1 from public.cloud_connections c
                  where c.id = p_connection and c.provider = 'microsoft_graph'
                    and c.client_id in (select private.accessible_client_ids('identity.view'))) then
    return null;
  end if;

  if p_relation in ('application_owner', 'service_principal_owner', 'group_member') then
    with matched as materialized (
      select l.id, l.link_key, l.target_type, l.target_id, l.first_seen_at, l.missing_since,
             l.object_type source_type, l.object_id source_id,
             o.object_type, o.object_id, o.display_name, o.user_principal_name, o.mail, o.app_id, o.sub_type,
             o.not_returned_since
        from public.directory_links l
        left join public.directory_objects o on o.connection_id = l.connection_id
         and o.object_type = case when p_target_id is null then private.directory_type(l.target_type) else l.object_type end
         and o.object_id = case when p_target_id is null then l.target_id else l.object_id end
       where l.connection_id = p_connection and l.relation = p_relation
         and (p_object_id is null or l.object_id = lower(p_object_id))
         and (p_target_id is null or l.target_id = lower(p_target_id))
         and (q is null
              or strpos(lower(coalesce(o.display_name, '')), q) > 0
              or strpos(lower(coalesce(o.user_principal_name, '')), q) > 0
              or strpos(lower(coalesce(o.mail, '')), q) > 0
              or l.target_id = q or l.object_id = q or o.app_id = q)
    ), page as (
      select * from matched m
       order by lower(coalesce(m.display_name, m.user_principal_name)) nulls last, m.link_key, m.source_id
       limit n offset skip
    )
    select jsonb_build_object('total', (select count(*) from matched),
      'rows', coalesce((select jsonb_agg(to_jsonb(p) order by lower(coalesce(p.display_name, p.user_principal_name)) nulls last,
                                                              p.link_key, p.source_id) from page p), '[]'::jsonb))
      into result;
  elsif p_relation = 'federated_credential' then
    with matched as materialized (
      select l.id, l.link_key, l.first_seen_at, l.missing_since, l.object_type source_type, l.object_id source_id,
             l.details ->> 'name' as name, l.details ->> 'issuer' issuer, l.details ->> 'subject' subject,
             l.details -> 'audiences' audiences
        from public.directory_links l
       where l.connection_id = p_connection and l.relation = p_relation and l.object_id = lower(p_object_id)
         and (q is null or strpos(lower(l.details::text), q) > 0)
    ), page as (
      select * from matched m order by lower(m.name) nulls last, m.link_key limit n offset skip
    )
    select jsonb_build_object('total', (select count(*) from matched),
      'rows', coalesce((select jsonb_agg(to_jsonb(p) order by lower(p.name) nulls last, p.link_key) from page p), '[]'::jsonb))
      into result;
  elsif p_relation = 'granted_permission' then
    with matched as materialized (
      select l.id, l.link_key, l.first_seen_at, l.missing_since, l.object_type source_type, l.object_id source_id,
             'role' as kind, l.details ->> 'roleId' permission_id, a.value permission, a.display_name permission_name,
             l.target_id api_id, coalesce(api.display_name, l.details ->> 'resourceName') api,
             coalesce(api.app_id, a.resource_app_id) api_app_id, l.details ->> 'grantedAt' granted_at,
             s.display_name source_name,
             case when coalesce(api.app_id, a.resource_app_id) = private.graph_application_id() then h.reason end high_impact
        from public.directory_links l
        left join public.directory_objects api on api.connection_id = l.connection_id
         and api.object_type = 'service_principal' and api.object_id = l.target_id
        left join public.directory_objects s on p_target_id is not null and s.connection_id = l.connection_id
         and s.object_type = l.object_type and s.object_id = l.object_id
        left join public.directory_api_permissions a on a.connection_id = l.connection_id
         and a.resource_id = l.target_id and a.kind = 'role' and a.permission_id = l.details ->> 'roleId'
        left join private.high_impact_permissions() h on h.permission_id = l.details ->> 'roleId'
       where l.connection_id = p_connection and l.relation = p_relation
         and (p_object_id is null or l.object_id = lower(p_object_id))
         and (p_target_id is null or l.target_id = lower(p_target_id))
         and (q is null or strpos(lower(concat_ws(' ', a.value, a.display_name, api.display_name,
                                                  l.details ->> 'resourceName', s.display_name)), q) > 0
              or l.details ->> 'roleId' = q)
    ), page as (
      select * from matched m
       order by (m.high_impact is null), lower(m.api) nulls last, lower(m.permission) nulls last, m.link_key, m.source_id
       limit n offset skip
    )
    select jsonb_build_object('total', (select count(*) from matched),
      'rows', coalesce((select jsonb_agg(to_jsonb(p) order by (p.high_impact is null), lower(p.api) nulls last,
                                         lower(p.permission) nulls last, p.link_key, p.source_id) from page p), '[]'::jsonb))
      into result;
  else
    with matched as materialized (
      select l.id, l.link_key, l.first_seen_at, l.object_type source_type, l.object_id source_id,
             l.details ->> 'kind' as kind, l.details ->> 'permissionId' permission_id, a.value permission,
             a.display_name permission_name, api.object_id api_id, api.display_name api,
             l.details ->> 'resourceAppId' api_app_id,
             case when api.app_id = private.graph_application_id() and l.details ->> 'kind' = 'role'
                  then h.reason end high_impact,
             -- Whether this very application permission is granted. Null when that is not known: the grants
             -- were not read, or it is a delegated permission, whose consent is not read.
             case when l.details ->> 'kind' = 'role' and g.state = 'complete'
                  then exists (select 1 from public.directory_links x
                                where x.connection_id = l.connection_id and x.relation = 'granted_permission'
                                  and x.object_id = sp.object_id and x.target_id = api.object_id
                                  and x.details ->> 'roleId' = l.details ->> 'permissionId') end granted
        from public.directory_links l
        join public.directory_objects r on r.connection_id = l.connection_id
         and r.object_type = 'application' and r.object_id = l.object_id
        left join public.directory_objects sp on sp.connection_id = l.connection_id
         and sp.object_type = 'service_principal' and sp.app_id = r.app_id and sp.not_returned_since is null
        left join public.directory_link_reads g on g.connection_id = l.connection_id
         and g.object_id = sp.object_id and g.relation = 'granted_permission'
        left join public.directory_objects api on api.connection_id = l.connection_id
         and api.object_type = 'service_principal' and api.app_id = l.details ->> 'resourceAppId'
         and api.not_returned_since is null
        left join public.directory_api_permissions a on a.connection_id = l.connection_id
         and a.resource_id = api.object_id and a.kind = l.details ->> 'kind'
         and a.permission_id = l.details ->> 'permissionId'
        left join private.high_impact_permissions() h on h.permission_id = l.details ->> 'permissionId'
       where l.connection_id = p_connection and l.relation = p_relation and l.object_id = lower(p_object_id)
         and (q is null or strpos(lower(concat_ws(' ', a.value, a.display_name, api.display_name)), q) > 0
              or l.details ->> 'permissionId' = q or l.details ->> 'resourceAppId' = q)
    ), page as (
      select * from matched m
       order by lower(m.api) nulls last, m.api_app_id, m.kind, lower(m.permission) nulls last, m.link_key limit n offset skip
    )
    select jsonb_build_object('total', (select count(*) from matched),
      'rows', coalesce((select jsonb_agg(to_jsonb(p) order by lower(p.api) nulls last, p.api_app_id, p.kind,
                                         lower(p.permission) nulls last, p.link_key) from page p), '[]'::jsonb))
      into result;
  end if;
  return result;
end;
$$;

-- The service principals of managed identities, by the Azure resource Microsoft names for each (F-08).
create function public.directory_azure_identities(p_client uuid, p_resource_ids text[])
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('resource_id', o.properties ->> 'azureResourceId',
           'connection_id', o.connection_id, 'tenant_id', o.tenant_id, 'object_id', o.object_id, 'app_id', o.app_id,
           'display_name', o.display_name, 'last_seen_at', o.last_seen_at,
           'not_returned_since', o.not_returned_since) order by o.properties ->> 'azureResourceId', o.object_id), '[]'::jsonb)
    from public.directory_objects o
   where o.client_id = p_client and o.object_type = 'service_principal'
     and o.properties ->> 'azureResourceId' in (select lower(x) from unnest(p_resource_ids[1:1000]) x);
$$;

-- ---------------------------------------------------------------------------------------------
-- Checks: numbers and rows from complete answers only
-- ---------------------------------------------------------------------------------------------
-- Per connection: how much is known, and what the known part shows. Applications Microsoft owns are
-- counted apart: the customer cannot change them.
create function public.directory_checks(p_org uuid, p_client uuid default null)
returns jsonb
language sql
stable
set search_path = ''
set enable_nestloop = off
as $$
  with conns as materialized (
    select c.id, lower(c.external_tenant_id) tenant, private.credential_alert_days(c.organization_id) days
      from public.cloud_connections c
     where c.organization_id = p_org and c.provider = 'microsoft_graph'
       and (p_client is null or c.client_id = p_client)
       and c.client_id in (select private.accessible_client_ids('identity.view'))
  ), apps as materialized (
    select o.connection_id, o.object_type, o.object_id, o.app_id, o.sub_type,
           private.directory_origin(o.object_type, o.sub_type, o.properties, c.tenant) origin,
           own.state owners_state, own.links owners, gr.state grants_state, fed.state fed_state, fed.links fed
      from conns c
      join public.directory_objects o on o.connection_id = c.id
       and o.object_type in ('application', 'service_principal') and o.not_returned_since is null
      left join public.directory_link_reads own on own.connection_id = o.connection_id and own.object_id = o.object_id
       and own.relation = case o.object_type when 'application' then 'application_owner' else 'service_principal_owner' end
      left join public.directory_link_reads gr on gr.connection_id = o.connection_id and gr.object_id = o.object_id
       and gr.relation = 'granted_permission'
      left join public.directory_link_reads fed on fed.connection_id = o.connection_id and fed.object_id = o.object_id
       and fed.relation = 'federated_credential'
  ), impact as materialized (
    select l.connection_id, l.object_id
      from public.directory_links l
      join conns c on c.id = l.connection_id
      join private.high_impact_permissions() h on h.permission_id = l.details ->> 'roleId'
      join public.directory_objects api on api.connection_id = l.connection_id
       and api.object_type = 'service_principal' and api.object_id = l.target_id
       and api.app_id = private.graph_application_id()
     where l.relation = 'granted_permission'
     group by 1, 2
  ), creds as materialized (
    -- The app registration and the enterprise application of one application id count once.
    select a.connection_id, coalesce(a.app_id, a.object_id) app_key,
           bool_or(k.end_at <= now()) expired,
           bool_or(k.end_at > now() and k.end_at <= now() + make_interval(days => c.days)) expiring
      from apps a join conns c on c.id = a.connection_id
      join public.directory_credentials k on k.connection_id = a.connection_id and k.object_type = a.object_type
       and k.object_id = a.object_id and k.not_returned_since is null and not k.renewed_by_microsoft
     where a.origin <> 'microsoft' and k.end_at <= now() + make_interval(days => c.days)
     group by 1, 2
  )
  select coalesce(jsonb_object_agg(c.id,
      (select jsonb_build_object(
         'applications', count(*) filter (where a.object_type = 'application'),
         'owners_read', count(*) filter (where a.object_type = 'application' and a.owners_state = 'complete'),
         'no_owner', count(*) filter (where a.object_type = 'application' and a.owners_state = 'complete' and a.owners = 0),
         'one_owner', count(*) filter (where a.object_type = 'application' and a.owners_state = 'complete' and a.owners = 1),
         'federated_read', count(*) filter (where a.object_type = 'application' and a.fed_state = 'complete'),
         'federated', count(*) filter (where a.object_type = 'application' and a.fed_state = 'complete' and a.fed > 0),
         'service_principals', count(*) filter (where a.object_type = 'service_principal'),
         'origin_tenant', count(*) filter (where a.object_type = 'service_principal' and a.origin = 'tenant'),
         'origin_microsoft', count(*) filter (where a.object_type = 'service_principal' and a.origin = 'microsoft'),
         'origin_external', count(*) filter (where a.object_type = 'service_principal' and a.origin = 'external'),
         'origin_unknown', count(*) filter (where a.object_type = 'service_principal' and a.origin = 'unknown'),
         'managed_identities', count(*) filter (where a.sub_type = 'ManagedIdentity'),
         'grants_read', count(*) filter (where a.object_type = 'service_principal' and a.origin <> 'microsoft' and a.grants_state = 'complete'),
         'high_impact', count(*) filter (where i.object_id is not null and a.origin <> 'microsoft'),
         'high_impact_microsoft', count(*) filter (where i.object_id is not null and a.origin = 'microsoft'))
         from apps a
         left join impact i on i.connection_id = a.connection_id and i.object_id = a.object_id
          and a.object_type = 'service_principal'
        where a.connection_id = c.id)
      || (select jsonb_build_object('expired', count(*) filter (where k.expired),
                                    'expiring', count(*) filter (where k.expiring))
            from creds k where k.connection_id = c.id)
      || (select jsonb_build_object('groups', count(*),
             'members_read', count(*) filter (where r.state = 'complete'),
             'members_partial', count(*) filter (where r.state = 'partial'))
            from public.directory_objects o
            left join public.directory_link_reads r on r.connection_id = o.connection_id
             and r.object_id = o.object_id and r.relation = 'group_member'
           where o.connection_id = c.id and o.object_type = 'group' and o.not_returned_since is null)), '{}'::jsonb)
    from conns c;
$$;

-- The applications behind one check, a page at a time, over all directories the caller may see. Only
-- connected directories: the data of a disconnected one is no longer updated.
create function public.directory_findings(
  p_org uuid, p_check text, p_client uuid default null, p_connection uuid default null,
  p_limit integer default 50, p_offset integer default 0)
returns jsonb
language plpgsql
stable
set search_path = ''
set enable_nestloop = off
as $$
declare
  days integer := private.credential_alert_days(p_org);
  result jsonb;
begin
  if p_check is null or p_check not in ('expired', 'expiring', 'no_owner', 'high_impact') then
    raise exception 'Unknown directory check' using errcode = '22023';
  end if;
  with conns as materialized (
    select c.id, c.client_id, c.display_name, lower(c.external_tenant_id) tenant
      from public.cloud_connections c
     where c.organization_id = p_org and c.provider = 'microsoft_graph' and c.status <> 'disabled'
       and (p_client is null or c.client_id = p_client) and (p_connection is null or c.id = p_connection)
       and c.client_id in (select private.accessible_client_ids('identity.view'))
  ), hits as materialized (
    select o.id, c.client_id, o.connection_id, o.object_type, o.object_id, o.app_id, o.display_name, r.read_at as at,
           r.read_at observed_at, null::jsonb credentials, null::jsonb permissions, 0 as first
      from conns c
      join public.directory_link_reads r on p_check = 'no_owner' and r.connection_id = c.id
       and r.relation = 'application_owner' and r.state = 'complete' and r.links = 0
      join public.directory_objects o on o.connection_id = r.connection_id and o.object_type = r.object_type
       and o.object_id = r.object_id and o.not_returned_since is null
    union all
    select o.id, c.client_id, o.connection_id, o.object_type, o.object_id, o.app_id, o.display_name,
           max(private.try_timestamptz_public(l.details ->> 'grantedAt')), max(r.read_at), null::jsonb,
           jsonb_agg(jsonb_build_object('permission', h.value, 'reason', h.reason,
                                        'granted_at', l.details ->> 'grantedAt') order by h.value), 0
      from conns c
      join public.directory_links l on p_check = 'high_impact' and l.connection_id = c.id
       and l.relation = 'granted_permission'
      join private.high_impact_permissions() h on h.permission_id = l.details ->> 'roleId'
      join public.directory_objects api on api.connection_id = l.connection_id
       and api.object_type = 'service_principal' and api.object_id = l.target_id
       and api.app_id = private.graph_application_id()
      join public.directory_objects o on o.connection_id = l.connection_id and o.object_type = l.object_type
       and o.object_id = l.object_id and o.not_returned_since is null
       and private.directory_origin(o.object_type, o.sub_type, o.properties, c.tenant) <> 'microsoft'
      left join public.directory_link_reads r on r.connection_id = l.connection_id and r.object_id = l.object_id
       and r.relation = 'granted_permission'
     group by o.id, c.client_id
    union all
    select x.id, x.client_id, x.connection_id, x.object_type, x.object_id, x.app_id, x.display_name, x.at, x.observed_at,
           x.credentials, null::jsonb, 0
      from (
        select (array_agg(o.id order by o.object_type, o.object_id))[1] id, c.client_id, o.connection_id,
               (array_agg(o.object_type order by o.object_type, o.object_id))[1] object_type,
               (array_agg(o.object_id order by o.object_type, o.object_id))[1] object_id, max(o.app_id) app_id,
               (array_agg(o.display_name order by o.object_type, o.object_id))[1] display_name,
               min(k.end_at) as at, min(k.last_seen_at) observed_at,
               jsonb_agg(jsonb_build_object('kind', k.kind, 'key_id', k.key_id, 'display_name', k.display_name,
                                            'end_at', k.end_at) order by k.end_at, k.credential_key) credentials
          from conns c
          join public.directory_credentials k on p_check in ('expired', 'expiring') and k.connection_id = c.id
           and k.not_returned_since is null and not k.renewed_by_microsoft
           and case p_check when 'expired' then k.end_at <= now()
                            else k.end_at > now() and k.end_at <= now() + make_interval(days => days) end
          join public.directory_objects o on o.connection_id = k.connection_id and o.object_type = k.object_type
           and o.object_id = k.object_id and o.not_returned_since is null
           and private.directory_origin(o.object_type, o.sub_type, o.properties, c.tenant) <> 'microsoft'
         group by c.client_id, o.connection_id, coalesce(o.app_id, o.object_id)) x
  ), page as (
    select * from hits h
     order by case when p_check in ('expired', 'expiring') then h.at end, lower(h.display_name) nulls last,
              h.connection_id, h.object_id
     limit least(greatest(coalesce(p_limit, 50), 1), 500) offset greatest(coalesce(p_offset, 0), 0)
  )
  select jsonb_build_object('total', (select count(*) from hits),
    'rows', coalesce((select jsonb_agg((to_jsonb(p) - 'id' - 'first') || jsonb_build_object(
        'id', p.connection_id || ':' || p.object_type || ':' || p.object_id,
        -- When the last owner went, if the history knows it.
        'last_owner_removed_at', case when p_check = 'no_owner' then (
           select max(h.detected_at) from public.directory_changes h
            where h.connection_id = p.connection_id and h.object_id = p.object_id and h.area = 'owner'
              and h.action = 'removed' and h.details -> 'left' = '0'::jsonb) end)
        order by case when p_check in ('expired', 'expiring') then p.at end, lower(p.display_name) nulls last,
                 p.connection_id, p.object_id) from page p), '[]'::jsonb))
    into result;
  return result;
end;
$$;

-- As private.try_timestamptz, for the functions a member calls.
create function private.try_timestamptz_public(p_value text)
returns timestamptz
language plpgsql
stable
set search_path = ''
as $$
begin
  return p_value::timestamptz;
exception when others then
  return null;
end;
$$;
revoke all on function private.try_timestamptz_public(text) from public, anon;
grant execute on function private.try_timestamptz_public(text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- History
-- ---------------------------------------------------------------------------------------------
create function public.directory_change_list(
  p_org uuid, p_client uuid default null, p_connection uuid default null, p_area text default null,
  p_action text default null, p_object_id text default null, p_high_impact boolean default null,
  p_from timestamptz default null, p_to timestamptz default null, p_query text default null,
  p_limit integer default 50, p_offset integer default 0)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with matched as materialized (
    select h.id, h.detected_at
      from public.directory_changes h
      left join public.directory_objects o on o.connection_id = h.connection_id and o.object_type = h.object_type
       and o.object_id = h.object_id
     where h.organization_id = p_org and (p_client is null or h.client_id = p_client)
       and h.client_id in (select private.accessible_client_ids('identity.view'))
       and (p_connection is null or h.connection_id = p_connection)
       and (p_area is null or h.area = p_area) and (p_action is null or h.action = p_action)
       and (p_object_id is null or h.object_id = lower(p_object_id))
       and (p_high_impact is null or h.high_impact = p_high_impact)
       and (p_from is null or h.detected_at >= p_from) and (p_to is null or h.detected_at < p_to)
       and (nullif(btrim(p_query), '') is null
            or strpos(lower(concat_ws(' ', h.object_name, o.display_name, o.user_principal_name, h.object_id,
                                      h.target_id, h.details ->> 'permission', h.details ->> 'name')),
                      lower(left(btrim(p_query), 200))) > 0)
  ), page as (
    select m.id from matched m order by m.detected_at desc, m.id
     limit least(greatest(coalesce(p_limit, 50), 1), 1000) offset greatest(coalesce(p_offset, 0), 0)
  )
  select jsonb_build_object('total', (select count(*) from matched),
    'rows', coalesce((select jsonb_agg((to_jsonb(h) - 'organization_id' - 'announced_at') || jsonb_build_object(
        'object_name', coalesce(o.display_name, o.user_principal_name, h.object_name),
        'target_name', coalesce(t.display_name, t.user_principal_name),
        'names', case when h.area = 'member' then coalesce((
           select jsonb_object_agg(x.id, coalesce(m.display_name, m.user_principal_name))
             from (select distinct v id from jsonb_array_elements_text(
                     coalesce(h.details -> 'addedIds', '[]'::jsonb) || coalesce(h.details -> 'removedIds', '[]'::jsonb)) v) x
             join public.directory_objects m on m.connection_id = h.connection_id
              and m.object_type = private.directory_type(split_part(x.id, ':', 1))
              and m.object_id = split_part(x.id, ':', 2)), '{}'::jsonb) else '{}'::jsonb end)
        order by h.detected_at desc, h.id)
       from page p join public.directory_changes h on h.id = p.id
       left join public.directory_objects o on o.connection_id = h.connection_id and o.object_type = h.object_type
        and o.object_id = h.object_id
       left join public.directory_objects t on t.connection_id = h.connection_id
        and t.object_type = private.directory_type(h.target_type) and t.object_id = h.target_id), '[]'::jsonb));
$$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'public.directory_object(uuid, text, text)',
    'public.directory_application_search(uuid, text, integer)',
    'public.directory_relations(uuid, text, text, text, text, integer, integer)',
    'public.directory_expired_applications(uuid, uuid, integer, integer)',
    'public.directory_azure_identities(uuid, text[])',
    'public.directory_checks(uuid, uuid)',
    'public.directory_findings(uuid, text, uuid, uuid, integer, integer)',
    'public.directory_change_list(uuid, uuid, uuid, text, text, text, boolean, timestamptz, timestamptz, text, integer, integer)'] loop
    execute 'revoke all on function ' || f || ' from public, anon';
    execute 'grant execute on function ' || f || ' to authenticated';
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Notices
-- ---------------------------------------------------------------------------------------------
alter table public.notifications drop constraint notifications_category_check;
alter table public.notifications add constraint notifications_category_check
  check (category in ('budget_threshold', 'cost_anomaly', 'security_finding', 'resource_health',
                      'sync_failed', 'credential_expiring', 'infrastructure_change',
                      'recommendation', 'monitor_alert', 'app_credential_expiry', 'identity_alert'));
alter table public.notification_preferences drop constraint notification_preferences_category_check;
alter table public.notification_preferences add constraint notification_preferences_category_check
  check (category in ('budget_threshold', 'cost_anomaly', 'security_finding', 'resource_health',
                      'sync_failed', 'credential_expiring', 'infrastructure_change',
                      'recommendation', 'monitor_alert', 'app_credential_expiry', 'identity_alert'));

-- Two changes are announced, each once and only from two complete reads: an app registration lost its
-- last owner, and an application was granted a permission with a high impact. More than five of a kind
-- in one read become one notice.
create function private.notify_directory_changes(p_connection_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  conn public.cloud_connections;
  sent integer := 0;
  r record;
  pending uuid[];
  many integer;
  kind text;
begin
  select * into conn from public.cloud_connections where id = p_connection_id;
  if not found or conn.provider <> 'microsoft_graph' or conn.is_synthetic or conn.status = 'disabled' then
    return 0;
  end if;
  pending := array(select h.id from public.directory_changes h
                    where h.connection_id = conn.id and h.announced_at is null for update skip locked);
  if cardinality(pending) = 0 then
    return 0;
  end if;
  foreach kind in array array['granted_permission', 'owner'] loop
    select count(distinct h.object_id) into many from public.directory_changes h
     where h.id = any (pending) and h.area = kind;
    if many > 5 then
      select min(h.detected_at) at, count(distinct h.object_id) n into r from public.directory_changes h
       where h.id = any (pending) and h.area = kind;
      sent := sent + private.notify(conn.organization_id, conn.client_id, 'identity_alert', 'info',
        case kind when 'owner' then many || ' app registrations no longer have an owner'
                  else many || ' applications were granted permissions with a high impact' end,
        left('Directory: ' || conn.display_name || '. Found by comparing two complete reads.', 1000),
        '/changes?tab=identity&connection=' || conn.id
          || case kind when 'owner' then '&area=owner' else '&area=granted_permission' end,
        'identity-change:' || conn.id || ':' || kind || ':' || extract(epoch from r.at)::bigint, 'identity.view');
    else
      for r in
        select h.object_id, max(h.object_type) object_type, max(h.object_name) object_name, min(h.detected_at) at,
               max(h.read_from) read_from, string_agg(distinct h.details ->> 'permission', ', ') permissions
          from public.directory_changes h where h.id = any (pending) and h.area = kind
         group by h.object_id
      loop
        sent := sent + private.notify(conn.organization_id, conn.client_id, 'identity_alert', 'info',
          left(coalesce(left(r.object_name, 120), 'An application')
               || case kind when 'owner' then ': no owner any more' else ': high-impact permission granted' end, 200),
          left('Directory: ' || conn.display_name || '. '
               || case kind when 'owner' then 'The complete read of ' || to_char(r.at at time zone 'UTC', 'DD Mon YYYY HH24:MI')
                                              || ' UTC returned no owner; the one before returned at least one.'
                       else 'Granted: ' || coalesce(r.permissions, 'a permission') || '. Found by comparing two complete reads.' end, 1000),
          '/identity?tab=applications&view=' || case r.object_type when 'application' then 'registrations' else 'enterprise' end
            || '&connection=' || conn.id || '&object=' || r.object_id,
          'identity-change:' || conn.id || ':' || kind || ':' || r.object_id || ':' || extract(epoch from r.at)::bigint,
          'identity.view');
      end loop;
    end if;
  end loop;
  update public.directory_changes h set announced_at = now() where h.id = any (pending);
  return sent;
end;
$$;
revoke all on function private.notify_directory_changes(uuid) from public, anon, authenticated, service_role;

-- As before, plus: a notice about one application opens that application, and the changes above are
-- announced with it. The number of notices, the recipients and the stages do not change.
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
  sent := private.notify_directory_changes(conn.id);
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
      select coalesce(o.app_id, o.object_id) app_key, o.display_name app_name, k.object_type, k.object_id,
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
                else 'tab=applications&' end target,
           -- The registration, where the application has one with such a credential.
           (array_agg(d.object_id order by d.object_type, d.object_id))[1] object_id
      from jsonb_to_recordset(due) d(app_key text, app_name text, object_type text, object_id text, stage text,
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
      '/identity?' || r.target || link || '&object=' || r.object_id,
      'app-credential:' || conn.id || ':' || r.app_key || ':' || r.stage || ':'
        || extract(epoch from r.end_at)::bigint, 'identity.view');
  end loop;
  return sent;
end;
$$;

create or replace function private.announce_credentials(p_connection uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  c public.cloud_connections;
  sent integer := 0;
  days integer;
  v_stage text;
  added integer;
  partner public.cloud_connections;
begin
  select * into c from public.cloud_connections x
   where x.id = p_connection and not x.is_synthetic and x.status <> 'disabled';
  if not found then
    return 0;
  end if;
  if c.provider = 'microsoft_graph' then
    sent := private.notify_directory_credentials(c.id);
  end if;
  days := private.credential_alert_days(c.organization_id);
  if c.credential_expires_at is null
     or c.credential_expires_at > now() + make_interval(days => days) then
    return sent;
  end if;
  v_stage := private.credential_stage(c.credential_expires_at);
  -- One application for both services, connected with one secret and the same entered end date: one
  -- notice, sent for the Azure connection, names both (L-08). Every other pair stays apart, because
  -- nothing tells whether two dates belong to one credential.
  select * into partner from public.cloud_connections o
   where o.id = private.application_partner(c) and o.status <> 'disabled' and o.shared_application
     and c.shared_application and o.credential_expires_at = c.credential_expires_at;
  with ins as (
    insert into private.credential_notices (connection_id, subject, end_at, stage)
    select c.id, 'connection', c.credential_expires_at, s.stage
      from (values ('first', 1), ('week', 2), ('expired', 3)) s(stage, n)
     where s.n <= case v_stage when 'first' then 1 when 'week' then 2 else 3 end
    on conflict do nothing
    returning stage)
  select count(*) into added from ins where ins.stage = v_stage;
  if added > 0 and (partner.id is null or c.provider = 'azure') then
    sent := sent + private.notify(c.organization_id, c.client_id, 'credential_expiring', 'info',
      left('Credential of ' || left(c.display_name, 80)
           || coalesce(' and ' || left(partner.display_name, 80), '') || case v_stage when 'expired' then ' has expired'
             when 'week' then ' expires within 7 days' else ' expires within ' || days || ' days' end, 200),
      left('End date entered in CloudLedger: '
           || to_char(c.credential_expires_at at time zone 'UTC', 'DD Mon YYYY')
           || case when partner.id is not null then '. Azure and Microsoft Graph use the same application' else '' end
           || '. Synchronization stops when Microsoft no longer accepts the credential.', 1000),
      '/connections',
      'connection-credential:' || c.id || ':' || v_stage || ':'
        || extract(epoch from c.credential_expires_at)::bigint, 'connections.view');
  end if;
  return sent;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Reports of one directory (H-09)
-- ---------------------------------------------------------------------------------------------
create or replace function private.validate_report_scope()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_scope jsonb := coalesce(new.scope, '{}'::jsonb);
  v_key text;
  v_sub uuid;
  v_project uuid;
  v_env uuid;
  v_connection uuid;
begin
  if jsonb_typeof(v_scope) <> 'object' then
    raise exception 'report scope must be an object' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(v_scope) loop
    if v_key not in ('subscriptionId', 'projectId', 'environmentId', 'connectionId') then
      raise exception 'unknown report scope key %', v_key using errcode = '22023';
    end if;
    if jsonb_typeof(v_scope -> v_key) not in ('string', 'null') then
      raise exception 'report scope % must be an id', v_key using errcode = '22023';
    end if;
  end loop;

  begin
    v_sub := nullif(v_scope ->> 'subscriptionId', '')::uuid;
    v_project := nullif(v_scope ->> 'projectId', '')::uuid;
    v_env := nullif(v_scope ->> 'environmentId', '')::uuid;
    v_connection := nullif(v_scope ->> 'connectionId', '')::uuid;
  exception when invalid_text_representation then
    raise exception 'report scope ids must be uuids' using errcode = '22023';
  end;

  if (v_sub is not null or v_project is not null) and new.client_id is null then
    raise exception 'a subscription or project scope requires a client' using errcode = '22023';
  end if;
  if v_sub is not null and not exists (
    select 1 from public.cloud_subscriptions s
    where s.id = v_sub and s.organization_id = new.organization_id and s.client_id = new.client_id
  ) then
    raise exception 'subscription is not part of this client' using errcode = '42501';
  end if;
  if v_project is not null and not exists (
    select 1 from public.projects p
    where p.id = v_project and p.organization_id = new.organization_id and p.client_id = new.client_id
  ) then
    raise exception 'project is not part of this client' using errcode = '42501';
  end if;
  if v_env is not null and not exists (
    select 1 from public.environments e
    where e.id = v_env and e.organization_id = new.organization_id
  ) then
    raise exception 'environment is not part of this organization' using errcode = '42501';
  end if;

  -- One directory: only of an identity report, and only one of its client (or, for a report over all
  -- clients, of the organization).
  if v_connection is not null and (new.report_type <> 'identity' or not exists (
    select 1 from public.cloud_connections c
    where c.id = v_connection and c.organization_id = new.organization_id and c.provider = 'microsoft_graph'
      and (new.client_id is null or c.client_id = new.client_id)
      -- The same answer for one the person may not see and for one that does not exist. The worker's key
      -- has no person.
      and ((select auth.uid()) is null or c.client_id in (select private.accessible_client_ids('identity.view')))
  )) then
    raise exception 'directory is not part of this report' using errcode = '42501';
  end if;

  -- Store the normalized scope (null refinements dropped).
  new.scope := jsonb_strip_nulls(jsonb_build_object(
    'subscriptionId', v_sub, 'projectId', v_project, 'environmentId', v_env,
    'connectionId', v_connection));
  return new;
end;
$$;

-- That a report about a directory was made, and of which one, needs identity.view like the report.
drop policy reports_select on public.reports;
create policy reports_select on public.reports for select to authenticated
  using (((client_id is null
           and organization_id in (select private.orgs_with_permission_all_clients('reports.generate')))
          or client_id in (select private.accessible_client_ids('reports.generate')))
         and (report_type <> 'identity'
              or (client_id is null
                  and organization_id in (select private.orgs_with_permission_all_clients('identity.view')))
              or client_id in (select private.accessible_client_ids('identity.view'))));

-- ---------------------------------------------------------------------------------------------
-- Demo workspaces: synthetic relations and history
-- ---------------------------------------------------------------------------------------------
-- The whole estate is one transaction: about a second, and longer than the 8 seconds of a request on
-- a busy server.
create or replace function public.seed_demo_workspace(p_org uuid, p_owner uuid, p_seed jsonb)
returns void
language plpgsql
security definer
set search_path = ''
set statement_timeout = '60s'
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
    'budget_alerts', 'security_findings', 'security_finding_history', 'secure_scores',
    'recommendations', 'recommendation_history', 'metric_records', 'health_events', 'sync_jobs',
    'resource_changes', 'provider_activity_events', 'provider_records', 'cost_forecasts',
    'monitor_alerts', 'directory_objects', 'directory_credentials', 'directory_links',
    'directory_link_reads', 'directory_api_permissions', 'directory_changes']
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

commit;

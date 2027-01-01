-- Corrections after the first real reads of two directories (owner approval 2027-01-01):
--   * owners, members and the like of a directory are complete only when no object has a limit;
--   * applications Microsoft publishes as its own are recognized by their application ID;
--   * notices say of which service a connection is, because both can have the same name.
--
-- No permission, table or right changes. The stored state of a read that had limits is corrected; no
-- object, link, credential or job is touched.

begin;

lock table public.sync_jobs in exclusive mode;
do $$
begin
  if exists (select 1 from public.sync_jobs where status = 'running') then
    raise exception 'Graph corrections migration: a synchronization job is running; stop the worker first';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Completeness of owners, members, permissions and federated credentials (D1)
-- ---------------------------------------------------------------------------------------------
-- Whether the reason of one object is a documented limit, and not a failure.
create function private.is_read_limit(p_reason text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_reason in ('hidden_membership', 'visibility_unknown', 'service_principals_not_listed', 'too_many'), false);
$$;
revoke all on function private.is_read_limit(text) from public, anon, authenticated;

-- As before, and the state of the relation follows from the reads of its objects. `limitedAt`: Microsoft
-- answered for every object, and entries can be missing all the same. That is no failure, and it is never
-- called complete. Which limit it was is not part of the connection, which is also seen without
-- identity.view. The caller gets the state that was stored.
create or replace function public.sync_commit_directory_links(
  p_job_id uuid, p_relation text, p_expected integer, p_now timestamptz, p_incomplete text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '300s'
as $$
declare
  j public.sync_jobs;
  conn public.cloud_connections;
  cap text := private.relation_capability(p_relation);
  otype text := case p_relation when 'group_member' then 'group'
                                when 'service_principal_owner' then 'service_principal'
                                when 'granted_permission' then 'service_principal' else 'application' end;
  v_area text := case p_relation when 'group_member' then 'member' when 'application_owner' then 'owner'
                                 when 'service_principal_owner' then 'owner' else p_relation end;
  staged integer;
  n_added integer := 0;
  n_removed integer := 0;
  events jsonb := '[]'::jsonb;
  limited boolean;
  unread text := p_incomplete;
  stored jsonb;
  more jsonb;
  read_at text := to_char(p_now at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
begin
  j := private.sync_job_for_write(p_job_id);
  if j.kind <> 'identity' then
    raise exception 'Only an identity job stores directory data' using errcode = '42501';
  end if;
  if cap is null then
    raise exception 'Unknown directory relation' using errcode = '22023';
  end if;
  if p_now is null or p_now > now() + interval '5 minutes' then
    raise exception 'Invalid observation time' using errcode = '22023';
  end if;
  select * into conn from public.cloud_connections where id = j.connection_id;
  select count(*) into staged from private.sync_snapshot_rows r
   where r.job_id = j.id and r.generation = j.claim_generation and r.kind = 'directory_link'
     and r.payload ->> 'relation' = p_relation;
  if staged is distinct from p_expected then
    raise exception 'The staged directory rows are incomplete' using errcode = '22023';
  end if;
  if exists (select 1 from public.directory_link_reads r
              where r.connection_id = j.connection_id and r.relation = p_relation and r.checked_at = p_now) then
    raise exception 'This observation time was already used' using errcode = '22023';
  end if;
  perform private.assert_new_directory_read(j, cap);

  -- Objects of this read that the directory holds. One that appeared between the two lists waits for
  -- the next synchronization.
  perform 'PRAGMA:TABLE:pg_temp.link_objects (object_id text, object_name text, app_id text, state text, reason text, paged boolean, '
    'listed boolean, whole boolean, earlier timestamptz, earlier_listed timestamptz, '
    'earlier_whole timestamptz)';
  create temporary table if not exists link_objects (object_id text primary key, object_name text, app_id text,
    state text, reason text, paged boolean, listed boolean, whole boolean, earlier timestamptz,
    earlier_listed timestamptz, earlier_whole timestamptz) on commit drop;
  truncate pg_temp.link_objects;
  insert into pg_temp.link_objects
  select s.object_id, o.display_name, o.app_id, s.state, s.reason, s.paged,
         s.state <> 'not_read' and coalesce(s.reason, '') not in ('hidden_membership', 'visibility_unknown'),
         s.state = 'complete', k.read_at, k.listed_at, k.complete_at
    -- The rows of one object are read page by page; one that says "not read" holds for all of them.
    from (select lower(r.payload ->> 'object_id') object_id,
                 case when bool_or(r.payload ->> 'state' = 'not_read') then 'not_read'
                      when bool_or(r.payload ->> 'state' = 'partial') then 'partial' else 'complete' end state,
                 coalesce(max(r.payload ->> 'reason') filter (where r.payload ->> 'state' = 'not_read'),
                          max(r.payload ->> 'reason')) reason,
                 bool_or(coalesce((r.payload ->> 'paged')::boolean, false)) paged
            from private.sync_snapshot_rows r
           where r.job_id = j.id and r.generation = j.claim_generation and r.kind = 'directory_link'
             and r.payload ->> 'relation' = p_relation
           group by 1) s
    join public.directory_objects o on o.connection_id = j.connection_id and o.object_type = otype
     and o.object_id = s.object_id
    left join public.directory_link_reads k on k.connection_id = j.connection_id
     and k.object_id = s.object_id and k.relation = p_relation;
  perform 'PRAGMA:TABLE:pg_temp.links_in (object_id text, link_key text, target_type text, target_id text, details jsonb)';
  create temporary table if not exists links_in (object_id text, link_key text, target_type text, target_id text,
    details jsonb) on commit drop;
  truncate pg_temp.links_in;
  insert into pg_temp.links_in
  select distinct on (o.object_id, l.e ->> 'key') o.object_id, l.e ->> 'key', l.e ->> 'target_type',
         lower(l.e ->> 'target_id'), coalesce(l.e -> 'details', '{}'::jsonb)
    from private.sync_snapshot_rows r
    join pg_temp.link_objects o on o.object_id = lower(r.payload ->> 'object_id') and o.state <> 'not_read'
    cross join lateral jsonb_array_elements(case when jsonb_typeof(r.payload -> 'links') = 'array'
                                                 then r.payload -> 'links' else '[]'::jsonb end) l(e)
   where r.job_id = j.id and r.generation = j.claim_generation and r.kind = 'directory_link'
     and r.payload ->> 'relation' = p_relation
   order by o.object_id, l.e ->> 'key';
  create index if not exists links_in_key on pg_temp.links_in (object_id, link_key);
  analyze pg_temp.link_objects;
  analyze pg_temp.links_in;

  if p_relation = 'granted_permission' then
    -- Names of the permissions, as each API publishes them in this tenant.
    insert into public.directory_api_permissions as t (organization_id, client_id, connection_id, resource_id,
        resource_app_id, permission_id, kind, value, display_name, read_at)
    select distinct on (lower(r.payload ->> 'resource_id'), p.e ->> 'kind', lower(p.e ->> 'id'))
           j.organization_id, j.client_id, j.connection_id, lower(r.payload ->> 'resource_id'),
           lower(r.payload ->> 'resource_app_id'), lower(p.e ->> 'id'), p.e ->> 'kind', p.e ->> 'value',
           p.e ->> 'name', p_now
      from private.sync_snapshot_rows r
      cross join lateral jsonb_array_elements(r.payload -> 'permissions') p(e)
     where r.job_id = j.id and r.generation = j.claim_generation and r.kind = 'directory_api'
     order by lower(r.payload ->> 'resource_id'), p.e ->> 'kind', lower(p.e ->> 'id')
    on conflict (connection_id, resource_id, kind, permission_id) do update
       set resource_app_id = excluded.resource_app_id, value = excluded.value,
           display_name = excluded.display_name, read_at = excluded.read_at;
  end if;

  -- New entries. `listed` and `whole` say whether this answer was able to show an entry of its kind.
  perform 'PRAGMA:TABLE:pg_temp.link_events (object_id text, action text, target_type text, target_id text, details jsonb, '
    'read_from timestamptz)';
  create temporary table if not exists link_events (object_id text, action text, target_type text, target_id text,
    details jsonb, read_from timestamptz) on commit drop;
  truncate pg_temp.link_events;
  with ins as (
    insert into public.directory_links (organization_id, client_id, connection_id, relation, object_type,
        object_id, link_key, target_type, target_id, details, first_seen_at, unconfirmed)
    select j.organization_id, j.client_id, j.connection_id, p_relation, otype, i.object_id, i.link_key,
           i.target_type, i.target_id, i.details, p_now,
           not case when i.target_type = 'servicePrincipal' then o.whole else o.listed end
      from pg_temp.links_in i
      join pg_temp.link_objects o on o.object_id = i.object_id
     where not exists (select 1 from public.directory_links l
                        where l.connection_id = j.connection_id and l.object_id = i.object_id
                          and l.relation = p_relation and l.link_key = i.link_key)
    returning object_id, target_type, target_id, details, unconfirmed
  ), noted as (
    insert into pg_temp.link_events select object_id, 'added', target_type, target_id, details from ins
     where not unconfirmed
  )
  select count(*) into n_added from ins;

  -- Entries that differ, came back before their absence was confirmed, or can be compared now.
  with upd as (
    update public.directory_links l
       set details = i.details, target_type = i.target_type, target_id = i.target_id, missing_since = null,
           missing_after = null, unconfirmed = b.unconfirmed and not s.shown
      from pg_temp.links_in i
      join pg_temp.link_objects o on o.object_id = i.object_id
      cross join lateral (select case when i.target_type = 'servicePrincipal' then o.whole else o.listed end) s(shown)
      join public.directory_links b on b.connection_id = j.connection_id and b.object_id = i.object_id
       and b.relation = p_relation and b.link_key = i.link_key
     where l.id = b.id
       and (b.missing_since is not null or (b.unconfirmed and s.shown) or b.details is distinct from i.details
            or b.target_type is distinct from i.target_type)
    returning l.object_id, l.target_type, l.target_id, l.details,
      case when b.unconfirmed and s.shown then 'added'
           when p_relation = 'federated_credential' and b.details is distinct from i.details then 'changed' end action
  )
  insert into pg_temp.link_events
  select u.object_id, u.action, u.target_type, u.target_id, u.details from upd u where u.action is not null;

  -- Entries Microsoft no longer returned. From a list of one page at once; from a longer one after the
  -- second complete read in a row. An answer that was not able to show an entry says nothing about it.
  with gone as (
    delete from public.directory_links l
     using pg_temp.link_objects o
     where l.connection_id = j.connection_id and l.relation = p_relation and l.object_id = o.object_id
       and case when l.target_type = 'servicePrincipal' then o.whole else o.listed end
       and (not o.paged or l.missing_since is not null)
       and not exists (select 1 from pg_temp.links_in i
                        where i.object_id = l.object_id and i.link_key = l.link_key)
    returning l.object_id, l.target_type, l.target_id, l.details, l.unconfirmed, l.missing_after
  ), noted as (
    insert into pg_temp.link_events select object_id, 'removed', target_type, target_id, details, missing_after
      from gone where not unconfirmed
  )
  select count(*) into n_removed from gone;
  update public.directory_links l
     set missing_since = p_now,
         missing_after = case when l.target_type = 'servicePrincipal' then o.earlier_whole else o.earlier_listed end
    from pg_temp.link_objects o
   where l.connection_id = j.connection_id and l.relation = p_relation and l.object_id = o.object_id
     and o.paged and l.missing_since is null
     and case when l.target_type = 'servicePrincipal' then o.whole else o.listed end
     and not exists (select 1 from pg_temp.links_in i
                      where i.object_id = l.object_id and i.link_key = l.link_key);

  insert into public.directory_link_reads as t (organization_id, client_id, connection_id, relation, object_type,
      object_id, state, reason, links, read_at, listed_at, complete_at, checked_at)
  select j.organization_id, j.client_id, j.connection_id, p_relation, otype, o.object_id, o.state, o.reason,
         coalesce(n.links, 0), case when o.state = 'not_read' then o.earlier else p_now end,
         case when o.listed then p_now else o.earlier_listed end,
         case when o.whole then p_now else o.earlier_whole end, p_now
    from pg_temp.link_objects o
    left join (select l.object_id, count(*) links from public.directory_links l
                where l.connection_id = j.connection_id and l.relation = p_relation
                group by l.object_id) n on n.object_id = o.object_id
  on conflict (connection_id, object_id, relation) do update
     set state = excluded.state, reason = excluded.reason, links = excluded.links,
         read_at = excluded.read_at, listed_at = excluded.listed_at, complete_at = excluded.complete_at,
         checked_at = excluded.checked_at;

  -- History: since the last read that was able to show the entry. Without one, this read is the start.
  update pg_temp.link_events e
     set read_from = coalesce(e.read_from, case when e.target_type = 'servicePrincipal' then o.earlier_whole
                                                else o.earlier_listed end)
    from pg_temp.link_objects o where o.object_id = e.object_id;
  delete from pg_temp.link_events where read_from is null;
  if p_relation = 'group_member' then
    select coalesce(jsonb_agg(jsonb_build_object('area', 'member', 'action', 'changed', 'object_type', 'group',
             'object_id', x.object_id, 'object_name', x.object_name,
             'details', jsonb_build_object('added', x.added, 'removed', x.removed, 'left', x.links,
               'addedIds', x.added_ids, 'removedIds', x.removed_ids), 'read_from', x.read_from)), '[]'::jsonb)
      into more
      from (select o.object_id, o.object_name, min(e.read_from) read_from, k.links,
                   count(*) filter (where e.action = 'added') added,
                   count(*) filter (where e.action = 'removed') removed,
                   coalesce(to_jsonb((array_agg(e.target_type || ':' || e.target_id order by e.target_id)
                     filter (where e.action = 'added'))[1:50]), '[]'::jsonb) added_ids,
                   coalesce(to_jsonb((array_agg(e.target_type || ':' || e.target_id order by e.target_id)
                     filter (where e.action = 'removed'))[1:50]), '[]'::jsonb) removed_ids
              from pg_temp.link_events e
              join pg_temp.link_objects o on o.object_id = e.object_id
              join public.directory_link_reads k on k.connection_id = j.connection_id
               and k.object_id = o.object_id and k.relation = p_relation
             group by o.object_id, o.object_name, k.links) x;
  elsif p_relation = 'granted_permission' then
    select coalesce(jsonb_agg(jsonb_build_object('area', v_area, 'action', e.action, 'object_type', otype,
             'object_id', o.object_id, 'object_name', o.object_name, 'target_type', e.target_type,
             'target_id', e.target_id,
             'details', jsonb_strip_nulls(jsonb_build_object('permissionId', e.details -> 'roleId',
               'permission', a.value, 'api', coalesce(e.details ->> 'resourceName', api.display_name),
               'apiId', coalesce(api.app_id, a.resource_app_id), 'grantedAt', e.details -> 'grantedAt')),
             'high_impact', h.permission_id is not null, 'read_from', e.read_from)), '[]'::jsonb)
      into more
      from pg_temp.link_events e
      join pg_temp.link_objects o on o.object_id = e.object_id
      left join public.directory_api_permissions a on a.connection_id = j.connection_id
       and a.resource_id = e.target_id and a.kind = 'role' and a.permission_id = e.details ->> 'roleId'
      left join public.directory_objects api on api.connection_id = j.connection_id
       and api.object_type = 'service_principal' and api.object_id = e.target_id
      left join private.high_impact_permissions() h on h.permission_id = e.details ->> 'roleId'
       and coalesce(api.app_id, a.resource_app_id) = private.graph_application_id();
  else
    select coalesce(jsonb_agg(jsonb_build_object('area', v_area, 'action', e.action, 'object_type', otype,
             'object_id', o.object_id, 'object_name', o.object_name, 'target_type', e.target_type,
             'target_id', e.target_id,
             'details', case when v_area = 'owner'
               then case when o.state = 'complete' then jsonb_build_object('left', k.links) else '{}'::jsonb end
               else jsonb_strip_nulls(jsonb_build_object('name', e.details -> 'name', 'issuer', e.details -> 'issuer',
                      'subject', e.details -> 'subject', 'audiences', e.details -> 'audiences')) end,
             'read_from', e.read_from)), '[]'::jsonb)
      into more
      from pg_temp.link_events e
      join pg_temp.link_objects o on o.object_id = e.object_id
      join public.directory_link_reads k on k.connection_id = j.connection_id
       and k.object_id = o.object_id and k.relation = p_relation;
  end if;
  events := events || more;
  perform private.record_directory_changes(conn, p_now, events);

  -- Complete only when every object of the list was covered and no limit applies to any of them. An
  -- object the latest list did not return is the question of that list, but its limit still counts.
  limited := exists (
    select 1 from public.directory_link_reads k
      join public.directory_objects o on o.connection_id = k.connection_id and o.object_type = k.object_type
       and o.object_id = k.object_id and o.not_returned_since is null
     where k.connection_id = j.connection_id and k.relation = p_relation and private.is_read_limit(k.reason));
  if unread is null and exists (
    select 1 from public.directory_objects o
      left join pg_temp.link_objects x on x.object_id = o.object_id
     where o.connection_id = j.connection_id and o.object_type = otype
       and o.not_returned_since is null and o.missing_since is null
       and (x.object_id is null or (x.state = 'not_read' and not private.is_read_limit(x.reason)))) then
    unread := 'Microsoft Graph gave no answer for some objects';
  end if;
  update public.cloud_connections c
     set capabilities = coalesce(c.capabilities, '{}'::jsonb) || jsonb_build_object(cap,
           case when unread is null and not limited
             then jsonb_build_object('status', 'available', 'checkedAt', read_at, 'lastCompleteAt', read_at)
             else jsonb_strip_nulls(jsonb_build_object('status', 'partial', 'checkedAt', read_at,
                    'message', left(unread, 500),
                    'limitedAt', case when unread is null then read_at
                                      else c.capabilities -> cap ->> 'limitedAt' end,
                    'lastCompleteAt', c.capabilities -> cap ->> 'lastCompleteAt')) end)
   where c.id = j.connection_id
  returning c.capabilities -> cap into stored;
  insert into private.directory_reads (connection_id, capability, job_id, claim_generation)
  values (j.connection_id, cap, j.id, j.claim_generation)
  on conflict (connection_id, capability) do update
     set job_id = excluded.job_id, claim_generation = excluded.claim_generation;
  delete from private.directory_unmarked_lists u
   where u.connection_id = j.connection_id and u.capability = cap;
  delete from private.sync_snapshot_rows r
   where r.job_id = j.id
     and ((r.kind = 'directory_link' and r.payload ->> 'relation' = p_relation)
          or (r.kind = 'directory_api' and p_relation = 'granted_permission'));
  return jsonb_build_object('added', n_added, 'removed', n_removed, 'capability', stored,
    'objects', (select count(*) from pg_temp.link_objects),
    'links', (select coalesce(sum(k.links), 0) from public.directory_link_reads k
               where k.connection_id = j.connection_id and k.relation = p_relation));
end;
$$;

-- States stored before this rule: a read with limits was recorded as a complete one. Nothing is read
-- again; the date stays, as the date of a read with limits.
with found as (
  select distinct c.id, cap.k, c.capabilities -> cap.k s
    from public.cloud_connections c
    cross join (values ('application_owner'), ('service_principal_owner'), ('granted_permission'),
                       ('federated_credential'), ('group_member')) rel(n)
    cross join lateral (select private.relation_capability(rel.n) k) cap
    cross join lateral (select private.try_timestamptz(c.capabilities -> cap.k ->> 'lastCompleteAt') at) whole
    join public.directory_link_reads r on r.connection_id = c.id and r.relation = rel.n
     and private.is_read_limit(r.reason)
     and (r.complete_at is null or date_trunc('milliseconds', r.complete_at) < whole.at)
    -- An object that came later says nothing about that read.
    join public.directory_objects o on o.connection_id = r.connection_id and o.object_type = r.object_type
     and o.object_id = r.object_id and o.not_returned_since is null
     and date_trunc('milliseconds', o.first_seen_at) <= whole.at
   where c.provider = 'microsoft_graph'
), corrected as (
  select f.id, jsonb_object_agg(f.k, (f.s - 'lastCompleteAt') || jsonb_build_object(
           'limitedAt', f.s -> 'lastCompleteAt',
           'status', case f.s ->> 'status' when 'available' then 'partial' else f.s ->> 'status' end)) states
    from found f group by f.id
)
update public.cloud_connections c set capabilities = c.capabilities || x.states
  from corrected x where x.id = c.id;

-- ---------------------------------------------------------------------------------------------
-- Where an application comes from (D4)
-- ---------------------------------------------------------------------------------------------
-- Application IDs Microsoft publishes as its own, read on 2027-01-01. The pages and the names are in
-- src/lib/domain/microsoft-applications.json; a test compares both lists. An application ID belongs to
-- one application in every tenant. A name proves nothing and is never used.
-- This function and the next are in PL/pgSQL because they run for every application of a directory: in SQL
-- the list was prepared again for each row, 2.8 s instead of 0.15 s for 19,000 applications.
create function private.is_microsoft_application(p_app_id text)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
begin
  return coalesce(lower(p_app_id) = any ('{
    00000002-0000-0ff1-ce00-000000000000,00000006-0000-0ff1-ce00-000000000000,00000007-0000-0000-c000-000000000000,
    00000009-0000-0000-c000-000000000000,00000015-0000-0000-c000-000000000000,00b41c95-dab0-4487-9791-b9d2c32c80f2,
    03509b1f-54e9-4557-a555-19a090903b84,041e4c2d-ba3e-46a1-9347-5bc4054c8af4,04b07795-8ddb-461a-bbee-02f9e1bf7b46,
    04d97d71-f71f-450b-8b44-f638d5d1b5d6,04f0c124-f2bc-4f59-8241-bf6df9866bbd,0527d918-8aec-4c44-9f4e-86cc8b88d87b,
    065d9450-1e87-434e-ac2f-69af271549ed,079013fb-85d0-4d99-87d0-aeca060231e3,08e18876-6177-487e-b8b5-cf950c1e598c,
    091c98b0-a1c9-4b02-b62c-7753395ccabe,09be0be4-1874-4f49-bc5c-78e6fc2a8065,0b820e0a-8d08-45d1-8740-bde894f7e1c2,
    0bfc4568-a4ba-4c58-bd3e-5d3e76bd7fff,0cb2a3b9-c0b0-4f92-95e2-8955085f78c2,0eda3b13-ddc9-4c25-b7dd-2f6ea073d6b7,
    0ef09fa7-413d-4a9f-a7a5-32f8f62b7598,110797d6-4a5e-4e58-a06d-f1bf3f3a8069,11f6c209-c042-4da5-acb9-8d3546fe506f,
    133c4dc0-9d5f-4826-9f7b-6bb3d3867e6a,14d82eec-204b-4c2f-b7e8-296a70dab67e,1884bdbf-452a-4a11-9c76-afdbdb1b3768,
    1950a258-227b-4e31-a9cf-717495945fc2,19679030-48d8-445f-b27c-311bb3be8a2c,19a92965-3c11-4ed7-a1bd-9b66785dd4c6,
    19dd5b37-d116-48cb-90d2-4aa56696cba1,1b3c667f-cde3-4090-b60b-3d2abd0117f0,1b730954-1685-4b74-9bfd-dac224a7b894,
    1fec8e78-bce4-4aaf-ab1b-5451cc387264,22098786-6e16-43cc-a27d-191a01a1e3b5,22618bd1-b6aa-45f0-8ebd-718d158d888d,
    226e4631-c980-4b11-9c96-5e26bb14dafc,257fc75b-c7b8-434b-a467-fcfc16cb7ab6,265378aa-7259-4b82-af51-0c97c6cbc0ca,
    268761a2-03f3-40df-8a8b-c3db24145b6b,26a7ee05-5602-4d76-a7ba-eae8b7b67941,27922004-5251-4030-b22d-91ecd9a37ea4,
    27f13ec4-0f4e-4840-b547-1a0181666256,282c9137-f94e-4287-8223-9b60f2974e5c,291bcb22-15e5-4341-8f91-feb152d655ee,
    299fa2bd-f53a-45b1-b501-1056398454bc,2ad88395-b77d-4561-9441-d0e40824f9bc,2b61b865-d0bd-4c60-9efa-6fa934eefaac,
    2bc50526-cdc3-4e36-a970-c284c34cbd6e,2c1229aa-16c5-4ff5-b46b-4f7fe2a2a9c8,2c37df23-0c28-4fbf-9b2a-d5fd6277bf92,
    2db8cb1d-fb6c-450b-ab09-49b6ae35186b,2e49aa60-1bd3-43b6-8ab6-03ada3d9f08b,2f29638c-34d4-4cf2-a16a-7caf612cee15,
    2f3b013e-5dc4-4b2a-831f-47ba08353237,2f6713e6-1e21-4a83-91b4-5bf9a2378f81,2f7b4d11-d621-4079-9798-27f548d681f1,
    2fd908ad-0664-4344-b9be-cd3e8b574c38,32166110-0424-4622-8b0d-4e50f4da7a74,325e8307-defd-47df-aeff-15152ea6e5bf,
    34cc6120-8c17-428c-b5aa-bede141fb74a,363a906a-1ceb-41ea-9f20-884c694f2fc2,36ee54ac-414c-41ef-afde-2ddfd25d5408,
    37ff607d-6be1-4c1b-a5f8-e5ad92b55975,3852314e-aab9-42c3-a859-5b5b88a90000,386ce8c0-7421-48c9-a1df-2a532400339f,
    38a893b6-d74c-4786-8fe7-bc3b4318e881,38c77d00-5fcb-4cce-9d93-af4738258e3c,38ec0b21-8bde-4473-950b-819ceb3ed233,
    3957683c-3a48-4a6c-8706-a6e2d6883b02,3a225c96-d62a-44ce-b3ec-bd4e8e9befef,3d3f56ed-9c38-4480-b172-0fa5d8838516,
    3e050dd7-7815-46a0-8263-b73168a42c10,3e62f81e-590b-425b-9531-cad6683656cf,44a02aaa-7145-4925-9dcd-79e6e1b94eff,
    44a34657-125d-4be1-b08d-87a07b336d24,44f229e1-5c76-4d68-8b7c-83cbfd54ab7a,46e9667d-34e6-43d8-a494-6759b3ae6a5e,
    470d0752-cb06-49b2-ac83-5023fc23adae,4787c7ff-7cea-43db-8d0d-919f15c6354b,4813382a-8fa7-425e-ab75-3b753aab3abb,
    48af08dc-f6d2-435f-b2a7-069abd99c086,4906f920-9f94-4f14-98aa-8456dd5f78a8,497effe9-df71-4043-a8bb-14cf78c4b63b,
    4d079b4c-cab7-4b7c-a115-8fd51b6f8239,4e291c71-d680-4d0e-9640-0a3358e31177,50351660-e7b1-4621-8bc8-8503296a5535,
    50d9b7e0-07b6-4615-a8ae-f7f017db392a,51f81489-12ee-4a9e-aaae-a2591f45987d,5443ef98-eb7c-4354-8367-f35dffe3cba7,
    546068c3-99b1-4890-8e93-c8aeadcfe56a,5572c4c0-d078-44ce-b81c-6cbf8d3ed39e,57336123-6e14-4acc-8dcf-287b6088aa28,
    57fcbcfa-7cee-4eb1-8b25-12d2030b4ee0,585738fa-4b8c-4f90-b926-7eab8c498c69,58acb57d-f51b-4993-8f4a-4e41ad77e481,
    59d7fccf-1f97-4a79-bb78-e722112f9862,5a24b264-c8f3-474d-92f6-a998cca942c1,5c17a0cf-5493-4b86-b23d-dabc1cc46f5a,
    5d21c8e8-6d68-4b62-a3a5-bc1900513fad,5e3ce6c0-2b1f-4285-8d4b-75ee78787346,5e72ef24-048b-4aae-8fd6-8653ce2d6760,
    600def3d-4cdb-465f-9dad-dce96b255d6a,60216f25-dbae-452b-83ae-6224158ce95e,60c8bde5-3167-4f92-8fdb-059f6176dc0f,
    60d240cc-7621-469e-80f1-584c53e9cafa,60f38cf4-a0bf-4fdf-b0b5-14d3131bc031,61ccfc51-60d1-470a-9dca-f78fcf640d23,
    6204c1d1-4712-4c46-a7d9-3ed63d992682,630e0ac2-6aa6-41bd-b950-5ade41828d3a,637fcc9f-4a9b-4aaa-8713-a2a3cfda1505,
    655db33f-4580-4e63-bad1-4618764badb9,66375f6b-983f-4c2c-9701-d680650f588f,66a88757-258c-4c72-893c-3e8bed4d6899,
    6b91db1b-f05b-405a-a0b2-e3f60b28d645,6e7d203a-179d-4ae0-87da-a77dd8aa3135,6eb29b24-9d89-4f26-bf2f-9a84ed2499b8,
    6ec6a75c-d04e-4613-92da-069f88c74a13,6f459c5d-d670-409b-83a6-68b040f4cb78,71234da4-b92f-429d-b8ec-6e62652e50d7,
    71684101-1068-40b0-a0da-062710e1040d,719640cd-0337-4b0c-8e6a-431271371fab,7255edad-9269-44d0-b153-92ceffbf86fa,
    73a510c3-9946-46dd-b5ae-a8f0ae68fd04,75eb2b80-011a-4693-9a47-7971c853603c,7a575ec8-8d12-42eb-9edc-b93f3aa92c48,
    7a7f0ba2-519f-49eb-9b86-1a967ba231f3,7ab7862c-4c57-491e-8a45-d52a7e023983,7abdc2e3-67d5-4ccf-8138-e133192788e3,
    7ae974c5-1af7-4923-af3a-fb1fd14dcb7e,7c4f9118-450a-4e75-b96b-df2d0cac4c0d,7df0a125-d3be-4c96-aa54-591f83ff541c,
    7f15f9d9-cad0-44f1-bbba-d36650e07765,7f67af8a-fedc-4b08-8b4e-37c4d127b6cf,7f98cb04-cd1e-40df-9140-3bf7e2cea4db,
    80ccca67-54bd-44ab-8625-4b79c4dc7775,810dcf14-1858-4bf2-8134-4c369fa3235b,8463278f-7a65-4b3d-903c-5e66a2ad1164,
    8578e004-a5c6-46e7-913e-12f58912df43,871c010f-5e61-4fb1-83ac-98610a7e9110,872cd9fa-d31f-45e0-9eab-6e460a02d1f1,
    87684a6d-f115-436c-a231-6a4d08eb01a6,883d98cb-7d92-43b7-a194-07e51a2fa5bb,886d9650-b672-4531-b16f-4617b5492d2f,
    88c57617-94ff-4043-a396-8a85a8d38922,89bee1f7-5e6e-4d8a-9f3d-ecd601259da7,8ad75a3e-ae97-457c-baab-65bd5c95389f,
    8b62382d-110e-4db8-83a6-c7e8ee84296a,8b66798c-a359-423d-8d71-567ee6da1016,8c04f0eb-27fc-44cc-9e48-914b9202890a,
    8c1a9936-578e-4d13-9bd9-9afe53ef7de8,8c8fbf21-0ef3-4f60-81cf-0df811ff5d16,8d25f88c-09fe-41eb-9ee1-0545adf985df,
    90f610bf-206d-4950-b61d-37fa6fd1b224,929cb005-cba1-40c4-a962-ef441029cb6c,9315aedd-209b-43b3-b149-2abff6a95d59,
    9362bc14-3e81-4ef9-8b77-f1c40afe68e0,939fe80f-2eef-464f-b0cf-705d254a2cf2,945d3a88-db20-40bd-a9e3-8f2383a17c88,
    96ff4394-9197-43aa-b393-6a41652e21f8,978b42f5-e03a-4695-b8df-454959d032c8,97d27433-255e-498c-a280-0cbc9aee407e,
    9856e8dd-37b6-4749-a54b-8f6503ea93b7,996def3d-b36c-4153-8607-a6fd3c01b89f,9a375489-421a-4af5-9f4a-3dd5a8f7b0d8,
    9ba1a5c7-f17a-4de9-a1f1-6178c8d51223,9bc3ab49-b65d-410a-85ad-de819febfddc,9c60a40b-b5c5-4d01-8588-776209c80db3,
    9cee029c-6210-4654-90bb-17e6e9d36617,9e3b502c-b4a1-441d-98fd-28e482bf7e88,9e6d7425-da52-4c9d-a3bf-48ce4670f9ef,
    9ea1ad79-fdb6-4f9a-8bc3-2b70f96e34c7,9f4bb91b-347a-47ab-aba4-06db0dcb89e3,a0fe4328-8965-437b-a350-cf71409d002f,
    a306baf0-5ad8-4f6f-babf-6a286b0142ba,a4b559be-784e-49ec-9b63-7208442255e1,a522f059-bb65-47c0-8934-7db6e5286414,
    a59cef1e-2e32-4703-8dab-810d9807efeb,a672d62c-fc7b-4e81-a576-e60dc46e951d,a69788c6-1d43-44ed-9ca3-b83e194da255,
    a6d2002e-7db6-4da0-94e8-73765fdbc7fb,a7d42dcf-5f3b-41b0-8ad5-e7c5808c617a,a81833f1-fd18-490b-8598-60cd7b6b0382,
    a8adde6c-aeb4-4fd6-9d8f-c2dfdecac60a,a8f7a65c-f5ba-4859-b2d6-df772c264e9d,a94f9c62-97fe-4d19-b06d-472bed8d2bcf,
    ab9468a9-c559-47ec-86f6-2f1b48612c09,ab9b8c07-8f02-4f72-87fa-80105867a763,adc59501-b8c1-453a-a88b-9f4b244c1631,
    ae7deb89-ca76-4073-bf3e-b72165ac58e9,aeb01831-b358-4750-92ce-722e4f3ea7e8,aebc6443-996d-45c2-90f0-388ff96faa56,
    af124e86-4e96-495a-b70a-90f90ab96707,b145fb8f-d278-464f-8de1-894b596ecbde,b15cc146-2b25-46c7-90c1-daa6c3e8386b,
    b20d0d3a-dc90-485b-ad11-6031e769e221,b26aadf8-566f-4478-926f-589f601d9c74,b52893c8-bc2e-47fc-918b-77022b299bbc,
    b80a77b1-a78c-4655-9283-e40bbc285af0,b861dbcc-a7ef-4219-a005-0e4de4ea7dcf,b9f7f9ce-78c7-4651-8663-c2ba51a2556a,
    bb0fc165-b959-4e50-a8fc-309c1193e396,bd414a4d-005a-4a51-a63e-12097e3dcd19,bdb3d4c5-dc11-426e-8f04-2621dbcce738,
    bed12bc0-3a62-470d-998c-e47546e7b039,bee5ee7b-22c7-4e94-9b8b-031319e230a3,c0d2a505-13b8-4ae0-aa9e-cddd5eab0b12,
    c44b4083-3bb0-49c1-b47d-974e53cbdf3c,c495cfdc-814f-46a1-89f0-657921c9fbe0,c4c008ec-e9c5-455c-b7e3-92c49982bc84,
    c58637bb-e2e1-4312-8a00-04b5ffcd3403,c6d1e3ad-0185-40e0-a11b-0542b185d12c,c84a0f23-a0f8-4e8e-918b-57db620d110a,
    c92229fa-e4e7-47fc-81a8-01386459c021,c9b24c1a-09c1-4726-a288-709c86a12a9b,cb1056e2-e479-49de-ae31-7812af012ed8,
    cb47b44e-c0a3-47a5-85ce-3dc039c85e80,cc15fd57-2c6c-4117-a88c-83b1d56b4bbe,cd34d57a-a3ef-48b1-b84b-9686f0f7c099,
    ce384d7c-6755-471d-91aa-1b48cc519c49,ce9f9f18-dd0c-473e-b9b2-47812435e20d,ceecbdd6-288c-4be9-8445-74f139e5db19,
    cf710c6e-dfcc-4fa8-a093-d47294e44c66,cf8f0657-7610-4b05-8723-a4322ae045c6,d024ca46-2708-4d20-903e-b18b7e1d95dc,
    d0af0b2c-272b-4820-80ce-af3cc751950f,d326c1ce-6cc6-4de2-bebc-4591e5e13ef0,d3590ed6-52b3-4102-aeff-aad2292ab01c,
    d4a55fa7-2c20-434d-8942-689200452979,d6037e40-282c-493d-8f63-f255e36c6ef4,d6b5a0bd-bf3f-4a8c-b370-619fb3d0e1cc,
    d7813711-9094-4ad3-a062-cac3ec74ebe8,d7e0a6a1-dde5-4f6e-81ce-781fa7483834,d8fa9ca8-15de-4a33-b719-9c944b9b2e3e,
    d93420f9-abc8-46b7-b7fc-30ec1f007ee2,d9ce8cfa-8bd8-4ff1-b39b-5e5dd5742935,dac3dc4c-8be0-4972-8c97-e0a8500927f3,
    dad3c6de-ed58-42ef-989f-9c0303aaeedc,db966cd2-032b-4f21-b7c2-eadd3d68c2f2,dc426ec9-396a-46fd-8445-564554907e34,
    dd63a01a-ae84-4d07-bf60-69dadeaa8c89,dd762716-544d-4aeb-a526-687b73838a22,de490f5e-b798-48d8-ae3b-c220d7494cef,
    de8bc8b5-d9f9-48b1-a8ad-b748da725064,de8e0d25-0c9e-4230-87d6-cf379be2f1bd,de9fe347-3128-4a28-9b19-cd4ecca1f526,
    e1255f48-529f-4573-8ad2-8b13d784cd1c,e548fb5c-c385-41a6-a31d-6dbc2f0ca8a3,e582717c-581c-4a51-a8d7-5cd28f59497a,
    e64aa8bc-8eb4-40e2-898b-cf261a25954f,e8ab36af-d4be-4833-a38b-4d6cf1cfd525,e8c38929-689f-4155-96f7-ab45b0f67cec,
    e97edbaf-39b2-4546-ba61-0a24e1bef890,e9c51622-460d-4d3d-952d-966a5b1da34c,ea0616ba-638b-4df5-95b9-636659ae5121,
    ea62c1c6-550b-4238-8ea7-c55a85d86be8,ebf6b2b7-c635-4217-b6b7-21de4ac65764,ec245c98-4a90-40c2-955a-88b727d97151,
    edfdd43b-26b5-498b-b89f-515ddf78dcc2,ee90a17f-1cb7-4909-be27-dfc2dcc4dc15,ef47e344-4bff-4e28-87da-6551a21ffbe0,
    ef947699-9b52-4b31-9a37-ef325c6ffc47,f034940d-60b7-4587-afc9-ac1786ad7419,f05ff7c9-f75a-4acd-a3b5-f4b6a870245d,
    f0b72488-7082-488a-a7e8-eada97bd842d,f10573e9-a3c7-41b4-b203-4b1baed8fc8c,f1a1e36a-d61f-4283-9f48-0867636e332c,
    f3b07414-6bf4-46e6-b63f-56941f3f4128,f40b99cd-675e-4ce8-ae86-47b77d2a9c4d,f448d7e5-e313-4f90-a3eb-5dbb3277e4b3,
    f44b1140-bc5e-48c6-8dc0-5cf5a53c0e34,f53895d3-095d-408f-8e93-8f94b391404e,f9a5ac11-cab3-45f0-9d0f-83463ba2e34c,
    fa69122a-0a5e-41f1-beed-ca317370fb56,fac5b0fe-9b16-4ae3-b20b-324ec3f033d3,fbc61429-7762-4b4a-8f9d-c728a1a5e792,
    fc0f3af4-6835-4174-b806-f7db311fd2f3,fc4979e5-0aa5-429f-b13a-5d1365be5566,fca5a20d-55aa-4395-9c2f-c6147f3c9ffa,
    fcf50ee5-8107-45e4-9a37-838727a360f5,fdd7719f-d61e-4592-b501-793734eb8a0e,feb2c8aa-4f70-4881-abec-521141627b04,
    ffa7d2fe-fc04-4599-9f6d-7ca06dd0c4fd
  }'::text[]), false);
end;
$$;
-- As private.directory_origin, which goes by the owner Microsoft returned; where that is missing or is
-- another organization, Microsoft's own list decides. What the checks leave out stays with the
-- first function: a permission granted to an application is the customer's decision, whoever wrote it.
create function private.application_origin(
  p_type text, p_sub_type text, p_properties jsonb, p_tenant text, p_app_id text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v text := private.directory_origin(p_type, p_sub_type, p_properties, p_tenant);
begin
  if v in ('external', 'unknown') and private.is_microsoft_application(p_app_id) then
    return 'microsoft';
  end if;
  return v;
end;
$$;
revoke all on function private.is_microsoft_application(text) from public, anon;
revoke all on function private.application_origin(text, text, jsonb, text, text) from public, anon;
grant execute on function private.is_microsoft_application(text) to authenticated;
grant execute on function private.application_origin(text, text, jsonb, text, text) to authenticated;

create or replace function private.directory_row(o public.directory_objects)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select (to_jsonb(o) - 'organization_id' - 'created_at' - 'updated_at' - 'secrets_read_at' - 'certificates_read_at')
    || jsonb_build_object(
      'origin', private.application_origin(o.object_type, o.sub_type, o.properties, o.tenant_id, o.app_id),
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
         when 'origin_tenant' then private.application_origin(p_type, o.sub_type, o.properties, v_tenant, o.app_id) = 'tenant'
         when 'origin_microsoft' then private.application_origin(p_type, o.sub_type, o.properties, v_tenant, o.app_id) = 'microsoft'
         when 'origin_external' then private.application_origin(p_type, o.sub_type, o.properties, v_tenant, o.app_id) = 'external'
         when 'origin_unknown' then private.application_origin(p_type, o.sub_type, o.properties, v_tenant, o.app_id) = 'unknown'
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

create or replace function public.directory_application_search(p_org uuid, p_query text, p_limit integer default 8)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with q as (select lower(btrim(p_query)) v where char_length(btrim(p_query)) between 2 and 200),
  hit as (
    select o.id, o.connection_id, o.client_id, o.object_type, o.object_id, o.app_id, o.display_name,
           private.application_origin(o.object_type, o.sub_type, o.properties, o.tenant_id, o.app_id) origin,
           case when o.object_id = q.v or o.app_id = q.v then 0
                when starts_with(lower(o.display_name), q.v) then 1 else 2 end as rank
      from q join public.directory_objects o
        on o.organization_id = p_org and o.object_type in ('application', 'service_principal')
       and o.not_returned_since is null
       and (strpos(lower(coalesce(o.display_name, '')), q.v) > 0 or o.object_id = q.v or o.app_id = q.v)
      join public.cloud_connections c on c.id = o.connection_id and c.status <> 'disabled'
     where o.client_id in (select private.accessible_client_ids('identity.view'))
     order by rank, case private.application_origin(o.object_type, o.sub_type, o.properties, o.tenant_id, o.app_id)
                      when 'tenant' then 0 when 'external' then 1 when 'unknown' then 2 else 3 end,
              lower(o.display_name), o.object_type, o.object_id
     limit least(greatest(coalesce(p_limit, 8), 1), 50)
  )
  select coalesce(jsonb_agg(to_jsonb(h) - 'rank' order by h.rank,
           case h.origin when 'tenant' then 0 when 'external' then 1 when 'unknown' then 2 else 3 end,
           lower(h.display_name), h.object_type, h.object_id), '[]'::jsonb) from hit h;
$$;

-- `origin_*` count what the lists show. The checks leave out only what is registered in a directory of
-- Microsoft, and `grants_of` is the number of applications their answer is about.
create or replace function public.directory_checks(p_org uuid, p_client uuid default null)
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
           private.directory_origin(o.object_type, o.sub_type, o.properties, c.tenant) registered,
           private.application_origin(o.object_type, o.sub_type, o.properties, c.tenant, o.app_id) origin,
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
     where a.registered <> 'microsoft' and k.end_at <= now() + make_interval(days => c.days)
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
         'grants_of', count(*) filter (where a.object_type = 'service_principal' and a.registered <> 'microsoft'),
         'grants_read', count(*) filter (where a.object_type = 'service_principal' and a.registered <> 'microsoft' and a.grants_state = 'complete'),
         'high_impact', count(*) filter (where i.object_id is not null and a.registered <> 'microsoft'),
         'high_impact_microsoft', count(*) filter (where i.object_id is not null and a.registered = 'microsoft'))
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

-- ---------------------------------------------------------------------------------------------
-- Notices name the service of a connection (D2)
-- ---------------------------------------------------------------------------------------------
-- The same as connectionLabel() in src/lib/domain/connection-name.ts: the service once, at the end.
create function private.connection_label(p_provider text, p_name text, p_max integer default 120)
returns text
language sql
immutable
set search_path = ''
as $$
  select left(coalesce(nullif(btrim(regexp_replace(p_name, '(\s*\((Azure|Microsoft Graph)\))+$', '')), ''), p_name), p_max)
         || case p_provider when 'microsoft_graph' then ' (Microsoft Graph)' else ' (Azure)' end;
$$;
revoke all on function private.connection_label(text, text, integer) from public, anon, authenticated;

create or replace function private.notify_directory_changes(p_connection_id uuid)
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
        left('Directory: ' || private.connection_label(conn.provider, conn.display_name) || '. Found by comparing two complete reads.', 1000),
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
          left('Directory: ' || private.connection_label(conn.provider, conn.display_name) || '. '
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
      left('First read of ' || private.connection_label(conn.provider, conn.display_name) || '. Counted: credentials that expire within ' || days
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
      left('Directory: ' || private.connection_label(conn.provider, conn.display_name) || '. Microsoft returned ' || to_char(r.end_at at time zone 'UTC', 'DD Mon YYYY HH24:MI')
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
      left('Credential of ' || private.connection_label(c.provider, c.display_name, 60)
           || coalesce(' and ' || private.connection_label(partner.provider, partner.display_name, 60), '') || case v_stage when 'expired' then ' has expired'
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

-- A worker from before 20261230000200 asks for all connections at once. It had its own copy of the text,
-- with the name alone; now there is one.
create or replace function public.notify_expiring_credentials()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
  sent integer := 0;
begin
  for r in select c.id from public.cloud_connections c
            where not c.is_synthetic and c.status <> 'disabled'
              and (c.provider = 'microsoft_graph' or c.credential_expires_at is not null)
            order by c.id
  loop
    sent := sent + private.announce_credentials(r.id);
  end loop;
  return sent;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Which worker gets a job
-- ---------------------------------------------------------------------------------------------
-- The worker of contract 6 writes a read with limits as a complete one over what this database found, so
-- it gets no job any more. Contract 5 reads no relations and goes on working.
create or replace function public.claim_sync_job(p_worker text, p_contract integer)
returns setof public.sync_jobs
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_contract is null or p_contract not in (5, 7) then
    raise exception 'worker contract mismatch' using errcode = '22023';
  end if;
  return query select * from private.claim_sync_job_v0(p_worker);
end;
$$;

create or replace function public.claim_sync_job_scoped(p_worker text, p_connection_id uuid, p_contract integer)
returns setof public.sync_jobs
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_contract is null or p_contract not in (5, 7) then
    raise exception 'worker contract mismatch' using errcode = '22023';
  end if;
  return query select * from private.claim_sync_job_scoped_v0(p_worker, p_connection_id);
end;
$$;

commit;

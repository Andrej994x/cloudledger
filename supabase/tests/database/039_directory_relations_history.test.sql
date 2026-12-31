-- pgTAP: relations, checks and history of a directory, and who may read anything derived from it
-- (20261231000100, 20261231000200, 20261231000300). Every id, tenant and name is invented. The object
-- ids are the same in every directory on purpose: nothing may cross from one to another.
begin;
create extension if not exists pgtap with schema extensions;
select plan(124);

-- Organizations O1 (clients A and B) and O2 (client C). e1: directory of A; e2: the same tenant for B;
-- e3: another tenant of A; e4: directory of C.
insert into auth.users (id, email)
select ('00000000-0000-4000-8000-0000000039f' || n)::uuid, 'relations-' || n || '@example.test' from generate_series(1, 5) n;
insert into private.terms_acceptances (user_id, version, method)
select id, private.current_terms_version(), 'terms_screen' from auth.users
on conflict (user_id) do update set version = excluded.version;
insert into public.organizations (id, name) values
  ('00000000-0000-4000-8000-0000000039a1', 'Relations Org 1'),
  ('00000000-0000-4000-8000-0000000039a2', 'Relations Org 2');
insert into public.organization_members (organization_id, user_id, role, client_access) values
  ('00000000-0000-4000-8000-0000000039a1', '00000000-0000-4000-8000-0000000039f1', 'owner', 'all'),
  ('00000000-0000-4000-8000-0000000039a1', '00000000-0000-4000-8000-0000000039f2', 'finance', 'all'),
  ('00000000-0000-4000-8000-0000000039a1', '00000000-0000-4000-8000-0000000039f3', 'security_analyst', 'restricted'),
  ('00000000-0000-4000-8000-0000000039a2', '00000000-0000-4000-8000-0000000039f4', 'owner', 'all'),
  ('00000000-0000-4000-8000-0000000039a1', '00000000-0000-4000-8000-0000000039f5', 'viewer', 'all');
insert into public.clients (id, organization_id, name) values
  ('00000000-0000-4000-8000-0000000039c1', '00000000-0000-4000-8000-0000000039a1', 'Client A'),
  ('00000000-0000-4000-8000-0000000039c2', '00000000-0000-4000-8000-0000000039a1', 'Client B'),
  ('00000000-0000-4000-8000-0000000039c3', '00000000-0000-4000-8000-0000000039a2', 'Client C');
insert into public.client_members (organization_id, client_id, user_id) values
  ('00000000-0000-4000-8000-0000000039a1', '00000000-0000-4000-8000-0000000039c1', '00000000-0000-4000-8000-0000000039f3');
insert into public.cloud_connections (id, organization_id, client_id, provider, display_name, auth_method,
  external_tenant_id, application_id, status)
select ('00000000-0000-4000-8000-0000000039' || v.n)::uuid, c.organization_id, c.id, v.provider, 'Conn ' || v.n,
       'service_principal', v.tenant, v.app, 'active'
  from (values
    ('e1', 'c1', 'microsoft_graph', '39393939-0000-4000-8000-000000000001', '39393939-0000-4000-8000-0000000000b1'),
    ('e2', 'c2', 'microsoft_graph', '39393939-0000-4000-8000-000000000001', '39393939-0000-4000-8000-0000000000b1'),
    ('e3', 'c1', 'microsoft_graph', '39393939-0000-4000-8000-000000000002', '39393939-0000-4000-8000-0000000000b2'),
    ('e4', 'c3', 'microsoft_graph', '39393939-0000-4000-8000-000000000001', '39393939-0000-4000-8000-0000000000b1')) v(n, client, provider, tenant, app)
  join public.clients c on c.id = ('00000000-0000-4000-8000-0000000039' || v.client)::uuid;

create function pg_temp.id(p text) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-8000-0000000039' || p)::uuid $$;
create function pg_temp.job(p_n text, p_conn text) returns void language sql as $$
  insert into public.sync_jobs (id, organization_id, client_id, connection_id, kind, trigger, status,
    claim_generation, locked_by, locked_at, started_at)
  select pg_temp.id(p_n), c.organization_id, c.client_id, c.id, 'identity', 'manual', 'running', 1, 'w', now(), now()
    from public.cloud_connections c where c.id = pg_temp.id(p_conn);
$$;
select pg_temp.job('b' || n, 'e' || n) from generate_series(1, 4) n;
create function pg_temp.lease(p_n text) returns void language sql as $$
  select set_config('request.headers', case when p_n is null then '{}' else
    json_build_object('x-cloudledger-lease', pg_temp.id(p_n) || ':' || (select j.claim_generation from public.sync_jobs j
                                                                          where j.id = pg_temp.id(p_n)))::text end, true);
$$;
-- The next attempt of a job: one attempt stores each list once.
create function pg_temp.next(p_n text) returns void language plpgsql as $$
begin
  perform pg_temp.lease(null);
  update public.sync_jobs set claim_generation = claim_generation + 1 where id = pg_temp.id(p_n);
  perform pg_temp.lease(p_n);
end;
$$;
create temp table t_base as select date_trunc('milliseconds', now()) - interval '9 hours' t0;
create function pg_temp.at(p_hours numeric) returns timestamptz language sql as $$
  select t0 + make_interval(secs => (p_hours * 3600)::int) from t_base $$;
create function pg_temp.read(p_job text, p_type text, p_rows jsonb, p_hours numeric) returns jsonb
language plpgsql as $$
declare
  answer jsonb;
begin
  perform pg_temp.lease(p_job);
  perform public.sync_stage_rows(pg_temp.id(p_job), 'directory_object', p_rows);
  answer := public.sync_commit_directory(pg_temp.id(p_job), p_type, jsonb_array_length(p_rows), pg_temp.at(p_hours));
  perform pg_temp.next(p_job);
  return answer;
end;
$$;
create function pg_temp.obj(p_type text, p_id text, p_name text, p_more jsonb default '{}') returns jsonb
language sql as $$
  select jsonb_build_object('object_type', p_type, 'object_id', p_id, 'display_name', p_name) || p_more $$;
create function pg_temp.app(p_id text, p_name text, p_more jsonb default '{}') returns jsonb language sql as $$
  select pg_temp.obj('application', p_id, p_name, jsonb_build_object('app_id', 'appid-' || p_id,
    'properties', '{"secretsReturned":true,"certificatesReturned":true}'::jsonb)
    || replace(p_more::text, '@soon', to_char(now() at time zone 'UTC' + interval '10 days', 'YYYY-MM-DD"T"00:00:00"Z"'))::jsonb) $$;
create function pg_temp.sp(p_id text, p_name text, p_owner text, p_more jsonb default '{}') returns jsonb language sql as $$
  select pg_temp.obj('service_principal', p_id, p_name, jsonb_build_object('app_id', 'appid-' || p_id, 'sub_type', 'Application',
    'properties', jsonb_strip_nulls(jsonb_build_object('secretsReturned', true, 'certificatesReturned', true,
      'appOwnerOrganizationId', p_owner))) || p_more) $$;
-- One staged object of a relation: links as "type:id".
create function pg_temp.rel(p_relation text, p_object text, p_links text[], p_state text default 'complete',
                            p_reason text default null, p_paged boolean default false) returns jsonb language sql as $$
  select jsonb_strip_nulls(jsonb_build_object('relation', p_relation, 'object_id', p_object, 'state', p_state,
    'reason', p_reason, 'paged', p_paged, 'links', coalesce((select jsonb_agg(jsonb_build_object('key', split_part(l, ':', 2),
      'target_type', split_part(l, ':', 1), 'target_id', split_part(l, ':', 2))) from unnest(p_links) l), '[]'::jsonb))) $$;
create function pg_temp.grants(p_object text, p_roles text[]) returns jsonb language sql as $$
  select jsonb_build_object('relation', 'granted_permission', 'object_id', p_object, 'state', 'complete',
    'links', coalesce((select jsonb_agg(jsonb_build_object('key', 'sp-graph:' || r, 'target_type', 'servicePrincipal',
      'target_id', 'sp-graph', 'details', jsonb_build_object('roleId', r, 'resourceName', 'Microsoft Graph',
        'grantedAt', '2026-11-01T10:00:00Z'))) from unnest(p_roles) r), '[]'::jsonb)) $$;
create function pg_temp.links(p_job text, p_relation text, p_rows jsonb, p_hours numeric, p_incomplete text default null)
returns jsonb language plpgsql as $$
declare
  answer jsonb;
begin
  perform pg_temp.lease(p_job);
  perform public.sync_stage_rows(pg_temp.id(p_job), 'directory_link', p_rows);
  answer := public.sync_commit_directory_links(pg_temp.id(p_job), p_relation, jsonb_array_length(p_rows), pg_temp.at(p_hours), p_incomplete);
  perform pg_temp.next(p_job);
  return answer;
end;
$$;
create function pg_temp.events(p_conn text) returns text language sql as $$
  select coalesce(string_agg(h.area || '/' || h.action || '/' || coalesce(h.object_id, h.details ->> 'count')
                             || coalesce('/' || (h.details ->> 'permission'), ''), ' '
                             order by h.area, h.action, h.object_id), 'none')
    from public.directory_changes h where h.connection_id = pg_temp.id(p_conn) $$;

-- 1. The worker's version
select throws_ok($$ select * from public.claim_sync_job('old', 4) $$, '22023', null, 'an older worker gets no job');
select lives_ok($$ select * from public.claim_sync_job('current', 5) $$, 'the worker from before the relations goes on working');
select lives_ok($$ select * from public.claim_sync_job('new', 6) $$, 'and so does the one that reads them');
update public.sync_jobs set status = 'running', claim_generation = 1, locked_by = 'w' where connection_id in (select pg_temp.id('e' || n) from generate_series(1, 4) n);

-- 2. The first read is the starting point: nothing is reported as a change
select pg_temp.read('b1', 'user', jsonb_build_array(pg_temp.obj('user', 'u1', 'Ana Example', '{"user_principal_name":"ana@t1.example"}'),
  pg_temp.obj('user', 'u2', 'Bojan Example')), 1);
select pg_temp.read('b1', 'group', jsonb_build_array(pg_temp.obj('group', 'g1', 'Operations'), pg_temp.obj('group', 'g2', 'Hidden group')), 1);
select pg_temp.read('b1', 'application', jsonb_build_array(
  pg_temp.app('a1', 'Billing', '{"requested":[{"key":"graph:role:r1","resourceAppId":"00000003-0000-0000-c000-000000000000","permissionId":"19dbc75e-c2e2-444c-a770-ec69d8559fc7","kind":"role"},{"key":"graph:scope:s1","resourceAppId":"00000003-0000-0000-c000-000000000000","permissionId":"s1","kind":"scope"}]}'),
  pg_temp.app('a2', 'Portal', '{"requested":[]}'), pg_temp.app('a3', 'Unread')), 1);
select pg_temp.read('b1', 'service_principal', jsonb_build_array(
  pg_temp.sp('a1', 'Billing', '39393939-0000-4000-8000-000000000001'),
  pg_temp.sp('sp-graph', 'Microsoft Graph', 'f8cdef31-a31e-4b4a-93e4-5f571e91255a', '{"app_id":"00000003-0000-0000-c000-000000000000"}'),
  pg_temp.sp('sp-ext', 'Vendor app', '39393939-0000-4000-8000-0000000000ff'),
  pg_temp.sp('sp-none', 'No owner known', null),
  pg_temp.sp('sp-mi', 'vm-identity', null, '{"sub_type":"ManagedIdentity","properties":{"azureResourceId":"/subscriptions/s/resourcegroups/rg/providers/microsoft.compute/virtualmachines/vm1"}}')), 1);
select is(pg_temp.links('b1', 'application_owner', jsonb_build_array(
    pg_temp.rel('application_owner', 'a1', array['user:u1', 'user:u2']),
    pg_temp.rel('application_owner', 'a2', array[]::text[]),
    pg_temp.rel('application_owner', 'a3', array[]::text[], 'not_read', 'refused'),
    pg_temp.rel('application_owner', 'unknown-app', array['user:u1'])), 1) ->> 'objects', '3',
  'relations are stored for objects of this directory; one that is not in the list waits for the next read');
select pg_temp.links('b1', 'group_member', jsonb_build_array(
    pg_temp.rel('group_member', 'g1', array['user:u1', 'servicePrincipal:a1'], 'partial', 'service_principals_not_listed', true),
    pg_temp.rel('group_member', 'g2', array['user:u2'], 'partial', 'hidden_membership')), 1);
select pg_temp.lease('b1');
select public.sync_stage_rows(pg_temp.id('b1'), 'directory_api', '[{"resource_id":"sp-graph","resource_app_id":"00000003-0000-0000-c000-000000000000","permissions":[
  {"id":"19dbc75e-c2e2-444c-a770-ec69d8559fc7","kind":"role","value":"Directory.ReadWrite.All","name":"Read and write directory data"},
  {"id":"df021288-bdef-4463-88db-98f22de89214","kind":"role","value":"User.Read.All","name":"Read all users"},
  {"id":"s1","kind":"scope","value":"User.Read","name":"Sign you in"}]}]');
select pg_temp.links('b1', 'granted_permission', jsonb_build_array(
    pg_temp.grants('a1', array['df021288-bdef-4463-88db-98f22de89214']), pg_temp.grants('sp-ext', array[]::text[]),
    pg_temp.grants('sp-graph', array['19dbc75e-c2e2-444c-a770-ec69d8559fc7'])), 1);
select pg_temp.links('b1', 'federated_credential', jsonb_build_array(
  '{"relation":"federated_credential","object_id":"a1","state":"complete","links":[{"key":"f1","details":{"name":"github","issuer":"https://issuer.example","subject":"repo:x","audiences":["api://AzureADTokenExchange"]}}]}'::jsonb), 1);
select is(pg_temp.events('e1'), 'none', 'the first read creates no change (F-01)');
select is((select count(*)::int from public.notifications where organization_id = pg_temp.id('a1')), 0, 'and no notice');
select is((select string_agg(relation || ':' || object_id || ':' || state || ':' || links, ' ' order by relation, object_id)
             from public.directory_link_reads where connection_id = pg_temp.id('e1') and relation in ('application_owner', 'group_member')),
  'application_owner:a1:complete:2 application_owner:a2:complete:0 application_owner:a3:not_read:0 group_member:g1:partial:2 group_member:g2:partial:1',
  'every object says for itself how far it was read');
select is((select string_agg(link_key, ',' order by link_key) from public.directory_links
            where connection_id = pg_temp.id('e1') and relation = 'requested_permission'), 'graph:role:r1,graph:scope:s1',
  'the permissions a registration asks for are stored with it');

-- The same ids in other directories.
select pg_temp.read('b2', 'application', jsonb_build_array(pg_temp.app('a1', 'Billing seen by B')), 1);
select pg_temp.links('b2', 'application_owner', jsonb_build_array(pg_temp.rel('application_owner', 'a1', array[]::text[])), 1);
select pg_temp.read('b3', 'user', jsonb_build_array(pg_temp.obj('user', 'u1', 'Somebody of tenant 2')), 1);
select pg_temp.read('b4', 'application', jsonb_build_array(pg_temp.app('a1', 'Billing of another customer')), 1);
select is((select count(*)::int from public.directory_links where connection_id = pg_temp.id('e1') and relation = 'application_owner'), 2,
  'the same application of another client keeps its own owners');

-- 3. What a job may write
select pg_temp.lease('b1');
select throws_ok($$ select public.sync_commit_directory_links(pg_temp.id('b2'), 'application_owner', 0, pg_temp.at(2)) $$, null, null,
  'a job cannot write the relations of another connection');
select throws_ok($$ select public.sync_commit_directory_links(pg_temp.id('b1'), 'member_of', 0, pg_temp.at(2)) $$, '22023', null,
  'an unknown relation is refused');
select throws_ok($$ select public.sync_commit_directory_links(pg_temp.id('b1'), 'group_member', 3, pg_temp.at(2)) $$, '22023', null,
  'a lost batch is never stored as a complete read');
select throws_ok($$ select pg_temp.links('b1', 'application_owner', jsonb_build_array(pg_temp.rel('application_owner', 'a1', array[]::text[])), 1) $$,
  '22023', null, 'the same observation time cannot be used twice');
select public.sync_stage_reset(pg_temp.id('b1'));
select throws_ok($$ select pg_temp.links('b1', 'federated_credential', '[{"relation":"federated_credential","object_id":"a1","state":"complete","links":[{"key":"f1","details":{"secret":"x"}}]}]', 2) $$,
  '23514', null, 'a value outside the allowlist is never stored');
select public.sync_stage_reset(pg_temp.id('b1'));
set local role service_role;
select throws_ok($$ insert into public.directory_changes (organization_id, client_id, connection_id, tenant_id, area, action, object_type, read_from, detected_at)
  values (pg_temp.id('a1'), pg_temp.id('c1'), pg_temp.id('e1'), 't', 'object', 'added', 'user', now(), now()) $$, '42501', null,
  'not even the worker writes the history directly');
select throws_ok($$ delete from public.directory_links $$, '42501', null, 'or deletes relations');
reset role;

-- 4. Changes between complete reads
select pg_temp.links('b1', 'application_owner', jsonb_build_array(
    pg_temp.rel('application_owner', 'a1', array['user:u1']), pg_temp.rel('application_owner', 'a2', array[]::text[]),
    pg_temp.rel('application_owner', 'a3', array['user:u2'])), 2);
select is(pg_temp.events('e1'), 'owner/removed/a1', 'an owner that left is a change; the first answer for an application is not');
select is((select details -> 'left' from public.directory_changes where connection_id = pg_temp.id('e1')), '1'::jsonb, 'with the owners that are left');
select pg_temp.links('b1', 'application_owner', jsonb_build_array(
    pg_temp.rel('application_owner', 'a1', array['user:u1']), pg_temp.rel('application_owner', 'a2', array[]::text[]),
    pg_temp.rel('application_owner', 'a3', array['user:u2'])), 3);
select is(pg_temp.events('e1'), 'owner/removed/a1', 'reading the same again creates nothing');
select pg_temp.links('b1', 'application_owner', jsonb_build_array(
    pg_temp.rel('application_owner', 'a1', array[]::text[], 'not_read', 'refused'), pg_temp.rel('application_owner', 'a2', array[]::text[])), 4,
    'Not every application was read.');
select is((select state || ':' || links || ':' || (read_at = pg_temp.at(3))::text from public.directory_link_reads
            where connection_id = pg_temp.id('e1') and object_id = 'a1' and relation = 'application_owner'), 'not_read:1:true',
  'a read that failed keeps the owners and the date they are from');
select is((select state from public.directory_link_reads where connection_id = pg_temp.id('e1') and object_id = 'a3' and relation = 'application_owner'), 'complete',
  'and an application that was not asked about stays as it is');
select is((select (capabilities -> 'directory_application_owners' ->> 'status') || '|' || ((capabilities -> 'directory_application_owners' ->> 'lastCompleteAt')::timestamptz = pg_temp.at(3))::text
             from public.cloud_connections where id = pg_temp.id('e1')), 'partial|true', 'an incomplete relation keeps its last complete date');
select is((select count(*)::int from public.notifications where organization_id = pg_temp.id('a1')), 0, 'nothing is announced while an owner is left');
select pg_temp.links('b1', 'application_owner', jsonb_build_array(pg_temp.rel('application_owner', 'a1', array[]::text[])), 5);
select pg_temp.links('b1', 'granted_permission', jsonb_build_array(
    pg_temp.grants('a1', array['df021288-bdef-4463-88db-98f22de89214', '19dbc75e-c2e2-444c-a770-ec69d8559fc7']),
    pg_temp.grants('sp-ext', array['df021288-bdef-4463-88db-98f22de89214'])), 5);
select is((select string_agg(object_id || ':' || (details ->> 'permission') || ':' || high_impact, ' ' order by object_id, details ->> 'permission')
             from public.directory_changes where connection_id = pg_temp.id('e1') and area = 'granted_permission'),
  'a1:Directory.ReadWrite.All:true sp-ext:User.Read.All:false', 'a new grant is a change, with its name and whether its impact is high');
select is(public.sync_notify_credentials(pg_temp.id('b1')), 4, 'the last owner gone and a high-impact grant: one notice each, for the two who may see them');
select is(public.sync_notify_credentials(pg_temp.id('b1')), 0, 'and never again');
select is((select string_agg(distinct title, ' | ' order by title) from public.notifications where organization_id = pg_temp.id('a1')),
  'Billing: high-impact permission granted | Billing: no owner any more', 'each names the application');
select is((select string_agg(distinct replace(link_path, pg_temp.id('e1')::text, 'e1'), ' ' order by replace(link_path, pg_temp.id('e1')::text, 'e1')) from public.notifications where organization_id = pg_temp.id('a1')),
  '/identity?tab=applications&view=enterprise&connection=e1&object=a1 /identity?tab=applications&view=registrations&connection=e1&object=a1',
  'and opens it');
select is((select string_agg(distinct right(user_id::text, 2), ',' order by right(user_id::text, 2)) from public.notifications where organization_id = pg_temp.id('a1')), 'f1,f3',
  'nobody without identity.view is notified');

-- Members: an entry of a long list needs two complete reads; service principals are never missing.
select pg_temp.links('b1', 'group_member', jsonb_build_array(
    pg_temp.rel('group_member', 'g1', array['user:u2'], 'partial', 'service_principals_not_listed', true),
    pg_temp.rel('group_member', 'g2', array[]::text[], 'partial', 'hidden_membership')), 6);
select is((select string_agg(object_id || ':' || target_id || coalesce(':' || (missing_since = pg_temp.at(6))::text, ''), ' ' order by object_id, target_id) from public.directory_links
            where connection_id = pg_temp.id('e1') and relation = 'group_member'), 'g1:a1 g1:u1:true g1:u2 g2:u2',
  'a member missing once is kept, one of a hidden membership too, and so is a service principal the list leaves out');
select pg_temp.links('b1', 'group_member', jsonb_build_array(
    pg_temp.rel('group_member', 'g1', array['user:u2'], 'partial', 'service_principals_not_listed', true)), 7);
select is((select string_agg(target_id, ' ' order by target_id) from public.directory_links
            where connection_id = pg_temp.id('e1') and relation = 'group_member' and object_id = 'g1'), 'a1 u2', 'after the second read it is gone');
select is((select string_agg((details ->> 'added') || '+' || (details ->> 'removed') || '=' || (details ->> 'left') || (details ->> 'addedIds') || (details ->> 'removedIds'), ' ' order by detected_at)
             from public.directory_changes where connection_id = pg_temp.id('e1') and area = 'member'),
  '1+0=3["user:u2"][] 0+1=2[]["user:u1"]', 'a group''s members change as one entry, with identifiers and no names');
-- What a group may hide proves nothing: neither that a member left nor that one is new. The next list that
-- shows everybody is compared with the last one that did.
select pg_temp.links('b3', 'group_member', '[]'::jsonb, 1);
select pg_temp.read('b3', 'group', jsonb_build_array(pg_temp.obj('group', 'g9', 'Unclear')), 1);
select pg_temp.links('b3', 'group_member', jsonb_build_array(pg_temp.rel('group_member', 'g9', array['user:u1'])), 2);
select pg_temp.links('b3', 'group_member', jsonb_build_array(
    pg_temp.rel('group_member', 'g9', array[]::text[], 'partial', 'visibility_unknown')), 3);
select is((select string_agg(target_id, ' ') from public.directory_links where connection_id = pg_temp.id('e3') and object_id = 'g9'), 'u1',
  'an answer that does not say whether the group hides its members removes nobody');
select pg_temp.links('b3', 'group_member', jsonb_build_array(pg_temp.rel('group_member', 'g9', array['user:u1', 'user:u7'])), 4);
create function pg_temp.member_events(p_from numeric) returns text language sql as $$
  select string_agg((h.details ->> 'addedIds') || (h.details ->> 'removedIds') || ' ' || b.h || '-' || e.h, ' ' order by h.detected_at)
    from public.directory_changes h
    join (select distinct n / 100.0 h from generate_series(100, 700) n) b on pg_temp.at(b.h) = h.read_from
    join (select distinct n / 100.0 h from generate_series(100, 700) n) e on pg_temp.at(e.h) = h.detected_at
   where h.connection_id = pg_temp.id('e3') and h.area = 'member' and h.detected_at >= pg_temp.at(p_from) $$;
select matches(pg_temp.member_events(4), '^\["user:u7"\]\[\] 2\.0+-4\.0+$', 'a new member is one since the last whole list, not since that answer');
select pg_temp.links('b3', 'group_member', jsonb_build_array(pg_temp.rel('group_member', 'g9', array['user:u7'])), 5);
select is((select details -> 'removedIds' from public.directory_changes where connection_id = pg_temp.id('e3') and area = 'member' and detected_at = pg_temp.at(5)), '["user:u1"]'::jsonb,
  'between two whole lists the change is recorded');
select pg_temp.links('b3', 'group_member', jsonb_build_array(
    pg_temp.rel('group_member', 'g9', array['user:u7', 'user:u8'], 'partial', 'visibility_unknown')), 5.01);
select pg_temp.links('b3', 'group_member', jsonb_build_array(pg_temp.rel('group_member', 'g9', array['user:u7', 'user:u8'])), 5.02);
select matches(pg_temp.member_events(5.01), '^\["user:u8"\]\[\] 5\.0+-5\.020*$',
  'a member first seen in an answer that cannot be compared is recorded by the next one that can');
-- A longer list leaves out service principals: they are compared between the lists that showed them.
select pg_temp.links('b3', 'group_member', jsonb_build_array(pg_temp.rel('group_member', 'g9', array['user:u7', 'user:u8', 'servicePrincipal:s1'])), 5.03);
select pg_temp.links('b3', 'group_member', jsonb_build_array(
    pg_temp.rel('group_member', 'g9', array['user:u7', 'user:u8', 'user:u9'], 'partial', 'service_principals_not_listed', true)), 5.04);
select pg_temp.links('b3', 'group_member', jsonb_build_array(pg_temp.rel('group_member', 'g9', array['user:u7', 'user:u8', 'user:u9'])), 5.05);
select matches(pg_temp.member_events(5.03), '^\["servicePrincipal:s1"\]\[\] 5\.020*-5\.030* \["user:u9"\]\[\] 5\.030*-5\.040* \[\]\["servicePrincipal:s1"\] 5\.030*-5\.050*$',
  'a service principal is new or gone only between two lists that show them');
select pg_temp.links('b3', 'group_member', jsonb_build_array(
    pg_temp.rel('group_member', 'g9', array['user:u7', 'user:u8'], 'partial', 'service_principals_not_listed', true)), 5.06);
select pg_temp.links('b3', 'group_member', jsonb_build_array(
    pg_temp.rel('group_member', 'g9', array['user:u7', 'user:u8'], 'partial', 'service_principals_not_listed', true)), 5.07);
select matches(pg_temp.member_events(5.06), '^\[\]\["user:u9"\] 5\.050*-5\.070*$',
  'an entry confirmed as gone was there until the read before its first absence');
-- One attempt stores a list once: a repeated commit is no second read.
select pg_temp.read('b3', 'group', jsonb_build_array(pg_temp.obj('group', 'g9', 'Unclear')), 5.1);
select pg_temp.lease('b3');
select public.sync_commit_directory(pg_temp.id('b3'), 'group', 0, pg_temp.at(5.2));
select throws_ok($$ select public.sync_commit_directory(pg_temp.id('b3'), 'group', 0, pg_temp.at(5.3)) $$, '22023', null,
  'the same attempt cannot store the same list again');
select is((select (missing_since = pg_temp.at(5.2))::text || ':' || (not_returned_since is null)::text from public.directory_objects
            where connection_id = pg_temp.id('e3') and object_id = 'g9'), 'true:true', 'so one absence stays one absence');
select pg_temp.links('b1', 'federated_credential', jsonb_build_array(
  '{"relation":"federated_credential","object_id":"a1","state":"complete","links":[{"key":"f1","details":{"name":"github","issuer":"https://issuer.example","subject":"repo:y","audiences":["api://AzureADTokenExchange"]}}]}'::jsonb), 6);
select is((select action || ':' || (details ->> 'subject') from public.directory_changes where connection_id = pg_temp.id('e1') and area = 'federated_credential'),
  'changed:repo:y', 'a federated credential that trusts another subject is a change');
select pg_temp.links('b1', 'federated_credential', '[{"relation":"federated_credential","object_id":"a1","state":"complete","paged":true,"links":[]}]', 6.1);
select pg_temp.links('b1', 'federated_credential', jsonb_build_array(
  '{"relation":"federated_credential","object_id":"a1","state":"complete","links":[{"key":"f1","details":{"name":"github","issuer":"https://issuer.example","subject":"repo:y","audiences":["api://AzureADTokenExchange"]}}]}'::jsonb), 6.2);
select is((select count(*)::int from public.directory_changes where connection_id = pg_temp.id('e1') and area = 'federated_credential'), 1,
  'one that was missing once and came back as it was is not');

-- Objects, credentials and requested permissions.
select pg_temp.read('b1', 'application', jsonb_build_array(
  pg_temp.app('a1', 'Billing 2', '{"credentials":[{"kind":"secret","credential_key":"k1","key_id":"k1","end_at":"@soon"}],"requested":[{"key":"graph:scope:s1","resourceAppId":"00000003-0000-0000-c000-000000000000","permissionId":"s1","kind":"scope"}]}'),
  pg_temp.app('a2', 'Portal', '{"requested":[]}'), pg_temp.app('a3', 'Unread'), pg_temp.app('a4', 'New one', '{"requested":[],"credentials":[{"kind":"secret","credential_key":"k9","end_at":"@soon"}]}')), 2);
select is((select string_agg(area || '/' || action || '/' || object_id, ' ' order by area, action, object_id) from public.directory_changes
            where connection_id = pg_temp.id('e1') and detected_at = pg_temp.at(2) and area <> 'owner'),
  'credential/added/a1 object/added/a4 object/changed/a1 requested_permission/removed/a1',
  'a new secret, a new name and a withdrawn request; what a new application came with is part of it');
select is((select details -> 'fields' from public.directory_changes where connection_id = pg_temp.id('e1') and area = 'object' and action = 'changed'),
  '{"displayName": ["Billing", "Billing 2"]}'::jsonb, 'with the values before and after');
select pg_temp.read('b1', 'user', jsonb_build_array(pg_temp.obj('user', 'u1', 'Ana Renamed', '{"user_principal_name":"ana@t1.example"}')), 2);
select is((select object_name || '' from public.directory_changes where connection_id = pg_temp.id('e1') and object_type = 'user'), null, 'a person''s name is not kept in the history');
select is((select details -> 'fields' from public.directory_changes where connection_id = pg_temp.id('e1') and object_type = 'user'),
  '{"displayName": null}'::jsonb, 'nor the values of their profile');
select pg_temp.read('b1', 'user', jsonb_build_array(pg_temp.obj('user', 'u1', 'Ana Renamed', '{"user_principal_name":"ana@t1.example"}')), 3);
select is((select action || '/' || object_id || '/' || (read_from = pg_temp.at(1)) from public.directory_changes where connection_id = pg_temp.id('e1') and object_type = 'user' and detected_at = pg_temp.at(3)),
  'not_returned/u2/true', 'a person absent twice is "not returned", which is not a statement of deletion');
select pg_temp.read('b1', 'user', jsonb_build_array(pg_temp.obj('user', 'u1', 'Ana Renamed', '{"user_principal_name":"ana@t1.example"}'), pg_temp.obj('user', 'u2', 'Bojan Example')), 4);
select is((select action || '/' || object_id from public.directory_changes where connection_id = pg_temp.id('e1') and object_type = 'user' and detected_at = pg_temp.at(4)),
  'returned_again/u2', 'and can come back');
-- Another shape of the request, or no complete date: a new starting point.
update private.directory_baselines set shape = 0 where connection_id = pg_temp.id('e1') and capability = 'directory_users';
select pg_temp.read('b1', 'user', jsonb_build_array(pg_temp.obj('user', 'u1', 'Third name'), pg_temp.obj('user', 'u2', 'Bojan Example')), 5);
select is((select count(*)::int from public.directory_changes where connection_id = pg_temp.id('e1') and detected_at = pg_temp.at(5) and object_type = 'user'), 0,
  'a read that asked for other properties is not compared with the one before');
-- An object that was gone before the history began is no change of it.
select pg_temp.read('b4', 'group', jsonb_build_array(pg_temp.obj('group', 'old-1', 'Stays'), pg_temp.obj('group', 'old-2', 'Gone before')), 1);
delete from private.directory_baselines where connection_id = pg_temp.id('e4') and capability = 'directory_groups';
select pg_temp.read('b4', 'group', jsonb_build_array(pg_temp.obj('group', 'old-1', 'Stays')), 2);
select pg_temp.read('b4', 'group', jsonb_build_array(pg_temp.obj('group', 'old-1', 'Stays')), 3);
select is((select (not_returned_since = pg_temp.at(2))::text from public.directory_objects where connection_id = pg_temp.id('e4') and object_id = 'old-2') || pg_temp.events('e4'),
  'truenone', 'an object that was gone before the starting point is marked, and is no change');
-- An answer can leave out the secrets or the requested permissions: the next one is compared with the last that held them.
create function pg_temp.b4(p_name text, p_hours numeric, p_more jsonb) returns void language sql as $$
  select pg_temp.read('b4', 'application', jsonb_build_array(pg_temp.app('a1', p_name, p_more), pg_temp.app('a0', 'Other')), p_hours) $$;
select pg_temp.b4('Shop', 4, '{"credentials":[{"kind":"secret","credential_key":"k1","end_at":"@soon"}],"requested":[{"key":"x:role:r1","resourceAppId":"x","permissionId":"r1","kind":"role"}]}');
select pg_temp.b4('Shop', 4.1, '{"properties":{"secretsReturned":false,"certificatesReturned":true}}');
select pg_temp.b4('Shop', 4.2, '{"credentials":[{"kind":"secret","credential_key":"k1","end_at":"@soon"},{"kind":"secret","credential_key":"k2","end_at":"@soon"}],"requested":[]}');
select is((select string_agg(area || '/' || action || '/' || (read_from = pg_temp.at(4)), ' ' order by area) from public.directory_changes
            where connection_id = pg_temp.id('e4') and detected_at > pg_temp.at(4)),
  'credential/added/true requested_permission/removed/true', 'both are recorded, since the answer that still held the list');
select pg_temp.read('b4', 'application', jsonb_build_array(pg_temp.app('a0', 'Other')), 4.3);
select pg_temp.b4('Shop, new name', 4.4, '{"credentials":[{"kind":"secret","credential_key":"k2","end_at":"@soon"}]}');
select is((select string_agg(area || '/' || action || '/' || (read_from = pg_temp.at(4.2)), ' ' order by area) from public.directory_changes
            where connection_id = pg_temp.id('e4') and detected_at > pg_temp.at(4.2)),
  'credential/removed/true object/changed/true', 'an application the last read lacked is compared with the one before');
select pg_temp.b4('Shop, new name', 4.5, '{"credentials":[{"kind":"secret","credential_key":"k2","end_at":"@soon"},{"kind":"secret","credential_key":"k3","end_at":"@soon"},
  {"kind":"secret","credential_key":"k3","end_at":"@soon"},{"kind":"certificate","credential_key":"k3","end_at":"@soon"}]}');
select is((select string_agg(area || '/' || action || '/' || (details ->> 'kind'), ' ' order by details ->> 'kind') from public.directory_changes
            where connection_id = pg_temp.id('e4') and detected_at > pg_temp.at(4.4)),
  'credential/added/certificate credential/added/secret', 'a credential that is listed twice is recorded once, and one of the other kind apart');
-- Very many changes of one kind.
select pg_temp.read('b1', 'group', (select jsonb_agg(pg_temp.obj('group', 'bulk-' || n, 'Bulk ' || n)) from generate_series(1, 1200) n)
  || jsonb_build_array(pg_temp.obj('group', 'g1', 'Operations'), pg_temp.obj('group', 'g2', 'Hidden group')), 2);
select is((select string_agg(action || ':' || coalesce(object_id, 'all') || ':' || (details ->> 'count'), ' ') from public.directory_changes
            where connection_id = pg_temp.id('e1') and object_type = 'group' and area = 'object'), 'added:all:1200',
  'more than 1,000 of one kind in one read are one entry with their number');
select is(pg_temp.events('e2'), 'none', 'nothing of this reached the same tenant of another client');

-- 5. Who may read it
select pg_temp.lease(null);
create function pg_temp.as_user(p_n int) returns void language plpgsql as $$
begin
  execute 'reset role';
  insert into auth.sessions (id, user_id, created_at, updated_at, aal)
  values (('00000000-0000-4000-8000-00000039510' || p_n)::uuid, ('00000000-0000-4000-8000-0000000039f' || p_n)::uuid, now(), now(), 'aal2')
  on conflict (id) do nothing;
  perform set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-4000-8000-0000000039f' || p_n, 'role', 'authenticated',
    'aal', 'aal2', 'session_id', '00000000-0000-4000-8000-00000039510' || p_n,
    'amr', json_build_array(json_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint)))::text, true);
  execute 'set local role authenticated';
end;
$$;
create function pg_temp.seen() returns text language sql as $$
  select (select count(distinct connection_id) from public.directory_links) || ' '
      || (select count(distinct connection_id) from public.directory_link_reads) || ' '
      || (select count(distinct connection_id) from public.directory_api_permissions) || ' '
      || (select count(distinct connection_id) from public.directory_changes) $$;
grant execute on all functions in schema pg_temp to public;
select pg_temp.as_user(1);
select is(pg_temp.seen(), '2 3 1 2', 'the owner reads the relations of the own organization');
select pg_temp.as_user(2);
select is(pg_temp.seen(), '0 0 0 0', 'finance reads none of them');
select is(public.directory_checks(pg_temp.id('a1')), '{}'::jsonb, 'nor a number derived from them');
select is(public.directory_change_list(pg_temp.id('a1')) ->> 'total', '0', 'nor the history');
select is(public.directory_application_search(pg_temp.id('a1'), 'Billing'), '[]'::jsonb, 'nor an application in the search');
select is(public.directory_findings(pg_temp.id('a1'), 'no_owner') ->> 'total', '0', 'nor a check');
select is(public.directory_expired_applications(pg_temp.id('a1')) ->> 'total', '0', 'nor an expired credential');
select is(public.directory_object(pg_temp.id('e1'), 'application', 'a1'), null, 'nor an application by its address');
select is(public.directory_relations(pg_temp.id('e1'), 'application_owner', 'a1'), null, 'nor its owners');
select is(public.directory_azure_identities(pg_temp.id('c1'), array['/subscriptions/s/resourcegroups/rg/providers/microsoft.compute/virtualmachines/vm1']), '[]'::jsonb,
  'nor the identity of an Azure resource');
select pg_temp.as_user(3);
-- Both directories of client A, not the one of client B.
select is(pg_temp.seen(), '2 2 1 2', 'a restricted analyst reads those of the own client');
select is((select string_agg(r ->> 'connection_id', ',') from jsonb_array_elements(public.directory_application_search(pg_temp.id('a1'), 'a1')) r
            where r ->> 'connection_id' <> pg_temp.id('e1')::text), null, 'and finds only its applications');
select is((select string_agg(k, ',') from jsonb_object_keys(public.directory_checks(pg_temp.id('a1'))) k where k not in (pg_temp.id('e1')::text, pg_temp.id('e3')::text)), null,
  'and only its numbers');
select pg_temp.as_user(4);
select is((select count(*)::int from public.directory_links where connection_id <> pg_temp.id('e4'))
        + (select count(*)::int from public.directory_changes where connection_id <> pg_temp.id('e4')), 0, 'another organization reads nothing but its own');
select is(public.directory_relations(pg_temp.id('e1'), 'application_owner', 'a1'), null, 'also not by the id of a connection');

-- 6. Lists, relations and checks
select pg_temp.as_user(1);
create function pg_temp.f(p_type text, p_filter text) returns text language sql as $$
  select coalesce((select string_agg(e ->> 'object_id', ',' order by e ->> 'object_id') from jsonb_array_elements(r -> 'rows') e), '-')
    from public.directory_search(pg_temp.id('e1'), p_type, null, p_filter, 1000) r $$;
select is(pg_temp.f('application', 'no_owner'), 'a1,a2', '"no owner" only after a complete answer without one');
select is(pg_temp.f('application', 'one_owner'), 'a3', '"one owner"');
select is(pg_temp.f('application', 'owners_unknown'), 'a4', 'an application that was not read is not without an owner');
select is(pg_temp.f('application', 'federated'), 'a1', 'federated credentials');
select is(pg_temp.f('service_principal', 'high_impact'), 'a1,sp-graph', 'permissions with a high impact');
select is(pg_temp.f('service_principal', 'origin_tenant') || '|' || pg_temp.f('service_principal', 'origin_microsoft') || '|'
          || pg_temp.f('service_principal', 'origin_external') || '|' || pg_temp.f('service_principal', 'origin_unknown'),
  'a1,sp-mi|sp-graph|sp-ext|sp-none', 'where an application comes from, by Microsoft''s owner id');
select is(pg_temp.f('service_principal', 'registered_here'), 'a1', 'registered in this directory');
-- Every filter sorts the same way, without regard to upper and lower case (C-17).
reset role;
insert into public.directory_objects (organization_id, client_id, connection_id, tenant_id, object_type, object_id,
  display_name, properties, first_seen_at, last_seen_at)
select organization_id, client_id, id, external_tenant_id, 'service_principal', 'sort-' || right(md5(n), 8), n,
       jsonb_build_object('appOwnerOrganizationId', external_tenant_id), now(), now()
  from public.cloud_connections, unnest(array['zz beta', 'ZZ Alpha', 'zz Gamma']) n where id = pg_temp.id('e1');
set local role authenticated;
create function pg_temp.sorted(p_filter text) returns text language sql as $$
  select string_agg(e ->> 'display_name', ',') from jsonb_array_elements(
    public.directory_search(pg_temp.id('e1'), 'service_principal', 'zz ', p_filter, 1000) -> 'rows') e $$;
select is(pg_temp.sorted('registered_here') || '|' || pg_temp.sorted(null) || '|' || pg_temp.sorted('origin_tenant'),
  'ZZ Alpha,zz beta,zz Gamma|ZZ Alpha,zz beta,zz Gamma|ZZ Alpha,zz beta,zz Gamma', 'every filter has the same order');
reset role;
delete from public.directory_objects where object_id like 'sort-%';
set local role authenticated;
select is(public.directory_search(pg_temp.id('e1'), 'group', null, 'members_incomplete') ->> 'total', '1202', 'groups whose members are not completely known');
select is((select (r -> 'reads' -> 'application_owner' ->> 'state') || ':' || (r ->> 'origin') from public.directory_object(pg_temp.id('e1'), 'application', 'A1') r),
  'complete:tenant', 'one application, by its id');
select is(public.directory_object(pg_temp.id('e3'), 'application', 'a1'), null, 'not in another directory');
create function pg_temp.r(p_relation text, p_object text, p_target text default null, p_q text default null) returns text language sql as $$
  select (r ->> 'total') || ':' || coalesce((select string_agg(coalesce(e ->> 'permission', e ->> 'name', e ->> 'display_name', e ->> 'target_id')
           || coalesce('/' || (e ->> 'granted'), ''), ',') from jsonb_array_elements(r -> 'rows') e), '')
    from public.directory_relations(pg_temp.id('e1'), p_relation, p_object, p_target, p_q) r $$;
select is(pg_temp.r('application_owner', 'a3'), '1:Bojan Example', 'owners by name');
select is(pg_temp.r('group_member', 'g1'), '2:Billing,Bojan Example', 'members by name, of this directory');
select is(pg_temp.r('group_member', 'g1', null, 'boj'), '1:Bojan Example', 'and searchable');
select is(pg_temp.r('group_member', null, 'u2'), '2:Hidden group,Operations', 'the groups a person is in');
select is(pg_temp.r('granted_permission', 'a1'), '2:Directory.ReadWrite.All,User.Read.All', 'granted permissions by name, high impact first');
select is(pg_temp.r('requested_permission', 'a1'), '1:User.Read', 'a delegated permission that was asked for says nothing about consent');
select is(pg_temp.r('federated_credential', 'a1'), '1:github', 'federated credentials');
select throws_ok($$ select public.directory_relations(pg_temp.id('e1'), 'group_member') $$, '22023', null, 'a relation needs an object');
select is((select (c ->> 'applications') || ' ' || (c ->> 'owners_read') || ' ' || (c ->> 'no_owner') || ' ' || (c ->> 'one_owner') || ' ' || (c ->> 'high_impact') || ' ' || (c ->> 'high_impact_microsoft')
             || ' ' || (c ->> 'expiring') || ' ' || (c ->> 'members_partial')
             from (select public.directory_checks(pg_temp.id('a1')) -> pg_temp.id('e1')::text c) x), '4 3 2 1 1 1 2 2',
  'the numbers say how much is known, and count applications of Microsoft apart');
select is((select string_agg((e ->> 'object_id') || ':' || ((e ->> 'last_owner_removed_at') is not null)::text, ' ' order by e ->> 'connection_id', e ->> 'object_id')
             from jsonb_array_elements(public.directory_findings(pg_temp.id('a1'), 'no_owner') -> 'rows') e), 'a1:true a2:false a1:false',
  'the check lists the applications of every directory, and when the last owner went');
select is((select string_agg(e ->> 'object_id', ' ') from jsonb_array_elements(public.directory_findings(pg_temp.id('a1'), 'high_impact') -> 'rows') e), 'a1',
  'an application of Microsoft is no finding');
select is((select string_agg((e ->> 'object_type') || ':' || (e ->> 'origin'), ' ' order by e ->> 'object_type') from jsonb_array_elements(public.directory_application_search(pg_temp.id('a1'), 'appid-a1')) e
            where e ->> 'connection_id' = pg_temp.id('e1')::text), 'application:tenant service_principal:tenant', 'the search finds an exact application id');
select is(public.directory_azure_identities(pg_temp.id('c1'), array['/subscriptions/S/resourceGroups/rg/providers/Microsoft.Compute/virtualMachines/VM1']) -> 0 ->> 'object_id', 'sp-mi',
  'the identity of an Azure resource, by the resource id Microsoft returned');
select is(public.directory_azure_identities(pg_temp.id('c2'), array['/subscriptions/s/resourcegroups/rg/providers/microsoft.compute/virtualmachines/vm1']), '[]'::jsonb,
  'never of another client');
select is((select e ->> 'object_name' from jsonb_array_elements(public.directory_change_list(pg_temp.id('a1'), p_object_id => 'u2') -> 'rows') e limit 1), 'Bojan Example',
  'the history shows a person''s name while the directory has it');
select is((select e -> 'names' ->> 'user:u1' from jsonb_array_elements(public.directory_change_list(pg_temp.id('a1'), p_area => 'member') -> 'rows') e limit 1), 'Third name',
  'also of members that left');
select is(public.directory_change_list(pg_temp.id('a1'), p_high_impact => true) ->> 'total', '1', 'filtered by impact');
select is(public.directory_expired_applications(pg_temp.id('a1')), '{"rows": [], "total": 0}'::jsonb, 'nothing has expired yet');
reset role;
update public.directory_credentials set end_at = now() - interval '400 days' where connection_id = pg_temp.id('e1') and object_id in ('a1', 'a4');
select pg_temp.as_user(1);
select is((select string_agg((e ->> 'object_id') || ':' || jsonb_array_length(e -> 'credentials'), ' ') from jsonb_array_elements(public.directory_expired_applications(pg_temp.id('a1'), p_limit => 1, p_offset => 1) -> 'rows') e)
            || ' of ' || (public.directory_expired_applications(pg_temp.id('a1'), p_limit => 1) ->> 'total'), 'a4:1 of 2',
  'applications with an expired credential of any age, in pages');
reset role;

-- 7. Numbers and names outside the directory tables (C-16)
select set_config('request.jwt.claims', '{}', true);
update public.sync_jobs set status = 'partial', finished_at = now(),
   capability_results = '{"directory_users":{"status":"available","count":52},"directory_groups":{"status":"error","message":"m"}}',
   stats = '{"api_requests":9,"requests_directory_users":1,"ms_directory_users":120}' where id = pg_temp.id('b1');
select is((select capability_results || stats from public.sync_jobs where id = pg_temp.id('b1')),
  '{"directory_users":{"status":"available"},"directory_groups":{"status":"error","message":"m"},"api_requests":9}'::jsonb, 'a job carries no number of a list');
select is((select returned || ':' || requests || ':' || duration_ms from public.directory_read_results where job_id = pg_temp.id('b1')), '52:1:120', 'which is kept apart');
insert into public.sync_job_events (job_id, organization_id, level, message)
values (pg_temp.id('b1'), pg_temp.id('a1'), 'info', 'Users: 52 read');
update public.cloud_connections set permission_check = '{"result":"unclear","unclear":["A permission of Payroll API (same id as Microsoft Graph''s Mail.Read)","A permission of Payroll API","1234"]}' where id = pg_temp.id('e1');
select is((select permission_check -> 'unclear' from public.cloud_connections where id = pg_temp.id('e1')),
  '["A permission of another API (same id as Microsoft Graph''s Mail.Read)","A permission of another API","1234"]'::jsonb, 'the permission check names no API of the customer');
insert into public.notifications (organization_id, client_id, user_id, category, severity, title, dedupe_key)
values (pg_temp.id('a1'), pg_temp.id('c1'), pg_temp.id('f2'), 'budget_threshold', 'info', 'Budget', 'x1'),
       (pg_temp.id('a1'), pg_temp.id('c1'), pg_temp.id('f2'), 'identity_alert', 'info', 'Identity', 'x2'),
       (pg_temp.id('a1'), null, pg_temp.id('f3'), 'recommendation', 'info', 'Whole organization', 'x3');
select pg_temp.as_user(5);
select is((select count(*)::int from public.sync_jobs) > 0, true, 'a viewer sees that a synchronization ran');
select is((select count(*)::int from public.directory_read_results) + (select count(*)::int from public.sync_job_events), 0, 'but neither its numbers nor its log');
select pg_temp.as_user(2);
select is((select string_agg(category, ',') from public.notifications), 'budget_threshold', 'a notice is readable with the permission it needs today (L-07)');
select pg_temp.as_user(3);
select is((select string_agg(distinct category, ',') from public.notifications), 'identity_alert', 'and one of the whole organization only with access to all of it');
reset role;

-- 8. Reports of one directory
select pg_temp.as_user(1);
create function pg_temp.report(p_type text, p_client text, p_scope jsonb) returns void language sql as $$
  insert into public.reports (organization_id, client_id, report_type, format, date_from, date_to, generated_by, scope)
  values (pg_temp.id('a1'), case when p_client is not null then pg_temp.id(p_client) end, p_type, 'pdf', current_date - 30, current_date, auth.uid(), p_scope) $$;
select lives_ok($$ select pg_temp.report('identity', 'c1', jsonb_build_object('connectionId', pg_temp.id('e1'))) $$, 'an identity report names its directory');
select throws_ok($$ select pg_temp.report('identity', 'c2', jsonb_build_object('connectionId', pg_temp.id('e1'))) $$, '42501', null, 'not one of another client');
select throws_ok($$ select pg_temp.report('executive', 'c1', jsonb_build_object('connectionId', pg_temp.id('e1'))) $$, '42501', null, 'and no other report does');
select throws_ok($$ select pg_temp.report('identity', null, jsonb_build_object('connectionId', pg_temp.id('e4'))) $$, '42501', null, 'nor one of another organization');
select is((select count(*)::int from public.reports), 1, 'the owner sees that it was made');
-- A directory of a client the person may not see answers exactly like one that does not exist.
create function pg_temp.report_error(p_connection uuid) returns text language plpgsql as $$
declare s text; m text;
begin
  perform pg_temp.report('identity', null, jsonb_build_object('connectionId', p_connection));
  return 'saved';
exception when others then
  get stacked diagnostics s = returned_sqlstate, m = message_text;
  return s || ' ' || m;
end $$;
select is(pg_temp.report_error(pg_temp.id('e4')), pg_temp.report_error('39393939-0000-4000-8000-00000000dead'), 'a directory of another organization is answered like one that does not exist');
select pg_temp.as_user(3);
select is(pg_temp.report_error(pg_temp.id('e2')), pg_temp.report_error('39393939-0000-4000-8000-00000000dead'), 'and so is one of a client the person may not see');
select pg_temp.as_user(2);
select is((select count(*)::int from public.reports), 0, 'without identity.view it is not listed');
select is(pg_temp.report_error(pg_temp.id('e1')), '42501 directory is not part of this report', 'and no directory can be found by trying');
reset role;
select set_config('request.jwt.claims', '{}', true);

-- 9. Retention
select is(private.valid_org_settings(settings || '{"identity_history_days":29}') or private.valid_org_settings(settings || '{"identity_history_days":366}')
          or not private.valid_org_settings(settings || '{"identity_history_days":30}'), false, 'the period is between 30 and 365 days')
  from public.organizations where id = pg_temp.id('a1');
select is(private.identity_history_days(settings), 90, 'and 90 days when nothing was chosen') from public.organizations where id = pg_temp.id('a1');
update public.directory_changes set detected_at = now() - interval '91 days' where connection_id = pg_temp.id('e1') and area = 'member';
select is(public.run_maintenance_turn('directory_changes', pg_temp.id('a1')) ->> 'deleted', '2', 'older changes are deleted');
update public.organizations set settings = settings || '{"identity_history_days":365}' where id = pg_temp.id('a1');
update public.directory_changes set detected_at = now() - interval '91 days' where connection_id = pg_temp.id('e1');
select is(public.run_maintenance_turn('directory_changes', pg_temp.id('a1')) ->> 'deleted', '0', 'later when the organization keeps them longer');
update public.cloud_connections set status = 'disabled' where id = pg_temp.id('e1');
update public.cloud_connections set disconnected_at = now() - interval '31 days' where id = pg_temp.id('e1');
select is(public.run_maintenance_turn('directory', pg_temp.id('a1'), 3) ->> 'more', 'true', 'relations go in portions');
create function pg_temp.drain() returns integer language plpgsql as $$
declare n integer := 0;
begin
  loop
    n := n + 1;
    exit when not (public.run_maintenance_turn('directory', pg_temp.id('a1'), 5000) ->> 'more')::boolean or n > 20;
  end loop;
  return n;
end;
$$;
select ok(pg_temp.drain() <= 20, 'until nothing is left');
select is((select count(*)::int from public.directory_objects where connection_id = pg_temp.id('e1'))
        + (select count(*)::int from public.directory_links where connection_id = pg_temp.id('e1'))
        + (select count(*)::int from public.directory_link_reads where connection_id = pg_temp.id('e1'))
        + (select count(*)::int from public.directory_api_permissions where connection_id = pg_temp.id('e1'))
        + (select count(*)::int from public.directory_changes where connection_id = pg_temp.id('e1')), 0,
  'of a directory disconnected for 30 days, its history included');
select is((select count(*)::int from public.directory_link_reads where connection_id = pg_temp.id('e2')), 1, 'the other directories stay');

select * from finish();
rollback;

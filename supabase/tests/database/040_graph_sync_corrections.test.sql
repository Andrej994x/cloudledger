-- pgTAP: corrections after the first real reads of two directories (20270101000100). Every id, tenant and
-- name is invented; the application IDs of Microsoft are those its documentation publishes.
begin;
create extension if not exists pgtap with schema extensions;
select plan(67);

insert into auth.users (id, email) values ('00000000-0000-4000-8000-0000000040f1', 'corrections@example.test');
insert into private.terms_acceptances (user_id, version, method)
select id, private.current_terms_version(), 'terms_screen' from auth.users
on conflict (user_id) do update set version = excluded.version;
insert into public.organizations (id, name) values ('00000000-0000-4000-8000-0000000040a1', 'Corrections Org');
insert into public.organization_members (organization_id, user_id, role, client_access) values
  ('00000000-0000-4000-8000-0000000040a1', '00000000-0000-4000-8000-0000000040f1', 'owner', 'all');
insert into public.clients (id, organization_id, name) values
  ('00000000-0000-4000-8000-0000000040c1', '00000000-0000-4000-8000-0000000040a1', 'Client A');
-- An Azure and a Graph connection with one name, as both were called in the product.
insert into public.cloud_connections (id, organization_id, client_id, provider, display_name, auth_method,
  external_tenant_id, application_id, status, credential_expires_at)
select ('00000000-0000-4000-8000-0000000040' || v.n)::uuid, '00000000-0000-4000-8000-0000000040a1',
       '00000000-0000-4000-8000-0000000040c1', v.provider, 'Contoso Production', 'service_principal',
       '40404040-0000-4000-8000-000000000001', v.app, 'active', now() + v.ends
  from (values ('e1', 'microsoft_graph', '40404040-0000-4000-8000-0000000000b1', interval '20 days'),
               ('e2', 'azure', '40404040-0000-4000-8000-0000000000b2', interval '21 days')) v(n, provider, app, ends);

create function pg_temp.id(p text) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-8000-0000000040' || p)::uuid $$;
insert into public.sync_jobs (id, organization_id, client_id, connection_id, kind, trigger, status,
  claim_generation, locked_by, locked_at, started_at)
values (pg_temp.id('b1'), pg_temp.id('a1'), pg_temp.id('c1'), pg_temp.id('e1'), 'identity', 'manual', 'running', 1, 'w', now(), now());
-- Every read is an attempt of its own: one attempt stores each list once.
create function pg_temp.next() returns void language plpgsql as $$
begin
  perform set_config('request.headers', '{}', true);
  update public.sync_jobs set claim_generation = claim_generation + 1 where id = pg_temp.id('b1');
  perform set_config('request.headers', json_build_object('x-cloudledger-lease', pg_temp.id('b1') || ':' ||
    (select j.claim_generation from public.sync_jobs j where j.id = pg_temp.id('b1')))::text, true);
end;
$$;
create temp table t_base as select date_trunc('milliseconds', now()) - interval '40 hours' t0;
create function pg_temp.at(p_hours numeric) returns timestamptz language sql as $$
  select t0 + make_interval(secs => (p_hours * 3600)::int) from t_base $$;
create function pg_temp.iso(p_hours numeric) returns text language sql as $$
  select to_char(pg_temp.at(p_hours) at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') $$;
create function pg_temp.list(p_type text, p_rows jsonb, p_hours numeric) returns void language plpgsql as $$
begin
  perform pg_temp.next();
  perform public.sync_stage_rows(pg_temp.id('b1'), 'directory_object',
    (select jsonb_agg(r || jsonb_build_object('object_type', p_type)) from jsonb_array_elements(p_rows) r));
  perform public.sync_commit_directory(pg_temp.id('b1'), p_type, jsonb_array_length(p_rows), pg_temp.at(p_hours));
end;
$$;
-- Reads of a relation as "object:state[:reason]", each with one member; answers what the connection says.
create function pg_temp.links(p_relation text, p_reads text[], p_hours numeric, p_incomplete text default null)
returns jsonb language plpgsql as $$
declare
  answer jsonb;
begin
  perform pg_temp.next();
  if cardinality(p_reads) > 0 then
    perform public.sync_stage_rows(pg_temp.id('b1'), 'directory_link', (select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'relation', p_relation, 'object_id', split_part(r, ':', 1), 'state', split_part(r, ':', 2),
        'reason', nullif(split_part(r, ':', 3), ''), 'paged', false,
        'links', case split_part(r, ':', 2) when 'not_read' then '[]'::jsonb
                 else '[{"key":"u1","target_type":"user","target_id":"u1"}]'::jsonb end))) from unnest(p_reads) r));
  end if;
  answer := public.sync_commit_directory_links(pg_temp.id('b1'), p_relation, cardinality(p_reads), pg_temp.at(p_hours), p_incomplete);
  return answer -> 'capability';
end;
$$;
create function pg_temp.cap(p_name text default 'directory_group_members') returns jsonb language sql as $$
  select capabilities -> p_name from public.cloud_connections where id = pg_temp.id('e1') $$;

-- 1. Which reasons of one object are documented limits
select ok(private.is_read_limit(x), x || ' is a limit')
  from unnest(array['hidden_membership', 'visibility_unknown', 'service_principals_not_listed', 'too_many']) x;
select ok(not private.is_read_limit(x), coalesce(x, 'no reason') || ' is no limit')
  from unnest(array[null, 'failed', 'refused', 'limit']) x;

-- 2. Group members of a directory (D1)
select pg_temp.list('group', '[{"object_id":"g1","display_name":"One"},{"object_id":"g2","display_name":"Two"}]', 1);
select is(pg_temp.links('group_member', array['g1:complete', 'g2:complete'], 2),
  jsonb_build_object('status', 'available', 'checkedAt', pg_temp.iso(2), 'lastCompleteAt', pg_temp.iso(2)),
  'every group complete: a complete read');
select is(pg_temp.cap(), jsonb_build_object('status', 'available', 'checkedAt', pg_temp.iso(2), 'lastCompleteAt', pg_temp.iso(2)),
  'what the worker is told is what is stored');
select is(pg_temp.links('group_member', array['g1:partial:service_principals_not_listed', 'g2:complete'], 3),
  jsonb_build_object('status', 'partial', 'checkedAt', pg_temp.iso(3),
    'limitedAt', pg_temp.iso(3), 'lastCompleteAt', pg_temp.iso(2)),
  'one group with a limit: no complete read, and the earlier complete one keeps its date');
select is(pg_temp.cap(), jsonb_build_object('status', 'partial', 'checkedAt', pg_temp.iso(3),
    'limitedAt', pg_temp.iso(3), 'lastCompleteAt', pg_temp.iso(2)), 'and it is stored so');
select is(pg_temp.links('group_member', array['g1:partial:hidden_membership', 'g2:complete'], 4) - 'checkedAt' - 'limitedAt',
  pg_temp.links('group_member', array['g1:partial:service_principals_not_listed', 'g2:complete'], 4.2) - 'checkedAt' - 'limitedAt',
  'the connection does not say which limit it was, so not that a group hides its members');
select is(pg_temp.links('group_member', array['g1:not_read:too_many', 'g2:complete'], 5) - 'lastCompleteAt',
  jsonb_build_object('status', 'partial', 'checkedAt', pg_temp.iso(5), 'limitedAt', pg_temp.iso(5)),
  'a group above 50,000 members makes the whole incomplete (the same for every other group complete)');
select is((select links from public.directory_link_reads where connection_id = pg_temp.id('e1') and object_id = 'g1' and relation = 'group_member'), 1,
  'what was known of that group stays, and is not presented as read now');
select is(pg_temp.links('group_member', array['g1:not_read:failed', 'g2:partial:service_principals_not_listed'], 6, 'No answer for 1 group'),
  jsonb_build_object('status', 'partial', 'checkedAt', pg_temp.iso(6), 'message', 'No answer for 1 group',
    'limitedAt', pg_temp.iso(5), 'lastCompleteAt', pg_temp.iso(2)),
  'a read that failed in part is not a read with limits: the earlier date stays');
select is(pg_temp.links('group_member', array['g1:complete'], 7),
  jsonb_build_object('status', 'partial', 'checkedAt', pg_temp.iso(7), 'message', 'Microsoft Graph gave no answer for some objects',
    'limitedAt', pg_temp.iso(5), 'lastCompleteAt', pg_temp.iso(2)),
  'a group the read did not cover is a gap and no limit, also when the worker does not say so');
select is(pg_temp.links('group_member', array['g1:complete', 'g2:not_read:failed'], 7.5) ->> 'message',
  'Microsoft Graph gave no answer for some objects', 'the same for a group without an answer');
select is(pg_temp.links('group_member', array['g1:complete', 'g2:complete'], 8),
  jsonb_build_object('status', 'available', 'checkedAt', pg_temp.iso(8), 'lastCompleteAt', pg_temp.iso(8)),
  'a complete read afterwards leaves no limit behind');
select pg_temp.links('group_member', array['g1:complete', 'g2:partial:service_principals_not_listed'], 9);
select pg_temp.list('group', '[{"object_id":"g1","display_name":"One"}]', 10);
select is(pg_temp.links('group_member', array['g1:complete'], 11) - 'lastCompleteAt',
  jsonb_build_object('status', 'partial', 'checkedAt', pg_temp.iso(11), 'limitedAt', pg_temp.iso(11)),
  'a group the latest list did not return may still be there, and its limit counts');
select pg_temp.list('group', '[{"object_id":"g1","display_name":"One"}]', 11.2);
select is(pg_temp.links('group_member', array['g1:complete'], 11.4) ->> 'status', 'available',
  'a group that is gone does not hold the directory back');
select is(pg_temp.links('application_owner', array[]::text[], 11) ->> 'status', 'available', 'a directory without applications has all their owners');

-- The other relations follow the same rule.
select pg_temp.list('application', '[{"object_id":"a1","app_id":"40404040-0000-4000-8000-0000000000c1","display_name":"App","properties":{}}]', 12);
select is(pg_temp.links('application_owner', array['a1:not_read:too_many'], 13) ->> 'status', 'partial', 'owners');
select is(pg_temp.links('federated_credential', array['a1:not_read:too_many'], 13) ->> 'status', 'partial', 'federated credentials');

-- 3. Where an application comes from (D4)
create function pg_temp.origin(p_app text, p_owner text, p_type text default 'service_principal', p_sub text default 'Application')
returns text language sql as $$
  select private.application_origin(p_type, p_sub, jsonb_strip_nulls(jsonb_build_object('appOwnerOrganizationId', p_owner)),
                                    '40404040-0000-4000-8000-000000000001', p_app) $$;
select is(pg_temp.origin('14d82eec-204b-4c2f-b7e8-296a70dab67e', '40404040-0000-4000-8000-0000000000ff'), 'microsoft',
  'Microsoft Graph Command Line Tools by its ID, whoever Microsoft returns as its owner');
select is(pg_temp.origin('14D82EEC-204B-4C2F-B7E8-296A70DAB67E', null), 'microsoft', 'also without an owner, in any case');
select is(pg_temp.origin('40404040-0000-4000-8000-0000000000c1', '40404040-0000-4000-8000-0000000000ff'), 'external', 'another ID of another tenant stays external');
select is(pg_temp.origin('40404040-0000-4000-8000-0000000000c1', null), 'unknown', 'no owner and no published ID: unknown');
select is(pg_temp.origin('40404040-0000-4000-8000-0000000000c1', 'f8cdef31-a31e-4b4a-93e4-5f571e91255a'), 'microsoft', 'a tenant Microsoft documents');
select is(pg_temp.origin('14d82eec-204b-4c2f-b7e8-296a70dab67e', '40404040-0000-4000-8000-000000000001'), 'tenant', 'registered here stays registered here');
select is(pg_temp.origin('14d82eec-204b-4c2f-b7e8-296a70dab67e', null, 'application', null), 'tenant', 'and so does a registration');
select is(pg_temp.origin(null, null, 'service_principal', 'ManagedIdentity'), 'tenant', 'a managed identity is of the directory');
select is(private.is_microsoft_application(null), false, 'no ID is on no list');

-- The same name three times, with an ID Microsoft publishes, with another one, and registered here.
select pg_temp.list('service_principal', '[
  {"object_id":"s1","app_id":"14d82eec-204b-4c2f-b7e8-296a70dab67e","sub_type":"Application","display_name":"Microsoft Graph Command Line Tools","properties":{"appOwnerOrganizationId":"40404040-0000-4000-8000-0000000000ff"}},
  {"object_id":"s2","app_id":"40404040-0000-4000-8000-0000000000c2","sub_type":"Application","display_name":"Microsoft Graph Command Line Tools","properties":{"appOwnerOrganizationId":"40404040-0000-4000-8000-0000000000ff"}},
  {"object_id":"s3","app_id":"40404040-0000-4000-8000-0000000000c3","sub_type":"Application","display_name":"Microsoft Graph Command Line Tools","properties":{"appOwnerOrganizationId":"40404040-0000-4000-8000-000000000001"}},
  {"object_id":"s4","app_id":"40404040-0000-4000-8000-0000000000c4","sub_type":"Application","display_name":"P2P Server","properties":{}},
  {"object_id":"s5","app_id":"00000003-0000-0000-c000-000000000000","sub_type":"Application","display_name":"Microsoft Graph","properties":{"appOwnerOrganizationId":"f8cdef31-a31e-4b4a-93e4-5f571e91255a"}}]', 14);
select pg_temp.next();
select public.sync_stage_rows(pg_temp.id('b1'), 'directory_link', (select jsonb_agg(jsonb_build_object('relation', 'granted_permission',
  'object_id', s, 'state', 'complete', 'links', jsonb_build_array(jsonb_build_object('key', 'k', 'target_type', 'servicePrincipal',
    'target_id', 's5', 'details', '{"roleId":"19dbc75e-c2e2-444c-a770-ec69d8559fc7"}'::jsonb)))) from unnest(array['s1','s2','s3','s4','s5']) s));
select public.sync_commit_directory_links(pg_temp.id('b1'), 'granted_permission', 5, pg_temp.at(15), null);
select is(pg_temp.cap('directory_granted_permissions') ->> 'status', 'available', 'permissions read for each of them');

select set_config('request.jwt.claims', json_build_object('sub', pg_temp.id('f1'), 'role', 'authenticated', 'aal', 'aal2')::text, true);
set local role authenticated;
create function pg_temp.of(p_filter text) returns text language sql as $$
  select coalesce((select string_agg(e ->> 'object_id' || ':' || (e ->> 'origin'), ' ' order by e ->> 'object_id')
                     from jsonb_array_elements(r -> 'rows') e), '')
    from public.directory_search(pg_temp.id('e1'), 'service_principal', null, p_filter) r $$;
select is(pg_temp.of('origin_microsoft'), 's1:microsoft s5:microsoft', 'the list of applications of Microsoft');
select is(pg_temp.of('origin_external'), 's2:external', 'the same name with another ID is not one of them');
select is(pg_temp.of('origin_tenant'), 's3:tenant', 'nor the one registered here');
select is(pg_temp.of('origin_unknown'), 's4:unknown', 'without an owner the origin is not claimed');
select is(public.directory_object(pg_temp.id('e1'), 'service_principal', 's1') ->> 'origin', 'microsoft', 'the details say the same');
select is((select string_agg(e ->> 'origin', ' ' order by e ->> 'object_id') from jsonb_array_elements(
    public.directory_application_search(pg_temp.id('a1'), 'Microsoft Graph Command')) e), 'microsoft external tenant', 'and the search');
create temp table t_checks as select public.directory_checks(pg_temp.id('a1')) -> pg_temp.id('e1')::text c;
select is((select (c ->> 'origin_microsoft') || ' ' || (c ->> 'origin_external') || ' ' || (c ->> 'origin_tenant') || ' ' || (c ->> 'origin_unknown') from t_checks),
  '2 1 1 1', 'the numbers count what the list shows');
-- Only what is registered in a directory of Microsoft is left out. A finding about the tools stays.
select is((select (c ->> 'high_impact') || ' of ' || (c ->> 'grants_of') || ', ' || (c ->> 'grants_read') || ' read, ' || (c ->> 'high_impact_microsoft') from t_checks),
  '4 of 4, 4 read, 1', 'high-impact permissions of applications registered outside Microsoft''s directories');
select is((select string_agg(e ->> 'object_id', ' ' order by e ->> 'object_id') from jsonb_array_elements(
    public.directory_findings(pg_temp.id('a1'), 'high_impact') -> 'rows') e), 's1 s2 s3 s4', 'and the same ones are listed');
select is((select string_agg(e ->> 'object_id', ' ') from jsonb_array_elements(public.directory_findings(pg_temp.id('a1'), 'no_owner') -> 'rows') e), null,
  'an application whose owners were not read is no finding');
reset role;

-- 4. Azure and Microsoft Graph connections with one name (D2)
select is(private.connection_label('azure', 'Contoso'), 'Contoso (Azure)', 'an Azure connection');
select is(private.connection_label('microsoft_graph', 'Contoso'), 'Contoso (Microsoft Graph)', 'a Graph connection');
select is(private.connection_label('microsoft_graph', 'Contoso (Microsoft Graph)'), 'Contoso (Microsoft Graph)', 'a name that says it already');
select is(private.connection_label('azure', 'Contoso (Microsoft Graph)'), 'Contoso (Azure)', 'a name that says the other one');
select is(private.connection_label('azure', '(Azure)'), '(Azure) (Azure)', 'never an empty name');
select is(private.connection_label('microsoft_graph', repeat('x', 300)), repeat('x', 120) || ' (Microsoft Graph)', 'a long name never loses the service');
select pg_temp.next();
select is(private.announce_credentials(pg_temp.id('e1')) + private.announce_credentials(pg_temp.id('e2')), 2, 'both credentials are announced');
select is((select string_agg(title, ' | ' order by title) from public.notifications
            where organization_id = pg_temp.id('a1') and category = 'credential_expiring'),
  'Credential of Contoso Production (Azure) expires within 30 days | Credential of Contoso Production (Microsoft Graph) expires within 30 days',
  'and can be told apart');
select pg_temp.next();
select public.sync_stage_rows(pg_temp.id('b1'), 'directory_link', '[{"relation":"application_owner","object_id":"a1","state":"complete","links":[{"key":"u1","target_type":"user","target_id":"u1"},{"key":"u2","target_type":"user","target_id":"u2"}]}]');
select public.sync_commit_directory_links(pg_temp.id('b1'), 'application_owner', 1, pg_temp.at(20), null);
select pg_temp.next();
select public.sync_stage_rows(pg_temp.id('b1'), 'directory_link', '[{"relation":"application_owner","object_id":"a1","state":"complete","links":[]}]');
select public.sync_commit_directory_links(pg_temp.id('b1'), 'application_owner', 1, pg_temp.at(21), null);
select cmp_ok(private.notify_directory_changes(pg_temp.id('e1')), '>', 0, 'a change of owners is announced');
select ok((select bool_and(body like '%Directory: Contoso Production (Microsoft Graph).%') from public.notifications
            where organization_id = pg_temp.id('a1') and category = 'identity_alert'), 'a notice about the directory names the service');
select is((select count(*)::int from public.notifications where organization_id = pg_temp.id('a1')
            and (title || ' ' || body) ~ 'Contoso Production(?! \((Azure|Microsoft Graph)\))'), 0, 'no notice has the bare name');

-- 5. Who may call what
select ok(not has_function_privilege(r, f, 'execute'), f || ' is not for ' || r)
  from unnest(array['anon', 'authenticated']) r, unnest(array['private.is_read_limit(text)', 'private.connection_label(text, text, integer)']) f;
select ok(not has_function_privilege('anon', f, 'execute'), f || ' is not for anon')
  from unnest(array['private.is_microsoft_application(text)', 'private.application_origin(text, text, jsonb, text, text)']) f;
select ok(not has_function_privilege(r, 'public.sync_commit_directory_links(uuid, text, integer, timestamptz, text)', 'execute'), 'only the worker stores relations: not ' || r)
  from unnest(array['anon', 'authenticated']) r;

select throws_ok(format('select * from public.claim_sync_job(%L, %s)', 'w', n), '22023', null,
  'a worker that records a read with limits as a complete one gets no job: contract ' || n) from unnest(array[6, 8]) n;
select throws_ok(format('select * from public.claim_sync_job_scoped(%L, %L, %s)', 'w', pg_temp.id('e1'), n), '22023', null,
  'nor one restricted to a connection: contract ' || n) from unnest(array[6, 8]) n;

select * from finish();
rollback;

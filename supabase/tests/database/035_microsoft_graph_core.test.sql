-- pgTAP: Microsoft Graph Core, phase 1. The optional read-only Graph connection beside Azure:
-- connection rules, isolation of directory data by organization, client and role, complete-read
-- storage, notices without repetition, retention, and the unchanged Azure side. The reader and
-- the engine are covered by tests/unit/graph and tests/integration/graph-identity.test.ts.
-- Every id, tenant and address is invented.
begin;
create extension if not exists pgtap with schema extensions;
select plan(172);

-- Fixture: organizations O1 (clients A and B) and O2 (client C). Tenant T1 is connected to A and
-- B of O1 and to C of O2; tenant T2 to A only.
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000035f1', 'graph-owner@example.test'),
  ('00000000-0000-4000-8000-0000000035f2', 'graph-admin@example.test'),
  ('00000000-0000-4000-8000-0000000035f3', 'graph-engineer@example.test'),
  ('00000000-0000-4000-8000-0000000035f4', 'graph-analyst@example.test'),
  ('00000000-0000-4000-8000-0000000035f5', 'graph-finance@example.test'),
  ('00000000-0000-4000-8000-0000000035f6', 'graph-viewer@example.test'),
  ('00000000-0000-4000-8000-0000000035f7', 'graph-restricted@example.test'),
  ('00000000-0000-4000-8000-0000000035f8', 'graph-other-org@example.test');
insert into private.terms_acceptances (user_id, version, method)
select id, private.current_terms_version(), 'terms_screen' from auth.users
on conflict (user_id) do update set version = excluded.version;
insert into public.organizations (id, name) values
  ('00000000-0000-4000-8000-0000000035a1', 'Graph Org 1'),
  ('00000000-0000-4000-8000-0000000035a2', 'Graph Org 2');
insert into public.organization_members (organization_id, user_id, role, client_access) values
  ('00000000-0000-4000-8000-0000000035a1', '00000000-0000-4000-8000-0000000035f1', 'owner', 'all'),
  ('00000000-0000-4000-8000-0000000035a1', '00000000-0000-4000-8000-0000000035f2', 'admin', 'all'),
  ('00000000-0000-4000-8000-0000000035a1', '00000000-0000-4000-8000-0000000035f3', 'cloud_engineer', 'all'),
  ('00000000-0000-4000-8000-0000000035a1', '00000000-0000-4000-8000-0000000035f4', 'security_analyst', 'all'),
  ('00000000-0000-4000-8000-0000000035a1', '00000000-0000-4000-8000-0000000035f5', 'finance', 'all'),
  ('00000000-0000-4000-8000-0000000035a1', '00000000-0000-4000-8000-0000000035f6', 'viewer', 'all'),
  ('00000000-0000-4000-8000-0000000035a1', '00000000-0000-4000-8000-0000000035f7', 'security_analyst', 'restricted'),
  ('00000000-0000-4000-8000-0000000035a2', '00000000-0000-4000-8000-0000000035f8', 'owner', 'all');
insert into public.clients (id, organization_id, name) values
  ('00000000-0000-4000-8000-0000000035c1', '00000000-0000-4000-8000-0000000035a1', 'Client A'),
  ('00000000-0000-4000-8000-0000000035c2', '00000000-0000-4000-8000-0000000035a1', 'Client B'),
  ('00000000-0000-4000-8000-0000000035c3', '00000000-0000-4000-8000-0000000035a2', 'Client C');
insert into public.client_members (organization_id, client_id, user_id) values
  ('00000000-0000-4000-8000-0000000035a1', '00000000-0000-4000-8000-0000000035c1', '00000000-0000-4000-8000-0000000035f7');

create function pg_temp.conn(p_n text, p_client text, p_provider text, p_tenant text, p_app text,
                             p_method text default 'service_principal')
returns void language sql as $$
  insert into public.cloud_connections (id, organization_id, client_id, provider, display_name,
    auth_method, external_tenant_id, application_id, status)
  select ('00000000-0000-4000-8000-0000000035' || p_n)::uuid, c.organization_id, c.id, p_provider,
         'Conn ' || p_n, p_method, p_tenant, p_app, 'active'
    from public.clients c where c.id = ('00000000-0000-4000-8000-0000000035' || p_client)::uuid;
$$;
-- d1: Azure of client A. e1..e4: Graph.
select pg_temp.conn('d1', 'c1', 'azure', '35353535-0000-4000-8000-000000000001', '35353535-0000-4000-8000-0000000000a1');
select pg_temp.conn('e1', 'c1', 'microsoft_graph', '35353535-0000-4000-8000-000000000001', '35353535-0000-4000-8000-0000000000b1');
select pg_temp.conn('e2', 'c2', 'microsoft_graph', '35353535-0000-4000-8000-000000000001', '35353535-0000-4000-8000-0000000000b1');
select pg_temp.conn('e3', 'c1', 'microsoft_graph', '35353535-0000-4000-8000-000000000002', '35353535-0000-4000-8000-0000000000b2');
select pg_temp.conn('e4', 'c3', 'microsoft_graph', '35353535-0000-4000-8000-000000000001', '35353535-0000-4000-8000-0000000000b1');

-- 1. Connection rules
select throws_ok($$ select pg_temp.conn('e9', 'c1', 'microsoft_graph', '35353535-0000-4000-8000-000000000001', '35353535-0000-4000-8000-0000000000b9') $$,
  '23505', null, 'a client has one active Graph connection per tenant');
select throws_ok($$ select pg_temp.conn('e9', 'c2', 'microsoft_graph', '35353535-0000-4000-8000-000000000003', '35353535-0000-4000-8000-0000000000b9', 'admin_consent') $$,
  '22023', null, 'only the customer-managed model exists in phase 1');
select throws_ok($$ select pg_temp.conn('e9', 'c2', 'microsoft_graph', '35353535-0000-4000-8000-000000000001', '35353535-0000-4000-8000-0000000000A1') $$,
  'CLG01', null, 'nor can the Azure application of another client open the directory');
select throws_ok($$ select pg_temp.conn('d9', 'c2', 'azure', '35353535-0000-4000-8000-000000000001', '35353535-0000-4000-8000-0000000000B1') $$,
  'CLG01', null, 'the Graph application cannot also open Azure, whatever the letter case');
select throws_ok($$ select pg_temp.conn('e9', 'c2', 'microsoft_graph', null, '35353535-0000-4000-8000-0000000000b9') $$,
  '23514', null, 'a Graph connection names its tenant');
select throws_ok($$ update public.cloud_connections set external_tenant_id = '35353535-0000-4000-8000-000000000009' where id = '00000000-0000-4000-8000-0000000035e1' $$,
  '42501', null, 'the tenant of a Graph connection never changes');
select throws_ok($$ update public.cloud_connections set application_id = '35353535-0000-4000-8000-0000000000b9' where id = '00000000-0000-4000-8000-0000000035e1' $$,
  '42501', null, 'the application of a Graph connection never changes');
select throws_ok($$ update public.cloud_connections set provider = 'azure' where id = '00000000-0000-4000-8000-0000000035e1' $$,
  '42501', null, 'an Azure connection never becomes a Graph connection or back');
select is((select count(distinct client_id)::int from public.cloud_connections
            where provider = 'microsoft_graph' and external_tenant_id = '35353535-0000-4000-8000-000000000001'), 3,
  'one tenant may serve several clients and organizations, each with its own connection (GR-04)');

-- 2. Jobs per provider and the worker contract
create function pg_temp.job(p_n text, p_conn text, p_kind text, p_status text default 'running')
returns void language sql as $$
  insert into public.sync_jobs (id, organization_id, client_id, connection_id, kind, trigger, status,
    claim_generation, locked_by, locked_at, started_at)
  select ('00000000-0000-4000-8000-0000000035' || p_n)::uuid, c.organization_id, c.client_id, c.id, p_kind,
         'manual', p_status, case p_status when 'running' then 1 else 0 end,
         case p_status when 'running' then 'w' end, case p_status when 'running' then now() end,
         case p_status when 'running' then now() end
    from public.cloud_connections c where c.id = ('00000000-0000-4000-8000-0000000035' || p_conn)::uuid;
$$;
select throws_ok($$ select pg_temp.job('b9', 'e1', 'full', 'queued') $$, '22023', null,
  'a Graph connection has no Azure job');
select throws_ok($$ select pg_temp.job('b9', 'd1', 'identity', 'queued') $$, '22023', null,
  'an Azure connection has no identity job');
select throws_ok($$ select * from public.claim_sync_job('old-worker', 3) $$, '22023', null,
  'a worker built before Microsoft Graph Core cannot claim');
select is(private.provider_capabilities('microsoft_graph'),
  array['directory_users', 'directory_groups', 'directory_applications', 'directory_service_principals',
        'directory_application_owners', 'directory_service_principal_owners', 'directory_federated_credentials',
        'directory_granted_permissions', 'directory_group_members'],
  'four directory lists and the five relations read after them');
select is(cardinality(private.provider_capabilities('azure')), 21, 'the Azure sources are unchanged');
select is(private.capability_sync_kind('directory_groups'), 'identity', 'directory sources retry as identity');
select ok((select bool_and('identity.view' = any (private.role_permissions(r)))
             from unnest(array['owner', 'admin', 'cloud_engineer', 'security_analyst']) r)
      and (select bool_and(not 'identity.view' = any (private.role_permissions(r)))
             from unnest(array['finance', 'viewer']) r),
  'GR-03: owner, administrator, engineer and analyst may see Identity; finance and viewer may not');

-- 3. Storing a complete read
create function pg_temp.lease(p_n text) returns void language sql as $$
  select set_config('request.headers', case when p_n is null then '{}' else
    json_build_object('x-cloudledger-lease', '00000000-0000-4000-8000-0000000035' || p_n || ':'
      || (select j.claim_generation from public.sync_jobs j where j.id = ('00000000-0000-4000-8000-0000000035' || p_n)::uuid))::text end, true);
$$;
create function pg_temp.obj(p_type text, p_id text, p_name text, p_more jsonb default '{}') returns jsonb
language sql as $$
  select jsonb_build_object('object_type', p_type, 'object_id', p_id, 'display_name', p_name) || p_more;
$$;
create temp table t_attempts (job uuid, list text, generation int, primary key (job, list));
create function pg_temp.commit_read(p_job text, p_type text, p_rows jsonb, p_at timestamptz) returns jsonb
language plpgsql as $$
declare
  answer jsonb;
begin
  perform public.sync_stage_rows(('00000000-0000-4000-8000-0000000035' || p_job)::uuid, 'directory_object', p_rows);
  answer := public.sync_commit_directory(('00000000-0000-4000-8000-0000000035' || p_job)::uuid, p_type,
                                         jsonb_array_length(p_rows), p_at);
  insert into t_attempts select j.id, 'directory_' || p_type || 's', j.claim_generation from public.sync_jobs j
   where j.id = ('00000000-0000-4000-8000-0000000035' || p_job)::uuid
  on conflict (job, list) do update set generation = excluded.generation;
  -- One attempt of a job stores each list once, so the next read is the next attempt.
  perform pg_temp.lease(null);
  update public.sync_jobs set claim_generation = claim_generation + 1
   where id = ('00000000-0000-4000-8000-0000000035' || p_job)::uuid;
  perform pg_temp.lease(p_job);
  return answer;
end;
$$;
select pg_temp.job('b1', 'e1', 'identity');
select pg_temp.job('b2', 'e2', 'identity');
select pg_temp.job('b3', 'e3', 'identity');
select pg_temp.job('b4', 'e4', 'identity');
select pg_temp.job('b5', 'd1', 'full');
create temp table t_base as select date_trunc('milliseconds', now()) - interval '3 hours' t0;

select pg_temp.lease('b1');
select throws_ok($$ select pg_temp.commit_read('b1', 'user', '[]', (select t0 from t_base)) $$, '22023', null,
  'an empty user list is never a complete read');
select public.sync_stage_rows('00000000-0000-4000-8000-0000000035b1', 'directory_object',
  jsonb_build_array(pg_temp.obj('group', 'lost-batch', 'Lost')));
select throws_ok($$ select public.sync_commit_directory('00000000-0000-4000-8000-0000000035b1', 'group', 2, (select t0 from t_base)) $$,
  '22023', null, 'a read with a lost batch is not stored');
select public.sync_stage_reset('00000000-0000-4000-8000-0000000035b1');
select is(pg_temp.commit_read('b1', 'user', jsonb_build_array(
    pg_temp.obj('user', 'AAAA0001', 'Mila Example', '{"user_principal_name":"mila@t1.example","mail":"mila@t1.example"}'),
    pg_temp.obj('user', 'aaaa0002', 'Jon Example')), (select t0 from t_base)) ->> 'written', '2',
  'a complete read is stored');
select is((select tenant_id || '|' || object_id from public.directory_objects where display_name = 'Mila Example'),
  '35353535-0000-4000-8000-000000000001|aaaa0001', 'rows carry the connection''s tenant and a lower-case id');
select pg_temp.commit_read('b1', 'user', jsonb_build_array(pg_temp.obj('user', 'aaaa0002', 'Jon Example')),
  (select t0 + interval '30 minutes' from t_base));
select is((select (missing_since = (select t0 + interval '30 minutes' from t_base))::text || '|' || (not_returned_since is null)::text
             from public.directory_objects where connection_id = '00000000-0000-4000-8000-0000000035e1' and object_id = 'aaaa0001'),
  'true|true', 'one complete read without an object is remembered, and says nothing yet (L-02)');
select pg_temp.commit_read('b1', 'user', jsonb_build_array(pg_temp.obj('user', 'aaaa0002', 'Jon Renamed')),
  (select t0 + interval '1 hour' from t_base));
select is((select not_returned_since from public.directory_objects
            where connection_id = '00000000-0000-4000-8000-0000000035e1' and object_id = 'aaaa0001'),
  (select t0 + interval '30 minutes' from t_base), 'after the second one it counts as not returned since the first');
select is((select count(*)::int from public.directory_objects where connection_id = '00000000-0000-4000-8000-0000000035e1'
            and object_id = 'aaaa0001' and not_returned_since is not null), 1,
  'an object that is no longer returned is kept and marked, never called deleted');
select is((select display_name from public.directory_objects where object_id = 'aaaa0002'
            and connection_id = '00000000-0000-4000-8000-0000000035e1'), 'Jon Renamed', 'a returned object is updated');
select is((select capabilities -> 'directory_users' ->> 'status' || '|' ||
                  ((capabilities -> 'directory_users' ->> 'lastCompleteAt')::timestamptz = (select t0 + interval '1 hour' from t_base))::text
             from public.cloud_connections where id = '00000000-0000-4000-8000-0000000035e1'), 'available|true',
  'the date of the complete read is stored together with its rows, not at the end of the job');
select is((select capabilities ? 'directory_groups' from public.cloud_connections where id = '00000000-0000-4000-8000-0000000035e1'), false,
  'a list whose commit was refused gets no date');
select throws_ok($$ select pg_temp.commit_read('b1', 'group', jsonb_build_array(
    pg_temp.obj('group', 'gggg0001', 'G', '{"properties":{"passwordCredentials":["x"]}}')), (select t0 from t_base)) $$,
  '23514', null, 'a property outside the allowlist is never stored');
select public.sync_stage_reset('00000000-0000-4000-8000-0000000035b1');

-- Applications: one expiring secret, one expired certificate, one without credentials, one whose
-- credential lists Microsoft did not return; a managed identity.
create function pg_temp.cred(p_kind text, p_key text, p_end timestamptz) returns jsonb language sql as $$
  select jsonb_build_object('kind', p_kind, 'credential_key', p_key, 'key_id', p_key, 'end_at', p_end);
$$;
create function pg_temp.apps(p_with_secret boolean) returns jsonb language sql as $$
  select jsonb_build_array(
    pg_temp.obj('application', 'app-1', 'Billing sync', jsonb_build_object('app_id', 'APPID-1',
      'properties', '{"secretsReturned":true,"certificatesReturned":true}'::jsonb,
      'credentials', case when p_with_secret then jsonb_build_array(pg_temp.cred('secret', 'k1', now() + interval '20 days'))
                          else '[]'::jsonb end)),
    pg_temp.obj('application', 'app-2', 'Legacy portal', jsonb_build_object('app_id', 'appid-2',
      'properties', '{"secretsReturned":true,"certificatesReturned":true}'::jsonb,
      'credentials', jsonb_build_array(pg_temp.cred('certificate', 'k2', now() - interval '3 days')))),
    pg_temp.obj('application', 'app-3', 'No credentials', jsonb_build_object('app_id', 'appid-3',
      'properties', '{"secretsReturned":true,"certificatesReturned":true}'::jsonb, 'credentials', '[]'::jsonb)),
    pg_temp.obj('application', 'app-4', 'Not returned', jsonb_build_object('app_id', 'appid-4',
      'properties', '{"secretsReturned":false,"certificatesReturned":false}'::jsonb)));
$$;
select is(pg_temp.commit_read('b1', 'application', pg_temp.apps(true), (select t0 from t_base)) ->> 'credentials', '2',
  'credentials are stored with their application');
select pg_temp.commit_read('b1', 'service_principal', jsonb_build_array(
    pg_temp.obj('service_principal', 'sp-1', 'Billing sync', jsonb_build_object('app_id', 'appid-1',
      'sub_type', 'Application', 'properties', '{"secretsReturned":true,"certificatesReturned":true}'::jsonb,
      'credentials', jsonb_build_array(pg_temp.cred('certificate', 'k3', now() + interval '3 days')))),
    pg_temp.obj('service_principal', 'sp-2', 'vm-identity', jsonb_build_object('app_id', 'appid-9',
      'sub_type', 'ManagedIdentity', 'properties', '{"secretsReturned":true,"certificatesReturned":true}'::jsonb,
      'credentials', jsonb_build_array(pg_temp.cred('certificate', 'k4', now() + interval '2 days'))))),
  (select t0 from t_base));
select ok((select renewed_by_microsoft from public.directory_credentials where credential_key = 'k4'),
  'the certificate of a managed identity is renewed by Microsoft');
select throws_ok($$ select public.sync_stage_rows('00000000-0000-4000-8000-0000000035b1', 'resource', '[{}]') $$,
  '42501', null, 'an identity job stages no Azure rows');
select pg_temp.lease('b5');
select throws_ok($$ select public.sync_stage_rows('00000000-0000-4000-8000-0000000035b5', 'directory_object', '[{}]') $$,
  '42501', null, 'an Azure job stages no directory rows');
select throws_ok($$ select public.sync_commit_directory('00000000-0000-4000-8000-0000000035b5', 'group', 0, now()) $$,
  '42501', null, 'an Azure job stores no directory data');
select throws_ok($$ insert into public.directory_objects (organization_id, client_id, connection_id, tenant_id, object_type,
    object_id, first_seen_at, last_seen_at) values ('00000000-0000-4000-8000-0000000035a1', '00000000-0000-4000-8000-0000000035c1',
    '00000000-0000-4000-8000-0000000035d1', '35353535-0000-4000-8000-000000000001', 'user', 'x', now(), now()) $$,
  null, null, 'an Azure connection holds no directory data');

-- The same person exists in every tenant copy, under each client's own connection.
select pg_temp.lease('b2');
select pg_temp.commit_read('b2', 'user', jsonb_build_array(pg_temp.obj('user', 'aaaa0001', 'Mila via B')), (select t0 from t_base));
select throws_ok($$ insert into public.directory_objects (organization_id, client_id, connection_id, tenant_id, object_type,
    object_id, first_seen_at, last_seen_at) values ('00000000-0000-4000-8000-0000000035a1', '00000000-0000-4000-8000-0000000035c1',
    '00000000-0000-4000-8000-0000000035e1', '35353535-0000-4000-8000-000000000001', 'user', 'y', now(), now()) $$,
  '42501', null, 'a job writes only the directory of its own connection');
select throws_ok($$ delete from public.directory_objects where connection_id = '00000000-0000-4000-8000-0000000035e1' $$,
  '42501', null, 'and deletes nothing of another one');
select throws_ok($$ delete from public.directory_credentials where connection_id = '00000000-0000-4000-8000-0000000035e1' $$,
  '42501', null, 'nor its credentials');
select pg_temp.lease('b3');
select pg_temp.commit_read('b3', 'user', jsonb_build_array(pg_temp.obj('user', 'aaaa0001', 'Other tenant person')), (select t0 from t_base));
select pg_temp.lease('b4');
select pg_temp.commit_read('b4', 'user', jsonb_build_array(pg_temp.obj('user', 'aaaa0001', 'Mila via C')), (select t0 from t_base));
select pg_temp.lease(null);
select throws_ok($$ insert into public.directory_objects (organization_id, client_id, connection_id, tenant_id, object_type,
    object_id, first_seen_at, last_seen_at) values ('00000000-0000-4000-8000-0000000035a1', '00000000-0000-4000-8000-0000000035c1',
    '00000000-0000-4000-8000-0000000035e1', '35353535-0000-4000-8000-000000000002', 'user', 'x', now(), now()) $$,
  '23514', null, 'a row of another tenant is refused');
select throws_ok($$ insert into public.directory_objects (organization_id, client_id, connection_id, tenant_id, object_type,
    object_id, first_seen_at, last_seen_at) values ('00000000-0000-4000-8000-0000000035a1', '00000000-0000-4000-8000-0000000035c2',
    '00000000-0000-4000-8000-0000000035e1', '35353535-0000-4000-8000-000000000001', 'user', 'x', now(), now()) $$,
  '23503', null, 'a row cannot name the connection of another client');

-- 4. Who sees what
select ok(has_table_privilege('authenticated', t, 'select') and not has_table_privilege('authenticated', t, 'insert')
      and not has_table_privilege('authenticated', t, 'update') and not has_table_privilege('authenticated', t, 'delete')
      and not has_table_privilege('anon', t, 'select'), t || ' is read-only for members and closed to others')
  from unnest(array['public.directory_objects', 'public.directory_credentials']) t;
select ok(not has_table_privilege('service_role', t, 'select') and not has_table_privilege('authenticated', t, 'select'),
          t || ' is internal')
  from unnest(array['private.credential_notices', 'private.credential_notice_baselines']) t;
select ok(not has_function_privilege('authenticated', f, 'execute') and not has_function_privilege('anon', f, 'execute')
      and has_function_privilege('service_role', f, 'execute'), f || ' is for the worker only')
  from unnest(array['public.sync_commit_directory(uuid,text,integer,timestamptz)', 'public.sync_notify_credentials(uuid)',
                    'public.notify_expiring_credentials()', 'public.record_permission_check(uuid,uuid,jsonb)',
                    'public.seed_demo_workspace(uuid,uuid,jsonb)']) f;
select ok(not has_function_privilege('anon', f, 'execute'), f || ' needs a sign-in')
  from unnest(array['public.directory_summary(uuid,uuid)', 'public.directory_credential_alerts(uuid,uuid)',
                    'public.directory_search(uuid,text,text,text,integer,integer)', 'public.directory_names(uuid,text[])',
                    'public.create_graph_connection(uuid,uuid,text,text,text,integer,text,text,text,timestamptz)']) f;

insert into auth.sessions (id, user_id, aal, created_at)
select ('00000000-0000-4000-8000-0000000035' || replace(right(id::text, 2), 'f', '7'))::uuid, id, 'aal2', now()
  from auth.users where email like 'graph-%@example.test';
create function pg_temp.as_user(n int) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object(
    'sub', '00000000-0000-4000-8000-0000000035f' || n, 'role', 'authenticated', 'aal', 'aal2',
    'session_id', '00000000-0000-4000-8000-00000000357' || n,
    'amr', json_build_array(
       json_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint),
       json_build_object('method', 'password', 'timestamp', extract(epoch from now())::bigint)))::text, true);
$$;
grant execute on function pg_temp.as_user(int) to authenticated;
create function pg_temp.sees(n int) returns text language plpgsql as $$
begin
  perform pg_temp.as_user(n);
  return (select count(*) from public.directory_objects) || '/' || (select count(*) from public.directory_credentials);
end;
$$;
set local role authenticated;
-- O1 holds: e1 2 users + 4 applications + 2 enterprise applications, e2 1 user, e3 1 user.
select is(pg_temp.sees(1), '10/4', 'the owner sees the directories of the organization');
select is(pg_temp.sees(2), '10/4', 'the administrator does');
select is(pg_temp.sees(3), '10/4', 'the engineer does');
select is(pg_temp.sees(4), '10/4', 'the analyst does');
select is(pg_temp.sees(5), '0/0', 'finance does not');
select is(pg_temp.sees(6), '0/0', 'the viewer does not');
select is(pg_temp.sees(7), '9/4', 'a restricted analyst sees their client only');
select is(pg_temp.sees(8), '1/0', 'another organization with the same tenant sees only its own copy');

-- Manipulated ids: another organization's and another client's connection.
select pg_temp.as_user(8);
select is(public.directory_search('00000000-0000-4000-8000-0000000035e1', 'user'), null,
  'another organization''s connection answers nothing');
select is((select count(*)::int from public.directory_names('00000000-0000-4000-8000-0000000035c1', array['aaaa0001'])), 0,
  'another organization''s client answers no name');
select is(public.directory_summary('00000000-0000-4000-8000-0000000035a1'), '{}'::jsonb, 'nor a count');
select is(public.directory_credential_alerts('00000000-0000-4000-8000-0000000035a1'), '[]'::jsonb, 'nor a credential');
select pg_temp.as_user(7);
select is(public.directory_search('00000000-0000-4000-8000-0000000035e2', 'user'), null,
  'a restricted member cannot read another client''s list by its id');
select is(jsonb_object_length_like, 2, 'counts name their own connections only')
  from (select (select count(*)::int from jsonb_object_keys(public.directory_summary('00000000-0000-4000-8000-0000000035a1'))) jsonb_object_length_like) x;
select pg_temp.as_user(6);
select is(public.directory_search('00000000-0000-4000-8000-0000000035e1', 'user'), null, 'a viewer gets no list');
select is(public.directory_credential_alerts('00000000-0000-4000-8000-0000000035a1'), '[]'::jsonb, 'a viewer gets no credential');

-- 5. Lists, search, filters and names
select pg_temp.as_user(1);
create function pg_temp.names(p_conn text, p_type text, p_q text, p_f text) returns text language sql as $$
  select (r ->> 'total') || ':' || coalesce((select string_agg(e ->> 'display_name', ',') from jsonb_array_elements(r -> 'rows') e), '')
    from public.directory_search(('00000000-0000-4000-8000-0000000035' || p_conn)::uuid, p_type, p_q, p_f) r;
$$;
select is(pg_temp.names('e1', 'user', null, null), '1:Jon Renamed', 'a list shows what the last complete read returned');
select is(pg_temp.names('e1', 'user', null, 'not_returned'), '1:Mila Example', 'and what it no longer returned on request');
select is(pg_temp.names('e1', 'application', 'BILLING', null), '1:Billing sync', 'search ignores letter case');
select is(pg_temp.names('e1', 'application', 'appid-2', null), '1:Legacy portal', 'search finds an application id');
select is(pg_temp.names('e1', 'application', '%', null), '0:', 'a wildcard is ordinary text');
select is(pg_temp.names('e1', 'application', null, 'expired'), '1:Legacy portal', 'expired');
select is(pg_temp.names('e1', 'application', null, 'expiring'), '1:Billing sync', 'expiring within the threshold');
select is(pg_temp.names('e1', 'application', null, 'no_credentials'), '1:No credentials',
  'no credentials only where Microsoft returned both lists empty');
select is(pg_temp.names('e1', 'application', null, 'credentials_not_returned'), '1:Not returned',
  'lists Microsoft left out are a state of their own');
select is(pg_temp.names('e1', 'service_principal', null, 'expiring'), '1:Billing sync',
  'a managed identity is never reported as expiring');
select is((public.directory_search('00000000-0000-4000-8000-0000000035e1', 'application', null, null, 2, 2) ->> 'total')::int, 4,
  'the total is of the whole list, not of the page');
select is(jsonb_array_length(public.directory_search('00000000-0000-4000-8000-0000000035e1', 'application', null, null, 2, 2) -> 'rows'), 2,
  'pages are as long as asked');
select is((select count(*)::int from public.directory_names('00000000-0000-4000-8000-0000000035c1', array['AAAA0001'])), 2,
  'names come with connection and tenant: one id in two tenants gives two rows, never a guess');
select is(jsonb_array_length(public.directory_credential_alerts('00000000-0000-4000-8000-0000000035a1')), 2,
  'app registration and enterprise application of one application make one entry');
select is((select count(*)::int from jsonb_array_elements(
             public.directory_credential_alerts('00000000-0000-4000-8000-0000000035a1')) a,
             jsonb_array_elements(a -> 'credentials') c where a ->> 'app_key' = 'appid-1'), 2,
  'the entry names the credentials of both');
-- The end of the last client secret (F-03): only from confirmed dates of the app registration.
create function pg_temp.last_secret() returns text language sql as $$
  select coalesce(to_char((a ->> 'last_secret_end_at')::timestamptz - now(), 'DD'), 'unknown')
    from jsonb_array_elements(public.directory_credential_alerts('00000000-0000-4000-8000-0000000035a1')) a
   where a ->> 'app_key' = 'appid-1';
$$;
select is(pg_temp.last_secret(), '20', 'the only secret of the registration is the last one; a certificate is not a secret');
reset role;
insert into public.directory_credentials (organization_id, client_id, connection_id, object_type, object_id,
  credential_key, kind, end_at, first_seen_at, last_seen_at)
select organization_id, client_id, connection_id, object_type, object_id, 'later', 'secret',
       now() + interval '90 days', first_seen_at, last_seen_at
  from public.directory_credentials where credential_key = 'k1';
select is(pg_temp.last_secret(), '90', 'a later secret moves the end, also when it is not near its own');
update public.directory_credentials set last_seen_at = last_seen_at - interval '1 day' where credential_key = 'later';
select is(pg_temp.last_secret(), 'unknown', 'a secret the latest answer did not confirm leaves it open');
update public.directory_credentials set last_seen_at = last_seen_at + interval '1 day', end_at = null where credential_key = 'later';
select is(pg_temp.last_secret(), 'unknown', 'so does one without an end date');
update public.directory_credentials set end_at = now() + interval '90 days', not_returned_since = now() where credential_key = 'later';
select is(pg_temp.last_secret(), '20', 'a secret Microsoft no longer returns does not count');
delete from public.directory_credentials where credential_key = 'later';
set local role authenticated;

-- 6. Reports of the directory
select throws_ok($$ select pg_temp.as_user(5); insert into public.reports (organization_id, client_id, report_type, format, date_from, date_to, generated_by)
  values ('00000000-0000-4000-8000-0000000035a1', '00000000-0000-4000-8000-0000000035c1', 'identity', 'html', current_date, current_date,
          '00000000-0000-4000-8000-0000000035f5') $$, '42501', null, 'finance cannot request the identity report');
select lives_ok($$ select pg_temp.as_user(4); insert into public.reports (organization_id, client_id, report_type, format, date_from, date_to, generated_by)
  values ('00000000-0000-4000-8000-0000000035a1', '00000000-0000-4000-8000-0000000035c1', 'identity', 'html', current_date, current_date,
          '00000000-0000-4000-8000-0000000035f4') $$, 'an analyst can');
select throws_ok($$ select pg_temp.as_user(7); insert into public.reports (organization_id, client_id, report_type, format, date_from, date_to, generated_by)
  values ('00000000-0000-4000-8000-0000000035a1', '00000000-0000-4000-8000-0000000035c2', 'identity', 'html', current_date, current_date,
          '00000000-0000-4000-8000-0000000035f7') $$, '42501', null, 'a restricted analyst cannot for another client');

-- 7. Connecting through the function, manual synchronization and the audit log
select pg_temp.as_user(6);
select throws_ok($$ select public.create_graph_connection('00000000-0000-4000-8000-0000000035e5', '00000000-0000-4000-8000-0000000035c2', 'X',
  '35353535-0000-4000-8000-000000000003', '35353535-0000-4000-8000-0000000000b3', 1, 'iv', 'tag', 'ct', null) $$,
  '42501', null, 'a viewer cannot connect');
select pg_temp.as_user(8);
select throws_ok($$ select public.create_graph_connection('00000000-0000-4000-8000-0000000035e5', '00000000-0000-4000-8000-0000000035c2', 'X',
  '35353535-0000-4000-8000-000000000003', '35353535-0000-4000-8000-0000000000b3', 1, 'iv', 'tag', 'ct', null) $$,
  '42501', null, 'nor can another organization''s owner');
select pg_temp.as_user(1);
-- The database asks for a recent authenticator code itself, whatever the application did.
select set_config('request.jwt.claims', (current_setting('request.jwt.claims')::jsonb || jsonb_build_object('amr',
  jsonb_build_array(jsonb_build_object('method', 'totp', 'timestamp', extract(epoch from now() - interval '2 hours')::bigint))))::text, true);
select throws_ok($$ select public.create_graph_connection('00000000-0000-4000-8000-0000000035e5', '00000000-0000-4000-8000-0000000035c2', 'X',
  '35353535-0000-4000-8000-000000000003', '35353535-0000-4000-8000-0000000000b3', 1, 'iv', 'tag', 'ct', null) $$,
  '42501', 'mfa_step_up_required', 'connecting Microsoft Graph needs a recent verification');
select throws_ok($$ select public.replace_connection_credential('00000000-0000-4000-8000-0000000035e1', 1, 'iv', 'tag', 'ct', null) $$,
  '42501', 'mfa_step_up_required', 'so does replacing its secret');
select throws_ok($$ select public.revoke_connection_access('00000000-0000-4000-8000-0000000035e1') $$,
  '42501', 'mfa_step_up_required', 'and disconnecting it');
select pg_temp.as_user(1);
select lives_ok($$ select public.create_graph_connection('00000000-0000-4000-8000-0000000035e5', '00000000-0000-4000-8000-0000000035c2', 'Third tenant',
  '35353535-0000-4000-8000-000000000003', '35353535-0000-4000-8000-0000000000B3', 1, 'iv', 'tag', 'ct', now() + interval '5 days') $$,
  'an owner connects a third tenant');
select throws_ok($$ select public.request_sync('00000000-0000-4000-8000-0000000035e5', 'costs') $$, '22023', null,
  'an Azure kind is refused for Graph');
reset role;
select is((select revision > 0 from public.list_credentials_for_rotation(2)
            where connection_id = '00000000-0000-4000-8000-0000000035e5'), true,
  'the rotation of the encryption key finds its credential');
select ok(public.rotate_connection_credential('00000000-0000-4000-8000-0000000035e5',
    (select revision from public.list_credentials_for_rotation(2) where connection_id = '00000000-0000-4000-8000-0000000035e5'),
    2, 'iv2', 'tag2', 'ct2'), 'and re-wraps it like any other');
-- The worker's own jobs of e1..e4 are running; e5 has none yet.
set local role authenticated;
select isnt(public.request_sync('00000000-0000-4000-8000-0000000035e5', 'full'), null, 'a manual synchronization is queued');
select pg_temp.as_user(6);
select throws_ok($$ select public.request_sync('00000000-0000-4000-8000-0000000035e5', 'full') $$, '42501', null,
  'a viewer cannot start one');
reset role;
select is((select kind from public.sync_jobs where connection_id = '00000000-0000-4000-8000-0000000035e5'), 'identity',
  'it is an identity job');
select set_config('request.jwt.claims', '{}', true);
select is((select string_agg(action || ':' || (metadata ->> 'provider'), ',' order by action collate "C")
             from public.audit_logs where target_id = '00000000-0000-4000-8000-0000000035e5'),
  'connection.created:microsoft_graph,connection.validated:microsoft_graph,sync.requested:microsoft_graph',
  'connecting and synchronizing are audited with the provider');
select is((select count(*)::int from public.audit_logs where organization_id = '00000000-0000-4000-8000-0000000035a1'
            and metadata::text ~* 'mila|jon|billing|legacy|t1\.example'), 0, 'no name of a person or application is in the audit log');

-- 8. Notices: one summary for the first read, then each stage once
create function pg_temp.mark_read(p_conn text) returns void language sql as $$
  update public.cloud_connections set capabilities = jsonb_build_object(
      'directory_applications', jsonb_build_object('status', 'available', 'lastCompleteAt', now()),
      'directory_service_principals', jsonb_build_object('status', 'available', 'lastCompleteAt', now()))
   where id = ('00000000-0000-4000-8000-0000000035' || p_conn)::uuid;
$$;
create function pg_temp.notices(p_user int) returns int language sql as $$
  select count(*)::int from public.notifications where category = 'app_credential_expiry'
     and user_id = ('00000000-0000-4000-8000-0000000035f' || p_user)::uuid;
$$;
update public.cloud_connections set capabilities = '{}' where id = '00000000-0000-4000-8000-0000000035e1';
select public.notify_expiring_credentials();
select is(pg_temp.notices(1), 0, 'nothing is announced without a complete read');
select pg_temp.mark_read('e1');
select public.notify_expiring_credentials();
select is(pg_temp.notices(1), 1, 'the first complete read makes one summary, not one notice per application');
select is((select title from public.notifications where category = 'app_credential_expiry'
            and user_id = '00000000-0000-4000-8000-0000000035f1'),
  '2 applications have credentials that expired or expire soon', 'it counts applications');
select ok((select bool_and(body like 'First read of ' || c.display_name || ' (Microsoft Graph).%'
                  and link_path = '/identity?connection=' || c.id)
            from public.notifications n, public.cloud_connections c
           where n.category = 'app_credential_expiry' and n.organization_id = c.organization_id
             and c.id = '00000000-0000-4000-8000-0000000035e1'), 'it names the directory and opens its overview, which shows both kinds of applications');
select is(pg_temp.notices(5) + pg_temp.notices(6), 0, 'members without Identity are not notified');
select is(pg_temp.notices(7), 1, 'a restricted analyst is notified for their client');
select public.notify_expiring_credentials();
select is(pg_temp.notices(1), 1, 'nothing repeats');
update public.directory_credentials set end_at = now() + interval '6 days' where credential_key = 'k1';
delete from public.notifications where category = 'app_credential_expiry' and organization_id = '00000000-0000-4000-8000-0000000035a1';
select public.notify_expiring_credentials();
select is((select title from public.notifications where category = 'app_credential_expiry'
            and user_id = '00000000-0000-4000-8000-0000000035f1'), 'Billing sync: a credential expires within 7 days',
  'a later stage is announced once per application');
select ok((select bool_and(body like 'Directory: ' || c.display_name || ' (Microsoft Graph). Microsoft returned %'
                  and link_path = '/identity?tab=applications&connection=' || c.id || '&object=app-1')
            from public.notifications n, public.cloud_connections c
           where n.category = 'app_credential_expiry' and n.organization_id = c.organization_id
             and c.id = '00000000-0000-4000-8000-0000000035e1'), 'and it says in which directory');
select is((select distinct severity from public.notifications where category = 'app_credential_expiry'
            and organization_id = '00000000-0000-4000-8000-0000000035a1'), 'info',
  'CloudLedger adds no severity');
delete from public.notifications where category = 'app_credential_expiry' and organization_id = '00000000-0000-4000-8000-0000000035a1';
select public.notify_expiring_credentials();
select is(pg_temp.notices(1), 0, 'a deleted notice does not come back');
-- The link opens the application that holds the credential; the app registration when both lists do.
create function pg_temp.link_after(p_app interval, p_sp interval) returns text language plpgsql as $$
begin
  update public.directory_credentials set end_at = now() + case object_type when 'application' then p_app else p_sp end
   where connection_id = '00000000-0000-4000-8000-0000000035e1' and object_id in ('app-1', 'sp-1');
  perform public.notify_expiring_credentials();
  return (select string_agg(distinct replace(link_path, '00000000-0000-4000-8000-0000000035e1', 'e1'), ' ')
            from public.notifications where category = 'app_credential_expiry' and title like 'Billing sync%'
             and user_id = '00000000-0000-4000-8000-0000000035f1');
end;
$$;
create temp table t_ends as select object_type, object_id, credential_key, end_at from public.directory_credentials
 where connection_id = '00000000-0000-4000-8000-0000000035e1';
select is(pg_temp.link_after('300 days', '5 days'), '/identity?tab=applications&view=enterprise&connection=e1&object=sp-1',
  'an enterprise application''s credential opens that enterprise application');
delete from public.notifications where category = 'app_credential_expiry' and organization_id = '00000000-0000-4000-8000-0000000035a1';
select is(pg_temp.link_after('4 days', '4 days'), '/identity?tab=applications&connection=e1&object=app-1',
  'credentials in both lists open the app registration');
delete from public.notifications where category = 'app_credential_expiry' and organization_id = '00000000-0000-4000-8000-0000000035a1';
update public.directory_credentials k set end_at = t.end_at from t_ends t
 where k.connection_id = '00000000-0000-4000-8000-0000000035e1' and k.object_type = t.object_type
   and k.object_id = t.object_id and k.credential_key = t.credential_key;
select is((select count(*)::int from public.notifications where category = 'credential_expiring'
            and title = 'Credential of Third tenant (Microsoft Graph) expires within 7 days'
            and user_id = '00000000-0000-4000-8000-0000000035f1'), 1, 'the connection''s own credential is announced too');
update public.organizations set settings = settings || '{"credential_alert_days": 60}' where id = '00000000-0000-4000-8000-0000000035a1';
select is(private.credential_alert_days('00000000-0000-4000-8000-0000000035a1'), 60, 'the first threshold is an organization setting');
select is(private.credential_alert_days('00000000-0000-4000-8000-0000000035a2'), 30, 'with 30 days when it was never set');
select pg_temp.as_user(8);
select is(private.credential_alert_days('00000000-0000-4000-8000-0000000035a1'), 30, 'another organization''s setting is not told');
select pg_temp.as_user(1);
select is(private.credential_alert_days('00000000-0000-4000-8000-0000000035a1'), 60, 'a member''s own is');
select set_config('request.jwt.claims', '{}', true);
select throws_ok($$ update public.organizations set settings = settings || '{"credential_alert_days": 7}'
  where id = '00000000-0000-4000-8000-0000000035a1' $$, '23514', null, 'it stays above the fixed 7-day stage');

-- 8b. One credential through every stage while time passes. now() is fixed inside a transaction,
-- so the stored dates move back instead; the credential and its earlier notices stay the same.
update public.organizations set settings = settings || '{"credential_alert_days": 30}' where id = '00000000-0000-4000-8000-0000000035a1';
create function pg_temp.days_pass(n int) returns void language plpgsql as $$
begin
  update public.directory_credentials set end_at = end_at - make_interval(days => n)
   where connection_id = '00000000-0000-4000-8000-0000000035e1';
  update private.credential_notices set end_at = end_at - make_interval(days => n)
   where connection_id = '00000000-0000-4000-8000-0000000035e1' and subject <> 'connection';
end;
$$;
create function pg_temp.told() returns text language plpgsql as $$
begin
  perform public.notify_expiring_credentials();
  perform public.notify_expiring_credentials();
  return coalesce((select string_agg(substr(title, 17), ' | ' order by title collate "C") from public.notifications
                    where category = 'app_credential_expiry' and title like 'No credentials: %'
                      and user_id = '00000000-0000-4000-8000-0000000035f1'), 'nothing');
end;
$$;
create function pg_temp.add_cred(p_object text, p_kind text, p_key text, p_end timestamptz) returns void language sql as $$
  insert into public.directory_credentials (organization_id, client_id, connection_id, object_type, object_id,
      credential_key, key_id, kind, end_at, first_seen_at, last_seen_at)
  select organization_id, client_id, connection_id, object_type, object_id, p_key, p_key, p_kind, p_end,
         first_seen_at, last_seen_at
    from public.directory_objects
   where connection_id = '00000000-0000-4000-8000-0000000035e1' and object_type = 'application' and object_id = p_object;
$$;
select pg_temp.add_cred('app-3', 'secret', 'k9', now() + interval '40 days');
select is(pg_temp.told(), 'nothing', 'nothing before the first threshold');
select pg_temp.days_pass(11);
select is(pg_temp.told(), 'a credential expires within 30 days', 'the first threshold is announced once');
select pg_temp.days_pass(10);
select is(pg_temp.told(), 'a credential expires within 30 days', 'nothing between two stages');
select pg_temp.days_pass(13);
select is(pg_temp.told(), 'a credential expires within 30 days | a credential expires within 7 days', 'then 7 days, once');
select pg_temp.days_pass(7);
select is(pg_temp.told(), 'a credential expires within 30 days | a credential expires within 7 days | a credential has expired',
  'then the expiry, once');
select pg_temp.days_pass(20);
select is(pg_temp.told(), 'a credential expires within 30 days | a credential expires within 7 days | a credential has expired',
  'and nothing afterwards');
delete from public.notifications where category = 'app_credential_expiry' and organization_id = '00000000-0000-4000-8000-0000000035a1';
select pg_temp.add_cred('app-3', 'secret', 'k10', now() + interval '45 days');
select is(pg_temp.told(), 'nothing', 'a replacement with a later end date is not announced yet');
update public.organizations set settings = settings || '{"credential_alert_days": 60}' where id = '00000000-0000-4000-8000-0000000035a1';
select is(pg_temp.told(), 'a credential expires within 60 days', 'a longer threshold announces what it now covers');
update public.organizations set settings = settings || '{"credential_alert_days": 30}' where id = '00000000-0000-4000-8000-0000000035a1';
select pg_temp.days_pass(20);
select is(pg_temp.told(), 'a credential expires within 60 days', 'a shorter one does not repeat it');
update public.directory_credentials set not_returned_since = now() where credential_key = 'k10';
select pg_temp.days_pass(20);
select is(pg_temp.told(), 'a credential expires within 60 days', 'a credential Microsoft no longer returns is not announced');
delete from public.directory_credentials where credential_key in ('k9', 'k10');
update public.organizations set settings = settings || '{"credential_alert_days": 60}' where id = '00000000-0000-4000-8000-0000000035a1';
update public.directory_credentials set end_at = now() - interval '3 days' where credential_key = 'k2';
update public.directory_credentials set end_at = now() + interval '3 days' where credential_key = 'k3';

-- 9. Credentials that Microsoft no longer returned, and lists it left out
select pg_temp.lease('b1');
select pg_temp.commit_read('b1', 'application', pg_temp.apps(false), (select t0 + interval '1 hour' from t_base));
select is((select count(*)::int from public.directory_credentials where credential_key = 'k1' and not_returned_since is not null), 1,
  'a credential missing from a returned list is marked');
select pg_temp.commit_read('b1', 'application', jsonb_build_array(
  pg_temp.obj('application', 'app-2', 'Legacy portal', '{"app_id":"appid-2","properties":{"secretsReturned":false,"certificatesReturned":false}}')),
  (select t0 + interval '2 hours' from t_base));
select is((select count(*)::int from public.directory_credentials where credential_key = 'k2' and not_returned_since is null), 1,
  'a list Microsoft left out changes nothing');
-- The kept credential is still shown, but never as confirmed by the latest read.
select pg_temp.as_user(1);
create function pg_temp.confirmed(p_key text) returns text language sql as $$
  select string_agg(c ->> 'confirmed', ',') from jsonb_array_elements(
      public.directory_credential_alerts('00000000-0000-4000-8000-0000000035a1')) a,
    jsonb_array_elements(a -> 'credentials') c where c ->> 'key_id' = p_key;
$$;
select is(pg_temp.confirmed('k2'), 'false', 'its alert says that the latest read did not confirm it');
select is(pg_temp.confirmed('k3'), 'true', 'a returned one is confirmed');
update public.directory_credentials set end_at = now() + interval '2 days' where credential_key = 'k2';
delete from public.notifications where category = 'app_credential_expiry' and organization_id = '00000000-0000-4000-8000-0000000035a1';
select public.notify_expiring_credentials();
select ok((select bool_and(body like '%last returned%The latest read left out this list%') from public.notifications
            where category = 'app_credential_expiry' and title like 'Legacy portal:%'), 'and so does its notice');

-- 9b. A write permission once found is not replaced by a check that could not be made (GR-10)
create function pg_temp.checked(p_result text) returns text language plpgsql as $$
begin
  perform public.record_permission_check('00000000-0000-4000-8000-0000000035e1', '00000000-0000-4000-8000-0000000035f1',
    jsonb_build_object('result', p_result, 'checkedAt', now()));
  return (select permission_check ->> 'result' from public.cloud_connections where id = '00000000-0000-4000-8000-0000000035e1');
end;
$$;
select is(pg_temp.checked('write'), 'write', 'a write permission is recorded');
select is(pg_temp.checked('not_checked'), 'write', 'a check that could not be made keeps it');
select is(pg_temp.checked('read_only'), 'read_only', 'a check that shows it is gone clears it');
select pg_temp.lease(null);

-- The name of another API can be the name of a customer's application.
update public.cloud_connections set permission_check = '{"result":"unclear","checkedAt":"2026-12-25T11:00:00Z","unclear":["A permission of Private payroll"]}'
 where id = '00000000-0000-4000-8000-0000000035e1';
select is((select count(*)::int from public.audit_logs where metadata::text ilike '%payroll%'), 0,
  'the result of the check is not copied into the audit log');

-- 9c. Notices name an application, so they follow the member's current role and clients
delete from public.notifications where organization_id = '00000000-0000-4000-8000-0000000035a1';
insert into public.notifications (organization_id, client_id, user_id, category, severity, title, dedupe_key)
select '00000000-0000-4000-8000-0000000035a1', '00000000-0000-4000-8000-0000000035c1', u, c, 'info', 'Billing sync', c
  from unnest(array['app_credential_expiry', 'sync_failed']) c,
       unnest(array['00000000-0000-4000-8000-0000000035f4', '00000000-0000-4000-8000-0000000035f7']::uuid[]) u;
create function pg_temp.reads(n int) returns text language plpgsql as $$
declare
  r text;
begin
  perform pg_temp.as_user(n);
  set local role authenticated;
  r := (select string_agg(category, ',' order by category) from public.notifications);
  reset role;
  perform set_config('request.jwt.claims', '{}', true);
  return coalesce(r, 'nothing');
end;
$$;
select is(pg_temp.reads(4), 'app_credential_expiry,sync_failed', 'an analyst reads both notices');
update public.organization_members set role = 'viewer' where user_id = '00000000-0000-4000-8000-0000000035f4';
select is(pg_temp.reads(4), 'sync_failed', 'as a viewer no longer the one that names an application');
update public.organization_members set role = 'security_analyst' where user_id = '00000000-0000-4000-8000-0000000035f4';
select is(pg_temp.reads(7), 'app_credential_expiry,sync_failed', 'a restricted analyst reads those of their client');
update public.client_members set client_id = '00000000-0000-4000-8000-0000000035c2'
 where user_id = '00000000-0000-4000-8000-0000000035f7';
select is(pg_temp.reads(7), 'nothing', 'and none of them after the client is taken away (L-07)');
set local role authenticated;
select is(pg_temp.sees(7), '1/0', 'the directory follows at the same moment');
reset role;
update public.client_members set client_id = '00000000-0000-4000-8000-0000000035c1'
 where user_id = '00000000-0000-4000-8000-0000000035f7';
delete from public.organization_members where user_id = '00000000-0000-4000-8000-0000000035f7';
set local role authenticated;
select is(pg_temp.sees(7), '0/0', 'a removed member sees nothing');
reset role;
-- A member of two organizations, with Identity in one of them only.
insert into public.organization_members (organization_id, user_id, role, client_access)
values ('00000000-0000-4000-8000-0000000035a1', '00000000-0000-4000-8000-0000000035f8', 'viewer', 'all');
set local role authenticated;
select is(pg_temp.sees(8), '1/0', 'the role of one organization opens nothing in the other');
reset role;
select set_config('request.jwt.claims', '{}', true);
delete from public.organization_members where user_id = '00000000-0000-4000-8000-0000000035f8'
   and organization_id = '00000000-0000-4000-8000-0000000035a1';

-- 10. Retention (GR-05)
update public.directory_objects set not_returned_since = now() - interval '29 days'
 where object_id = 'aaaa0001' and connection_id = '00000000-0000-4000-8000-0000000035e1';
select public.apply_retention();
select is((select count(*)::int from public.directory_objects where object_id = 'aaaa0001'
            and connection_id = '00000000-0000-4000-8000-0000000035e1'), 1, 'kept for 30 days');
update public.directory_objects set not_returned_since = now() - interval '31 days'
 where object_id = 'aaaa0001' and connection_id = '00000000-0000-4000-8000-0000000035e1';
select public.apply_retention();
select is((select count(*)::int from public.directory_objects where object_id = 'aaaa0001'
            and connection_id = '00000000-0000-4000-8000-0000000035e1'), 0, 'then removed');
update public.sync_jobs set status = 'cancelled', finished_at = now(), locked_by = null, locked_at = null
 where connection_id = '00000000-0000-4000-8000-0000000035e2';
update public.cloud_connections set status = 'disabled', credential_expires_at = null,
       capabilities = jsonb_build_object('directory_users', jsonb_build_object('lastCompleteAt', now()))
 where id = '00000000-0000-4000-8000-0000000035e2';
select ok((select disconnected_at is not null from public.cloud_connections where id = '00000000-0000-4000-8000-0000000035e2'),
  'disconnecting records when');
select public.apply_retention();
select is((select count(*)::int from public.directory_objects where connection_id = '00000000-0000-4000-8000-0000000035e2'), 1,
  'the data of a disconnected connection stays for 30 days');
-- 31 days later (the trigger owns the column, so it is moved with the trigger off).
alter table public.cloud_connections disable trigger cloud_connections_identity;
update public.cloud_connections set disconnected_at = now() - interval '31 days' where id = '00000000-0000-4000-8000-0000000035e2';
alter table public.cloud_connections enable trigger cloud_connections_identity;
select public.apply_retention();
select is((select count(*)::int from public.directory_objects where connection_id = '00000000-0000-4000-8000-0000000035e2'), 0,
  'and is removed after that');
select is((select capabilities from public.cloud_connections where id = '00000000-0000-4000-8000-0000000035e2'), '{}'::jsonb,
  'without data there is no complete read, so nothing can show 0');
select is((select count(*)::int from public.directory_objects where connection_id = '00000000-0000-4000-8000-0000000035e4'), 1,
  'another organization''s copy of the same tenant is untouched');
select throws_ok($$ select pg_temp.conn('e9', 'c2', 'microsoft_graph', '35353535-0000-4000-8000-000000000001', '35353535-0000-4000-8000-0000000000b1') $$,
  '23505', null, 'the same application resumes its disconnected connection with a new secret, not a second row');
select lives_ok($$ select pg_temp.conn('e9', 'c2', 'microsoft_graph', '35353535-0000-4000-8000-000000000001', '35353535-0000-4000-8000-0000000000b9') $$,
  'a tenant can be connected again with another application after disconnecting');
select throws_ok($$ update public.cloud_connections set status = 'pending' where id = '00000000-0000-4000-8000-0000000035e2' $$,
  '23505', null, 'the disconnected one then stays disconnected');

-- 11. Deleting a connection removes its directory and nothing else
delete from public.cloud_connections where id = '00000000-0000-4000-8000-0000000035e3';
select is((select count(*)::int from public.directory_objects where connection_id = '00000000-0000-4000-8000-0000000035e3'), 0,
  'the directory goes with its connection');
select is((select count(*)::int from public.cloud_connections where id = '00000000-0000-4000-8000-0000000035d1'), 1,
  'the Azure connection of the client stays');

-- 11b. A job that ends for good without its engine: lists it did not reach do not pass as read
update public.cloud_connections set capabilities = jsonb_build_object(
    'directory_users', jsonb_build_object('status', 'available', 'checkedAt', now(), 'lastCompleteAt', now()),
    'directory_groups', jsonb_build_object('status', 'available', 'checkedAt', now() + interval '1 minute', 'lastCompleteAt', '2026-12-20T10:00:00.000Z'),
    'directory_applications', jsonb_build_object('status', 'missing_permission', 'checkedAt', now() - interval '1 day'))
 where id = '00000000-0000-4000-8000-0000000035e5';
delete from public.sync_jobs where connection_id = '00000000-0000-4000-8000-0000000035e5';
insert into public.sync_jobs (organization_id, client_id, connection_id, kind, trigger, status, started_at, locked_at, attempts, max_attempts)
select organization_id, client_id, id, 'identity', 'manual', 'running', now() - interval '2 hours', now() - interval '2 hours', 3, 3
  from public.cloud_connections where id = '00000000-0000-4000-8000-0000000035e5';
-- This attempt stored the users; the groups come from an earlier attempt of the same job, with a
-- date of a worker whose clock was ahead.
insert into private.directory_reads (connection_id, capability, job_id, claim_generation)
select j.connection_id, v.cap, j.id, j.claim_generation - v.back
  from public.sync_jobs j, (values ('directory_users', 0), ('directory_groups', 1)) v(cap, back)
 where j.connection_id = '00000000-0000-4000-8000-0000000035e5'
on conflict (connection_id, capability) do update set job_id = excluded.job_id, claim_generation = excluded.claim_generation;
create function pg_temp.lists() returns text language sql as $$
  select string_agg(cap || '=' || (c.capabilities -> cap ->> 'status'), ' ' order by cap)
    from public.cloud_connections c, unnest(private.directory_capabilities()) cap
   where c.capabilities ? cap and c.id = '00000000-0000-4000-8000-0000000035e5';
$$;
select public.recover_stale_sync_jobs(600);
select is((select status from public.sync_jobs where connection_id = '00000000-0000-4000-8000-0000000035e5'),
  'failed', 'a job without a sign of life and without an attempt left has failed');
select is(pg_temp.lists(), 'directory_applications=missing_permission directory_groups=error directory_service_principals=error directory_users=available',
  'only the lists it did not reach are marked; a refused one stays refused');
select is((select capabilities #>> '{directory_groups,lastCompleteAt}' from public.cloud_connections where id = '00000000-0000-4000-8000-0000000035e5'),
  '2026-12-20T10:00:00.000Z', 'with the date of the last complete read');

select is((select string_agg(r.capability, ' ' order by r.capability) from private.directory_reads r
             join t_attempts a on a.job = r.job_id and a.list = r.capability and a.generation = r.claim_generation
             join public.sync_jobs j on j.id = r.job_id and j.connection_id = r.connection_id
            where r.connection_id = '00000000-0000-4000-8000-0000000035e1'),
  'directory_applications directory_service_principals directory_users',
  'a stored list records the attempt that read it; the groups, whose read was refused above, do not');
select ok(not has_table_privilege('authenticated', 'private.directory_reads', 'select')
          and not has_table_privilege('service_role', 'private.directory_reads', 'insert, update, delete')
          and not has_table_privilege('service_role', 'private.directory_unmarked_lists', 'insert, update, delete'),
  'and only the database writes that record');

-- 12. The schedule, and disconnecting through the function
delete from public.sync_jobs where connection_id = '00000000-0000-4000-8000-0000000035e5';
update public.cloud_connections set status = 'degraded', last_sync_at = now() - interval '3 days'
 where id = '00000000-0000-4000-8000-0000000035e5';
select public.enqueue_scheduled_syncs();
select is((select string_agg(kind || '|' || trigger || '|' || status, ',') from public.sync_jobs
            where connection_id = '00000000-0000-4000-8000-0000000035e5'), 'identity|scheduled|queued',
  'the schedule reads a Graph connection again, also after failed reads');
select is((select count(*)::int from private.cloud_credentials where connection_id = '00000000-0000-4000-8000-0000000035e5'), 1,
  'its credential is stored');
select pg_temp.as_user(1);
set local role authenticated;
select lives_ok($$ select public.revoke_connection_access('00000000-0000-4000-8000-0000000035e5') $$, 'an owner disconnects it');
reset role;
select set_config('request.jwt.claims', '{}', true);
select is((select count(*)::int from private.cloud_credentials where connection_id = '00000000-0000-4000-8000-0000000035e5'), 0,
  'the stored credential is deleted');
select is((select c.status || '|' || j.status from public.cloud_connections c join public.sync_jobs j on j.connection_id = c.id
            where c.id = '00000000-0000-4000-8000-0000000035e5'), 'disabled|cancelled', 'and its waiting job is cancelled');

select * from finish();
rollback;

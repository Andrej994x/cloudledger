-- pgTAP: one App Registration for Azure and Microsoft Graph (GR-11). Two connections share one
-- identity: who may choose that, what the database still refuses, how the secret of both changes
-- together, and what disconnecting or deleting one of them leaves alone. The server functions are
-- covered by tests/unit/graph/shared-application.test.ts and
-- tests/integration/shared-application.test.ts. Every id, tenant and address is invented.
begin;
create extension if not exists pgtap with schema extensions;
select plan(94);

-- Fixture: organization O1 (clients A and B) and O2 (client C).
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000036f1', 'shared-owner@example.test'),
  ('00000000-0000-4000-8000-0000000036f2', 'shared-restricted@example.test'),
  ('00000000-0000-4000-8000-0000000036f3', 'shared-engineer@example.test'),
  ('00000000-0000-4000-8000-0000000036f4', 'shared-other-org@example.test');
insert into private.terms_acceptances (user_id, version, method)
select id, private.current_terms_version(), 'terms_screen' from auth.users
on conflict (user_id) do update set version = excluded.version;
insert into public.organizations (id, name) values
  ('00000000-0000-4000-8000-0000000036a1', 'Shared Org 1'),
  ('00000000-0000-4000-8000-0000000036a2', 'Shared Org 2');
insert into public.organization_members (organization_id, user_id, role, client_access) values
  ('00000000-0000-4000-8000-0000000036a1', '00000000-0000-4000-8000-0000000036f1', 'owner', 'all'),
  ('00000000-0000-4000-8000-0000000036a1', '00000000-0000-4000-8000-0000000036f2', 'admin', 'restricted'),
  ('00000000-0000-4000-8000-0000000036a1', '00000000-0000-4000-8000-0000000036f3', 'cloud_engineer', 'all'),
  ('00000000-0000-4000-8000-0000000036a2', '00000000-0000-4000-8000-0000000036f4', 'owner', 'all');
insert into public.clients (id, organization_id, name) values
  ('00000000-0000-4000-8000-0000000036c1', '00000000-0000-4000-8000-0000000036a1', 'Client A'),
  ('00000000-0000-4000-8000-0000000036c2', '00000000-0000-4000-8000-0000000036a1', 'Client B'),
  ('00000000-0000-4000-8000-0000000036c3', '00000000-0000-4000-8000-0000000036a2', 'Client C');
-- The restricted administrator sees client B only.
insert into public.client_members (organization_id, client_id, user_id) values
  ('00000000-0000-4000-8000-0000000036a1', '00000000-0000-4000-8000-0000000036c2', '00000000-0000-4000-8000-0000000036f2');

create function pg_temp.id(p text) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-8000-0000000036' || p)::uuid $$;
create function pg_temp.app(p text) returns text language sql immutable as $$
  select '36363636-0000-4000-8000-0000000000' || p $$;
create function pg_temp.conn(p_n text, p_client text, p_provider text, p_app text,
                             p_shared boolean default false, p_method text default 'service_principal')
returns void language sql as $$
  insert into public.cloud_connections (id, organization_id, client_id, provider, display_name,
    auth_method, external_tenant_id, application_id, status, shared_application)
  select pg_temp.id(p_n), c.organization_id, c.id, p_provider, 'Conn ' || p_n, p_method,
         '36363636-0000-4000-8000-000000000001', pg_temp.app(p_app), 'active', p_shared
    from public.clients c where c.id = pg_temp.id(p_client);
$$;
create function pg_temp.cred(p_n text) returns void language sql as $$
  insert into private.cloud_credentials (connection_id, organization_id, key_version, iv, auth_tag, ciphertext)
  select id, organization_id, 1, 'iv-' || p_n, 'tag-' || p_n, 'old-' || p_n
    from public.cloud_connections where id = pg_temp.id(p_n);
  update public.cloud_connections set credential_updated_at = now() - interval '1 day' where id = pg_temp.id(p_n);
$$;
create function pg_temp.rev(p_n text) returns bigint language sql security definer as $$
  select revision from private.cloud_credentials where connection_id = pg_temp.id(p_n) $$;
create function pg_temp.cipher(p_n text) returns text language sql security definer as $$
  select ciphertext from private.cloud_credentials where connection_id = pg_temp.id(p_n) $$;
create function pg_temp.state(p_n text) returns text language sql security definer as $$
  select status || '|' || shared_application || '|' || provider from public.cloud_connections
   where id = pg_temp.id(p_n) $$;
create function pg_temp.job(p_n text, p_kind text) returns void language sql security definer as $$
  insert into public.sync_jobs (organization_id, client_id, connection_id, kind, trigger, status)
  select organization_id, client_id, id, p_kind, 'manual', 'queued' from public.cloud_connections
   where id = pg_temp.id(p_n) $$;

insert into auth.sessions (id, user_id, aal, created_at)
select ('00000000-0000-4000-8000-0000000036' || replace(right(id::text, 2), 'f', '7'))::uuid, id, 'aal2', now()
  from auth.users where email like 'shared-%@example.test';
create function pg_temp.as_user(n int, p_age interval default '0') returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object(
    'sub', '00000000-0000-4000-8000-0000000036f' || n, 'role', 'authenticated', 'aal', 'aal2',
    'session_id', '00000000-0000-4000-8000-00000000367' || n,
    'amr', json_build_array(
       json_build_object('method', 'totp', 'timestamp', extract(epoch from now() - p_age)::bigint)))::text, true);
$$;
create function pg_temp.share(p_source text, p_rev bigint, p_id text) returns uuid language sql as $$
  select public.connect_shared_application(pg_temp.id(p_source), p_rev, pg_temp.id(p_id), 'Other side',
                                           1, 'iv', 'tag', 'copy-' || p_id) $$;
create function pg_temp.stored_at(p_a text) returns timestamptz language sql security definer as $$
  select credential_updated_at from public.cloud_connections where id = pg_temp.id(p_a) $$;
create function pg_temp.swap(p_a text, p_b text, p_cipher text default 'new') returns void language sql as $$
  select public.replace_shared_credential(pg_temp.id(p_a), pg_temp.stored_at(p_a), 1, 'iv', 'tag', p_cipher || '-' || p_a,
    pg_temp.id(p_b), pg_temp.stored_at(p_b), 1, 'iv', 'tag', p_cipher || '-' || p_b, '2027-06-01T00:00:00Z') $$;
create function pg_temp.single(p_a text) returns void language sql as $$
  select public.replace_connection_credential(pg_temp.id(p_a), 1, 'iv', 'tag', 'single-' || p_a, '2027-09-01T00:00:00Z') $$;

-- d1: the Azure connection a customer already has, with a queued job and another expiry date.
select pg_temp.conn('d1', 'c1', 'azure', 'a1');
select pg_temp.cred('d1');
select pg_temp.job('d1', 'costs');
update public.cloud_connections set credential_expires_at = '2027-03-01T00:00:00Z' where id = pg_temp.id('d1');
create temp table job_before as select to_jsonb(j) as r from public.sync_jobs j where connection_id = pg_temp.id('d1');
grant select on job_before to authenticated;

-- 1. Nothing is shared unless it was chosen
select is(pg_temp.state('d1'), 'active|false|azure', 'an existing connection is not shared by the upgrade');
select throws_ok($$ select pg_temp.conn('e9', 'c1', 'microsoft_graph', 'a1') $$, 'CLG01', null,
  'the same application without that choice is refused, as before');
select throws_ok($$ select pg_temp.conn('e9', 'c1', 'microsoft_graph', 'a1', true) $$, 'CLG01', null,
  'the choice counts only when both connections carry it');
select throws_ok($$ select pg_temp.conn('e9', 'c2', 'microsoft_graph', 'a1', true) $$, 'CLG01', null,
  'another client cannot take the application over');
select throws_ok($$ select pg_temp.conn('e9', 'c1', 'azure', 'a9', true, 'multi_tenant_consent') $$, '23514', null,
  'only a customer''s own application can be shared');

-- 2. Who may call what
select ok(not has_function_privilege(r, 'public.get_shareable_credential(uuid,uuid,uuid)', 'execute'),
          r || ' cannot read a stored credential') from unnest(array['anon', 'authenticated']) r;
select ok(has_function_privilege('service_role', 'public.get_shareable_credential(uuid,uuid,uuid)', 'execute'),
          'the server can');
select ok(has_function_privilege('authenticated', f, 'execute') and not has_function_privilege('anon', f, 'execute'),
          f || ' needs a sign-in')
  from unnest(array['public.connect_shared_application(uuid,bigint,uuid,text,integer,text,text,text)',
                    'public.replace_shared_credential(uuid,timestamptz,integer,text,text,text,uuid,timestamptz,integer,text,text,text,timestamptz)']) f;
select ok(not has_function_privilege('authenticated', f, 'execute') and not has_function_privilege('service_role', f, 'execute'),
          f || ' is internal')
  from unnest(array['private.application_partner(public.cloud_connections)', 'private.lock_application(uuid)',
                    'private.store_connection_credential(public.cloud_connections,integer,text,text,text,timestamptz)']) f;
select ok(not has_column_privilege('authenticated', 'public.cloud_connections', 'shared_application', 'update'),
          'a member cannot set the choice directly');
select ok((select indisunique and pg_get_indexdef(indexrelid) like '%lower(external_tenant_id), lower(application_id)%'
             from pg_index where indexrelid = 'public.cloud_connections_identity_ci_uidx'::regclass),
          'one row per client, service, tenant and application, whatever the letter case');
select throws_ok($$ insert into public.cloud_connections (organization_id, client_id, provider, display_name, auth_method,
    external_tenant_id, application_id)
  select organization_id, client_id, provider, 'Letter case', auth_method, external_tenant_id, app
    from public.cloud_connections cross join (values ('ABCDEF00-0000-4000-8000-000000000001'), ('abcdef00-0000-4000-8000-000000000001')) v(app)
   where id = pg_temp.id('d1') $$, '23505', null,
  'so two rows never stand for one application');
select ok(not has_table_privilege('authenticated', 'public.cloud_connections', 'insert')
          and not has_any_column_privilege('authenticated', 'public.cloud_connections', 'insert'),
          'nor add a connection without the functions, which store the ids in lower case');

-- 3. Reading the stored secret for the check
select is((select ciphertext || '|' || (revision = pg_temp.rev('d1')) from public.get_shareable_credential(
            pg_temp.id('d1'), pg_temp.id('f1'), pg_temp.id('71'))), 'old-d1|true',
  'the owner''s request gets the envelope and its revision');
select throws_ok($$ select * from public.get_shareable_credential(pg_temp.id('d1'), pg_temp.id('f1'), pg_temp.id('79')) $$,
  'CL002', null, 'not without a live session');
select throws_ok($$ select * from public.get_shareable_credential(pg_temp.id('d1'), pg_temp.id('f1'), pg_temp.id('74')) $$,
  'CL002', null, 'not with the session of somebody else');
select throws_ok(format('select * from public.get_shareable_credential(pg_temp.id(%L), pg_temp.id(%L), pg_temp.id(%L))',
    'd1', 'f' || n, '7' || n), '42501', null, who || ' does not get it')
  from (values (2, 'an administrator of another client'), (3, 'a cloud engineer'), (4, 'another organization')) v(n, who);
update auth.sessions set aal = 'aal1' where id = pg_temp.id('71');
select throws_ok($$ select * from public.get_shareable_credential(pg_temp.id('d1'), pg_temp.id('f1'), pg_temp.id('71')) $$,
  'CL002', null, 'not with a session without the second factor');
update auth.sessions set aal = 'aal2' where id = pg_temp.id('71');
select pg_temp.conn('d8', 'c1', 'azure', 'a8', false, 'multi_tenant_consent');
select throws_ok($$ select * from public.get_shareable_credential(pg_temp.id('d8'), pg_temp.id('f1'), pg_temp.id('71')) $$,
  '22023', null, 'CloudLedger''s own consent application is never shared');

-- 4. Adding Microsoft Graph to the existing Azure connection
set local role authenticated;
select pg_temp.as_user(3);
select throws_ok($$ select pg_temp.share('d1', pg_temp.rev('d1'), 'e1') $$, '42501', null, 'a cloud engineer cannot add it');
select pg_temp.as_user(2);
select throws_ok($$ select pg_temp.share('d1', pg_temp.rev('d1'), 'e1') $$, '42501', null,
  'nor an administrator without access to this client');
select pg_temp.as_user(4);
select throws_ok($$ select pg_temp.share('d1', pg_temp.rev('d1'), 'e1') $$, '42501', null, 'nor another organization');
select pg_temp.as_user(1, '2 hours');
select throws_ok($$ select pg_temp.share('d1', pg_temp.rev('d1'), 'e1') $$, '42501', 'mfa_step_up_required',
  'adding it needs a recent verification');
select pg_temp.as_user(1);
select throws_ok($$ select pg_temp.share('d1', pg_temp.rev('d1') - 1, 'e1') $$, 'CLG02', null,
  'a secret replaced since the check is not copied');
select throws_ok($$ select pg_temp.share('d8', 1, 'e1') $$, '22023', null, 'nor is a consent connection a source');
select is(pg_temp.state('d1'), 'active|false|azure', 'a refused attempt leaves the Azure connection as it was');
select is(pg_temp.share('d1', pg_temp.rev('d1'), 'e1'), pg_temp.id('e1'), 'an owner adds Microsoft Graph');
reset role;
select is(pg_temp.state('d1'), 'active|true|azure', 'Azure keeps its status');
select is(pg_temp.state('e1'), 'pending|true|microsoft_graph', 'Graph has its own');
select is((select client_id::text || external_tenant_id || application_id || credential_expires_at::date || created_by::text
             from public.cloud_connections where id = pg_temp.id('e1')),
          pg_temp.id('c1')::text || '36363636-0000-4000-8000-000000000001' || pg_temp.app('a1') || '2027-03-01' || pg_temp.id('f1')::text,
  'client, tenant, application and expiry date come from the Azure connection');
select is(pg_temp.cipher('d1') || ' ' || pg_temp.cipher('e1'), 'old-d1 copy-e1', 'each connection holds its own sealed copy');
select is((select to_jsonb(j) from public.sync_jobs j where connection_id = pg_temp.id('d1')), (select r from job_before),
  'the queued Azure job is unchanged');
select is((select metadata ->> 'provider' || '|' || (metadata ->> 'shared_with') || '|' || (metadata ->> 'resumed')
             from public.audit_logs where action = 'connection.application_shared' and target_id = pg_temp.id('e1')::text),
          'microsoft_graph|' || pg_temp.id('d1') || '|false', 'sharing the application is audited');
select ok(not exists (select 1 from public.audit_logs where organization_id = pg_temp.id('a1')
                       and metadata::text ~ '(old|copy)-'), 'without the credential');

-- 5. It is a pair, for this client only
set local role authenticated;
select pg_temp.as_user(1);
select throws_ok($$ select pg_temp.share('d1', pg_temp.rev('d1'), 'e2') $$, '23505', null, 'a second Graph connection is refused');
select throws_ok($$ select pg_temp.share('e1', pg_temp.rev('e1'), 'd2') $$, '23505', null, 'and a second Azure connection');
reset role;
select throws_ok($$ select pg_temp.conn('d9', 'c2', 'azure', 'a1', true) $$, 'CLG01', null,
  'another client cannot use the application for Azure now');
select throws_ok($$ update public.cloud_connections set shared_application = false where id = pg_temp.id('d1') $$, 'CLG01', null,
  'the choice cannot be taken back while both exist');
select lives_ok($$ select pg_temp.conn('d9', 'c3', 'azure', 'a1') $$, 'another organization is not told anything');
-- One Azure application used by two clients: it cannot open the directory for one of them.
select pg_temp.conn('d5', 'c1', 'azure', 'a5');
select pg_temp.cred('d5');
select pg_temp.conn('d6', 'c2', 'azure', 'a5');
set local role authenticated;
select pg_temp.as_user(1);
select throws_ok($$ select pg_temp.share('d5', pg_temp.rev('d5'), 'e5') $$, 'CLG01', null,
  'an application that another client uses for Azure cannot be shared');
reset role;
select is(pg_temp.state('d5'), 'active|false|azure', 'and nothing of the attempt stays');

-- 6. Replacing the secret: both or neither
set local role authenticated;
select pg_temp.as_user(1);
select throws_ok($$ select pg_temp.single('d1') $$, 'CLG02', null, 'the Azure secret is not replaced alone');
select throws_ok($$ select pg_temp.single('e1') $$, 'CLG02', null, 'nor the Graph secret');
select throws_ok($$ select pg_temp.swap('d1', 'd5') $$, 'CLG02', null, 'nor with a connection of another application');
select throws_ok($$ select public.replace_shared_credential(pg_temp.id('d1'), pg_temp.stored_at('d1'), 1, 'iv', 'tag', 'x',
  null, null, 1, 'iv', 'tag', 'y', null) $$, 'CLG02', null, 'nor with an unnamed one');
select throws_ok(format($$ select public.replace_shared_credential(pg_temp.id('d1'), pg_temp.stored_at('d1') - %L::interval, 1, 'iv', 'tag', 'x',
  pg_temp.id('e1'), pg_temp.stored_at('e1') - %L::interval, 1, 'iv', 'tag', 'y', null) $$, a, b), 'CLG02', null,
  'nor when a secret was replaced since the new one was checked')
  from (values ('1 microsecond', '0'), ('0', '1 microsecond')) v(a, b);
select pg_temp.as_user(2);
select throws_ok($$ select pg_temp.swap('d1', 'e1') $$, '42501', null, 'an administrator of another client cannot replace it');
select pg_temp.as_user(1, '2 hours');
select throws_ok($$ select pg_temp.swap('d1', 'e1') $$, '42501', 'mfa_step_up_required', 'replacing needs a recent verification');
reset role;
select is(pg_temp.cipher('d1') || ' ' || pg_temp.cipher('e1'), 'old-d1 copy-e1', 'refused attempts change neither copy');
update public.cloud_connections set status = 'error', status_message = 'The secret expired' where id = pg_temp.id('e1');
create temp table revs as select pg_temp.rev('d1') as d, pg_temp.rev('e1') as e;
set local role authenticated;
select pg_temp.as_user(1);
select lives_ok($$ select pg_temp.swap('e1', 'd1') $$, 'an owner replaces it, from either connection');
reset role;
select is(pg_temp.cipher('d1') || ' ' || pg_temp.cipher('e1'), 'new-d1 new-e1', 'both copies changed');
select ok((select pg_temp.rev('d1') > d and pg_temp.rev('e1') > e from revs), 'with new revisions');
select is(pg_temp.state('d1') || ' ' || pg_temp.state('e1'), 'active|true|azure pending|true|microsoft_graph',
  'the failed connection may run again; the working one goes on');
select is((select count(distinct credential_expires_at)::int from public.cloud_connections where id in (pg_temp.id('d1'), pg_temp.id('e1'))), 1,
  'both show the new expiry date');
select is((select count(*)::int from public.audit_logs where action = 'connection.credentials_replaced'
            and target_id in (pg_temp.id('d1')::text, pg_temp.id('e1')::text)), 2, 'and both are audited');
create temp table first_swap as select pg_temp.stored_at('d1') as d, pg_temp.stored_at('e1') as e;
grant select on first_swap to authenticated;
set local role authenticated;
select pg_temp.as_user(1);
select pg_temp.swap('d1', 'e1', 'newer');
select throws_ok($$ select public.replace_shared_credential(pg_temp.id('d1'), d, 1, 'iv', 'tag', 'older',
  pg_temp.id('e1'), e, 1, 'iv', 'tag', 'older', null) from first_swap $$, 'CLG02', null,
  'a secret replaced a moment ago, even in the same transaction, is recognized');
reset role;
select is(pg_temp.cipher('d1') || ' ' || pg_temp.cipher('e1'), 'newer-d1 newer-e1', 'and the newer secret stays');
-- The clock of the server was set back: the stored time still moves on.
update public.cloud_connections set credential_updated_at = now() + interval '1 hour' where id in (pg_temp.id('d1'), pg_temp.id('e1'));
create temp table ahead as select pg_temp.stored_at('d1') as d;
set local role authenticated;
select pg_temp.as_user(1);
select pg_temp.swap('d1', 'e1', 'newer');
reset role;
select ok((select pg_temp.stored_at('d1') > d from ahead), 'the time of a secret only moves forward');

-- 7. Disconnecting Microsoft Graph
insert into public.directory_objects (organization_id, client_id, connection_id, tenant_id, object_type, object_id, display_name, first_seen_at, last_seen_at)
values (pg_temp.id('a1'), pg_temp.id('c1'), pg_temp.id('e1'), '36363636-0000-4000-8000-000000000001', 'group', 'group-1', 'Invented group', now(), now());
select pg_temp.job('e1', 'identity');
set local role authenticated;
select pg_temp.as_user(1);
select lives_ok($$ select public.revoke_connection_access(pg_temp.id('e1')) $$, 'Microsoft Graph is disconnected');
reset role;
select is(pg_temp.state('d1') || ' ' || pg_temp.state('e1'), 'active|true|azure disabled|true|microsoft_graph', 'Azure stays active');
select ok((select status_message not like '%new secret%' from public.cloud_connections where id = pg_temp.id('e1')),
  'and nobody is asked for a new secret, which would stop Azure');
select is(coalesce(pg_temp.cipher('e1'), 'none') || ' ' || pg_temp.cipher('d1'), 'none newer-d1', 'only the Graph copy is deleted');
select is((select string_agg(kind || ':' || status, ',' order by kind) from public.sync_jobs
            where connection_id in (pg_temp.id('d1'), pg_temp.id('e1'))), 'costs:queued,identity:cancelled', 'only its job is cancelled');
set local role authenticated;
select pg_temp.as_user(1);
select throws_ok($$ select pg_temp.swap('d1', 'e1') $$, 'CLG02', null,
  'a replacement that was prepared for both does not switch it on again');
select throws_ok($$ select pg_temp.single('e1') $$, 'CLG02', null, 'nor does a secret for it alone');
select lives_ok($$ select pg_temp.single('d1') $$, 'the Azure secret can now be replaced alone');
reset role;
select is(pg_temp.state('e1') || ' ' || coalesce(pg_temp.cipher('e1'), 'none'), 'disabled|true|microsoft_graph none', 'and Graph stays disconnected');

-- 8. Resuming it with the secret Azure uses now
set local role authenticated;
select pg_temp.as_user(1);
select throws_ok($$ select pg_temp.share('d1', pg_temp.rev('d1'), 'e3') $$, 'CLG02', null, 'the disconnected connection is not doubled');
select is(pg_temp.share('d1', pg_temp.rev('d1'), 'e1'), pg_temp.id('e1'), 'it is resumed');
reset role;
select is(pg_temp.state('e1'), 'pending|true|microsoft_graph', 'it waits for its synchronization');
select is((select count(*)::int from public.directory_objects where connection_id = pg_temp.id('e1')), 1, 'its data is kept');
select is((select credential_expires_at::date::text || (disconnected_at is null) from public.cloud_connections where id = pg_temp.id('e1')),
  '2027-09-01true', 'with the expiry date of the current secret');

-- 9. The other direction: Azure is disconnected, resumed, deleted and added again
set local role authenticated;
select pg_temp.as_user(1);
select lives_ok($$ select public.revoke_connection_access(pg_temp.id('d1')) $$, 'Azure is disconnected');
reset role;
select is(pg_temp.state('d1') || ' ' || pg_temp.state('e1') || ' ' || pg_temp.cipher('e1'),
  'disabled|true|azure pending|true|microsoft_graph copy-e1', 'Microsoft Graph keeps its status and its copy');
set local role authenticated;
select pg_temp.as_user(1);
select is(pg_temp.share('e1', pg_temp.rev('e1'), 'd1'), pg_temp.id('d1'), 'Azure is resumed from Microsoft Graph');
select lives_ok($$ delete from public.cloud_connections where id = pg_temp.id('d1') $$, 'Azure is deleted');
reset role;
select is(pg_temp.state('e1') || ' ' || pg_temp.cipher('e1'), 'pending|true|microsoft_graph copy-e1', 'Microsoft Graph is untouched');
select is((select count(*)::int from public.directory_objects where connection_id = pg_temp.id('e1')), 1, 'with its data');
set local role authenticated;
select pg_temp.as_user(1);
select lives_ok($$ select pg_temp.single('e1') $$, 'its secret can be replaced alone');
select is(pg_temp.share('e1', pg_temp.rev('e1'), 'd3'), pg_temp.id('d3'), 'Azure is added again as a new connection');
reset role;
select is(pg_temp.state('d3'), 'pending|true|azure', 'with its own status');

-- 10. A client reads a tenant's directory through one connection, also when the application is shared
select pg_temp.conn('e6', 'c2', 'microsoft_graph', 'b6');
select pg_temp.conn('d7', 'c2', 'azure', 'a7');
select pg_temp.cred('d7');
set local role authenticated;
select pg_temp.as_user(2);
select throws_ok($$ select pg_temp.share('d7', pg_temp.rev('d7'), 'e7') $$, '23505', null,
  'a client with a separate Graph application keeps that one until it is disconnected');
select lives_ok($$ select public.revoke_connection_access(pg_temp.id('e6')) $$, 'after disconnecting it');
select ok((select status_message like '%Provide a new secret%' from public.cloud_connections where id = pg_temp.id('e6')),
  'an application of its own is resumed with a new secret, as before');
select is(pg_temp.share('d7', pg_temp.rev('d7'), 'e7'), pg_temp.id('e7'),
  'the client can go over to one application, also through an administrator of this client only');
reset role;
select is(pg_temp.state('e6'), 'disabled|false|microsoft_graph', 'the earlier connection keeps its data and stays off');

-- 11. The encryption key is rotated for each copy as before
select is((select count(*)::int from public.list_credentials_for_rotation(2) where connection_id in (pg_temp.id('d7'), pg_temp.id('e7'))), 2,
  'the rotation of the encryption key finds both copies');

select * from finish();
rollback;

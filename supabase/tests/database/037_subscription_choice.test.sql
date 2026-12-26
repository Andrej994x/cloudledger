-- pgTAP: which subscriptions of an Azure connection are read (owner request 2026-12-26).
-- A new subscription waits until a member chooses it, or the connection includes new ones; the
-- choice belongs to those who manage the connection; nothing is synchronized before it.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(73);

-- ------------------------------------------------------------------ who may call what
select is(has_function_privilege('anon', 'public.choose_subscriptions(uuid, jsonb, text, uuid[], text)', 'execute'),
  false, 'anonymous callers cannot choose');
select is(has_function_privilege('authenticated', 'public.choose_subscriptions(uuid, jsonb, text, uuid[], text)', 'execute'),
  true, 'signed-in members may ask; the function decides');
select is(has_function_privilege('authenticated', 'public.record_connection_subscriptions(uuid, uuid, jsonb)', 'execute'),
  false, 'members cannot write a list of their own');
select is(has_function_privilege('anon', 'public.record_connection_subscriptions(uuid, uuid, jsonb)', 'execute'),
  false, 'anonymous callers cannot write a list');
select is(has_function_privilege('service_role', 'public.record_connection_subscriptions(uuid, uuid, jsonb)', 'execute'),
  true, 'the server records the list Azure returned');
select is(has_column_privilege('authenticated', 'public.cloud_connections', 'new_subscriptions', 'update'),
  false, 'the rule for later subscriptions is changed only through the function');
select is(has_column_privilege('authenticated', 'public.cloud_subscriptions', 'choice', 'update'),
  false, 'how it was decided is written only by the database');
select is(has_column_privilege('authenticated', 'public.cloud_subscriptions', 'is_selected', 'update'),
  false, 'and what is read changes only through the function');

select throws_ok($$ select * from public.claim_sync_job('old-worker', 4) $$, '22023', null,
  'a worker that does not know the choice gets no job');
select lives_ok($$ select * from public.claim_sync_job('choice-worker', 5) $$, 'this one may ask');

-- ------------------------------------------------------------------ fixtures
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000037f1', 'sc-owner@example.test'),
  ('00000000-0000-4000-8000-0000000037f2', 'sc-viewer@example.test'),
  ('00000000-0000-4000-8000-0000000037f3', 'sc-other@example.test'),
  ('00000000-0000-4000-8000-0000000037f4', 'sc-admin-b@example.test');
insert into private.terms_acceptances (user_id, version, method)
select id, private.current_terms_version(), 'terms_screen' from auth.users where email like 'sc-%@example.test';
insert into public.organizations (id, name) values
  ('00000000-0000-4000-8000-0000000037a1', 'Choice'),
  ('00000000-0000-4000-8000-0000000037a2', 'Other');
insert into public.organization_members (organization_id, user_id, role, client_access) values
  ('00000000-0000-4000-8000-0000000037a1', '00000000-0000-4000-8000-0000000037f1', 'owner', 'all'),
  ('00000000-0000-4000-8000-0000000037a1', '00000000-0000-4000-8000-0000000037f2', 'viewer', 'all'),
  ('00000000-0000-4000-8000-0000000037a2', '00000000-0000-4000-8000-0000000037f3', 'owner', 'all'),
  ('00000000-0000-4000-8000-0000000037a1', '00000000-0000-4000-8000-0000000037f4', 'admin', 'restricted');
insert into public.clients (id, organization_id, name) values
  ('00000000-0000-4000-8000-0000000037c1', '00000000-0000-4000-8000-0000000037a1', 'Client A'),
  ('00000000-0000-4000-8000-0000000037c2', '00000000-0000-4000-8000-0000000037a1', 'Client B');
insert into public.client_members (organization_id, client_id, user_id) values
  ('00000000-0000-4000-8000-0000000037a1', '00000000-0000-4000-8000-0000000037c2',
   '00000000-0000-4000-8000-0000000037f4');
insert into public.cloud_connections (id, organization_id, client_id, provider, display_name,
  auth_method, external_tenant_id, application_id, status) values
  ('00000000-0000-4000-8000-0000000037d1', '00000000-0000-4000-8000-0000000037a1',
   '00000000-0000-4000-8000-0000000037c1', 'azure', 'Conn A', 'service_principal',
   gen_random_uuid()::text, gen_random_uuid()::text, 'pending'),
  ('00000000-0000-4000-8000-0000000037d2', '00000000-0000-4000-8000-0000000037a1',
   '00000000-0000-4000-8000-0000000037c2', 'azure', 'Conn B', 'service_principal',
   gen_random_uuid()::text, gen_random_uuid()::text, 'pending'),
  ('00000000-0000-4000-8000-0000000037d3', '00000000-0000-4000-8000-0000000037a1',
   '00000000-0000-4000-8000-0000000037c1', 'microsoft_graph', 'Graph A', 'service_principal',
   gen_random_uuid()::text, gen_random_uuid()::text, 'pending');
insert into private.cloud_credentials (connection_id, organization_id, key_version, iv, auth_tag, ciphertext)
select id, organization_id, 1, 'iv', 'tag', 'ct' from public.cloud_connections
 where organization_id = '00000000-0000-4000-8000-0000000037a1';

insert into auth.sessions (id, user_id, aal, created_at)
select replace(id::text, '0000000037f', '00000000378')::uuid, id, 'aal2', now()
  from auth.users where email like 'sc-%@example.test';

create function pg_temp.as_user(p_user text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object(
    'sub', p_user, 'role', 'authenticated', 'aal', 'aal2',
    'session_id', replace(p_user, '0000000037f', '00000000378'),
    'amr', json_build_array(
       json_build_object('method', 'totp', 'timestamp', extract(epoch from now())::bigint),
       json_build_object('method', 'password', 'timestamp', extract(epoch from now())::bigint)))::text, true);
$$;
create function pg_temp.sub(p_no int) returns uuid language sql as $$
  select s.id from public.cloud_subscriptions s
   where s.connection_id = '00000000-0000-4000-8000-0000000037d1'
     and s.external_id = '37000000-0000-4000-8000-00000000000' || p_no;
$$;
create function pg_temp.subs() returns text language sql as $$
  select string_agg(right(external_id, 1) || ':' || choice || ':' || is_selected, ' ' order by external_id)
    from public.cloud_subscriptions where connection_id = '00000000-0000-4000-8000-0000000037d1';
$$;
create function pg_temp.list(variadic p_no int[]) returns jsonb language sql as $$
  select jsonb_agg(jsonb_build_object('id', '37000000-0000-4000-8000-00000000000' || n,
    'name', 'Sub ' || n, 'state', 'Enabled')) from unnest(p_no) n;
$$;
create function pg_temp.record(p_actor text, p_list jsonb) returns integer language sql as $$
  select public.record_connection_subscriptions('00000000-0000-4000-8000-0000000037d1', p_actor::uuid, p_list);
$$;
-- What a member sees now of these subscriptions.
create function pg_temp.seen(p_shown uuid[]) returns jsonb language sql as $$
  select coalesce(jsonb_object_agg(id, coalesce((select case when s.choice = 'waiting' then 'waiting'
             when s.is_selected then 'monitored' else 'excluded' end
             from public.cloud_subscriptions s where s.id = x.id), 'waiting')), '{}')
    from unnest(p_shown) x(id);
$$;
create function pg_temp.choose(p_shown uuid[], p_monitored uuid[], p_new text) returns integer language sql as $$
  select public.choose_subscriptions('00000000-0000-4000-8000-0000000037d1', pg_temp.seen(p_shown),
    (select new_subscriptions from public.cloud_connections where id = '00000000-0000-4000-8000-0000000037d1'),
    p_monitored, p_new);
$$;

-- ------------------------------------------------------------------ the list after connecting
select is(pg_temp.record('00000000-0000-4000-8000-0000000037f1', pg_temp.list(1, 2, 3)), 3,
  'the list Azure returned is stored');
select is(pg_temp.subs(), '1:waiting:false 2:waiting:false 3:waiting:false',
  'every subscription of a new connection waits');
select throws_ok($$ select pg_temp.record('00000000-0000-4000-8000-0000000037f2', pg_temp.list(4)) $$,
  '42501', null, 'the actor must manage the connection: a viewer is refused');
select throws_ok($$ select pg_temp.record('00000000-0000-4000-8000-0000000037f3', pg_temp.list(4)) $$,
  '42501', null, 'the actor of another organization is refused');
select throws_ok($$ select pg_temp.record('00000000-0000-4000-8000-0000000037f4', pg_temp.list(4)) $$,
  '42501', null, 'an administrator without access to the client is refused');
select throws_ok($$ select pg_temp.record('00000000-0000-4000-8000-0000000037f1', '{}') $$,
  '22023', null, 'the list must be a list');
select throws_ok($$ select pg_temp.record('00000000-0000-4000-8000-0000000037f1', null) $$,
  '22023', null, 'a missing list is refused');
select throws_ok($$ select pg_temp.record('00000000-0000-4000-8000-0000000037f1',
    '[{"id": "not-a-guid", "name": "x", "state": null}]') $$,
  '22023', 'Invalid subscription entry', 'an ID that is no subscription ID is refused');
select throws_ok($$ select pg_temp.record('00000000-0000-4000-8000-0000000037f1',
    '[{"id": "37000000-0000-4000-8000-000000000009", "state": "Enabled"}]') $$,
  '22023', 'Invalid subscription entry', 'an entry without a name is refused');
select throws_ok($$ select public.record_connection_subscriptions('00000000-0000-4000-8000-0000000037d3',
    '00000000-0000-4000-8000-0000000037f1', '[]') $$,
  '22023', null, 'a directory has no subscriptions');

-- ------------------------------------------------------------------ nothing is read before the choice
select pg_temp.as_user('00000000-0000-4000-8000-0000000037f1');
select throws_ok($$ select public.request_sync('00000000-0000-4000-8000-0000000037d1', 'full') $$,
  '22023', 'Choose which subscriptions to monitor first', 'a full synchronization waits for the choice');
select throws_ok($$ select public.request_sync('00000000-0000-4000-8000-0000000037d1', 'costs') $$,
  '22023', 'Choose which subscriptions to monitor first', 'so does a partial one');
select lives_ok($$ select public.request_sync('00000000-0000-4000-8000-0000000037d1', 'validate') $$,
  'the list alone can be read again');
select is((select string_agg(kind, ',') from public.sync_jobs
            where connection_id = '00000000-0000-4000-8000-0000000037d1'), 'validate',
  'only that job exists');
select lives_ok($$ select public.request_sync('00000000-0000-4000-8000-0000000037d3', 'full') $$,
  'the directory of the same client is not held back by Azure');

-- ------------------------------------------------------------------ who may choose
select pg_temp.as_user('00000000-0000-4000-8000-0000000037f2');
select throws_ok($$ select pg_temp.choose(array[pg_temp.sub(1)], array[pg_temp.sub(1)], 'include') $$,
  '42501', null, 'a viewer cannot choose');
select pg_temp.as_user('00000000-0000-4000-8000-0000000037f3');
select throws_ok($$ select pg_temp.choose(array[pg_temp.sub(1)], array[pg_temp.sub(1)], 'include') $$,
  '42501', null, 'an owner of another organization cannot choose');
select pg_temp.as_user('00000000-0000-4000-8000-0000000037f4');
select throws_ok($$ select pg_temp.choose(array[pg_temp.sub(1)], array[pg_temp.sub(1)], 'include') $$,
  '42501', null, 'an administrator of another client cannot choose');
select set_config('request.jwt.claims', '', true);
select throws_ok($$ select pg_temp.choose(array[pg_temp.sub(1)], array[pg_temp.sub(1)], 'include') $$,
  '42501', null, 'nobody signed in cannot choose');
select is(pg_temp.subs(), '1:waiting:false 2:waiting:false 3:waiting:false',
  'a refused choice changes nothing');

-- ------------------------------------------------------------------ the choice
select pg_temp.as_user('00000000-0000-4000-8000-0000000037f1');
insert into public.cloud_subscriptions (id, organization_id, client_id, connection_id, provider, external_id, display_name)
values ('00000000-0000-4000-8000-0000000037e9', '00000000-0000-4000-8000-0000000037a1',
        '00000000-0000-4000-8000-0000000037c2', '00000000-0000-4000-8000-0000000037d2', 'azure', 'of-b', 'Of B');
select throws_ok($$ select pg_temp.choose(array['00000000-0000-4000-8000-0000000037e9']::uuid[],
    array['00000000-0000-4000-8000-0000000037e9']::uuid[], 'ask') $$,
  '22023', null, 'a subscription of another connection is refused');
select throws_ok($$ select pg_temp.choose(array[pg_temp.sub(1)], array[pg_temp.sub(2)], 'ask') $$,
  '22023', null, 'only what was shown can be monitored');
select throws_ok($$ select pg_temp.choose(array[pg_temp.sub(1)], array[pg_temp.sub(1)], 'all') $$,
  '22023', null, 'an unknown rule is refused');
select throws_ok($$ select pg_temp.choose(array[pg_temp.sub(1)], array[pg_temp.sub(1)], null) $$,
  '22023', null, 'a missing rule is refused');
select throws_ok($$ select public.choose_subscriptions('00000000-0000-4000-8000-0000000037d3', '{}', 'ask', '{}', 'ask') $$,
  '22023', null, 'a directory has nothing to choose');
select is(pg_temp.choose(array[pg_temp.sub(1), pg_temp.sub(2)], array[pg_temp.sub(1)], 'ask'), 1,
  'the choice is stored');
select is(pg_temp.subs(), '1:person:true 2:person:false 3:waiting:false',
  'the third was not shown, so it still waits');
select is((select metadata - 'not_monitored_names' from public.audit_logs
            where action = 'connection.subscriptions_chosen' and target_id = '00000000-0000-4000-8000-0000000037d1'),
  '{"monitored": 1, "not_monitored": 1, "new_subscriptions": "ask"}'::jsonb, 'the choice is in the audit log');
select is((select actor_id from public.audit_logs
            where action = 'connection.subscriptions_chosen' and target_id = '00000000-0000-4000-8000-0000000037d1'),
  '00000000-0000-4000-8000-0000000037f1'::uuid, 'with the member who made it');
select lives_ok($$ select public.request_sync('00000000-0000-4000-8000-0000000037d1', 'full') $$,
  'then a synchronization can start');

-- ------------------------------------------------------------------ two members, and a running job
select throws_ok($$ select public.choose_subscriptions('00000000-0000-4000-8000-0000000037d1',
    jsonb_build_object(pg_temp.sub(1), 'waiting', pg_temp.sub(2), 'waiting'), 'ask',
    array[pg_temp.sub(2)], 'ask') $$, 'CL003', null,
  'a choice made on an older list does not overwrite the one of somebody else');
select throws_ok($$ select public.choose_subscriptions('00000000-0000-4000-8000-0000000037d1',
    pg_temp.seen(array[pg_temp.sub(1)]), 'include', array[pg_temp.sub(1)], 'include') $$, 'CL003', null,
  'the same for the rule of later subscriptions');
select throws_ok($$ select public.choose_subscriptions('00000000-0000-4000-8000-0000000037d1',
    null, 'ask', '{}', 'ask') $$, '22023', null, 'what was seen is not optional');
select is(pg_temp.subs(), '1:person:true 2:person:false 3:waiting:false', 'nothing changed');
update public.sync_jobs set status = 'running', attempts = 1, locked_by = 'w', locked_at = now(),
  heartbeat_at = now() where connection_id = '00000000-0000-4000-8000-0000000037d1' and kind = 'full';
select throws_like($$ select pg_temp.choose(array[pg_temp.sub(1)], '{}', 'ask') $$,
  'A synchronization of this connection is running%', 'a run reads one scope from start to end');
update public.sync_jobs set status = 'succeeded' where connection_id = '00000000-0000-4000-8000-0000000037d1'
  and kind = 'full';

-- ------------------------------------------------------------------ found later
select pg_temp.record('00000000-0000-4000-8000-0000000037f1',
  pg_temp.list(1, 2) || '[{"id": "37000000-0000-4000-8000-000000000004", "name": "Sub 4", "state": "Disabled"}]'::jsonb);
select is(pg_temp.subs(), '1:person:true 2:person:false 3:waiting:false 4:waiting:false',
  'ask: a later one waits, and earlier decisions stay');
select is(pg_temp.choose(array[pg_temp.sub(1), pg_temp.sub(2), pg_temp.sub(3), pg_temp.sub(4)],
  array[pg_temp.sub(1)], 'include'), 1, 'the rule can be changed with the choice');
select pg_temp.record('00000000-0000-4000-8000-0000000037f1', pg_temp.list(1, 2, 3, 4, 5));
select is(pg_temp.subs(), '1:person:true 2:person:false 3:person:false 4:person:false 5:automatic:true',
  'include: only the new one is added, and what was excluded stays excluded');
select is((select state from public.cloud_subscriptions where id = pg_temp.sub(4)), 'Enabled',
  'the state Azure returned is refreshed');

-- ------------------------------------------------------------------ the database decides alone
select throws_ok($$ insert into public.cloud_subscriptions
    (organization_id, client_id, connection_id, provider, external_id, display_name, choice, is_selected)
  values ('00000000-0000-4000-8000-0000000037a1', '00000000-0000-4000-8000-0000000037c1',
    '00000000-0000-4000-8000-0000000037d1', 'azure', 'x', 'x', 'nobody', true) $$,
  '23514', null, 'an unknown kind of decision is refused');
select throws_ok($$ update public.cloud_subscriptions set choice = 'waiting' where id = pg_temp.sub(1) $$,
  '23514', null, 'a monitored subscription never waits');
set local role authenticated;
select throws_ok($$ update public.cloud_subscriptions set is_selected = true
 where external_id = '37000000-0000-4000-8000-000000000003' $$, '42501', null,
  'a member cannot change it around the function');
reset role;
select is(pg_temp.choose(array[pg_temp.sub(3)], array[pg_temp.sub(3)], 'include'), 3, 'only with it');
select is(pg_temp.subs(), '1:person:true 2:person:false 3:person:true 4:person:false 5:automatic:true',
  'and the others stay');
select is((select count(*)::int from public.audit_logs where action = 'connection.subscriptions_selected'
            and target_id = '00000000-0000-4000-8000-0000000037d1'), 2,
  'each subscription switched on by a member is recorded');
select is((select status from public.cloud_connections where id = '00000000-0000-4000-8000-0000000037d1'),
  'pending', 'choosing changes no status');
select is((select choice || ':' || is_selected from public.cloud_subscriptions
            where id = '00000000-0000-4000-8000-0000000037e9'), 'waiting:false',
  'and nothing of another client');

-- ------------------------------------------------------------------ the tenant Azure named
select is((select tenant_id from public.cloud_subscriptions where id = pg_temp.sub(1)), null,
  'a list without a tenant leaves it unknown, whatever the tenant of the connection is');
select pg_temp.record('00000000-0000-4000-8000-0000000037f1',
  '[{"id": "37000000-0000-4000-8000-000000000001", "name": "Sub 1", "state": "Enabled",
     "tenant": "37000000-0000-4000-8000-0000000000aa"}]'::jsonb);
select is((select tenant_id from public.cloud_subscriptions where id = pg_temp.sub(1)),
  '37000000-0000-4000-8000-0000000000aa', 'the tenant Azure returned is stored');
select is((select tenant_id from public.cloud_subscriptions where id = pg_temp.sub(2)), null,
  'and only for the subscription it was returned for');
select pg_temp.record('00000000-0000-4000-8000-0000000037f1', pg_temp.list(1));
select is((select tenant_id from public.cloud_subscriptions where id = pg_temp.sub(1)), null,
  'an answer that no longer names it makes it unknown again');
select throws_ok($$ select pg_temp.record('00000000-0000-4000-8000-0000000037f1',
  '[{"id": "37000000-0000-4000-8000-000000000001", "name": "Sub 1", "tenant": "contoso.example"}]'::jsonb) $$,
  '22023', 'Invalid subscription entry', 'a domain is not a tenant ID');
select throws_ok($$ update public.cloud_subscriptions set tenant_id = 'contoso' where id = pg_temp.sub(1) $$,
  '23514', null, 'not even written directly');
select is(has_column_privilege('authenticated', 'public.cloud_subscriptions', 'tenant_id', 'update'),
  false, 'a member cannot name the tenant');

-- ------------------------------------------------------------------ one subscription, one reader
insert into public.cloud_connections (id, organization_id, client_id, provider, display_name,
  auth_method, external_tenant_id, application_id, status, new_subscriptions) values
  ('00000000-0000-4000-8000-0000000037d4', '00000000-0000-4000-8000-0000000037a1',
   '00000000-0000-4000-8000-0000000037c1', 'azure', 'Conn A2', 'service_principal',
   gen_random_uuid()::text, gen_random_uuid()::text, 'pending', 'include');
insert into public.cloud_subscriptions
  (id, organization_id, client_id, connection_id, provider, external_id, display_name)
select ('00000000-0000-4000-8000-0000000037b' || n)::uuid, '00000000-0000-4000-8000-0000000037a1',
       '00000000-0000-4000-8000-0000000037c1', '00000000-0000-4000-8000-0000000037d4', 'azure',
       '37000000-0000-4000-8000-00000000000' || n, 'Sub ' || n
  from unnest(array[1, 2]) n;
select is((select string_agg(right(external_id, 1) || ':' || choice || ':' || is_selected, ' ' order by external_id)
             from public.cloud_subscriptions where connection_id = '00000000-0000-4000-8000-0000000037d4'),
  '1:waiting:false 2:automatic:true',
  'include does not add one that another connection of the client monitors: it waits for a person');
select throws_like($$ select public.choose_subscriptions('00000000-0000-4000-8000-0000000037d4',
  '{"00000000-0000-4000-8000-0000000037b1": "waiting"}', 'include',
  array['00000000-0000-4000-8000-0000000037b1'::uuid], 'ask') $$,
  '"Sub 1" is already read through the connection "Conn A" of this client%',
  'nobody can monitor it twice');
select is((select new_subscriptions from public.cloud_connections where id = '00000000-0000-4000-8000-0000000037d4'),
  'include', 'and nothing of a refused choice is stored');
select throws_ok($$ update public.cloud_subscriptions set is_selected = true
  where id = '00000000-0000-4000-8000-0000000037b1' $$, '22023', null, 'not by a direct change either');
update public.cloud_connections set status = 'disabled' where id = '00000000-0000-4000-8000-0000000037d1';
select throws_ok($$ update public.cloud_subscriptions set is_selected = true
  where id = '00000000-0000-4000-8000-0000000037b1' $$, '22023', null,
  'a disconnected connection still holds the data, so it counts too');
update public.cloud_connections set status = 'pending' where id = '00000000-0000-4000-8000-0000000037d1';
select lives_ok($$ update public.cloud_subscriptions set is_selected = false where id = pg_temp.sub(1) $$,
  'after it is excluded there');
insert into public.resources (id, organization_id, client_id, connection_id, subscription_id, provider,
  external_id, name, provider_type, category) values
  ('00000000-0000-4000-8000-0000000037ee', '00000000-0000-4000-8000-0000000037a1',
   '00000000-0000-4000-8000-0000000037c1', '00000000-0000-4000-8000-0000000037d1', pg_temp.sub(1), 'azure',
   '/x/vm', 'vm', 'microsoft.compute/virtualmachines', 'compute');
select throws_ok($$ update public.cloud_subscriptions set is_selected = true
  where id = '00000000-0000-4000-8000-0000000037b1' $$, '22023', null,
  'its stored data still counts there, so reading it here would count it twice');
delete from public.resources where id = '00000000-0000-4000-8000-0000000037ee';
select lives_ok($$ update public.cloud_subscriptions set is_selected = true
  where id = '00000000-0000-4000-8000-0000000037b1' $$, 'without any it can be monitored here');
insert into public.cloud_subscriptions
  (organization_id, client_id, connection_id, provider, external_id, display_name, is_selected)
values ('00000000-0000-4000-8000-0000000037a1', '00000000-0000-4000-8000-0000000037c2',
  '00000000-0000-4000-8000-0000000037d2', 'azure', '37000000-0000-4000-8000-000000000001', 'Sub 1', true);
select is((select count(*)::int from public.cloud_subscriptions
            where external_id = '37000000-0000-4000-8000-000000000001' and is_selected), 2,
  'another client keeps its own choice of the same subscription');

select * from finish();
rollback;

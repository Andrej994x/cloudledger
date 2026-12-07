-- pgTAP: connect-time capability check (G-02). record_connection_check is service-role only,
-- re-checks the actor, validates every entry strictly and never replaces a sync result.
begin;
create extension if not exists pgtap with schema extensions;
select plan(13);

select is(
  (select has_function_privilege('authenticated', 'public.record_connection_check(uuid, uuid, jsonb)', 'execute')),
  false, 'G-02: signed-in users cannot record a capability check');
select is(
  (select has_function_privilege('anon', 'public.record_connection_check(uuid, uuid, jsonb)', 'execute')),
  false, 'G-02: anonymous callers cannot record a capability check');
select is(
  (select has_function_privilege('service_role', 'public.record_connection_check(uuid, uuid, jsonb)', 'execute')),
  true, 'G-02: the server (service role) records the check');

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000002f1', 'g02-owner@example.test'),
  ('00000000-0000-4000-8000-0000000002f2', 'g02-viewer@example.test');
insert into public.organizations (id, name) values ('00000000-0000-4000-8000-0000000002a1', 'G02');
insert into public.organization_members (organization_id, user_id, role) values
  ('00000000-0000-4000-8000-0000000002a1', '00000000-0000-4000-8000-0000000002f1', 'owner'),
  ('00000000-0000-4000-8000-0000000002a1', '00000000-0000-4000-8000-0000000002f2', 'viewer');
insert into public.clients (id, organization_id, name)
  values ('00000000-0000-4000-8000-0000000002c1', '00000000-0000-4000-8000-0000000002a1', 'Client G');
insert into public.cloud_connections (id, organization_id, client_id, provider, display_name,
  auth_method, external_tenant_id, application_id, status, capabilities) values
  ('00000000-0000-4000-8000-0000000002d1', '00000000-0000-4000-8000-0000000002a1',
   '00000000-0000-4000-8000-0000000002c1', 'azure', 'Conn G', 'service_principal',
   gen_random_uuid()::text, gen_random_uuid()::text, 'pending',
   '{"costs": {"status": "available", "checkedAt": "2026-12-01T00:00:00Z", "lastCompleteAt": "2026-12-01T00:00:00Z"}}');

create function pg_temp.rec(p_actor uuid, p_caps jsonb) returns void language sql as $$
  select public.record_connection_check('00000000-0000-4000-8000-0000000002d1', p_actor, p_caps);
$$;

select lives_ok(
  $$ select pg_temp.rec('00000000-0000-4000-8000-0000000002f1',
       '{"inventory": {"status": "available", "message": "Read-only check succeeded.",
                       "checkedAt": "2026-12-07T12:00:00Z", "source": "connection_check"},
         "costs": {"status": "missing_permission", "checkedAt": "2026-12-07T12:00:00Z",
                   "source": "connection_check"}}') $$,
  'G-02: a manager''s connection check is recorded');

select is(
  (select capabilities -> 'inventory' ->> 'status' from public.cloud_connections
    where id = '00000000-0000-4000-8000-0000000002d1'),
  'available', 'G-02: the checked capability is stored');
select is(
  (select capabilities -> 'costs' ->> 'status' from public.cloud_connections
    where id = '00000000-0000-4000-8000-0000000002d1'),
  'available', 'G-02: a synchronization result is never replaced by a connection check');

select throws_ok(
  $$ select pg_temp.rec('00000000-0000-4000-8000-0000000002f2',
       '{"inventory": {"status": "available", "checkedAt": "2026-12-07T12:00:00Z", "source": "connection_check"}}') $$,
  '42501', null, 'G-02: an actor who cannot manage the connection is refused');
select throws_ok(
  $$ select pg_temp.rec('00000000-0000-4000-8000-0000000002f1',
       '{"billing": {"status": "available", "checkedAt": "2026-12-07T12:00:00Z", "source": "connection_check"}}') $$,
  '22023', 'Unknown capability', 'G-02: unknown capabilities are rejected');
select throws_ok(
  $$ select pg_temp.rec('00000000-0000-4000-8000-0000000002f1',
       '{"metrics": {"status": "great", "checkedAt": "2026-12-07T12:00:00Z", "source": "connection_check"}}') $$,
  '22023', 'Invalid capability check entry', 'G-02: unknown statuses are rejected');
select throws_ok(
  $$ select pg_temp.rec('00000000-0000-4000-8000-0000000002f1',
       '{"metrics": {"status": "available", "checkedAt": "2026-12-07T12:00:00Z"}}') $$,
  '22023', 'Invalid capability check entry',
  'G-02: an entry not marked as a connection check is rejected (cannot pose as a sync result)');
select throws_ok(
  $$ select pg_temp.rec('00000000-0000-4000-8000-0000000002f1',
       '{"metrics": {"status": "available", "checkedAt": "2026-12-07T12:00:00Z",
                     "source": "connection_check", "lastCompleteAt": "2026-12-07T12:00:00Z"}}') $$,
  '22023', 'Invalid capability check entry', 'G-02: extra keys (e.g. lastCompleteAt) are rejected');
select throws_ok(
  format($$ select pg_temp.rec('00000000-0000-4000-8000-0000000002f1',
       '{"metrics": {"status": "error", "message": "%s", "checkedAt": "2026-12-07T12:00:00Z",
                     "source": "connection_check"}}') $$, repeat('x', 501)),
  '22023', 'Invalid capability check entry', 'G-02: messages are bounded');
select throws_ok(
  $$ select pg_temp.rec('00000000-0000-4000-8000-0000000002f1',
       '{"metrics": {"status": "error", "checkedAt": "not a time", "source": "connection_check"}}') $$,
  '22023', 'Invalid capability check time', 'G-02: the check time must be a timestamp');

select * from finish();
rollback;

-- pgTAP: only connections that can authenticate are synchronized (local-startup observation,
-- 2026-12-08). Scheduling marks the others as errors with the reason; manual requests are
-- refused with it; synthetic, pending, disabled and error connections are left alone.
begin;
create extension if not exists pgtap with schema extensions;
select plan(24);

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000017f1', 'se-owner@example.test');
-- Synthetic users accepted the current Terms (R2: organization data and joining need it).
insert into private.terms_acceptances (user_id, version, method)
select id, private.current_terms_version(), 'terms_screen' from auth.users
on conflict (user_id) do update set version = excluded.version;
insert into public.organizations (id, name) values
  ('00000000-0000-4000-8000-0000000017a1', 'Sync eligibility');
insert into public.organizations (id, name, is_demo) values
  ('00000000-0000-4000-8000-0000000017a2', 'Sync eligibility demo', true);
insert into public.organization_members (organization_id, user_id, role) values
  ('00000000-0000-4000-8000-0000000017a1', '00000000-0000-4000-8000-0000000017f1', 'owner');
insert into public.clients (id, organization_id, name) values
  ('00000000-0000-4000-8000-0000000017c1', '00000000-0000-4000-8000-0000000017a1', 'Client SE'),
  ('00000000-0000-4000-8000-0000000017c2', '00000000-0000-4000-8000-0000000017a2', 'Demo client SE');

-- d1 service principal, active, credential          -> queued
-- d2 service principal, active, no credential       -> error (no credential), not queued
-- d3 consent, active, tenant never verified         -> error (never verified), not queued
-- d4 consent, active, verified                      -> queued
-- d5 service principal, degraded, credential        -> queued
-- d6 service principal, error, no credential        -> untouched
-- d7 service principal, pending, credential         -> untouched (initial sync is requested)
-- d8 service principal, disabled, no credential     -> untouched
-- d9 service principal, active, credential, no tenant -> error (no tenant), not queued
-- d10 synthetic, active (demo organization)         -> untouched, never queued
insert into public.cloud_connections (id, organization_id, client_id, provider, display_name,
  auth_method, external_tenant_id, application_id, status, status_message, consent_verified_at) values
  ('00000000-0000-4000-8000-0000000017d1', '00000000-0000-4000-8000-0000000017a1', '00000000-0000-4000-8000-0000000017c1',
   'azure', 'SP with credential', 'service_principal', gen_random_uuid()::text, gen_random_uuid()::text, 'active', null, null),
  ('00000000-0000-4000-8000-0000000017d2', '00000000-0000-4000-8000-0000000017a1', '00000000-0000-4000-8000-0000000017c1',
   'azure', 'SP without credential', 'service_principal', gen_random_uuid()::text, gen_random_uuid()::text, 'active', null, null),
  ('00000000-0000-4000-8000-0000000017d3', '00000000-0000-4000-8000-0000000017a1', '00000000-0000-4000-8000-0000000017c1',
   'azure', 'Consent unverified', 'multi_tenant_consent', gen_random_uuid()::text, null, 'active', null, null),
  ('00000000-0000-4000-8000-0000000017d4', '00000000-0000-4000-8000-0000000017a1', '00000000-0000-4000-8000-0000000017c1',
   'azure', 'Consent verified', 'multi_tenant_consent', gen_random_uuid()::text, null, 'active', null, now()),
  ('00000000-0000-4000-8000-0000000017d5', '00000000-0000-4000-8000-0000000017a1', '00000000-0000-4000-8000-0000000017c1',
   'azure', 'SP degraded', 'service_principal', gen_random_uuid()::text, gen_random_uuid()::text, 'degraded', 'warnings', null),
  ('00000000-0000-4000-8000-0000000017d6', '00000000-0000-4000-8000-0000000017a1', '00000000-0000-4000-8000-0000000017c1',
   'azure', 'SP already error', 'service_principal', gen_random_uuid()::text, gen_random_uuid()::text, 'error', 'earlier error', null),
  ('00000000-0000-4000-8000-0000000017d7', '00000000-0000-4000-8000-0000000017a1', '00000000-0000-4000-8000-0000000017c1',
   'azure', 'SP pending', 'service_principal', gen_random_uuid()::text, gen_random_uuid()::text, 'pending', null, null),
  ('00000000-0000-4000-8000-0000000017d8', '00000000-0000-4000-8000-0000000017a1', '00000000-0000-4000-8000-0000000017c1',
   'azure', 'SP disabled', 'service_principal', gen_random_uuid()::text, gen_random_uuid()::text, 'disabled', 'revoked', null),
  ('00000000-0000-4000-8000-0000000017d9', '00000000-0000-4000-8000-0000000017a1', '00000000-0000-4000-8000-0000000017c1',
   'azure', 'SP no tenant', 'service_principal', null, gen_random_uuid()::text, 'active', null, null);
insert into public.cloud_connections (id, organization_id, client_id, provider, display_name,
  auth_method, is_synthetic, external_tenant_id, status) values
  ('00000000-0000-4000-8000-0000000017da', '00000000-0000-4000-8000-0000000017a2', '00000000-0000-4000-8000-0000000017c2',
   'azure', 'Synthetic', 'synthetic', true, gen_random_uuid()::text, 'active');
insert into private.cloud_credentials (connection_id, organization_id, key_version, iv, auth_tag, ciphertext)
select id, organization_id, 1, 'aXY=', 'dGFn', 'Y3Q='
  from public.cloud_connections
 where id in ('00000000-0000-4000-8000-0000000017d1', '00000000-0000-4000-8000-0000000017d5',
              '00000000-0000-4000-8000-0000000017d7', '00000000-0000-4000-8000-0000000017d9');

create function pg_temp.queued(p_id uuid) returns bigint language sql as $$
  select count(*) from public.sync_jobs
   where connection_id = p_id and kind = 'full' and status in ('queued', 'running');
$$;
create function pg_temp.state(p_id uuid) returns text language sql as $$
  select status || ': ' || coalesce(status_message, '-') from public.cloud_connections where id = p_id;
$$;

-- The shared eligibility check is internal.
select is(has_function_privilege('anon', 'private.connection_sync_blocker(public.cloud_connections)', 'execute'),
  false, 'anonymous callers cannot run the eligibility check');
select is(has_function_privilege('authenticated', 'private.connection_sync_blocker(public.cloud_connections)', 'execute'),
  false, 'signed-in users cannot run the eligibility check');
select is(has_function_privilege('service_role', 'private.connection_sync_blocker(public.cloud_connections)', 'execute'),
  false, 'the service role cannot run the eligibility check directly');

select lives_ok('select public.enqueue_scheduled_syncs()', 'scheduling runs');

select is(pg_temp.queued('00000000-0000-4000-8000-0000000017d1'), 1::bigint, 'a service principal with a credential is scheduled');
select is(pg_temp.queued('00000000-0000-4000-8000-0000000017d4'), 1::bigint, 'a verified consent connection is scheduled');
select is(pg_temp.queued('00000000-0000-4000-8000-0000000017d5'), 1::bigint, 'a degraded connection with a credential is scheduled');

select is(pg_temp.queued('00000000-0000-4000-8000-0000000017d2'), 0::bigint, 'a connection without a credential is not scheduled');
select is(pg_temp.state('00000000-0000-4000-8000-0000000017d2'),
  'error: No credential is stored for this connection. Update the credential to synchronize it again.',
  'it is marked as an error with the reason');
select is(pg_temp.queued('00000000-0000-4000-8000-0000000017d3'), 0::bigint, 'an unverified consent connection is not scheduled');
select is(pg_temp.state('00000000-0000-4000-8000-0000000017d3'),
  'error: The Azure tenant of this connection was never verified. Connect the tenant again.',
  'it is marked as an error with the reason');
select is(pg_temp.queued('00000000-0000-4000-8000-0000000017d9'), 0::bigint, 'a connection without a tenant is not scheduled');
select is(pg_temp.state('00000000-0000-4000-8000-0000000017d9'),
  'error: The connection has no directory (tenant) ID. Connect the tenant again.',
  'it is marked as an error with the reason');

select is(pg_temp.queued('00000000-0000-4000-8000-0000000017d6')
        + pg_temp.queued('00000000-0000-4000-8000-0000000017d7')
        + pg_temp.queued('00000000-0000-4000-8000-0000000017d8')
        + pg_temp.queued('00000000-0000-4000-8000-0000000017da'), 0::bigint,
  'error, pending, disabled and synthetic connections are not scheduled');
select is(
  array[pg_temp.state('00000000-0000-4000-8000-0000000017d6'), pg_temp.state('00000000-0000-4000-8000-0000000017d7'),
        pg_temp.state('00000000-0000-4000-8000-0000000017d8'), pg_temp.state('00000000-0000-4000-8000-0000000017da')],
  array['error: earlier error', 'pending: -', 'disabled: revoked', 'active: -'],
  'and are left unchanged');

-- Running again neither duplicates jobs nor touches the connections it marked.
select lives_ok('select public.enqueue_scheduled_syncs()', 'scheduling runs again');
select is(pg_temp.queued('00000000-0000-4000-8000-0000000017d1'), 1::bigint, 'a queued job is not duplicated');
select is(pg_temp.queued('00000000-0000-4000-8000-0000000017d2'), 0::bigint, 'an ineligible connection stays unscheduled');

-- Manual requests, as the owner.
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-0000000017f1","role":"authenticated","aal":"aal2"}', true);

select throws_ok(
  $$ select public.request_sync('00000000-0000-4000-8000-0000000017d2', 'full') $$,
  '22023', 'No credential is stored for this connection. Update the credential to synchronize it again.',
  'a manual request for a connection without a credential is refused with the reason');
select throws_ok(
  $$ select public.request_sync('00000000-0000-4000-8000-0000000017d3', 'full') $$,
  '22023', 'The Azure tenant of this connection was never verified. Connect the tenant again.',
  'a manual request for an unverified consent connection is refused with the reason');
select throws_ok(
  $$ select public.request_sync('00000000-0000-4000-8000-0000000017d8', 'full') $$,
  '22023', 'This connection is disabled',
  'a disabled connection keeps its own message');
select isnt(public.request_sync('00000000-0000-4000-8000-0000000017d7', 'full'), null,
  'the initial request for a pending connection with a credential is accepted');
select is(public.request_sync('00000000-0000-4000-8000-0000000017d1', 'full'),
  (select id from public.sync_jobs where connection_id = '00000000-0000-4000-8000-0000000017d1'
      and kind = 'full' and status = 'queued'),
  'a request for an eligible connection coalesces with its queued job');
reset role;

select is(private.connection_sync_blocker(c), null, 'an eligible connection has no blocker')
  from public.cloud_connections c where c.id = '00000000-0000-4000-8000-0000000017d1';

select * from finish();
rollback;

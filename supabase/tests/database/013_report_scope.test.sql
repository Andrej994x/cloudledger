-- pgTAP: report scopes (F-404) and scoped inventory facets (G-01).
-- Behaviour through the signed-in repository is covered by tests/integration/scopes.test.ts.
begin;
create extension if not exists pgtap with schema extensions;
select plan(9);

select has_trigger('public', 'reports', 'reports_validate_scope', 'F-404: reports validate their scope');

select is(
  (select pg_get_function_identity_arguments('public.inventory_facets'::regproc)),
  'p_org uuid, p_client uuid, p_subscription uuid, p_project uuid, p_environment uuid',
  'G-01: one inventory_facets signature with optional refinements');

select is(
  (select prosecdef from pg_proc where oid = 'public.inventory_facets'::regproc),
  false,
  'G-01: inventory_facets runs as the caller (Row Level Security applies)');

-- Fixture: one organization, two clients, a subscription and project per client, one environment.
insert into auth.users (id, email) values ('00000000-0000-4000-8000-0000000000f1', 'f404@example.test');
insert into public.organizations (id, name)
  values ('00000000-0000-4000-8000-0000000000a1', 'F404');
insert into public.clients (id, organization_id, name) values
  ('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000a1', 'Client A'),
  ('00000000-0000-4000-8000-0000000000c2', '00000000-0000-4000-8000-0000000000a1', 'Client B');
insert into public.cloud_connections (id, organization_id, client_id, provider, display_name,
  auth_method, external_tenant_id, application_id, status) values
  ('00000000-0000-4000-8000-0000000000d1', '00000000-0000-4000-8000-0000000000a1',
   '00000000-0000-4000-8000-0000000000c1', 'azure', 'Conn A', 'service_principal',
   gen_random_uuid()::text, gen_random_uuid()::text, 'active'),
  ('00000000-0000-4000-8000-0000000000d2', '00000000-0000-4000-8000-0000000000a1',
   '00000000-0000-4000-8000-0000000000c2', 'azure', 'Conn B', 'service_principal',
   gen_random_uuid()::text, gen_random_uuid()::text, 'active');
insert into public.cloud_subscriptions (id, organization_id, client_id, connection_id, provider,
  external_id, display_name) values
  ('00000000-0000-4000-8000-0000000000e1', '00000000-0000-4000-8000-0000000000a1',
   '00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000d1', 'azure', 'sa', 'Sub A'),
  ('00000000-0000-4000-8000-0000000000e2', '00000000-0000-4000-8000-0000000000a1',
   '00000000-0000-4000-8000-0000000000c2', '00000000-0000-4000-8000-0000000000d2', 'azure', 'sb', 'Sub B');
insert into public.projects (id, organization_id, client_id, name) values
  ('00000000-0000-4000-8000-0000000000b2', '00000000-0000-4000-8000-0000000000a1',
   '00000000-0000-4000-8000-0000000000c2', 'B web');
insert into public.environments (id, organization_id, name, kind) values
  ('00000000-0000-4000-8000-000000000e01', '00000000-0000-4000-8000-0000000000a1', 'F404 prod', 'production');

create function pg_temp.report(p_client uuid, p_scope jsonb) returns void language sql as $$
  insert into public.reports (organization_id, client_id, scope, report_type, date_from, date_to,
    format, generated_by)
  values ('00000000-0000-4000-8000-0000000000a1', p_client, p_scope, 'executive', '2026-11-01',
    '2026-11-30', 'html', '00000000-0000-4000-8000-0000000000f1');
$$;

select lives_ok(
  $$ select pg_temp.report('00000000-0000-4000-8000-0000000000c1',
       '{"subscriptionId": "00000000-0000-4000-8000-0000000000e1",
         "environmentId": "00000000-0000-4000-8000-000000000e01", "projectId": null}') $$,
  'F-404: a scope within the client is accepted');

select is(
  (select scope from public.reports where organization_id = '00000000-0000-4000-8000-0000000000a1'),
  '{"subscriptionId": "00000000-0000-4000-8000-0000000000e1", "environmentId": "00000000-0000-4000-8000-000000000e01"}'::jsonb,
  'F-404: the stored scope is normalized (null refinements dropped)');

select throws_ok(
  $$ select pg_temp.report('00000000-0000-4000-8000-0000000000c1',
       '{"subscriptionId": "00000000-0000-4000-8000-0000000000e2"}') $$,
  '42501', 'subscription is not part of this client',
  'F-404: another client''s subscription is rejected');

select throws_ok(
  $$ select pg_temp.report('00000000-0000-4000-8000-0000000000c1',
       '{"projectId": "00000000-0000-4000-8000-0000000000b2"}') $$,
  '42501', 'project is not part of this client',
  'F-404: another client''s project is rejected');

select throws_ok(
  $$ select pg_temp.report(null, '{"subscriptionId": "00000000-0000-4000-8000-0000000000e1"}') $$,
  '22023', 'a subscription or project scope requires a client',
  'F-404: an organization report cannot name a subscription');

select throws_ok(
  $$ select pg_temp.report('00000000-0000-4000-8000-0000000000c1', '{"resourceGroup": "rg"}') $$,
  '22023', 'unknown report scope key resourceGroup',
  'F-404: unknown scope keys are rejected');

select * from finish();
rollback;

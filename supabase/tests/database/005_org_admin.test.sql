-- pgTAP: organization administration (F-10, F-22, F-21). Concurrency and end-to-end behaviour
-- are covered by tests/integration/org-admin.test.ts.
begin;
create extension if not exists pgtap with schema extensions;
select plan(10);

select ok(
  pg_get_functiondef('private.guard_membership_change()'::regprocedure) like '%pg_advisory_xact_lock%',
  'F-10: owner-affecting membership changes are serialized per organization');

select ok(
  exists (select 1 from pg_constraint
           where conrelid = 'public.organizations'::regclass and conname = 'organizations_settings_valid'),
  'F-22: organization settings are validated by a constraint');

select ok(
  private.valid_org_settings(jsonb_build_object(
    'sync_interval_hours', 24,
    'retention_days', jsonb_build_object('metrics', 30, 'changes', 180, 'sync_events', 30, 'notifications', 90),
    'stale_after_hours', 48)),
  'F-22: the column default is valid');

select is(
  (select count(*)::int from public.organizations where not private.valid_org_settings(settings)),
  0, 'F-22: no stored settings are invalid');

select ok(
  not private.valid_org_settings('{"sync_interval_hours":"24","stale_after_hours":48,"retention_days":{"metrics":30,"changes":180,"sync_events":30,"notifications":90}}')
  and not private.valid_org_settings('{"sync_interval_hours":-1,"stale_after_hours":48,"retention_days":{"metrics":30,"changes":180,"sync_events":30,"notifications":90}}')
  and not private.valid_org_settings('{"sync_interval_hours":24,"stale_after_hours":48,"retention_days":[30]}')
  and not private.valid_org_settings('[]')
  and not private.valid_org_settings('"x"'),
  'F-22: malformed settings are rejected');

select is(
  array[
    private.org_setting_int('{"a":"x"}', '{a}', 1, 10),
    private.org_setting_int('{"a":1.5}', '{a}', 1, 10),
    private.org_setting_int('{"a":1e300}', '{a}', 1, 10),
    private.org_setting_int('{"a":{"b":1}}', '{a,b,c}', 1, 10),
    private.org_setting_int('[]', '{a}', 1, 10)],
  array[null, null, null, null, null]::int[],
  'F-22: the settings accessor never raises');

-- A pre-existing malformed row (reproduced by dropping the constraint inside this
-- transaction) does not abort global maintenance.
alter table public.organizations drop constraint organizations_settings_valid;
insert into public.organizations (id, name, type, settings)
values ('00000000-0000-4000-8000-00000000f022', 'F-22 bad settings', 'msp',
        '{"sync_interval_hours":"daily","retention_days":{"metrics":"forever"}}');

select lives_ok('select public.apply_retention()', 'F-22: retention survives unreadable settings');
select ok(
  (public.apply_retention() -> 'failed_organizations') ? '00000000-0000-4000-8000-00000000f022',
  'F-22: the organization is reported, not silently skipped');
select lives_ok('select public.enqueue_scheduled_syncs()', 'F-22: scheduling survives unreadable settings');

select is(
  pg_get_function_result('public.accept_invitation(text)'::regprocedure),
  'TABLE(outcome text, organization_id uuid)',
  'F-21: invitation failures are returned as outcomes, so their rate-limit hit commits');

select * from finish();
rollback;

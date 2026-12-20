-- pgTAP: tenant isolation and actor binding (F-09, F-271, F-270, O-01). Behaviour is covered
-- by tests/integration/tenant-isolation.test.ts.
begin;
create extension if not exists pgtap with schema extensions;
select plan(7);

select is(
  (select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'record_audit_event'),
  0, 'F-09: no caller-chosen audit event function');

select ok(
  not has_table_privilege('authenticated', 'public.cloud_connections', 'insert'),
  'F-271: users cannot insert connection rows directly');

select ok(
  not has_column_privilege('authenticated', 'public.organization_invitations', 'accepted_by', 'insert')
  and not has_column_privilege('authenticated', 'public.organization_invitations', 'accepted_at', 'insert'),
  'F-270: invitation acceptance columns are not insertable by users');

select ok(
  exists (select 1 from pg_trigger where tgname = 'stamp_governance_actor'),
  'F-270: governance updated_by is stamped from the session');

select is(
  (select count(*)::int from pg_constraint
    where conname in ('sync_job_events_job_fkey', 'budget_alerts_budget_fkey', 'resource_changes_sync_job_fkey')
      and contype = 'f' and array_length(conkey, 1) = 2),
  3, 'O-01: parent references include the organization');

select ok(
  pg_get_constraintdef((select oid from pg_constraint where conname = 'budgets_scope_exclusive'))
    like '%scope_type = ''environment''%subscription_id IS NULL%project_id IS NULL%',
  'F-20: environment budgets cannot reference subscriptions or projects');

select is(
  (select count(*)::int from pg_trigger where tgname = 'check_assignee'),
  3, 'F-243: findings, recommendations and Azure Monitor alerts validate assignees');

rollback;

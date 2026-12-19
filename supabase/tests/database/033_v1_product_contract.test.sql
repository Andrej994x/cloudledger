-- pgTAP: V1 product contract (CBD-28) database invariants. Behaviour through the worker is
-- covered by tests/integration/v1-security.test.ts and v1-recommendations.test.ts.
begin;
create extension if not exists pgtap with schema extensions;
select plan(12);

-- The before-image of the V1 migrations is reachable by no API role.
select ok(
  not has_table_privilege('authenticated', 'private.v1_migration_before_image', 'select')
  and not has_table_privilege('anon', 'private.v1_migration_before_image', 'select')
  and not has_table_privilege('service_role', 'private.v1_migration_before_image', 'select'),
  'the V1 before-image table is not readable by API roles');

-- Microsoft's state is the provider's: users can change only their own workflow columns.
select ok(not has_column_privilege('authenticated', 'public.recommendations', 'provider_status', 'update'),
  'users cannot write Advisor state');
select ok(not has_column_privilege('authenticated', 'public.recommendations', 'advisor_savings_amount', 'update'),
  'users cannot write Advisor savings');
select ok(has_column_privilege('authenticated', 'public.recommendations', 'status', 'update'),
  'users can change their workflow status');
select ok(not has_column_privilege('authenticated', 'public.security_findings', 'provider_status', 'update'),
  'users cannot write Defender state');
select ok(not has_table_privilege('authenticated', 'public.secure_scores', 'insert')
  and not has_table_privilege('authenticated', 'public.secure_scores', 'update'),
  'users cannot write Secure Score');

-- Fences and value checks exist.
select ok(exists (select 1 from pg_constraint where conname = 'recommendations_advisor_current'
  and conrelid = 'public.recommendations'::regclass), 'only verified Advisor records can be current');
select ok(exists (select 1 from pg_constraint where conname = 'security_findings_cloudledger_retired'
  and conrelid = 'public.security_findings'::regclass), 'CloudLedger findings can only be archived');
select ok(exists (select 1 from pg_constraint where conname = 'recommendations_advisor_savings_positive')
  and exists (select 1 from pg_constraint where conname = 'recommendations_advisor_annual_savings_positive')
  and exists (select 1 from pg_constraint where conname = 'recommendations_savings_currency_pair'),
  'savings estimates are positive and carry a currency');
select is(
  (select format_type(atttypid, atttypmod) from pg_attribute
    where attrelid = 'public.recommendations'::regclass and attname = 'advisor_savings_amount'),
  'numeric', 'savings are stored as exact numeric without a scale');

-- The SQL identity key: lower-cased up to 300 characters, SHA-256 beyond.
select is(private.advisor_identity_key('/SUBSCRIPTIONS/X/providers/Microsoft.Advisor/recommendations/A'),
  'advisor:/subscriptions/x/providers/microsoft.advisor/recommendations/a', 'short ids are kept, lower-cased');
select matches(private.advisor_identity_key(repeat('a', 400)), '^advisor:sha256:[0-9a-f]{64}$',
  'long ids are hashed');

select * from finish();
rollback;

-- pgTAP: provider signal semantics (F-07, F-185) and atomic lifecycle history (N-02).
-- Behaviour through the engine is covered by tests/integration/signal-semantics.test.ts.
begin;
create extension if not exists pgtap with schema extensions;
select plan(5);

select has_column('public', 'recommendations', 'provider_status',
  'F-185: the Advisor state that closed a recommendation is kept apart from the local status');

select ok(
  exists (select 1 from pg_trigger where tgname = 'security_findings_detected' and not tgisinternal)
  and exists (select 1 from pg_trigger where tgname = 'recommendations_detected' and not tgisinternal),
  'N-02: detection is recorded by trigger in the same statement as the insert');

select ok(
  pg_get_functiondef('private.track_recommendation_status()'::regprocedure) like '%new.status_note%'
  and pg_get_functiondef('private.track_finding_status()'::regprocedure) like '%new.status_note%',
  'N-02: automatic transition notes are recorded by the status triggers');

select throws_ok(
  $$update public.recommendations set provider_status = 'New' where false; insert into public.recommendations (organization_id, client_id, rule_id, category, priority, title, explanation, recommended_action, confidence, dedupe_key, provider_status) values (gen_random_uuid(), gen_random_uuid(), 'x', 'cost', 'low', 't', 'e', 'a', 'low', 'k', 'New')$$,
  '23514', null, 'F-185: only closing Advisor states are recorded as provider status');

select ok(
  not has_function_privilege('authenticated', 'private.record_detected()', 'execute'),
  'N-02: the detection trigger function is not callable by users');

select * from finish();
rollback;

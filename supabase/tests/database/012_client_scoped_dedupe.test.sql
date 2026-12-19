-- pgTAP: findings, recommendations and health events are deduplicated per client (N-01).
-- Behaviour through the worker is covered by tests/integration/client-scoped-dedupe.test.ts.
begin;
create extension if not exists pgtap with schema extensions;
select plan(4);

-- V1 (CBD-28): unique among records that are not archived, so an archived record keeps its key
-- beside the current one.
select is(
  (select indexdef from pg_indexes
    where schemaname = 'public' and indexname = 'security_findings_client_dedupe_key_uidx'),
  'CREATE UNIQUE INDEX security_findings_client_dedupe_key_uidx ON public.security_findings USING btree (organization_id, client_id, dedupe_key) WHERE (retired_at IS NULL)',
  'N-01: findings are unique per client among records not archived');

select is(
  (select indexdef from pg_indexes
    where schemaname = 'public' and indexname = 'recommendations_client_dedupe_key_uidx'),
  'CREATE UNIQUE INDEX recommendations_client_dedupe_key_uidx ON public.recommendations USING btree (organization_id, client_id, dedupe_key) WHERE (retired_at IS NULL)',
  'N-01: recommendations are unique per client among records not archived');

select is(
  (select pg_get_constraintdef(oid) from pg_constraint
    where conrelid = 'public.health_events'::regclass and conname = 'health_events_client_source_external_id_key'),
  'UNIQUE (organization_id, client_id, source, external_id)',
  'N-01: health events are unique per client');

select is(
  (select count(*)::int from pg_constraint
    where conrelid in ('public.security_findings'::regclass, 'public.recommendations'::regclass,
                       'public.health_events'::regclass)
      and contype = 'u'
      and pg_get_constraintdef(oid) in ('UNIQUE (organization_id, dedupe_key)',
                                        'UNIQUE (organization_id, source, external_id)')),
  0,
  'N-01: no organization-wide key remains');

select * from finish();
rollback;

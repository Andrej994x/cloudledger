-- =============================================================================
-- Client-scoped deduplication (remediation N-01)
--
-- Findings, recommendations and health events were unique per organization on keys derived
-- from the Azure resource id. The same Azure resource connected to two clients of one
-- organization therefore collided: the second client's finding or recommendation insert
-- failed (23505), failing that client's security, Defender or recommendation stage, and its
-- health-event upsert silently moved the first client's event to the second client.
--
-- Every reader and writer already scopes these rows by client (the worker loads existing
-- rows with `client_id = job.client_id`), so the uniqueness becomes per client. Existing rows
-- stay valid: anything unique per organization is unique per client.
-- =============================================================================

alter table public.security_findings
  drop constraint security_findings_organization_id_dedupe_key_key,
  add constraint security_findings_client_dedupe_key_key
    unique (organization_id, client_id, dedupe_key);

alter table public.recommendations
  drop constraint recommendations_organization_id_dedupe_key_key,
  add constraint recommendations_client_dedupe_key_key
    unique (organization_id, client_id, dedupe_key);

alter table public.health_events
  drop constraint health_events_organization_id_source_external_id_key,
  add constraint health_events_client_source_external_id_key
    unique (organization_id, client_id, source, external_id);

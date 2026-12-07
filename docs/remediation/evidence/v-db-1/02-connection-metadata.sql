\set ON_ERROR_STOP on
-- V-DB-1 part 2: adapted from docs/audit/sessions/s2-8/evidence/connection-owner-diagnostic.sql (F-271).
-- Run with -v actor=<user> -v org=<non-demo org> -v client=<client in org>. Rolls back.
BEGIN;
SELECT set_config('request.jwt.claim.sub', :'actor', true), set_config('request.jwt.claim.role','authenticated',true), set_config('audit.org', :'org',true), set_config('audit.client', :'client',true);
SET LOCAL ROLE authenticated;
INSERT INTO public.cloud_connections (organization_id,client_id,provider,display_name,auth_method,created_by)
VALUES (current_setting('audit.org')::uuid,current_setting('audit.client')::uuid,'azure','VDB1 baseline','service_principal',auth.uid());
INSERT INTO public.cloud_connections (organization_id,client_id,provider,display_name,auth_method,created_by,status_message,credential_expires_at,credential_updated_at,last_validated_at,created_at,updated_at)
VALUES (current_setting('audit.org')::uuid,current_setting('audit.client')::uuid,'azure','VDB1 candidate','service_principal',auth.uid(),'Synthetic status message','2040-01-01 UTC','2039-01-01 UTC','2038-01-01 UTC','2000-01-01 UTC','2001-01-01 UTC');
SELECT display_name,status,status_message,credential_expires_at,credential_updated_at,last_validated_at,created_at,updated_at FROM public.cloud_connections WHERE display_name like 'VDB1 %' ORDER BY display_name;
ROLLBACK;

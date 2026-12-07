\set ON_ERROR_STOP on
-- V-DB-1 part 1: adapted from docs/audit/sessions/s2-9/evidence/owner-run-diagnostics.sql (F-243, F-270/F-280, O-01).
-- Changes from the original: invitation token hash is random (the original fixed hash could collide);
-- the privileged parent-scope checks use each table's own organization. Entire script rolls back.
-- Run only against the remediation test stack (127.0.0.1:55322).
BEGIN;
SELECT set_config('request.jwt.claim.sub', :'manager', true), set_config('request.jwt.claim.role','authenticated',true);
SELECT set_config('audit.foreign_user', :'foreign_user',true), set_config('audit.eligible_user', :'eligible_user',true), set_config('audit.finding', :'finding',true), set_config('audit.recommendation', :'recommendation',true), set_config('audit.policy', :'policy',true), set_config('audit.org_a', :'org_a',true);
SET LOCAL ROLE authenticated;
DO $$ DECLARE n integer; BEGIN
 UPDATE public.security_findings SET assigned_to=current_setting('audit.eligible_user')::uuid WHERE id=current_setting('audit.finding')::uuid; GET DIAGNOSTICS n=ROW_COUNT; IF n<>1 THEN RAISE EXCEPTION 'finding positive control failed (%)', n; END IF;
 RAISE NOTICE 'F-243 control: finding assigned to eligible member affected %', n;
 UPDATE public.security_findings SET assigned_to=current_setting('audit.foreign_user')::uuid WHERE id=current_setting('audit.finding')::uuid; GET DIAGNOSTICS n=ROW_COUNT; RAISE NOTICE 'F-243: finding assigned to NON-MEMBER affected %', n;
 UPDATE public.recommendations SET assigned_to=current_setting('audit.eligible_user')::uuid WHERE id=current_setting('audit.recommendation')::uuid; GET DIAGNOSTICS n=ROW_COUNT; IF n<>1 THEN RAISE EXCEPTION 'recommendation positive control failed (%)', n; END IF;
 RAISE NOTICE 'F-243 control: recommendation assigned to eligible member affected %', n;
 UPDATE public.recommendations SET assigned_to=current_setting('audit.foreign_user')::uuid WHERE id=current_setting('audit.recommendation')::uuid; GET DIAGNOSTICS n=ROW_COUNT; RAISE NOTICE 'F-243: recommendation assigned to NON-MEMBER affected %', n;
 UPDATE public.governance_policies SET updated_by=current_setting('audit.foreign_user')::uuid WHERE id=current_setting('audit.policy')::uuid; GET DIAGNOSTICS n=ROW_COUNT; RAISE NOTICE 'F-270: governance updated_by set to NON-MEMBER affected %', n;
 INSERT INTO public.organization_invitations (organization_id,email,role,client_access,token_hash,invited_by,accepted_by) VALUES (current_setting('audit.org_a')::uuid,'vdb1-'||substr(md5(random()::text),1,8)||'@example.invalid','viewer','all',encode(sha256(gen_random_uuid()::text::bytea),'hex'),auth.uid(),current_setting('audit.foreign_user')::uuid);
 GET DIAGNOSTICS n=ROW_COUNT; RAISE NOTICE 'F-270: pending invitation inserted with foreign accepted_by affected %', n;
END $$;
SELECT 'finding' t, assigned_to FROM public.security_findings WHERE id=:'finding'
UNION ALL SELECT 'recommendation', assigned_to FROM public.recommendations WHERE id=:'recommendation'
UNION ALL SELECT 'policy.updated_by', updated_by FROM public.governance_policies WHERE id=:'policy';
RESET ROLE;
-- O-01 privileged diagnostics: re-point A rows to a parent in another organization.
UPDATE public.sync_job_events SET job_id=:'job_b'::uuid WHERE id=:'event'::bigint RETURNING 'O-01 sync_job_events' t, organization_id, job_id, (select organization_id from public.sync_jobs where id=:'job_b'::uuid) parent_org;
UPDATE public.resource_changes SET sync_job_id=:'job_b'::uuid WHERE id=:'change'::uuid RETURNING 'O-01 resource_changes' t, organization_id, sync_job_id, (select organization_id from public.sync_jobs where id=:'job_b'::uuid) parent_org;
UPDATE public.budget_alerts SET budget_id=:'budget_b'::uuid WHERE id=:'alert'::uuid RETURNING 'O-01 budget_alerts' t, organization_id, budget_id, (select organization_id from public.budgets where id=:'budget_b'::uuid) parent_org;
ROLLBACK;

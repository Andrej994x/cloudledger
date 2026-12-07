\set ON_ERROR_STOP on
-- V-DB-1 part 3: adapted from docs/audit/sessions/s5-3/evidence/parent-scope.sql (O-01, insert path). Rolls back.
begin;
insert into public.sync_job_events(organization_id,job_id,level,message)
values (:'org_a',:'job_b','info','vdb1 mismatched organization test') returning organization_id,job_id;
select count(*) as mismatched_rows from public.sync_job_events e join public.sync_jobs j on j.id=e.job_id where e.message='vdb1 mismatched organization test' and e.organization_id<>j.organization_id;
rollback;

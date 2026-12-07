-- B2-W1: completeness of provider reads (F-12, F-186, O-06).
--
-- missing_since: first complete inventory snapshot in which an active resource was absent
-- while its deletion could not yet be confirmed by Azure Resource Manager. Resource Graph only
-- returns what the caller may read, without any indication of partial results, so absence
-- alone never deletes a resource (F-12).
-- metrics_collected_at: last time metrics were collected for the resource. Metric collection
-- is bounded per run and rotates oldest-first, reporting coverage (F-186, O-06).
alter table public.resources
  add column missing_since timestamptz,
  add column metrics_collected_at timestamptz;

comment on column public.resources.missing_since is
  'Absent from a complete inventory snapshot since this time; deletion not yet confirmed (F-12).';
comment on column public.resources.metrics_collected_at is
  'Last metric collection for this resource; collection rotates oldest-first (F-186, O-06).';

create index resources_metrics_rotation_idx
  on public.resources (connection_id, metrics_collected_at nulls first)
  where deleted_at is null;

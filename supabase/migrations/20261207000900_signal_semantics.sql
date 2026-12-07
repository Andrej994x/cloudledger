-- =============================================================================
-- Provider signal semantics (remediation B2-W4/B2-W5: F-07, F-185)
--
-- F-185: `recommendations.provider_status` records an Azure Advisor lifecycle state
-- (Completed, Postponed, Dismissed) that closed a recommendation. It is kept apart from the
-- local workflow status, so a recommendation Advisor reactivates is reopened, while a
-- dismissal made in CloudLedger is preserved.
--
-- F-07: the normalizer used to record properties Azure had not returned: `identity:
-- {"type":"None"}` on App Service apps and `ipConfiguration: null` on public IP addresses.
-- Those injected values are removed from stored resources (and their configuration hash
-- cleared, so the next sync re-establishes it without emitting a change event: the stored
-- and the newly normalized properties are then identical). A genuine `{"type":"None"}`
-- identity reported by Azure is restored by the next sync.
-- =============================================================================

alter table public.recommendations
  add column provider_status text
  check (provider_status in ('Completed', 'Postponed', 'Dismissed'));

comment on column public.recommendations.provider_status is
  'Azure Advisor state that closed this recommendation (F-185); null when the status is local.';

update public.resources
   set properties = properties - 'identity', config_hash = null
 where provider_type = 'microsoft.web/sites'
   and properties -> 'identity' = '{"type": "None"}'::jsonb;

update public.resources
   set properties = properties - 'ipConfiguration', config_hash = null
 where provider_type = 'microsoft.network/publicipaddresses'
   and properties ? 'ipConfiguration'
   and jsonb_typeof(properties -> 'ipConfiguration') = 'null';

-- =============================================================================
-- N-02: atomic lifecycle history for findings and recommendations
--
-- The status triggers already recorded every status change in the same statement, and the
-- worker additionally inserted its own history rows in a separate request afterwards: each
-- automatic transition was recorded twice, and the worker's extra rows (and its "detected"
-- events) could be lost independently of the state. Now the triggers are the only source:
-- an insert records `detected`, an update of the status records the transition, and the
-- worker passes the transition's note in `status_note` (ignored for user changes, whose
-- notes are separate `note` events).
-- =============================================================================

alter table public.security_findings
  add column status_note text check (char_length(status_note) <= 2000);
alter table public.recommendations
  add column status_note text check (char_length(status_note) <= 2000);

comment on column public.security_findings.status_note is
  'Note of the last automatic status transition, recorded in the history by trigger (N-02).';
comment on column public.recommendations.status_note is
  'Note of the last automatic status transition, recorded in the history by trigger (N-02).';

create or replace function private.track_finding_status()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  system_change boolean := (select auth.uid()) is null;
begin
  if not system_change then
    new.status_note := old.status_note;
  end if;
  if new.status is distinct from old.status then
    if new.status = 'resolved' and old.status <> 'resolved' then
      new.resolved_at := now();
    elsif new.status <> 'resolved' then
      new.resolved_at := null;
    end if;
    insert into public.security_finding_history (organization_id, client_id, finding_id, event_type, from_status, to_status, actor_id, note)
    values (new.organization_id, new.client_id, new.id,
            case when system_change and new.status = 'resolved' then 'auto_resolved'
                 when system_change and old.status = 'resolved' then 'reopened'
                 else 'status_changed' end,
            old.status, new.status, (select auth.uid()),
            case when system_change then new.status_note end);
    if not system_change then
      perform private.write_audit(new.organization_id, 'finding.status_changed', 'security_finding', new.id::text, new.client_id,
        jsonb_build_object('from', old.status, 'to', new.status, 'title', new.title));
    end if;
  end if;
  if new.assigned_to is distinct from old.assigned_to then
    insert into public.security_finding_history (organization_id, client_id, finding_id, event_type, actor_id, note)
    values (new.organization_id, new.client_id, new.id, 'assigned', (select auth.uid()), new.assigned_to::text);
  end if;
  return new;
end;
$$;

create or replace function private.track_recommendation_status()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  system_change boolean := (select auth.uid()) is null;
begin
  if not system_change then
    new.status_note := old.status_note;
    new.provider_status := old.provider_status;
  end if;
  if new.status is distinct from old.status then
    insert into public.recommendation_history (organization_id, client_id, recommendation_id, event_type, from_status, to_status, actor_id, note)
    values (new.organization_id, new.client_id, new.id,
            case when system_change and new.status = 'completed' then 'auto_resolved'
                 when system_change and new.status = 'open' then 'reopened'
                 else 'status_changed' end,
            old.status, new.status, (select auth.uid()),
            case when system_change then new.status_note end);
    if not system_change then
      -- A user decision replaces any Advisor-driven state (F-185).
      new.provider_status := null;
      perform private.write_audit(new.organization_id, 'recommendation.status_changed', 'recommendation', new.id::text, new.client_id,
        jsonb_build_object('from', old.status, 'to', new.status, 'title', new.title));
    end if;
  end if;
  if new.assigned_to is distinct from old.assigned_to then
    insert into public.recommendation_history (organization_id, client_id, recommendation_id, event_type, actor_id, note)
    values (new.organization_id, new.client_id, new.id, 'assigned', (select auth.uid()), new.assigned_to::text);
  end if;
  return new;
end;
$$;

create or replace function private.record_detected()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Demo workspaces are seeded with their own (back-dated) history and are never synced.
  if exists (select 1 from public.organizations o where o.id = new.organization_id and o.is_demo) then
    return null;
  end if;
  if tg_table_name = 'security_findings' then
    insert into public.security_finding_history (organization_id, client_id, finding_id, event_type, to_status, actor_id, note)
    values (new.organization_id, new.client_id, new.id, 'detected', new.status, (select auth.uid()), new.status_note);
  else
    insert into public.recommendation_history (organization_id, client_id, recommendation_id, event_type, to_status, actor_id, note)
    values (new.organization_id, new.client_id, new.id, 'detected', new.status, (select auth.uid()), new.status_note);
  end if;
  return null;
end;
$$;

revoke all on function private.record_detected() from public, anon, authenticated;

create trigger security_findings_detected after insert on public.security_findings
  for each row execute function private.record_detected();
create trigger recommendations_detected after insert on public.recommendations
  for each row execute function private.record_detected();

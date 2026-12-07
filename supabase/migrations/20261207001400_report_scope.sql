-- F-404: reports can be scoped to a subscription, project and/or environment. The scope is
-- recorded in reports.scope ({"subscriptionId", "projectId", "environmentId"}) and must lie
-- within the report's organization and client: an id of another client or organization, or an
-- unknown key, is rejected here so the report history and audit log never record a scope the
-- report could not have covered. The audit entry carries the scope.

create or replace function private.validate_report_scope()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_scope jsonb := coalesce(new.scope, '{}'::jsonb);
  v_key text;
  v_sub uuid;
  v_project uuid;
  v_env uuid;
begin
  if jsonb_typeof(v_scope) <> 'object' then
    raise exception 'report scope must be an object' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(v_scope) loop
    if v_key not in ('subscriptionId', 'projectId', 'environmentId') then
      raise exception 'unknown report scope key %', v_key using errcode = '22023';
    end if;
    if jsonb_typeof(v_scope -> v_key) not in ('string', 'null') then
      raise exception 'report scope % must be an id', v_key using errcode = '22023';
    end if;
  end loop;

  begin
    v_sub := nullif(v_scope ->> 'subscriptionId', '')::uuid;
    v_project := nullif(v_scope ->> 'projectId', '')::uuid;
    v_env := nullif(v_scope ->> 'environmentId', '')::uuid;
  exception when invalid_text_representation then
    raise exception 'report scope ids must be uuids' using errcode = '22023';
  end;

  if (v_sub is not null or v_project is not null) and new.client_id is null then
    raise exception 'a subscription or project scope requires a client' using errcode = '22023';
  end if;
  if v_sub is not null and not exists (
    select 1 from public.cloud_subscriptions s
    where s.id = v_sub and s.organization_id = new.organization_id and s.client_id = new.client_id
  ) then
    raise exception 'subscription is not part of this client' using errcode = '42501';
  end if;
  if v_project is not null and not exists (
    select 1 from public.projects p
    where p.id = v_project and p.organization_id = new.organization_id and p.client_id = new.client_id
  ) then
    raise exception 'project is not part of this client' using errcode = '42501';
  end if;
  if v_env is not null and not exists (
    select 1 from public.environments e
    where e.id = v_env and e.organization_id = new.organization_id
  ) then
    raise exception 'environment is not part of this organization' using errcode = '42501';
  end if;

  -- Store the normalized scope (null refinements dropped).
  new.scope := jsonb_strip_nulls(jsonb_build_object(
    'subscriptionId', v_sub, 'projectId', v_project, 'environmentId', v_env));
  return new;
end;
$$;

revoke all on function private.validate_report_scope() from public, anon, authenticated;

create trigger reports_validate_scope before insert or update on public.reports
  for each row execute function private.validate_report_scope();

create or replace function private.audit_report()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.write_audit(new.organization_id, 'report.generated', 'report', new.id::text, new.client_id,
    jsonb_build_object('report_type', new.report_type, 'format', new.format,
                       'date_from', new.date_from, 'date_to', new.date_to,
                       'scope', new.scope));
  return null;
end;
$$;

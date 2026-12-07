-- G-02 (R10.2, R11.3): records the per-capability read-only check made when a connection is
-- created, so its result is shown before the first synchronization.
--
-- Called by the server only (service role), after the server itself ran the check with the
-- credential it just validated. The actor's right to manage the connection is re-checked
-- while the connection row is locked. The document is validated strictly: known capabilities
-- only, known statuses only, bounded text, and every entry marked as a connection check. A
-- result already recorded by a synchronization is never replaced.

create or replace function public.record_connection_check(
  p_connection_id uuid, p_actor uuid, p_capabilities jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  conn public.cloud_connections;
  k text;
  v jsonb;
  merged jsonb;
begin
  conn := private.lock_manageable_connection_for(p_connection_id, p_actor);
  if p_capabilities is null or jsonb_typeof(p_capabilities) <> 'object' then
    raise exception 'The capability check must be an object' using errcode = '22023';
  end if;
  merged := coalesce(conn.capabilities, '{}'::jsonb);
  for k, v in select * from jsonb_each(p_capabilities) loop
    if k not in ('inventory', 'costs', 'metrics', 'advisor', 'security', 'defender', 'activity',
                 'resource_health', 'service_health') then
      raise exception 'Unknown capability' using errcode = '22023';
    end if;
    if jsonb_typeof(v) <> 'object'
       or exists (select 1 from jsonb_object_keys(v) x
                   where x not in ('status', 'message', 'checkedAt', 'source'))
       or v ->> 'source' is distinct from 'connection_check'
       or (v ->> 'status') is null
       or (v ->> 'status') not in ('available', 'partial', 'missing_permission', 'unsupported',
                                  'error', 'unknown')
       or jsonb_typeof(v -> 'status') <> 'string'
       or (v ? 'message' and (jsonb_typeof(v -> 'message') <> 'string'
                              or char_length(v ->> 'message') > 500))
       or jsonb_typeof(v -> 'checkedAt') is distinct from 'string' then
      raise exception 'Invalid capability check entry' using errcode = '22023';
    end if;
    begin
      perform (v ->> 'checkedAt')::timestamptz;
    exception when others then
      raise exception 'Invalid capability check time' using errcode = '22023';
    end;
    if (v ->> 'checkedAt')::timestamptz > now() + interval '5 minutes' then
      raise exception 'Invalid capability check time' using errcode = '22023';
    end if;
    -- A synchronization result (no source) is authoritative and newer information.
    if merged ? k and (merged -> k ->> 'source') is distinct from 'connection_check' then
      continue;
    end if;
    merged := merged || jsonb_build_object(k, v);
  end loop;
  update public.cloud_connections set capabilities = merged where id = conn.id;
end;
$$;

revoke all on function public.record_connection_check(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.record_connection_check(uuid, uuid, jsonb) to service_role;

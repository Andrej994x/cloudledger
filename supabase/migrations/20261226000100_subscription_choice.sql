-- Which subscriptions of an Azure connection are read (owner request 2026-12-26;
-- docs/progress/MICROSOFT_GRAPH_CORE_PLAN.md 3.11).
--
-- Before: every subscription Azure returned was selected by default, also one that appeared months
-- after the connection was made. Now a subscription is read only after somebody chose it, or after
-- somebody chose that new ones of the connection are monitored without asking.
--
--   * cloud_subscriptions.choice says how it was decided whether a subscription is read;
--   * cloud_connections.new_subscriptions says what happens with subscriptions found later;
--   * choose_subscriptions() stores both at once and is the only way a member changes them;
--     record_connection_subscriptions() stores the list the server saw when the connection was made;
--   * request_sync() starts nothing but the list while no subscription was chosen yet;
--   * cloud_subscriptions.tenant_id is the directory Azure names for the subscription, so that a
--     subscription is shown under a tenant only when Azure said so;
--   * one subscription is read through one connection of a client, also after it was excluded
--     there, because its data stays stored: read twice, it would be counted twice;
--   * worker contract 5: this worker stores the tenant of a subscription and leaves a new one to
--     the database. An older one, or this one on an older database, gets no job.
--
-- Existing rows keep what they have: is_selected is not changed for any subscription, and no
-- connection, credential, job or stored data is touched. Their tenant is unknown until the list is
-- read again. A subscription that is already monitored twice stays so; only a new choice is checked.
-- What changes for an existing connection: a subscription found from now on waits, and a first
-- synchronization that is queued before any subscription is stored reads only the list.

begin;

-- Fence: no synchronization may run while the migration changes what synchronizations write.
lock table public.sync_jobs in exclusive mode;
do $$
begin
  if exists (select 1 from public.sync_jobs where status = 'running') then
    raise exception 'Subscription choice migration: a synchronization job is running; stop the worker first';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- What is stored
-- ---------------------------------------------------------------------------------------------
alter table public.cloud_connections
  add column new_subscriptions text not null default 'ask'
    constraint cloud_connections_new_subscriptions_check check (new_subscriptions in ('ask', 'include'));
comment on column public.cloud_connections.new_subscriptions is
  'Azure: what happens with a subscription found after the choice was made. ask: it is listed and not read until somebody chooses it. include: it is monitored without asking.';

-- 'earlier' only for the rows that exist now: nobody recorded who decided about them.
alter table public.cloud_subscriptions
  add column choice text not null default 'earlier'
    constraint cloud_subscriptions_choice_check
      check (choice in ('earlier', 'waiting', 'automatic', 'person'));
alter table public.cloud_subscriptions
  alter column choice set default 'waiting',
  alter column is_selected set default false,
  add constraint cloud_subscriptions_waiting_not_read check (choice <> 'waiting' or not is_selected);
alter table public.cloud_subscriptions
  add column tenant_id text
    constraint cloud_subscriptions_tenant_id_check
      check (tenant_id ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$');
comment on column public.cloud_subscriptions.tenant_id is
  'The Microsoft Entra tenant of the subscription as Azure returned it with the last list that held the subscription; null when Azure did not name it or the list was not read since this is recorded. Never taken from the connection, a name, a domain or a billing link.';
comment on column public.cloud_subscriptions.choice is
  'How it was decided whether this subscription is read (is_selected). waiting: found, nobody decided, not read. automatic: monitored because the connection includes new ones. person: a member decided. earlier: stored before this was recorded.';

-- Whether something that was read from a subscription is stored. Excluding a subscription keeps
-- it, in every list and total. The client is part of every condition because several of these
-- tables have an index by client and none by subscription.
create function private.subscription_has_data(p_client uuid, p_subscription uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.resources x where x.client_id = p_client and x.subscription_id = p_subscription)
      or exists (select 1 from public.cost_records x where x.client_id = p_client and x.subscription_id = p_subscription)
      or exists (select 1 from public.provider_records x where x.client_id = p_client and x.subscription_id = p_subscription)
      or exists (select 1 from public.security_findings x where x.client_id = p_client and x.subscription_id = p_subscription)
      or exists (select 1 from public.recommendations x where x.client_id = p_client and x.subscription_id = p_subscription)
      or exists (select 1 from public.monitor_alerts x where x.client_id = p_client and x.subscription_id = p_subscription)
      or exists (select 1 from public.health_events x where x.client_id = p_client and x.subscription_id = p_subscription)
      or exists (select 1 from public.provider_activity_events x where x.client_id = p_client and x.subscription_id = p_subscription)
      or exists (select 1 from public.secure_scores x where x.client_id = p_client and x.subscription_id = p_subscription)
      or exists (select 1 from public.cost_forecasts x where x.client_id = p_client and x.subscription_id = p_subscription);
$$;
revoke all on function private.subscription_has_data(uuid, uuid) from public, anon, authenticated;

-- The other connection of the same client that monitors this subscription or still holds its
-- data, a disconnected one included: both are counted. One choice at a time per client, so two
-- connections cannot take the same subscription at the same moment.
create function private.read_elsewhere(p_client uuid, p_connection uuid, p_external_id text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('cloud_subscriptions:' || p_client::text, 0));
  return (select c.display_name
            from public.cloud_subscriptions s
            join public.cloud_connections c on c.id = s.connection_id
           where s.client_id = p_client and s.connection_id <> p_connection
             and lower(s.external_id) = lower(p_external_id)
             and (s.is_selected or private.subscription_has_data(s.client_id, s.id))
           order by s.is_selected desc, c.display_name limit 1);
end;
$$;
revoke all on function private.read_elsewhere(uuid, uuid, text) from public, anon, authenticated;

-- The database decides for a new row, so no writer can include a subscription by leaving the
-- decision out. The connection is locked against choose_subscriptions(), which takes it FOR UPDATE.
create function private.subscription_choice()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  policy text;
  other text;
begin
  if tg_op = 'INSERT' then
    if new.choice = 'waiting' and new.is_selected then
      -- The writer decided: the row itself says to read it.
      new.choice := 'person';
    elsif new.choice = 'waiting' then
      select c.new_subscriptions into policy
        from public.cloud_connections c where c.id = new.connection_id for key share;
      -- One that is read through another connection of the client waits for a person instead.
      if policy = 'include'
         and private.read_elsewhere(new.client_id, new.connection_id, new.external_id) is null then
        new.is_selected := true;
        new.choice := 'automatic';
      end if;
      return new;
    end if;
  elsif new.is_selected is distinct from old.is_selected and new.choice = old.choice then
    new.choice := 'person';
  end if;
  if new.is_selected and (tg_op = 'INSERT' or not old.is_selected) then
    other := private.read_elsewhere(new.client_id, new.connection_id, new.external_id);
    if other is not null then
      raise exception '"%" is already read through the connection "%" of this client, or its data is still stored there. Read twice, its resources and costs would be counted twice. Monitor it there, or delete that connection with its data first.', new.display_name, other
        using errcode = '22023';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function private.subscription_choice() from public, anon, authenticated;
create trigger cloud_subscriptions_choice
  before insert or update of is_selected on public.cloud_subscriptions
  for each row execute function private.subscription_choice();

-- ---------------------------------------------------------------------------------------------
-- The list the server saw when the connection was made
-- ---------------------------------------------------------------------------------------------
-- Service role only, like record_connection_check: the server sends what Azure answered to the
-- credential it just checked, and the actor's right is checked again with the connection locked.
-- Known subscriptions keep their decision; only the name, state and tenant Azure returned are
-- refreshed.
create function public.record_connection_subscriptions(
  p_connection_id uuid, p_actor uuid, p_subscriptions jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  conn public.cloud_connections;
  stored integer;
begin
  conn := private.lock_manageable_connection_for(p_connection_id, p_actor);
  if conn.provider <> 'azure' then
    raise exception 'Only an Azure connection has subscriptions' using errcode = '22023';
  end if;
  if p_subscriptions is null or jsonb_typeof(p_subscriptions) <> 'array' then
    raise exception 'The subscriptions must be a list' using errcode = '22023';
  end if;
  if jsonb_array_length(p_subscriptions) > 5000 then
    raise exception 'Too many subscriptions in one list' using errcode = '22023';
  end if;
  if exists (
       select 1 from jsonb_array_elements(p_subscriptions) s
        where jsonb_typeof(s) <> 'object'
           or coalesce(s ->> 'id', '') !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
           or jsonb_typeof(s -> 'name') is distinct from 'string'
           or coalesce(jsonb_typeof(s -> 'state'), 'null') not in ('string', 'null')
           or char_length(s ->> 'state') > 100
           or coalesce(jsonb_typeof(s -> 'tenant'), 'null') not in ('string', 'null')
           or s ->> 'tenant' !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$') then
    raise exception 'Invalid subscription entry' using errcode = '22023';
  end if;
  insert into public.cloud_subscriptions (organization_id, client_id, connection_id, provider,
                                          external_id, display_name, state, tenant_id)
  select distinct on (s ->> 'id') conn.organization_id, conn.client_id, conn.id, conn.provider,
         s ->> 'id', left(s ->> 'name', 200), s ->> 'state', s ->> 'tenant'
    from jsonb_array_elements(p_subscriptions) s
   order by s ->> 'id'
  on conflict (connection_id, external_id) do update
    set display_name = excluded.display_name, state = excluded.state,
        tenant_id = excluded.tenant_id;
  get diagnostics stored = row_count;
  return stored;
end;
$$;
revoke all on function public.record_connection_subscriptions(uuid, uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.record_connection_subscriptions(uuid, uuid, jsonb) to service_role;

-- ---------------------------------------------------------------------------------------------
-- The choice
-- ---------------------------------------------------------------------------------------------
-- Called with the member's own session, and the only way a member changes what is read. p_seen and
-- p_seen_new_subscriptions are the choice as the member saw it, per subscription 'waiting',
-- 'monitored' or 'excluded'. A subscription found in the meantime is not in it and stays as it is,
-- so nobody decides about something they were not shown; a choice that somebody else changed in the
-- meantime is not overwritten. While data is read nothing changes: a run reads one scope.
create function public.choose_subscriptions(
  p_connection_id uuid, p_seen jsonb, p_seen_new_subscriptions text,
  p_monitored uuid[], p_new_subscriptions text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  conn public.cloud_connections;
  shown uuid[];
  monitored uuid[] := coalesce((select array_agg(distinct x) from unnest(p_monitored) x), '{}');
  left_out jsonb;
  active integer;
  held integer;
  total integer;
begin
  conn := private.lock_manageable_connection_for(p_connection_id, (select auth.uid()));
  -- The same rules as for every other change of a connection, the verified session included.
  if not public.can_manage_connection(p_connection_id) then
    raise exception 'Connection not found or not manageable' using errcode = '42501';
  end if;
  if conn.provider <> 'azure' then
    raise exception 'Only an Azure connection has subscriptions' using errcode = '22023';
  end if;
  if p_new_subscriptions is null or p_new_subscriptions not in ('ask', 'include') then
    raise exception 'Choose what happens with subscriptions found later' using errcode = '22023';
  end if;
  if p_seen is null or jsonb_typeof(p_seen) <> 'object' then
    raise exception 'The list of subscriptions is missing' using errcode = '22023';
  end if;
  shown := coalesce((select array_agg(k::uuid) from jsonb_object_keys(p_seen) k), '{}');
  if not monitored <@ shown
     or (select count(*) from public.cloud_subscriptions s
          where s.connection_id = conn.id and s.id = any (shown)) <> cardinality(shown) then
    raise exception 'The list of subscriptions has changed. Reload it and choose again.'
      using errcode = '22023';
  end if;
  if conn.new_subscriptions is distinct from p_seen_new_subscriptions
     or exists (select 1 from public.cloud_subscriptions s
                 where s.connection_id = conn.id and s.id = any (shown)
                   and p_seen ->> s.id::text is distinct from
                       case when s.choice = 'waiting' then 'waiting'
                            when s.is_selected then 'monitored' else 'excluded' end) then
    raise exception 'Somebody changed this choice in the meantime. Nothing of yours was saved. Check the list and choose again.'
      using errcode = 'CL003';
  end if;
  -- The queued ones are locked until this choice is stored, so that no worker takes one in between
  -- (it skips a locked job). A job that is running, or that a worker is taking right now, is not
  -- among them. No waiting here: a worker that ends a job holds it and then needs the connection.
  -- A new job cannot appear, because it refers to the connection that is locked above.
  select count(*) into active from public.sync_jobs j
   where j.connection_id = conn.id and j.status in ('queued', 'running') and j.kind <> 'validate';
  select count(*) into held
    from (select 1 from public.sync_jobs j
           where j.connection_id = conn.id and j.status = 'queued' and j.kind <> 'validate'
             for update skip locked) x;
  if held < active then
    raise exception 'A synchronization of this connection is running. Change the choice when it has finished.'
      using errcode = '22023';
  end if;
  select coalesce(jsonb_agg(x.display_name), '[]'::jsonb) into left_out
    from (select s.display_name from public.cloud_subscriptions s
           where s.connection_id = conn.id and s.id = any (shown) and not s.id = any (monitored)
           order by s.display_name limit 50) x;

  update public.cloud_subscriptions s
     set is_selected = (s.id = any (monitored)), choice = 'person'
   where s.connection_id = conn.id and s.id = any (shown)
     and (s.choice <> 'person' or s.is_selected is distinct from (s.id = any (monitored)));
  update public.cloud_connections
     set new_subscriptions = p_new_subscriptions
   where id = conn.id and new_subscriptions <> p_new_subscriptions;

  select count(*) into total from public.cloud_subscriptions s
   where s.connection_id = conn.id and s.is_selected;
  perform private.write_audit(conn.organization_id, 'connection.subscriptions_chosen', 'connection',
    conn.id::text, conn.client_id,
    jsonb_build_object('monitored', cardinality(monitored),
                       'not_monitored', cardinality(shown) - cardinality(monitored),
                       'not_monitored_names', left_out,
                       'new_subscriptions', p_new_subscriptions));
  return total;
end;
$$;
revoke all on function public.choose_subscriptions(uuid, jsonb, text, uuid[], text) from public, anon;
grant execute on function public.choose_subscriptions(uuid, jsonb, text, uuid[], text) to authenticated;
drop policy subscriptions_update on public.cloud_subscriptions;
revoke update (is_selected) on public.cloud_subscriptions from authenticated;

-- ---------------------------------------------------------------------------------------------
-- Nothing but the list is read before the first choice
-- ---------------------------------------------------------------------------------------------
create function private.awaits_subscription_choice(p_connection_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.cloud_subscriptions s
                  where s.connection_id = p_connection_id and s.choice = 'waiting')
     and not exists (select 1 from public.cloud_subscriptions s
                      where s.connection_id = p_connection_id and s.is_selected);
$$;
revoke all on function private.awaits_subscription_choice(uuid) from public, anon, authenticated;

-- As in 20261225000100, with one more refusal: a full or partial read of a connection whose
-- subscriptions all wait for a choice. 'validate' reads only the list and stays possible.
create or replace function public.request_sync(p_connection_id uuid, p_kind text default 'full')
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  conn public.cloud_connections;
  job_id uuid;
  blocker text;
  v_kind text := p_kind;
begin
  select * into conn from public.cloud_connections where id = p_connection_id;
  if not found or not private.can_access_client(conn.client_id, 'sync.trigger') then
    raise exception 'Connection not found or synchronization not permitted' using errcode = '42501';
  end if;
  if conn.is_synthetic then
    raise exception 'Synthetic demo connections cannot be synchronized' using errcode = '22023';
  end if;
  if conn.status = 'disabled' then
    raise exception 'This connection is disabled' using errcode = '22023';
  end if;
  blocker := private.connection_sync_blocker(conn);
  if blocker is not null then
    raise exception '%', blocker using errcode = '22023';
  end if;
  if conn.provider = 'microsoft_graph' then
    if p_kind not in ('full', 'identity') then
      raise exception 'Unknown synchronization kind' using errcode = '22023';
    end if;
    v_kind := 'identity';
  elsif p_kind not in ('full', 'inventory', 'costs', 'security', 'metrics', 'activity', 'validate') then
    raise exception 'Unknown synchronization kind' using errcode = '22023';
  end if;
  if conn.provider = 'azure' and v_kind <> 'validate'
     and private.awaits_subscription_choice(conn.id) then
    raise exception 'Choose which subscriptions to monitor first' using errcode = '22023';
  end if;
  select id into job_id from public.sync_jobs
   where connection_id = p_connection_id and kind = v_kind and status in ('queued', 'running');
  if found then
    return job_id;
  end if;
  if not private.rate_limit_hit('sync:' || p_connection_id, 12, 3600) then
    raise exception 'Synchronization was requested too often for this connection. Try again later.' using errcode = '54000';
  end if;
  insert into public.sync_jobs (organization_id, client_id, connection_id, kind, trigger, priority, requested_by)
  values (conn.organization_id, conn.client_id, conn.id, v_kind,
          case when conn.last_sync_at is null then 'initial' else 'manual' end, 2, (select auth.uid()))
  on conflict (connection_id, kind) where status in ('queued', 'running') do nothing
  returning id into job_id;
  if job_id is null then
    select id into job_id from public.sync_jobs
     where connection_id = p_connection_id and kind = v_kind and status in ('queued', 'running');
  else
    perform private.write_audit(conn.organization_id, 'sync.requested', 'connection', conn.id::text, conn.client_id,
      jsonb_build_object('kind', v_kind, 'job_id', job_id, 'provider', conn.provider));
  end if;
  return job_id;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Worker contract 5
-- ---------------------------------------------------------------------------------------------
create or replace function public.claim_sync_job(p_worker text, p_contract integer)
returns setof public.sync_jobs
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_contract is distinct from 5 then
    raise exception 'worker contract mismatch' using errcode = '22023';
  end if;
  return query select * from private.claim_sync_job_v0(p_worker);
end;
$$;

create or replace function public.claim_sync_job_scoped(p_worker text, p_connection_id uuid, p_contract integer)
returns setof public.sync_jobs
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_contract is distinct from 5 then
    raise exception 'worker contract mismatch' using errcode = '22023';
  end if;
  return query select * from private.claim_sync_job_scoped_v0(p_worker, p_connection_id);
end;
$$;

commit;

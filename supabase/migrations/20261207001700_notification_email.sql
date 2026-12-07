-- G-03 (R27): email delivery of notifications through the provider-independent transport.
--
-- The `email` notification preference existed but nothing honoured it. Notifications that a
-- member asked to receive by email are now queued in a private outbox when they are fanned
-- out, and the worker delivers them through the configured transport (local file/console in
-- development; the production provider is configured at deployment). Eligibility is checked
-- again when an email is claimed, so a member who left, lost access or turned email off in the
-- meantime is not emailed. Nothing in the outbox is readable by application users.
--
-- N-03: the sync engine stored notification links as "/app/…" although links are relative to
-- the workspace (the UI prefixes "/app" or "/demo"), so live notification links pointed to
-- "/app/app/…". Stored links are corrected here; the engine now writes workspace-relative links.

update public.notifications
   set link_path = '/' || ltrim(regexp_replace(link_path, '^/app', ''), '/')
 where link_path ~ '^/app(/|$|\?)';
-- Links are relative to the workspace; a workspace prefix can never be stored again.
alter table public.notifications
  add constraint notifications_link_workspace_relative
  check (link_path is null or link_path !~ '^/(app|demo)(/|$|\?)');

create table private.notification_email_outbox (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  client_id uuid,
  category text not null,
  severity text not null,
  title text not null check (char_length(title) <= 200),
  body text check (char_length(body) <= 1000),
  link_path text check (link_path is null or (link_path ~ '^/[A-Za-z0-9/_\-?=&.%]*$'
                                               and link_path !~ '^/(app|demo)(/|$|\?)')),
  dedupe_key text not null check (char_length(dedupe_key) <= 300),
  -- The permission the notification required; re-checked when the email is claimed.
  permission text not null,
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  claimed_until timestamptz,
  sent_at timestamptz,
  failed_at timestamptz,
  last_error text check (last_error is null or last_error ~ '^[a-z_]{1,60}$'),
  created_at timestamptz not null default now(),
  unique (user_id, organization_id, dedupe_key)
);
create index notification_email_outbox_due
  on private.notification_email_outbox (next_attempt_at)
  where sent_at is null and failed_at is null;
alter table private.notification_email_outbox enable row level security;
revoke all on private.notification_email_outbox from public, anon, authenticated;

-- Who may receive a notification of this organization/client/permission (shared by fan-out
-- and the re-check at claim time).
create or replace function private.notification_recipient_ok(
  p_org uuid, p_client uuid, p_user uuid, p_permission text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.organization_members m
     where m.organization_id = p_org and m.user_id = p_user
       and p_permission = any (private.role_permissions(m.role))
       and (p_client is null and m.client_access = 'all'
            or p_client is not null and (m.client_access = 'all'
                 or exists (select 1 from public.client_members cm
                             where cm.client_id = p_client and cm.user_id = m.user_id))));
$$;
revoke all on function private.notification_recipient_ok(uuid, uuid, uuid, text) from public, anon, authenticated;

-- Fans a notification out to every member who may see it (permission + client access):
-- in-app unless the category is turned off in-app, and queued for email when the member
-- turned email on. Idempotent through (user, org, dedupe_key) on both. Returns the number of
-- in-app notifications created (unchanged contract).
create or replace function private.notify(
  p_org uuid, p_client uuid, p_category text, p_severity text, p_title text, p_body text,
  p_link text, p_dedupe_key text, p_permission text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  inserted integer;
begin
  insert into public.notifications (organization_id, client_id, user_id, category, severity, title, body, link_path, dedupe_key)
  select p_org, p_client, m.user_id, p_category, p_severity, p_title, p_body, p_link, p_dedupe_key
  from public.organization_members m
  where m.organization_id = p_org
    and private.notification_recipient_ok(p_org, p_client, m.user_id, p_permission)
    and coalesce((select np.in_app from public.notification_preferences np
                  where np.user_id = m.user_id and np.organization_id = p_org and np.category = p_category), true)
  on conflict (user_id, organization_id, dedupe_key) do nothing;
  get diagnostics inserted = row_count;

  insert into private.notification_email_outbox (organization_id, client_id, user_id, category,
    severity, title, body, link_path, dedupe_key, permission)
  select p_org, p_client, m.user_id, p_category, p_severity, p_title, nullif(p_body, ''), p_link,
         p_dedupe_key, p_permission
  from public.organization_members m
  where m.organization_id = p_org
    and private.notification_recipient_ok(p_org, p_client, m.user_id, p_permission)
    and coalesce((select np.email from public.notification_preferences np
                  where np.user_id = m.user_id and np.organization_id = p_org and np.category = p_category), false)
  on conflict (user_id, organization_id, dedupe_key) do nothing;
  return inserted;
end;
$$;

-- Worker (service role): claims due emails. Each claim re-checks that the recipient is still
-- eligible and still wants email; otherwise the email is dropped with a reason. A claim holds
-- the row for five minutes so a crashed worker's emails become due again. Delivered and
-- dropped rows are kept for 30 days.
create or replace function public.claim_notification_emails(p_limit integer default 25)
returns table (id uuid, recipient text, organization_name text, title text, body text,
               link_path text, severity text, category text, attempts integer)
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from private.notification_email_outbox o
   where coalesce(o.sent_at, o.failed_at) < now() - interval '30 days';

  -- An alert that could not be sent within seven days is no longer useful: it expires unsent.
  update private.notification_email_outbox o
     set failed_at = now(), last_error = 'expired', claimed_until = null
   where o.sent_at is null and o.failed_at is null and o.created_at < now() - interval '7 days';

  update private.notification_email_outbox o
     set failed_at = now(), last_error = 'recipient_ineligible', claimed_until = null
   where o.sent_at is null and o.failed_at is null
     and (not private.notification_recipient_ok(o.organization_id, o.client_id, o.user_id, o.permission)
          or not coalesce((select np.email from public.notification_preferences np
                            where np.user_id = o.user_id and np.organization_id = o.organization_id
                              and np.category = o.category), false));

  return query
  with due as (
    select o.id from private.notification_email_outbox o
     where o.sent_at is null and o.failed_at is null and o.next_attempt_at <= now()
       and (o.claimed_until is null or o.claimed_until < now())
     order by o.next_attempt_at, o.id
     limit greatest(1, least(coalesce(p_limit, 25), 100))
     for update skip locked
  ), claimed as (
    update private.notification_email_outbox o
       set claimed_until = now() + interval '5 minutes'
      from due where o.id = due.id
    returning o.*
  )
  select c.id, u.email::text, org.name, c.title, c.body, c.link_path, c.severity, c.category,
         c.attempts
    from claimed c
    join auth.users u on u.id = c.user_id
    join public.organizations org on org.id = c.organization_id
   where u.email is not null;
end;
$$;

-- Worker (service role): records the outcome of one delivery. A failure is retried with
-- exponential backoff (2, 4, 8, 16 minutes) and dropped after five attempts; with email
-- delivery turned off (`transport_disabled`) it is dropped at once. Nothing is ever recorded
-- as sent unless the transport accepted it. The error is a short code only (never provider
-- text, which may echo addresses).
create or replace function public.complete_notification_email(
  p_id uuid, p_ok boolean, p_error text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  code text := case when p_error ~ '^[a-z_]{1,60}$' then p_error else 'send_failed' end;
begin
  if p_ok then
    update private.notification_email_outbox
       set sent_at = now(), claimed_until = null, last_error = null
     where id = p_id and sent_at is null;
  else
    update private.notification_email_outbox
       set attempts = attempts + 1,
           claimed_until = null,
           last_error = code,
           next_attempt_at = now() + make_interval(mins => power(2, least(attempts + 1, 6))::int),
           failed_at = case when attempts + 1 >= 5 or code = 'transport_disabled' then now() end
     where id = p_id and sent_at is null and failed_at is null;
  end if;
end;
$$;

revoke all on function public.claim_notification_emails(integer) from public, anon, authenticated;
revoke all on function public.complete_notification_email(uuid, boolean, text) from public, anon, authenticated;
grant execute on function public.claim_notification_emails(integer) to service_role;
grant execute on function public.complete_notification_email(uuid, boolean, text) to service_role;

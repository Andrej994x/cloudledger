-- pgTAP: notification email outbox (G-03) and workspace-relative notification links (N-03).
begin;
create extension if not exists pgtap with schema extensions;
select plan(20);

-- Nothing in the outbox is reachable by application users; only the worker claims and completes.
select is(has_table_privilege('authenticated', 'private.notification_email_outbox', 'select'), false,
  'G-03: signed-in users cannot read the email outbox');
select is(has_function_privilege('authenticated', 'public.claim_notification_emails(integer)', 'execute'), false,
  'G-03: signed-in users cannot claim emails');
select is(has_function_privilege('authenticated', 'public.complete_notification_email(uuid, boolean, text)', 'execute'), false,
  'G-03: signed-in users cannot complete emails');
select is(has_function_privilege('service_role', 'public.claim_notification_emails(integer)', 'execute'), true,
  'G-03: the worker (service role) claims emails');

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000003f1', 'owner@g03.test'),
  ('00000000-0000-4000-8000-0000000003f2', 'finance@g03.test'),
  ('00000000-0000-4000-8000-0000000003f3', 'viewer@g03.test'),
  ('00000000-0000-4000-8000-0000000003f4', 'analyst@g03.test');
insert into public.organizations (id, name) values ('00000000-0000-4000-8000-0000000003a1', 'G03 Org');
insert into public.organization_members (organization_id, user_id, role) values
  ('00000000-0000-4000-8000-0000000003a1', '00000000-0000-4000-8000-0000000003f1', 'owner'),
  ('00000000-0000-4000-8000-0000000003a1', '00000000-0000-4000-8000-0000000003f2', 'finance'),
  ('00000000-0000-4000-8000-0000000003a1', '00000000-0000-4000-8000-0000000003f3', 'viewer'),
  ('00000000-0000-4000-8000-0000000003a1', '00000000-0000-4000-8000-0000000003f4', 'security_analyst');
-- Owner and finance want email; the analyst wants email but not in-app; the viewer keeps defaults.
insert into public.notification_preferences (user_id, organization_id, category, in_app, email) values
  ('00000000-0000-4000-8000-0000000003f1', '00000000-0000-4000-8000-0000000003a1', 'security_finding', true, true),
  ('00000000-0000-4000-8000-0000000003f2', '00000000-0000-4000-8000-0000000003a1', 'security_finding', true, true),
  ('00000000-0000-4000-8000-0000000003f4', '00000000-0000-4000-8000-0000000003a1', 'security_finding', false, true);

create function pg_temp.notify(p_key text, p_link text default '/security') returns integer language sql as $$
  select public.create_notification('00000000-0000-4000-8000-0000000003a1', null, 'security_finding',
    'high', 'New high finding', 'Storage allows public access', p_link, p_key, 'security.view');
$$;
create function pg_temp.queued(p_key text) returns setof text language sql as $$
  select u.email::text from private.notification_email_outbox o join auth.users u on u.id = o.user_id
   where o.dedupe_key = p_key order by 1;
$$;

select is(pg_temp.notify('k1'), 2,
  'G-03: in-app notifications are unchanged (owner and viewer; analyst turned in-app off)');
select results_eq($$ select * from pg_temp.queued('k1') $$,
  array['analyst@g03.test', 'owner@g03.test'],
  'G-03: emails are queued only for permitted members who turned email on');
select is(pg_temp.notify('k1'), 0, 'G-03: fan-out stays idempotent');
select is((select count(*)::int from private.notification_email_outbox where dedupe_key = 'k1'), 2,
  'G-03: a repeated notification queues no second email');

select results_eq(
  $$ select recipient, organization_name, link_path from public.claim_notification_emails(10) order by 1 $$,
  $$ values ('analyst@g03.test'::text, 'G03 Org'::text, '/security'::text),
            ('owner@g03.test', 'G03 Org', '/security') $$,
  'G-03: the worker claims due emails with the recipient address');
select is((select count(*)::int from public.claim_notification_emails(10)), 0,
  'G-03: claimed emails are not handed out twice');

select public.complete_notification_email(o.id, true)
  from private.notification_email_outbox o join auth.users u on u.id = o.user_id
 where o.dedupe_key = 'k1' and u.email = 'owner@g03.test';
select isnt((select sent_at from private.notification_email_outbox o join auth.users u on u.id = o.user_id
              where o.dedupe_key = 'k1' and u.email = 'owner@g03.test'), null,
  'G-03: a delivered email is recorded as sent');

select public.complete_notification_email(o.id, false, 'SMTP 550 analyst@g03.test unavailable')
  from private.notification_email_outbox o join auth.users u on u.id = o.user_id
 where o.dedupe_key = 'k1' and u.email = 'analyst@g03.test';
select results_eq(
  $$ select attempts, last_error, sent_at is null, failed_at is null, next_attempt_at > now()
       from private.notification_email_outbox o join auth.users u on u.id = o.user_id
      where o.dedupe_key = 'k1' and u.email = 'analyst@g03.test' $$,
  $$ values (1, 'send_failed'::text, true, true, true) $$,
  'G-03: a failed send is retried later and stores a short code, never provider text');

update private.notification_email_outbox set attempts = 4
 where dedupe_key = 'k1' and sent_at is null;
select public.complete_notification_email(id, false, 'send_failed')
  from private.notification_email_outbox where dedupe_key = 'k1' and sent_at is null;
select isnt((select failed_at from private.notification_email_outbox where dedupe_key = 'k1' and sent_at is null), null,
  'G-03: an email is dropped after five failed attempts');

select pg_temp.notify('k2');
select public.complete_notification_email(id, false, 'transport_disabled')
  from private.notification_email_outbox where dedupe_key = 'k2';
select is((select count(*)::int from private.notification_email_outbox
            where dedupe_key = 'k2' and failed_at is not null and sent_at is null
              and last_error = 'transport_disabled'), 2,
  'G-03: with delivery turned off emails are dropped, never recorded as sent');

-- Eligibility is checked again when an email is claimed.
select pg_temp.notify('k3');
update public.notification_preferences set email = false
 where user_id = '00000000-0000-4000-8000-0000000003f1' and category = 'security_finding';
delete from public.organization_members
 where user_id = '00000000-0000-4000-8000-0000000003f4';
select is((select count(*)::int from public.claim_notification_emails(10)), 0,
  'G-03: nobody is emailed after turning email off or leaving the organization');
select is((select count(*)::int from private.notification_email_outbox
            where dedupe_key = 'k3' and last_error = 'recipient_ineligible'), 2,
  'G-03: such emails are dropped with the reason');

insert into private.notification_email_outbox (organization_id, user_id, category, severity, title,
  dedupe_key, permission, created_at)
values ('00000000-0000-4000-8000-0000000003a1', '00000000-0000-4000-8000-0000000003f3',
  'security_finding', 'high', 'Old', 'k4', 'security.view', now() - interval '8 days');
update public.notification_preferences set email = true
 where user_id = '00000000-0000-4000-8000-0000000003f1';
insert into public.notification_preferences (user_id, organization_id, category, in_app, email) values
  ('00000000-0000-4000-8000-0000000003f3', '00000000-0000-4000-8000-0000000003a1', 'security_finding', true, true);
select is((select count(*)::int from public.claim_notification_emails(10) where title = 'Old'), 0,
  'G-03: an alert older than seven days is never sent late');
select is((select last_error from private.notification_email_outbox where dedupe_key = 'k4'), 'expired',
  'G-03: it expires unsent');

-- N-03: notification links are relative to the workspace.
select throws_ok($$ select pg_temp.notify('k5', '/app/security') $$, '23514', null,
  'N-03: a link with the /app workspace prefix is rejected');
select lives_ok($$ select pg_temp.notify('k6', '/inventory/00000000-0000-4000-8000-000000000001?tab=costs') $$,
  'N-03: workspace-relative links are accepted');

select * from finish();
rollback;

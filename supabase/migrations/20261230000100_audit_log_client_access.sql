-- The audit log follows the reader's access to clients (Graph usage audit, C-03).
--
-- Before: every member with audit.view read every entry of the organization, also a member whose
-- access is limited to some clients. The entries name connections, budgets, findings, reports and
-- the people who changed them, so such a member saw other clients' activity through the Data API,
-- on the page and in the file.
--
-- Now, as for every other table with a client:
--   * a member with access to all clients reads every entry of the organization;
--   * a member with access to some clients reads the entries of these clients only. An entry about
--     the client's own record (created, changed) names it as its target and not in client_id.
--     Entries without a client (members, settings, the organization) and entries of a client that
--     was deleted are not theirs, because nothing says whom they concern. The client has to belong
--     to the entry's own organization: the table has no foreign key, and one person can be a member
--     of several.
--
-- Additive: no row changes, and nothing else reads the table with a member's rights. Whoever reads
-- it with the service role is not affected.

begin;

drop policy audit_logs_select on public.audit_logs;
create policy audit_logs_select on public.audit_logs for select to authenticated
  using (
    organization_id in (select private.orgs_with_permission_all_clients('audit.view'))
    or (organization_id,
        coalesce(client_id::text, case when target_type = 'client' then target_id end)) in (
      select c.organization_id, c.id::text from public.clients c
       where c.id in (select private.accessible_client_ids('audit.view')))
  );

create index audit_logs_client_time_idx on public.audit_logs (client_id, created_at desc)
  where client_id is not null;

comment on table public.audit_logs is
  'Who changed what in CloudLedger. Append-only for members. A member limited to some clients reads only the entries of these clients; entries without a client need access to all of them.';

commit;

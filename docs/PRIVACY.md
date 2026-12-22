# Privacy and data handling

This describes what data CloudLedger processes and how. It is a technical description for
operators and reviewers, **not** a legal privacy policy; an operator running CloudLedger for
customers must publish their own policy.

## Public demo

- Runs entirely in the visitor's browser on synthetic data.
- Stores only the visitor's demo changes and the "tour seen" flag in the browser's
  `localStorage`; _Reset Demo_ clears them.
- Sends nothing to Supabase or any CloudLedger API, sets no analytics or tracking cookies,
  and loads no third-party scripts.

## Account data

| Data                                 | Purpose                         | Where                                                            |
| ------------------------------------ | ------------------------------- | ---------------------------------------------------------------- |
| Email, password hash (Supabase Auth) | Sign-in                         | `auth.users` (managed by Supabase)                               |
| Full name                            | Display in the UI and audit log | `profiles`                                                       |
| Organization, membership, role       | Authorization                   | `organizations`, `organization_members`                          |
| Invitations                          | Joining an organization         | Email and a SHA-256 of the token; 7-day expiry                   |
| Audit events                         | Accountability                  | `audit_logs` — actor, action, target, time; secrets are stripped |
| Profile picture (optional)           | Shown to its owner only         | Private Storage bucket `avatars`; re-encoded by the server       |

Session cookies are strictly necessary authentication cookies (`@supabase/ssr`). The Azure
consent flow sets one short-lived (15 minutes) `HttpOnly` cookie holding a random state value.

## Cloud data

CloudLedger stores a **read-only copy of metadata** from connected tenants:

- resource metadata (names, types, regions, SKUs, tags, selected configuration properties),
  relationships, health, metrics, configuration changes;
- daily cost rows (amount, currency, service, resource, region, charge type);
- security assessments, Advisor recommendations, administrative activity-log events
  (operation, caller identity as reported by Azure, status, time).

It does **not** read data-plane content (blobs, database rows, secrets in Key Vault, VM
disks) and has no permission to do so with the Reader role.

Activity-log entries contain the caller identity (user principal or application) as reported
by Azure; this is personal data of the client's staff and is kept for 90 days.

C2–C6 Microsoft records (OD-AZ-11) are read the same way and contain personal data only where
Microsoft returns it:

- Resource Graph change history: the actor (`changedBy`, an email address or application id);
- Azure Monitor alerts: the user who last changed the alert in Azure;
- Azure role assignments: principal object ids and types only. CloudLedger never looks up
  names, emails or group membership (no Microsoft Graph);
- management lock owners: application ids only.

CloudLedger does not enrich, combine or profile these values. They are shown to members who
may see the client, exported only by an explicit CSV or report request, and removed by
retention (below) or with the connection.

## Credentials

Client secrets are encrypted with AES-256-GCM, stored in a schema that no client role can
read, decrypted only in server memory for a sync or a verification, and never logged or
returned. See [SECURITY.md](./SECURITY.md#3-credential-handling).

## Retention

Run by worker maintenance (`apply_retention()`), configurable per organization:

| Data                                                                                                                          | Default retention                                                              |
| ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Metrics                                                                                                                       | 30 days                                                                        |
| Resource changes                                                                                                              | 180 days                                                                       |
| Sync job events                                                                                                               | 30 days                                                                        |
| Notifications                                                                                                                 | 90 days                                                                        |
| Provider activity events                                                                                                      | 90 days (fixed)                                                                |
| Microsoft change history and Backup jobs (C2, C5)                                                                             | The resource-change period                                                     |
| Microsoft records no longer returned (locks, RBAC, plans, Policy, Backup items, assessments, maintenance, impacted resources) | The resource-change period after Microsoft stopped returning them              |
| Azure Monitor alerts no longer returned                                                                                       | The resource-change period, once your workflow status is resolved or dismissed |
| Microsoft forecast                                                                                                            | Replaced by each daily read (only the latest forecast is kept)                 |
| Cost records, audit log                                                                                                       | Kept (no setting yet)                                                          |

Deleting a connection deletes its credential, subscriptions and all data synchronized
through it (foreign-key cascades). Deleting an organization deletes all of its data.

## Data subject requests

Users can delete their own account in Account settings (see [AUTH_FLOWS.md](./AUTH_FLOWS.md)).
An operator can also delete a user in Supabase Auth. What remains afterwards (R6, A04-003):

- **Deleted with the account:** profile, memberships, saved views, notifications and their
  email queue, notification settings, Terms acceptances, security events, consent transactions,
  reports the user generated, and Supabase Auth sessions, identities and authenticators.
- **Kept, without the link to the account:** in organizations that remain, the audit log keeps
  each entry's actor label, which is the **email address** the user had when acting
  (`audit_logs.actor_label`); `actor_id` is cleared. Entries written by the deletion itself
  (leaving each organization, clearing references to the account) are labelled
  `deleted account`, with no actor (R7). Records the user created or was assigned
  (connections, clients, budgets, governance policies, findings, recommendations, invitations
  and their histories) stay with the organization, with the user reference cleared.
- **Kept as an identifier only:** audit entries about the user as a member (for example
  `member.created`, `member.deleted`) keep the former account id in `target_id` and
  `metadata.user_id` (and `metadata.changes` where a reference to the account was cleared), and
  `invitation.created` entries keep the invited email address in their
  metadata. The id no longer resolves to any account; whether to strip it is an owner decision
  (R7 review).
- **Kept by Supabase Auth:** its own audit log (`auth.audit_log_entries`: sign-ins, sign-outs
  and account changes, with the email address and IP address) is not deleted with the account.
  Locally the entries stay; how long hosted Supabase keeps them depends on the provider and was
  not verified. The app shows these events to the account holder for 90 days only.

**When deletion is complete (OD-10).** The account, its sessions and identities, and the
organizations where the user was the only member are deleted at once. Profile pictures are
removed through the Storage API before that, and the database refuses the deletion while any
remains. Users cannot store pictures themselves: only the server does, after confirming the live
session, so no upload link can outlive the account. A picture the server was storing at the
very moment of deletion is removed by the worker's sweep: every maintenance run deletes any
picture no profile points at once it is 15 minutes old. Files are therefore gone at the latest
one maintenance run after that grace period.

**Picture contents (OD-11).** The server checks each picture's signature and decoder, decodes it
with a pixel limit, crops it to 256 pixels and stores a fresh WebP. Metadata such as camera
location and anything that is not image data are dropped.

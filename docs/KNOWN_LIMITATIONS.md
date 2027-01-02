# Known limitations (V1.0 release candidate)

CloudLedger V1.0 is a locally runnable release candidate. This page lists what it does not
do yet, so nothing is mistaken for a feature.

## Cloud integration

- **Azure is only partly validated live.** Controlled read-only Full Syncs ran against one real
  subscription with a service principal. The Azure Portal comparison is pending, and actual costs,
  forecast and several record types were never returned by Microsoft. What is and is not verified:
  [C1_C6_CLOSURE.md](./progress/C1_C6_CLOSURE.md#4-outstanding-live-verification).
- **Azure only.** AWS, Google Cloud, DigitalOcean and Hetzner are planned; the data model
  accepts them but no provider code exists. See
  [CLOUD_PROVIDER_EXTENSION_GUIDE.md](./CLOUD_PROVIDER_EXTENSION_GUIDE.md).
- The sync engine consumes an Azure-specific reader interface; a provider-neutral interface is
  the first step for a second provider.
- **Resource Health coverage (OD-C03-13).** Availability is read from the Resource Graph
  `healthresources` table, which Microsoft documents for virtual machines only. A status is
  recorded for any resource type the table returns; every other resource shows "No Resource
  Health data returned", never "Available". Whether the table returns other types is not yet
  verified live, and reading the REST availability statuses for all supported types would be a
  new provider contract that is not implemented.
- Service principals authenticate with client secrets only (no certificates, no workload
  identity federation).
- **Azure Policy definitions have no display name.** Policy state records carry a definition name that
  is a GUID for built-in policies. The page shows the display name of the matching assignment, which
  CloudLedger already reads, and keeps the definition id as Microsoft's reference. Definition names
  need a new Resource Graph read (`microsoft.authorization/policydefinitions`), which is an owner
  decision; none is invented.
- **Azure RBAC principals are ids for the Azure connection.** A name comes from the optional Microsoft
  Graph connection of the same organization, client and tenant, or, for a user-assigned managed
  identity, from the inventory. Without a sure match the id stays, with the reason. Foreign groups and
  devices are never named; the page says that CloudLedger does not read names for that type and claims
  nothing else about them. The list shows stored role assignments, not effective access. Members without
  the Identity permission see ids only, and the RBAC CSV contains ids.
- **Service Health "Ended" is not Microsoft's status (O-1).** Event history calls maintenance and
  advisories "Ended" once their impact window has passed, although Microsoft may still return
  "Active". The Maintenance tab shows Microsoft's status. The rule is unchanged; telling the two
  apart clearly is a UI/UX-phase item.
- **Alerts resolved in Azure stay open in the workflow (O-2).** The Action Center lists an alert
  until the customer closes it, whatever Microsoft's monitor condition is. The rule is unchanged by
  owner decision; since C7.3 both states are shown side by side ("Resolved in Azure", "Open for team
  review").
- Inventory reads at most 50,000 resources per connection per sync; if Azure returns more,
  the sync records truncation and does **not** infer deletions.
- Metrics are collected for at most 200 resources per sync (the 14 complete UTC days before
  today, daily, and the 48 complete hours before the current hour, hourly). Today's day and
  the current hour are not stored until they are complete. Microsoft does not document how
  Azure Monitor aligns buckets to the requested start; CloudLedger requests aligned windows
  and rejects any point that does not start on its boundary (F-510, C1).
- A metric that a resource does not support (for example one DTU metric on a vCore database)
  can make Azure reject the combined request; CloudLedger then reads each metric on its own,
  which costs a few extra requests for that resource.
- Activity log: management-plane events of every category Azure returns for the subscription
  (Administrative, Policy, Recommendation, …). CloudLedger counts individual events; the Azure
  portal groups the events of one operation, so its counts are lower. Events stored before C1
  have no correlation id. An event that becomes visible more than one hour after its
  timestamp (Microsoft documents 3–20 minutes as typical) is not read by the next run's
  overlap.
- Automatic follow-up of throttled or temporarily failing capabilities is bounded (three
  follow-ups per chain and three retry rounds per intent; 15/30/60 minutes or Azure's longer
  wait; nothing when Azure asks for more than 24 hours, no new retry more than 24 hours after
  the job, and an open intent expires after 48 hours). Advisor has no narrower job and waits
  for the next scheduled full sync. While Azure's wait lasts, a capability is not read by any
  job, a manual sync included. Intents are acted on and re-checked by worker maintenance
  (every 5 minutes, at most 100 per run), so follow-ups exist only while a worker runs.
- Retry obligations are settled by database time and finalized job results only. Worker
  clocks still set a job's own attempt back-off and the end of Azure's wait recorded on a
  capability; a worker whose clock is far off (`pnpm check-clock`) can read a capability a
  little early or late, but never settles or loses an obligation.
- A job whose worker stops is retried by stale-job recovery up to `max_attempts`; what it had
  observed before stopping is not an obligation. Earlier obligations that waited for it stay
  open and are acted on again.
- When a retry chain ends (for example at depth 3), its earlier obligations settle one
  maintenance run (5 minutes) per level, so their state may show `scheduled` for up to about
  15 minutes after nothing more will be queued.
- A Defender for Cloud assessment id longer than 1,000 characters, or an Azure Advisor id
  longer than 2,000, is not stored (the identity limits of the V1 schema). The read is
  `partial` and names how many were not stored; the other records are saved (CX-V1T3-01). Such
  a read counts as incomplete: it does not update the last complete read, and it marks no
  existing record as not returned (CX-V1T4-01). Ids are never truncated. Microsoft is not known
  to return ids of that length, but it does not guarantee a maximum; this is an accepted V1
  limitation (owner decision CBD-28d).
- Metric resources are read by oldest attempt, at most 200 per run, and a provider wait ends the
  run's metric reads (CX-V1-04, CX-V1T-01). A throttled resource is therefore not retried ahead
  of the others: with more than 200 resources, or repeated waits, a resource may be read less
  often than every run.
- Azure's per-metric `errorCode` is reduced to "Azure reported an error" (`ProviderError`):
  the exact Azure code is not kept, so it is not shown for diagnosis.
- Defender for Cloud and Advisor data appear only when the tenant produces them (for example,
  Defender plans enabled).
- **Absence is never evidence (F-12, CBD-22).** Azure Resource Graph returns only what the
  connection may read, without marking a result as partial. A Defender finding therefore
  resolves only when Defender reports the same assessment Healthy or Azure Resource Manager
  confirms the resource's deletion; NotApplicable does not resolve it. An Advisor
  recommendation that is no longer returned by a complete read is kept and marked "not returned
  since"; absence never changes the customer's workflow, so a fixed Advisor item stays in the
  team's status until someone changes it (V1, OD-C03-18).
  Subscription-level resources and child resources whose parent is still listed are never
  deleted on absence; they stay marked "not returned by Azure". Absence is reconciled only for
  items of subscriptions read in that run: Defender findings, Advisor items and Service Health
  events of a subscription that was not read are left as they are (CX-R1-03, CX-R1-04).
- **Microsoft's state beside the workflow (V1, OD-C03-18).** Defender for Cloud and Azure
  Advisor states are stored as Microsoft reports them and shown beside the team's status;
  synchronization never opens, closes or reopens a finding or recommendation. A recommendation
  Advisor reports Completed, Postponed or Dismissed is no longer current but keeps the team's
  status until the team changes it.
- **Azure Advisor values as returned (V1, OD-C03-04).** Impact, category, problem and solution
  are Advisor's, or shown as "Not provided"; nothing is defaulted. A recommendation is stored
  only when its Advisor id lies under the subscription it was read from.
- **Advisor savings estimates (OD-C03-15 as amended, CBD-28a).** Each estimate is shown
  individually, exactly as Advisor returned it, with its field name and currency, and with
  "Period not specified by Microsoft": Microsoft does not document the period of
  `savingsAmount` or `annualSavingsAmount`, and CloudLedger does not infer one from the field
  name. Estimates are never added together, converted or compared across currencies, and no
  total is shown anywhere. A value that is not a positive decimal, or has no three-letter
  currency, is shown as unavailable and kept in the evidence with its reason. Values below 0.01
  are shown as "< 0.01"; the exact value is in the export.
- **Earlier CloudLedger records (V1 migration).** Recommendations from CloudLedger's retired
  rules, records that merged CloudLedger and Advisor items, and security findings from
  CloudLedger's retired checks are archived with their workflow and history; they are never
  current and never shown as Microsoft records. Kept Advisor records show "Not provided" for
  values the earlier parser derived until Advisor is read again.
- **Selected subscriptions that are not read (C1-14).** A selected subscription that Azure
  reports Disabled, or no longer lists, is not read; its stored data is kept unchanged, and
  every capability of that synchronization is partial, so its freshness does not advance. A
  capability waiting for a provider-requested delay is recorded partial with both reasons
  (CX-R1-05).
- **Freshness (C1-13, C1-16).** Freshness is evaluated per capability at read time against the
  organization's `stale_after_hours`, from the last complete result, and open pages re-evaluate
  it every minute. A capability that no synchronization read is "Not read yet"; one that was read
  without a complete result names its latest attempt (partial, failed, not permitted) and is
  never "not yet collected" (F-02, CBD-31); unsupported ones are excluded (CX-R1-06, CX-R1-07).
  The C1 surfaces are the connections pages, the dashboard connection tile and the Action
  Center; other pages adopt it in their own phases.
- Resource relationships are derived from configuration (verified) and naming/placement
  (inferred, labelled); network flow data is not used.

- **Change history and the Activity Log (CBD-31, OD-30-2).** Change history is detected by
  comparing the inventory snapshots of successive synchronizations; a change made and reverted
  between two synchronizations is not seen. Since C2 the Changes page also shows Azure
  Resource Graph change history (14 days at Microsoft) and the Azure Activity Log (90 days) in
  separate tabs; the three are never merged, and a shared correlation id is not shown as cause.
- **Microsoft subscription state (CBD-31, OD-30-4).** The state Azure Resource Manager returned
  at the last subscription read (for example Warned, PastDue, Disabled or an unknown value) is
  shown unchanged per subscription on Connections, Inventory and the Dashboard. It is context
  only: it is never inferred from failed reads and never presented as their cause.

### C2–C6 Microsoft records (partly verified live)

- **Live coverage is limited to one subscription.** Locks, backup, patch assessment and maintenance
  updates were read but returned no records, so their response shapes and Reader sufficiency stay
  open; the forecast was refused (`SubscriptionCostDisabled`). `correlationId` matching between
  change history and the Activity Log, and child-scope lock coverage, also stay open.
- **Forecast.** Read once per subscription and UTC day (Microsoft asks for at most one call a
  day), so a manual sync later the same day keeps the morning's forecast. When Cost Management
  asks to wait during a run, the forecast is not attempted in that run. A forecast exists per
  subscription only: none is shown for a project or environment scope or budget.
- **Shared quotas.** Waits follow the quota scopes Microsoft documents: a Resource Graph wait
  is shared by the connections of the same tenant and app registration (per principal); a
  Cost Management wait by every connection of the same tenant (per-tenant QPU quota),
  whatever its app registration. A principal shared by connections of different
  organizations shares its waits too (the message says only that another connection of the
  same identity or tenant was asked to wait). ARM request limits (locks, RBAC, Defender plans)
  are not coordinated between connections: each connection honours its own 429 answers. After
  a Resource Graph 429, the connection's other Resource Graph sources wait too (in the run and
  until the wait ends); Cost Management likewise within the run.
  Waits are reactive (after Microsoft answered 429); CloudLedger does not budget quota ahead.
- **Scale.** Each Resource Graph source is one paged query per connection per Full Sync; each
  ARM list (locks, RBAC, Defender plans) and the forecast are one call per subscription.
  Measured only in the isolated fixture (10 organizations, 20 connections, 50 subscriptions,
  6 Workers, synthetic latency; `docs/ISOLATED_TESTING.md`, SC-1); live latency, throttling and
  memory at real scale are not measured. No fairness between organizations is claimed beyond
  the queue order (priority, then time).
- **Coverage boundaries.** Defender plans are read at subscription level only (no per-resource
  plan reads). RBAC lists assignments at and above each subscription by principal id and type;
  it is not effective access. Policy lists NonCompliant, Error and Conflicting state records
  and per-assignment counts; no percentage. Backup jobs cover 14 days, patch assessments the
  latest summary, alerts 30 days. Planned-maintenance scheduled events (preview) are not read.
- **Notifications.** The approved producer is the Azure Monitor alert notification (Sev0 and
  Sev1, OD-AZ-07). Customer-defined notification rules on other Microsoft facts (for example a
  failed Backup job or a Policy state) are not implemented: no owner decision defined them.
- **Dashboard.** Shows the forecast, fired alerts (with Microsoft's severities), failed Backup
  jobs and NonCompliant Policy records; active Service Health incidents with impacted-resource
  counts and upcoming maintenance are on the Monitoring page, not as separate dashboard tiles.
- **Typed inventory views** filter stored inventory rows by Microsoft resource type; they add
  no new properties.

### Clients, tenants and subscriptions

- **Pages cannot be limited to one tenant.** The scope is client, then subscription, project or environment.
  Subscriptions are listed by tenant, and Connections and Identity show each tenant on its own
  ([why](./progress/MICROSOFT_GRAPH_CORE_PLAN.md#311-client-tenant-services-and-monitoring-scope)).
- **The tenant of older subscriptions is not known.** It is stored since migration `20261226000100`; until the list of
  subscriptions is read again they are shown as "Tenant not confirmed".
- **The same subscription under two clients counts for each.** Within one client the database refuses it. Two clients
  are separate on purpose, so the totals of all clients contain it twice.
- **A subscription found later waits.** With "Require approval" (the default) nothing of it is read until somebody
  approves it, so its costs and resources are missing from every total until then. The connection and a notification say so.
- **Excluding a subscription keeps its stored data** in lists and totals; it is no longer updated.
- **A subscription cannot be moved to another connection of the client with its history.** While the first connection holds
  its data, also a disconnected one, the second cannot read it: the totals would contain it twice. It can move after
  the first connection is deleted with its data.
- **The permission check reads a sample before the choice of subscriptions** (at most three of them, nothing is stored).
  [What it reads](./AZURE_CONNECTION_GUIDE.md#choosing-monitored-subscriptions).

### Microsoft Graph (Identity)

- **Hardly verified with Microsoft.** Two real directories were read, a workforce one (2026-12-25 and 2026-12-26) and a customer one
  (2026-12-30): the three permissions returned all four lists. They were not yet compared with the Microsoft Entra admin center. The lists
  added on 2026-12-31 (owners, permissions, federated credentials, members) were read in no real directory. Other tenants, how fast a new consent takes effect, large lists and throttling are not verified ([plan](./progress/MICROSOFT_GRAPH_CORE_PLAN.md#73-what-mocks-cannot-prove)).
- **The access covers a whole tenant.** CloudLedger cannot limit it to one client or subscription.
- **The permission check has limits (GR-10).** It sees the application permissions Microsoft returns,
  not Entra directory roles, Azure roles, ownership or delegated permissions. It needs
  `Application.Read.All`; without it the result is "Not checked", not "read only". Names come from
  Microsoft's published reference of 2026-12-24, so a newer permission is shown as unknown until the
  reference is updated. The reference covers Microsoft Graph only: permissions of any other API are
  "could not tell".
- **An open page notices lost access with a delay.** If a role, a client or the membership is taken from a
  member, the database refuses the next request at once. What is already on an open page disappears
  within about 30 seconds, in a background tab within about 2 minutes or when it is shown again, and
  after 5 minutes at most without a connection. What was already seen, copied or downloaded cannot be
  taken back. This applies to every module: [CX-J-01](./progress/UI_UX_BACKLOG.md#application-wide-task-data-already-on-an-open-page-cx-j-01).
- **The warning about a shared tenant can be incomplete.** It names only clients the member can see. An
  administrator limited to some clients is told so for every tenant, and not whether a hidden client
  uses this one. Nobody is told about another organization.
- **No memberships, owners, sign-ins, roles, licenses or multifactor state.** The number of members of a
  group is not known.
- **A list is stored only when it was read to its end.** An interrupted read keeps the last complete one
  and says so. A very large tenant (more than 5,000 pages per list) is never stored in part.
- **A missing object is "no longer returned", not "deleted".** Microsoft does not say why.
- **Credential notices depend on reading.** They come from the last complete read. A failing connection
  sends none for new credentials, and its Action Center entries say that the data is old. Managed
  identities are listed, but never reported as expiring: Microsoft renews them.
- **Notices already received.** A credential notice can no longer be read after the role or the client is
  taken away. The older categories (synchronization, Azure Monitor alerts) keep their rule: a member of the
  organization still reads the ones they received before.
- **Expired is not the same as broken.** Microsoft Graph returns end dates, not whether an application works. An
  expired secret or certificate therefore stays listed until Microsoft no longer returns it (or a later complete read
  shows another end date), and the text says that it is not known whether the application still works.
- **"No open items" needs a complete and current read of everything the role may see.** Otherwise the Action Center
  and the dashboard say what was not read or is old. What a role may not see is named as such, without a number.
  Without a Microsoft Graph connection, which is optional, the text says that application credentials are not included.
- **Directory data of an active connection that keeps failing is not deleted by time**; only data no
  longer returned or of a disconnected connection is (30 days).
- **The same application can be used in two organizations of CloudLedger.** Only within one organization
  is the use of one application for both Azure and Graph checked; saying more would disclose another
  organization's connection.
- **One App Registration is one identity (GR-11).** If the customer uses one application for Azure and
  Microsoft Graph, an exposed secret, a deleted application or a policy against it affects both. Two
  applications separate them. Status, data, synchronizations and disconnecting are separate in both models.
- **One application serves one client.** A tenant used by several clients needs applications for each.
- **A write permission of a shared application stops Graph, not Azure.** The Azure form does not look at
  Graph permissions, and an existing Azure connection goes on when one is found later.
- **CloudLedger cannot tell which Entra secret it stores.** It keeps the secret's value without a key ID, and
  Microsoft lists key IDs, names and dates without values. "Credential expires" is therefore only the date a
  person entered with the secret, otherwise "Not known", also when Identity lists a single secret of that
  application. No date is chosen by assumption.
- **The expiry of a shared secret is listed twice**, once for each connection.
- **Disconnecting changes nothing in Microsoft Entra or Azure.** Roles, consent, application and secret
  stay until they are removed there.
- **The reason of a failed check is not always known.** Where Microsoft does not name it, CloudLedger lists
  possible causes.
- **The tenant's name is not shown**, only its ID: the name needs a further permission.
- **Other directories of a client can stay unknown.** CloudLedger names one only if it is linked to an Azure
  subscription it reads. The others are added with their tenant ID
  ([what Microsoft offers](./AZURE_PROVIDER_CONTRACTS.md#finding-further-directories)).
- **The sign-in address of customers is not read.** In an Azure AD B2C or External ID directory it is outside the
  basic profile that `User.ReadBasic.All` returns. An empty email does not mean that the person has none.
- **The same person in two directories is two entries.** They are never merged, also not by email address.
- **Client secrets only.** Certificates and federation, and an application managed by CloudLedger, are the
  second phase.

## FinOps

- **No currency conversion.** Multi-currency estates show one total per currency.
- **No forecasts or anomaly detection (V1 product contract PC-1, PC-10).** CloudLedger shows
  actual costs and budgets only. A Microsoft Cost Management forecast is a later capability
  with its own provider contract (P-21). Earlier "Cost anomaly" notifications are kept and
  labelled as a retired CloudLedger check.
- Budgets are internal to CloudLedger; Azure budgets are neither read nor created.
- Amortized cost, reservations utilization and savings-plan coverage are not shown
  (`ActualCost` only).

## Platform

- **No production deployment.** Hosting, domains, a production Supabase project, production
  email and production scheduling are out of scope for V1.0. See
  [DEPLOYMENT_READINESS.md](./DEPLOYMENT_READINESS.md).
- The worker is a long-running Node.js process that polls the queue, or a bounded scheduled run
  (`--once --max-seconds`). It has a `/health` endpoint and a container definition
  (`Dockerfile.worker`), but the image has not been built here and no hosting has been
  deployed. Horizontal scaling works (`SKIP LOCKED`, fenced leases) but has not been
  load-tested. See [WORKER_OPERATIONS.md](./WORKER_OPERATIONS.md).
- Email: invitations and notification emails (per-category preference, G-03) go through the
  provider-independent `EmailTransport`; only local transports (`mailpit`, `file`, `console`)
  are bundled. A production email provider, Supabase Auth custom SMTP, the sender domain and
  SPF/DKIM/DMARC are configured at deployment ([EMAIL.md](./EMAIL.md)). Emailed one-time links
  can be used up by link scanners that open them first; rendering was verified in Mailpit and a
  browser, not yet in real Gmail, Outlook and Apple Mail inboxes. Links in security notices use
  Supabase Auth's `site_url`, which must equal the app's public origin. Password recovery for
  an account with an authenticator requires the authenticator code before the new password.
- No scheduled or emailed reports; reports are generated on demand as CSV or a print-optimized
  page (use the browser's "Save as PDF").
- English only; dates and numbers follow the browser locale.
- Cost records and audit logs are kept indefinitely (no retention setting yet).
- **A member limited to some clients does not see audit entries without a client** (members, settings, the
  organization) or of a deleted client, and the page says so. Owners always see everything.
- **Retention of a kind of data that always runs into its time limit is not finished by itself.** The worker reports the
  organization and the kind on every run and goes on with all others; somebody has to look at it.

## Security

- **Authentication hardening (Phase 6, [AUTH_HARDENING.md](./AUTH_HARDENING.md)).** In
  production, leaked-password protection and the inactivity timeout need the Supabase Pro plan
  (the 7-day session limit is enforced by the database on every plan, OD-07), and per-account
  password/code throttling (Auth Hooks) needs the Team plan. A hook that errors blocks that
  sign-in step for everyone; one that answers in the wrong shape silently turns the pause off
  ([AUTH_HARDENING.md](./AUTH_HARDENING.md#when-a-hook-fails-r5-a07-nv-4)); CAPTCHA needs a
  Cloudflare Turnstile widget (free) configured in Supabase. Supabase Auth reveals an existing
  address when a second reset or resend request arrives within 60 s (`429`), and answers
  unknown addresses slightly faster at sign-in; CAPTCHA limits both. An attacker can keep one
  account's password sign-in paused (10 wrong passwords per 15 minutes, each with a solved
  CAPTCHA); reset and Google sign-in keep working. CAPTCHA refusals are logged only by Supabase
  Auth. Session cookies are not `HttpOnly` (`@supabase/ssr` design); CSP is the mitigation.
  Every page is rendered per request because of the nonce CSP.
- **Two-step verification (Supabase Auth limits).** A TOTP code can be verified more than once
  within its 30–60 s window; removing an authenticator needs a verified session but not a
  recent code (CloudLedger asks for one in the UI, and Supabase Auth emails the user); other
  sessions can be signed out one by one (Phase 6) or all together; there is no new-device
  sign-in email; Supabase recovery codes are experimental and not used (recovery: a second
  authenticator, or an operator-assisted reset after identity verification). Details in
  [MFA_AND_SESSIONS.md](./MFA_AND_SESSIONS.md).
- **Account settings limits.** A Google-only account that sets a password keeps Google as its
  only linked identity (Supabase Auth does not create an email identity for it), so Google
  cannot be disconnected from that account; the password still works. Manual linking is off
  (OD-06): Google is added only by automatic same-email linking, which Supabase Auth does not
  announce by email (R6-001); it appears in Security activity. Supabase Auth lets a session
  younger than 24 hours set a first password through its API without a fresh sign-in; the app
  asks for a server-verified confirmation first (an authenticator code or an emailed code,
  OD-09), but a direct API call skips that step (recorded for an owner decision). Profile pictures are
  visible only to their owner (other members see initials). Pictures are served with the type
  they were stored with; the local Storage service sends no `X-Content-Type-Options: nosniff`
  header, and the hosted service's headers have not been checked. Pictures stored since R4 are
  re-encoded WebP, so their type is always true. Pictures uploaded before R4 keep their
  original bytes until the user replaces them. Google sign-in itself needs a real Google
  account and is not covered by automated tests (the callback handling is unit-tested; the
  linking logic is exercised with a local mock provider, R6).
- Microsoft sign-in (Supabase `azure` provider) is wired but has not been tested end to end.
- **Google sign-in: account linking is pending manual verification before production.**
  Linking a Google sign-in to an existing, confirmed email/password account with the same email
  has not been exercised with a real Google account, because it needs a second Google test user.
  It relies on Supabase Auth's automatic identity linking, which is exercised locally with a
  mock OpenID Connect provider (R6: same user, memberships unchanged, no email sent) and at the
  database level (pgTAP 019). Everything else was verified
  end to end locally. See [GOOGLE_SIGN_IN.md](./GOOGLE_SIGN_IN.md#verification-status).
- **Terms of Service and Privacy Policy are drafts** pending legal approval. Acceptance of the
  current version is recorded and required before product access, including for existing users
  after a version change. See [LEGAL_REVIEW.md](./LEGAL_REVIEW.md).
- Emailed one-time links can be consumed by link scanners that open them first
  ([EMAIL.md](./EMAIL.md#known-limitations)).
- No external penetration test or certification.

- **Notification categories without a producer (CBD-31, OD-30-7).** Expiring credentials,
  infrastructure changes and new recommendations have no producer in V1, so their delivery
  preferences are hidden. Preferences already stored for them are kept, and any notification
  of these categories stays in the inbox. No producer is planned in C1.
- **Report records are requests (CBD-31, OD-30-5).** Opening a report link, refreshing it or
  following it from the history is a read-only preview and records nothing. "Open report",
  "Download CSV" and "Print or save as PDF" are recorded before they are carried out, as
  requests: CloudLedger cannot observe whether a download or print completed. Records written
  before CBD-31 for report views opened by link are kept unchanged.

## Quality

- **OPEN, to be solved before a general worker runs against the owner's development database: test records that are
  not marked as synthetic.** Integration tests of 4 and 10 December 2026 wrote to that database, before tests were limited
  to a disposable one. Counted on 2026-12-26: 330 of its 492 subscriptions belong to test organizations but have
  `is_synthetic = false` (310 connections, 125 organizations; 398 such connections with those that have no subscription).
  They are separate organizations, so no real client's data contains them.
  - A general worker leaves out only connections marked as synthetic. Its first maintenance would queue a Full
    Sync for up to 40 of these connections, each with an invented credential sent to Microsoft's sign-in, and would mark
    182 others as failed.
  - Until this is decided, only `pnpm sync:controlled` and `pnpm worker:dev` (one real organization) run there. The records were not changed.
  - To decide: mark them, remove them, or move the real connections to a clean database. Each needs its own approval,
    a backup and a rehearsal.
- Accessibility: CI runs an automated axe scan (`tests/e2e/accessibility.spec.ts`, part of
  `pnpm test:e2e`) on 21 public pages in both themes and 19 signed-in pages. Automated rules do
  not prove conformance; keyboard-only and screen-reader passes are manual
  ([MANUAL_TESTING.md](./MANUAL_TESTING.md#8-accessibility)).
- **Reads that ended at 1,000 rows (L-04, corrected 2026-12-31).** The Data API returns at most 1,000 rows of an answer and
  does not say that there are more. Classification rules, budgets, policies, members, invitations, environments, saved views,
  histories, relationships of a resource, the choices of a filter in Inventory and the notice about a tenant used twice are now
  read to the end, as the lists, reports and files were before (`tests/integration/complete-reads.test.ts`).
- **A long list that changes while it is loaded.** A list of more than 1,000 rows is read in several requests, with checks that notice most
  changes in between. When one row is removed and another one is added at the same moment, in a part that was read already, the result is the
  list as it was when that part was read. The next loading shows the new one.
- **More than about 200 monitored subscriptions in one connection (corrected 2026-12-31).** Requests that name every
  subscription go in parts of 100. Checked with 250 synthetic subscriptions; no real tenant of that size was read.
- **A Microsoft Graph list that changes while its pages are read (L-02).** Microsoft does not promise one state for all
  pages. An object is "no longer returned" only after two complete reads without it. A read in which an object moved between
  pages therefore changes nothing, but a real removal is shown one synchronization later. CloudLedger never says "deleted".
- **Microsoft Graph, what the three permissions cannot show** (details in
  [IDENTITY_V1_EXPANSION](./progress/IDENTITY_V1_EXPANSION.md)): delegated permission grants, owners of groups, hidden members,
  service principals in groups, nested membership, sign-in activity, directory roles and whether an account is enabled. For
  these CloudLedger says "not collected" or marks the list as incomplete; it never shows zero.
- **Which secret CloudLedger uses cannot be known (L-03).** Microsoft returns ids and dates, never the value. For its own
  application CloudLedger lists all secrets and warns that the connection needs a new one only when all of them end.
- **After the migrations of 2026-12-31 owners, permissions, federated credentials and members say "Not read yet" until the next
  synchronization of the directory.** Identity and the details in Connections say so for each of them, and the row says "Data incomplete."
- **Members of groups are practically never "Read completely" with the three permissions.** Microsoft's list of the members of one group
  leaves out service principals, and a Microsoft 365 group does not say whether it hides its members. CloudLedger says "Read with limits"
  and what these limits are; it cannot say which group has a member that is missing.
- **Applications of Microsoft are recognized by two documented tenants and 283 published application IDs** (read on 2027-01-01). One that
  Microsoft does not publish keeps "another tenant" or "unknown". The list has to be read again from time to time.
- **Notifications sent before 2027-01-01 keep their text**, without the service of the connection.
- **A tab of `pnpm dev` that loads again and again** was seen three times and not reproduced. Its cause is not known.
- **Load and performance** were measured on one computer with synthetic data only
  ([results](./progress/IDENTITY_V1_EXPANSION.md#11-measured)); Microsoft's own response times and limits are not part of them.
- **E2E build check is a pattern scan (CX-VREM-R2-04).** Playwright's global setup refuses a
  non-disposable stack, `E2E_BASE_URL` and reused servers, and requires every
  `supabaseUrl:"…"` inlined in `.next` to be the test stack's. The scan reads only that
  serialization in `.js` files and tolerates unreadable directories, so it is not a complete
  proof of the build's target; the database label and API pairing checks still apply.
- Visual QA was done at 1440, 1280, 768 and 390 px in Chromium; other browsers were not
  systematically tested.

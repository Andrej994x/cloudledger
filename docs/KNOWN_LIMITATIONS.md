# Known limitations (V1.0 release candidate)

CloudLedger V1.0 is a locally runnable release candidate. This page lists what it does not
do yet, so nothing is mistaken for a feature.

## Cloud integration

- **Azure has not been validated against a live tenant.** The provider, wizard and sync engine
  are tested with recorded ARM fixtures, a fake reader and the real local database. The live
  test plan is in [AZURE_CONNECTION_GUIDE.md](./AZURE_CONNECTION_GUIDE.md#live-azure-integration-test-plan).
- **Azure only.** AWS, Google Cloud, DigitalOcean and Hetzner are planned; the data model
  accepts them but no provider code exists. See
  [CLOUD_PROVIDER_EXTENSION_GUIDE.md](./CLOUD_PROVIDER_EXTENSION_GUIDE.md).
- The sync engine consumes an Azure-specific reader interface; a provider-neutral interface is
  the first step for a second provider.
- Service principals authenticate with client secrets only (no certificates, no workload
  identity federation).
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
- Metric resources that stay throttled are retried first but take at most half of a run's
  200 reads; with many such resources, each is retried less often than every run.
- Azure's per-metric `errorCode` is reduced to "Azure reported an error" (`ProviderError`):
  the exact Azure code is not kept, so it is not shown for diagnosis.
- Defender for Cloud and Advisor data appear only when the tenant produces them (for example,
  Defender plans enabled).
- **Absence is never evidence (F-12, CBD-22).** Azure Resource Graph returns only what the
  connection may read, without marking a result as partial. A Defender finding therefore
  resolves only when Defender reports the same assessment Healthy or Azure Resource Manager
  confirms the resource's deletion; NotApplicable does not resolve it. A finding or Advisor
  recommendation that is no longer returned is kept and marked "not returned since"; Advisor
  absence never retires a recommendation, so a fixed Advisor item stays until it is dismissed.
  Subscription-level resources and child resources whose parent is still listed are never
  deleted on absence; they stay marked "not returned by Azure". Absence is reconciled only for
  items of subscriptions read in that run: Defender findings, Advisor items and Service Health
  events of a subscription that was not read are left as they are (CX-R1-03, CX-R1-04).
- **Resources not returned in a run are not evidence (CX-R1-01, CX-R2-02, CX-R3-02).**
  CloudLedger's configuration checks and recommendation rules never evaluate a stored resource
  that the latest inventory read did not return (incomplete, failed or omitted); its findings
  and recommendations stay as they are, neither refreshed nor resolved, and the stored document
  is kept as history. A client-wide count over the resources ("workloads without monitoring
  data") is only computed from a complete inventory of every selected subscription; otherwise
  the item keeps its last complete count and the time it was computed (CX-R4-03).
- **Recommendations raised by both Advisor and CloudLedger (CX-R3-03, CX-R4-02, CX-R4-04).**
  Each source keeps its own lifecycle: CloudLedger's part is removed when its rule no longer
  raises the item on current evidence, Advisor's part stays (marked "not returned since") until
  Advisor reports it Completed, Postponed or Dismissed; a state Advisor reports while CloudLedger
  still raises the item is recorded with Advisor's evidence and does not close it. While one
  source has not observed the item in a run, the item's text and its current savings estimate
  are those of the source that did; the other source's evidence, recommendation id and last
  estimate (amount, currency and when it was observed) are kept as history, never as the current
  estimate. Advisor's observations are recorded whatever the item's status; they never change a
  status the user set (CX-R4-05).
- **VM public IP check (CX-R2-01).** It passes only on the VM's and each listed network
  interface's current Azure Resource Manager documents, read in that run; Resource Graph, which
  is not strongly consistent, can prove an association but never its absence. The reads are
  separate requests, not one snapshot: a public IP address that Resource Graph shows bound while
  the NIC does not is reported unknown. At most 200 such HTTP requests per run, within the 600
  of the evidence stage; retries after throttling and list pages count (CX-R3-01). VMs beyond
  that are unknown for the run. When Azure asks for a longer wait than a run waits in place, no
  further evidence is read in that run and security is not read again until the wait ends
  (CX-R4-01).
- **Selected subscriptions that are not read (C1-14).** A selected subscription that Azure
  reports Disabled, or no longer lists, is not read; its stored data is kept unchanged, and
  every capability of that synchronization is partial, so its freshness does not advance. A
  capability waiting for a provider-requested delay is recorded partial with both reasons
  (CX-R1-05).
- **Freshness (C1-13, C1-16).** Freshness is evaluated per capability at read time against the
  organization's `stale_after_hours`, from the last complete result, and open pages re-evaluate
  it every minute. A capability without any status is "never checked"; one that was checked but
  never completed is "not yet collected"; unsupported ones are excluded (CX-R1-06, CX-R1-07).
  The C1 surfaces are the connections pages, the dashboard connection tile and the Action
  Center; other pages adopt it in their own phases.
- Resource relationships are derived from configuration (verified) and naming/placement
  (inferred, labelled); network flow data is not used.

- **NSG check scope and residual cases (C1 V-REM, owner decision CBD-17d).**
  `nsg.management_ports_open` flags only allows from the whole internet of an address family
  (`*`, Any, `0.0.0.0/0`, `::/0`, the Internet tag for IPv4). An allow from a narrower public
  range or another service tag is not flagged; broader public-source evaluation is a C4 review
  item (CX-VREM-R2-01a). Several narrower denies that together cover the whole internet are
  not combined, so a later internet-wide allow is still reported (a conservative false fail;
  CX-VREM-R2-01d). Each group is judged alone: the other group on the subnet or NIC and
  routing also decide reachability.
- **Association omission semantics (CBD-17d).** Azure omits `publicIPAddress` on a NIC IP
  configuration, and `ipConfiguration`/`natGateway` on a public IP address, when nothing is
  bound. CloudLedger reads these omissions as "not bound" only when the documents were
  returned and agree; Azure offers no separate completeness marker.

## FinOps

- **No currency conversion.** Multi-currency estates show one total per currency.
- Forecasts are a simple, explainable run-rate estimate, not a seasonal model.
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

## Quality

- Accessibility: CI runs an automated axe scan (`tests/e2e/accessibility.spec.ts`, part of
  `pnpm test:e2e`) on 21 public pages in both themes and 19 signed-in pages. Automated rules do
  not prove conformance; keyboard-only and screen-reader passes are manual
  ([MANUAL_TESTING.md](./MANUAL_TESTING.md#8-accessibility)).
- No load or performance test suite.
- **E2E build check is a pattern scan (CX-VREM-R2-04).** Playwright's global setup refuses a
  non-disposable stack, `E2E_BASE_URL` and reused servers, and requires every
  `supabaseUrl:"…"` inlined in `.next` to be the test stack's. The scan reads only that
  serialization in `.js` files and tolerates unreadable directories, so it is not a complete
  proof of the build's target; the database label and API pairing checks still apply.
- Visual QA was done at 1440, 1280, 768 and 390 px in Chromium; other browsers were not
  systematically tested.

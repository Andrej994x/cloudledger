# Testing

| Suite               | Location                             | Runs against                       | Command                 | Count (2027-01-01)                                                         |
| ------------------- | ------------------------------------ | ---------------------------------- | ----------------------- | -------------------------------------------------------------------------- |
| Unit                | `tests/unit/**/*.test.ts`            | Node, no I/O                       | `pnpm test`             | 1,661 in 119 files                                                         |
| Component           | `tests/unit/**/*.test.tsx`           | jsdom + React Testing Library      | `pnpm test`             | 656 in 55 files                                                            |
| Database invariants | `supabase/tests/database/*.test.sql` | Local Postgres (pgTAP)             | `npx supabase test db`  | 1,138 assertions in 40 files                                               |
| Integration         | `tests/integration/*.test.ts`        | Local Supabase with real user JWTs | `pnpm test:integration` | 813 in 72 files; 48 need a run of their own (upgrade, scale, mock sign-in) |
| End-to-end          | `tests/e2e/*.spec.ts`                | Production build + local Supabase  | `pnpm test:e2e`         | 600 in 32 files, with the responsive part                                  |
| Responsive          | `tests/e2e/responsive/*.spec.ts`     | Production build + local Supabase  | `pnpm test:responsive`  | 587 per browser                                                            |

Counts are what the suites reported on the date shown; `pnpm test` and the CI logs are the
source of truth.

CI (`.github/workflows/ci.yml`) runs all of them on every pull request and push to `main`, in
three jobs: _lint, types, unit tests, build_; _migrations, RLS, integration and E2E tests_
(starts a fresh local Supabase from migrations, lints the schema, runs pgTAP, checks that
generated types are current, then integration, build and E2E); _secret and dependency
scanning_ (Gitleaks over the full history, `pnpm audit --prod --audit-level high`).

The schema lint is not part of `pnpm check`. After changing a migration, run it on the disposable stack (57322 is its database port):

```bash
npx supabase db lint --db-url "postgresql://postgres:postgres@127.0.0.1:57322/postgres" --level warning --fail-on warning
```

It does not know a table that a function makes for itself. Such a function describes the table with
`perform 'PRAGMA:TABLE:pg_temp.<name> (<columns>)';`, which does nothing at run time and lets the lint check the queries on it
(`20261231000200_directory_relations_history.sql`).

### Responsive suite (C7.1)

`tests/e2e/responsive` opens every screen listed in `screens.ts` at the viewports in `viewports.ts` and
fails when the page scrolls sideways, content or a control is cut or out of reach, a table column is hidden, or a
target is too small (`probe.ts`). Further tests open every dialog and menu, let data requests fail or wait, print
all reports, and use the pages with touch, a keyboard and a changing window. `pnpm test:e2e`, and so CI, runs
part of it in Chromium: 7 viewports, without the demo pages that have the same page in the product. The complete run needs a build for a disposable stack:

```bash
pnpm test:stack run pnpm build
pnpm test:stack run pnpm test:responsive
```

`RESPONSIVE_SCREENS=<pattern>` limits it to some screens, `RESPONSIVE_WORKERS` sets the number of parallel
browsers. When a page is added, `tests/unit/responsive-screens.test.ts` fails until it is listed in `screens.ts`.
All of this is emulation; it does not replace checks on real phones and tablets.

## Testing strategy

Approved by the owner on 2026-12-13 (CBD-18), as part of the
[development framework](./DEVELOPMENT_FRAMEWORK.md). Evidence classes (EV-P, EV-N, EV-R,
EV-S) are defined in the [integrity contract](./DATA_INTEGRITY_CONTRACT.md) (I-11).

### Test types

| Type                                          | Proves                                                | Required when                                             | Earlier evidence is enough when                          | Live Azure mandatory                                                              |
| --------------------------------------------- | ----------------------------------------------------- | --------------------------------------------------------- | -------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Unit and component                            | Domain logic, rules, formatting, components           | Every change                                              | Never skipped                                            | —                                                                                 |
| Integration (disposable stack)                | Engine, worker, database writes, redaction            | Changes to sync, persistence, worker or provider code     | The touched paths are unchanged since the last green run | —                                                                                 |
| Database and tenant isolation (pgTAP, RLS)    | Grants, RLS, leases, triggers                         | Any migration or RLS-related change; every phase exit     | No schema change                                         | —                                                                                 |
| Provider contract (EV-S; EV-R when it exists) | Client and normalizer behaviour for documented shapes | New or changed endpoint, API version or parser            | The documented shape is unchanged                        | When the behaviour is not documented (alignment, 204, permission sufficiency)     |
| Functional browser (Playwright; walkthrough)  | User-visible flows and value states                   | UI or route changes; phase exit                           | Routes unaffected                                        | —                                                                                 |
| Real Azure acceptance                         | The provider behaves as CloudLedger assumes           | C1-B; before release; after a new endpoint or API version | Never, for an undocumented claim                         | **Yes**, with a written per-run authorization                                     |
| Business accuracy                             | Values match portal evidence and hand calculations    | C2–C6 exits                                               | Recorded EV-N and EV-P, if the data path is unchanged    | Only for claims about current Azure state                                         |
| Independent verification                      | A non-implementer checks the pre-agreed criteria      | Every phase exit C1–C8; remediation of confirmed findings | Code unchanged since the verified commit                 | —                                                                                 |
| Final release testing                         | The whole product                                     | C8 and C10                                                | —                                                        | If authorized and a subscription is available; otherwise the limitation is stated |

Claude's implementation tests and functional acceptance runs are evidence, but they are
**never independent verification**.

### What to rerun

| Change                  | Rerun                                                 |
| ----------------------- | ----------------------------------------------------- |
| Documentation only      | Formatting check                                      |
| UI only                 | Unit and component tests, affected E2E specs          |
| Domain logic            | Unit tests, integration tests for the touched modules |
| Migration               | pgTAP, full integration, full E2E                     |
| Provider or worker code | Unit, integration, contract fixtures, redaction tests |

The full gates (`pnpm check`, pgTAP, integration, build, E2E, Gitleaks, CI) run at phase exit
and before any push meant for review, not after every small iteration. Never skipped:
tenant isolation tests for migrations, redaction tests for worker or provider changes, the
live-run safety gate and its written authorization.

### Functional acceptance

How Claude runs local functional acceptance (C1-A and each later phase):

1. **Preflight (read-only).** Record the commit and its CI result. Confirm which database the
   application uses. For a disposable stack, confirm its label and API pairing. For the
   preserved development database, take a **before** fingerprint of record counts and
   checksums.
2. **Plan.** List routes, the role used, the value states expected and the database query
   that proves each expected value, **before** running anything. Each check names its
   evidence class.
3. **Execute.** Playwright where a spec exists; otherwise a browser walkthrough, reading page
   text and structure, with screenshots only for visual claims. Sign in only as a dedicated
   test identity, never with the owner's credentials.
4. **Validate against the database.** Read-only SQL compares what each page shows with the
   stored rows: counts, per-currency totals, states, timestamps and scope.
5. **After.** Take an **after** fingerprint. A read-only walkthrough must leave it unchanged,
   except for the deltas authorized in the plan (for example the test identity's own session
   and audit rows).
6. **Report.** One row per check: expected, observed, evidence class and outcome (PASS, FAIL
   or NOT VERIFIED). Findings are classified as in the development framework. No synthetic
   value is reported as Azure data.

## What each suite proves

### Unit (`pnpm test`)

- **Domain engines** (`tests/unit/domain`): cost totals per currency, month-over-month,
  aggregation; budgets and thresholds on actual spend; classification precedence; Advisor
  savings capture, validation and display (`tests/unit/advisor-savings.test.ts`);
  governance, health and Action Center; topology layout; configuration diff; CSV export with
  formula-injection protection.
- **Azure provider**: ARM normalization and relationship extraction from fixtures; the
  read-only transport guard, retries, `Retry-After`, pagination; Entra error mapping.
- **Security primitives**: AES-256-GCM round trip, IV uniqueness, tamper detection, AAD
  binding, unknown key version, rotation; `safeNext` open-redirect protection; input
  validation schemas.
- **Demo**: dataset determinism, size and integrity; `DemoRepository` behaviour.
- **Email** (`tests/unit/email`): every Supabase Auth email type is branded, committed
  templates match the generator, config subjects and paths match, only allowed template
  variables, no external resources, expiry wording matches `otp_expiry`, application emails
  escape every value, the Mailpit transport refuses non-local URLs ([EMAIL.md](./EMAIL.md)).
- **Permissions**: UI matrix helpers.

### Component (`pnpm test`, jsdom)

`tests/unit/components`: missing data renders as "Data unavailable" or "No cost data", never 0;
multi-currency amounts are listed separately and never summed; severity and health badges carry
text labels (not colour only); error states are announced as alerts, offer retry and do not leak
non-`Error` values; form fields associate labels and announce errors; the data table renders a
caption, sorts with `aria-sort`, and shows an empty message.

### Database invariants (pgTAP)

Every public table has RLS; `anon` has no table or function privileges; clients cannot
truncate or write the audit log; nothing in `private` is granted to client roles; every
`security definer` function pins `search_path`; worker and credential functions are not
executable by client roles. `023_mfa_enforcement` proves two-step verification in the
database: every role at `aal1` and `aal2`, demo and onboarding without MFA, step-up for each
sensitive change, forged `amr` claims, downgraded sessions and service-role exemption.
`024_auth_hardening` proves the Phase 6 controls: the Auth Hook functions are executable only
by `supabase_auth_admin`, password and code throttling (thresholds, sliding window, clearing),
one `rate_limited` event per window, the invitation trigger, `revoke_my_session` (own sessions
only, never the current one, `aal2`) and retention of security events. `033_v1_product_contract`
proves the V1 database invariants: the migration before-image is unreachable by API roles,
users cannot write Microsoft state, savings or Secure Score, the archive and Advisor fences and
the savings checks exist, and the SQL identity key matches its rule.

### Integration (`pnpm test:integration:isolated`)

Runs on a separate, disposable local stack: `pnpm test:stack up` once (an empty folder,
`.test-stack/` by default; its own project id, ports and data volume), then
`pnpm test:integration:isolated`. The tests write users, organizations and jobs, so they refuse
any database not labelled disposable with the run's token, the developer database included
(C1-17, CX-C1-R2-05; `scripts/test-stack.mjs`, `tests/integration/disposable-guard.ts`). CI
labels its ephemeral stack the same way. Users are created through the local admin API; all
authorization assertions use those users' own JWTs, never the admin client. Engine suites run
the real sync engine against the local database through `AzureProvider` with a fake reader fed
from ARM fixtures (no network).

- **Authorization and isolation:** `rls` (anonymous access, cross-organization reads, IDOR,
  composite foreign keys, escalation, audit-log integrity, demo separation), `permissions`
  (SQL/TypeScript matrix parity), `tenant-isolation`, `scopes`, `org-admin`,
  `consent-binding`, `credential-lifecycle`, `connections`, `clients`, `live-admin`,
  `demo-workspace`, `saved-views`.
- **Synchronization:** `sync-engine`, `sync-fencing`, `transactional-snapshots`,
  `read-completeness`, `complete-reads`, `signal-semantics`, `service-health`,
  `security-evidence`, `recommendation-evidence`, `client-scoped-dedupe`, `provider-contract`,
  `error-redaction`.
- **Costs:** `cost-contract`, `cost-days`.
- **Notifications:** `notification-email`.
- **Emails:** `auth-emails` (real delivery to Mailpit: sign-up, recovery and email-change links
  opened and redirected, reauthentication code accepted, security notifications, value
  escaping by Supabase Auth's template engine, invitation through the Mailpit transport).
- **Password recovery with an authenticator:** `password-recovery-mfa` (PKCE recovery link
  from Mailpit exchanged like `/auth/callback`: the `aal1` recovery session is refused a new
  password, an email change, adding or removing an authenticator and organization rows; a
  wrong code keeps it at `aal1`; after the code the password changes without the current one,
  the notification arrives, the authenticator stays required; accounts without one reset
  directly).
- **Two-step verification and sessions:** `mfa-enforcement` (real Supabase Auth TOTP:
  roles at `aal1`/`aal2`, Storage, step-up with an aged verification, session listing and
  revocation, factor removal downgrading sessions, notification emails). `createTestUser`
  enrolls and verifies an authenticator by default, so every other suite runs at `aal2`.
- **Authentication hardening (Phase 6):** `auth-hardening` (direct Supabase Auth API calls
  without a CAPTCHA token refused on every protected endpoint; password pause with
  byte-identical answers for paused, unknown and wrong-password; MFA pause with 429 and sessions
  kept; exact counting of 15 parallel password guesses and 8 parallel code verifications from
  independent clients; `check_rate_limit` and the invitation trigger under 40 and 34 parallel
  requests; signing out one session). The local stack enforces CAPTCHA with Cloudflare's
  always-pass test secret, so every suite sends the dummy token (`tests/support/captcha.ts`).

**C2–C6 (Microsoft records).** `c2-c6-sync` (every new source through the real engine and
commit RPCs: populated, empty, unknown values, paging and truncation, duplicates, partial
subscription failures, 401/403/404/429/5xx, retry headers; snapshot records marked not
returned only after a complete read; alert workflow never overwritten; forecast read once a
UTC day per subscription, a failure keeps actual costs and the last forecast, 204 is
unsupported; shared-identity quota waits); `upgrade-c1-c2c6` (see below). pgTAP
`034_c2_c6_azure_expansion` (RLS per source and permission, grants, immutable forecast rows,
commit RPC fences, retention, `monitoring.manage`). Unit: `azure-sources`, `azure-transport`
(the exact forecast POST path is the only new write-shaped request the guard allows),
`azure-probes`, `domain/forecast`, `domain/c2c6-presentation`.

**Long lists and numbers of all modules.** Component `pagination` (0, 1, 25, 26, 59, 636 and 1,200 records: page, size, search, sorting, a
filter or client that changes, and the first record after a page change), `data-table`, `export-csv`; `domain/format-currency`,
`domain/connection-name`, `domain/defender-extensions`; `data/complete-lists` (a list that changes during an export, the same Azure
resource of two clients). `data/read-all` (a list that changes between two requests). Integration `complete-reads` (more than 1,000 clients, subscriptions, projects, budgets and clients of a
member, exactly 1,000 events, histories sorted by the database) and `scopes` (each list returns a resource as its own page does).
Browser `long-lists` (against the database) and `role-routes` (every module for five roles, one of them limited to one client).

**Audit log and maintenance.** `audit-access`: members limited to some clients read the audit log with their own session, by id, filter,
count and file, and every table with a client is checked for a policy that looks at it. `retention`: faults, slow deletions and locks
in one organization while another is processed, portions, several workers and a worker that dies, directories that are disconnected
and connected again. `large-lookups`: up to 1,200 resources through the real API. pgTAP `038_graph_audit_remediation`; unit
`maintenance-turns`, `worker-maintenance`, `domain/action-coverage`.

**One or two App Registrations (GR-11).** `shared-application` uses the real server actions, sessions and
database functions with synthetic answers of Microsoft: Graph added to an existing Azure connection,
separate failures, a secret replaced for both or neither, a replacement and a disconnect at the same
moment, disconnecting and connecting again in both directions, and other clients, members and
organizations. `upgrade-shared-application` runs from the schema before it. pgTAP `036_shared_application`;
unit `graph/shared-application`, `domain/access-health`, `components/shared-connection`.

**Client, tenant, services and monitoring scope.** `subscription-choice` runs the real engine and the members' own sessions with a
scripted Azure: no data is collected before the choice, a choice made on an older list or during a run is refused, later subscriptions wait or are included, the tenant is the one Azure named, and one
subscription is not read twice for a client, also not after it was excluded elsewhere. `upgrade-subscription-choice` runs from `20261225000300`. pgTAP `037_subscription_choice`; unit
`domain/tenant-groups`, `domain/service-state`; `domain/service-status`; component `connect-flow`, `client-start`,
`subscription-choice`, `connections-page`; browser `connect-flow` at 1440, 1280, 768, 390 and 375 px.

**Scope of forms, and records opened from a list.** `whole-organization-records`: rules, budgets and policies of the whole
organization against the database, as a member with access to one client. Component `scoped-forms` (rule, budget, policy, report),
`record-details` (panel, configuration, Microsoft records) and `sources-table`; browser `write-paths` and the overlay matrix.

**Several directories of one client.** `graph-identity` ("two directories of one client"): the same person in both stays
two entries, one with a wrong secret fails alone, each has its own job, and a directory Azure names is found only by members who may see
that client. `c1-scoped-worker` and pgTAP `032`: a controlled job takes only its own directory. `upgrade-several-directories` runs from
`20261225000200`. Unit `domain/customer-directories`; component `identity-page`, `connect-flow`, `report-sections`.

**Microsoft Graph Core.** `graph-identity` drives the real queue, lease, engine and commit functions
against a mock directory (`tests/graph/mock-graph.ts`): several tenants, one tenant in two clients and
in two organizations, every role and a restricted member, the same object id in two tenants, complete,
partial, refused, throttled and interrupted reads, objects that disappear and return, managed
identities, unknown types, a permission that allows changes, and the independence from Azure.
`upgrade-graph-core` is described below. pgTAP `035_microsoft_graph_core` covers RLS, grants, writer
fences, the same-application rule, credential notices, settings and retention. Unit:
`tests/unit/graph/*` (transport guard, paging, retries, permission classification, connecting and
replacing a secret), `domain/directory-read`, `domain/action-center-graph`; component: `identity-page`,
`connect-flow`, `rbac-names`. **A passing mock test shows how CloudLedger reacts to a response,
not what Microsoft sends.** Requirement by requirement, with gaps:
[traceability](./progress/MICROSOFT_GRAPH_CORE_TRACEABILITY.md).

**V1 product contract (CBD-28).** `v1-security` (Defender state beside the workflow,
Microsoft severity or not provided, Secure Score as returned, the worker contract fence);
`v1-recommendations` (one record per Advisor id under its own subscription, SQL/TypeScript
identity-key parity at 291–301 characters, exact savings round trip through `numeric` and
`::text`, the positivity and currency checks, the provider-state matrix for complete,
incomplete, failed and unread subscriptions, ARM-confirmed deletion, the fence against
current non-Advisor records, users cannot change Advisor's state); `signal-semantics` and
`read-completeness` (provider-state history; workflow never changed by synchronization);
`cost-days` (budgets on known days only, no forecast stored). Unit:
`advisor-savings.test.ts` (exact JSON number capture through the real transport, the probe
failure path, N12 positivity on the significand, exact comparison and display, parser cases)
`v1-record-access.test.ts` (only the repository and the engine query findings and
recommendations directly) and `v1-retired-logic.test.ts` (the retired security rules, posture
score, recommendation rules, forecast and anomaly engines are absent and never imported again;
the demo's current records are Microsoft's only).

### Upgrade from C1 (`node scripts/test-stack.mjs upgrade <version> <cmd>`)

Resets the disposable database to a migration version, runs the command with
`UPGRADE_PHASE=seed`, applies the remaining migrations, then runs it again with
`UPGRADE_PHASE=verify`. `tests/integration/upgrade-c1-c2c6.test.ts` (skipped in the normal
run) seeds C1 data at `20261223000200` — a full demo workspace and a customer connection with
a queued job — and verifies after the C2–C6 migration that every C1 table's rows are
unchanged (digest per table), the new tables are empty, the capabilities are added, and the
job queued before the upgrade runs and reads all 12 new capabilities without touching the
existing data:

```powershell
node scripts/test-stack.mjs upgrade 20261223000200 pnpm exec vitest run --project integration tests/integration/upgrade-c1-c2c6.test.ts
```

`tests/integration/upgrade-graph-core.test.ts` does the same from the C2–C6 state: existing rows and
queued jobs stay byte for byte the same, the earlier worker is refused, and the new one runs the job
queued before the upgrade:

```powershell
node scripts/test-stack.mjs upgrade 20261224000100 pnpm exec vitest run --project integration tests/integration/upgrade-graph-core.test.ts
```

`tests/integration/upgrade-graph-audit.test.ts` runs from `20261226000100`: no row, credential or job changes, the limited
member sees all audit entries before and only their own afterwards, the new worker works on the earlier database and the
functions of the earlier worker on the new one:

```powershell
node scripts/test-stack.mjs upgrade 20261226000100 pnpm exec vitest run --project integration tests/integration/upgrade-graph-audit.test.ts
```

`tests/integration/upgrade-graph-expansion.test.ts` runs from `20261230000200`: a connected directory with its history, credentials
and jobs keeps every row, the earlier worker still works on the new database, and the next synchronization of the new worker
fills the new lists without a change event:

```powershell
node scripts/test-stack.mjs upgrade 20261230000200 pnpm exec vitest run --project integration tests/integration/upgrade-graph-expansion.test.ts
```

`tests/integration/upgrade-graph-corrections.test.ts` runs from `20261231000300`: directories whose reads with limits were recorded as complete
ones. Only their state changes; no object, job, notice or credential does, and the earlier worker gets no job:

```powershell
node scripts/test-stack.mjs upgrade 20261231000300 pnpm exec vitest run --project integration tests/integration/upgrade-graph-corrections.test.ts
```

### Isolated multi-tenant acceptance (`scripts/isolated-fixture.mjs`)

Three synthetic organizations, concurrent Worker processes, RLS through signed-in users, every
module page, direct URLs, exports, per-tenant faults, SubscriptionCostDisabled, token expiry and
revoked secrets; C2–C6 Microsoft records, forecast, alert workflow and a shared-identity
throttling wait (MT-E); a scale scenario of 10 organizations, 20 connections and 50
subscriptions with Microsoft's quota scopes, forecast recovery and the controlled Full Sync
command (SC-1..SC-6); Microsoft Graph beside Azure for five tenants, with
owners, members, permissions, federated credentials and the history, and a person with the same object id in every tenant (GR-A..GR-D). Runs on the disposable stack on an internal-only Docker network, against a
loopback mock of Entra ID, ARM and Microsoft Graph. Required for changes to tenant isolation, the shared queue,
Worker scoping or provider failure handling. Usage and guarantees: `docs/ISOLATED_TESTING.md`.

### End-to-end (`pnpm test:e2e`)

Requires a disposable stack and a production build made for it: `next build` inlines the
Supabase URL, so a build made with the developer settings would sign in and write against the
developer database. Run `node scripts/test-stack.mjs run pnpm build`, then
`node scripts/test-stack.mjs run pnpm test:e2e` (CI builds against its own labelled stack).
Playwright's global setup (`tests/e2e/support/global-setup.ts`) refuses to run unless the
database carries the disposable label with this run's token, the API serves that database (the
integration tests' check), and every Supabase URL inlined in `.next` is that stack's. It also
refuses `E2E_BASE_URL`, and an already running server is never reused. Playwright starts
`next start` on port 3100 (`E2E_PORT`).

- `landing.spec.ts`: headline and CTAs, entering the demo without an account, navigation and mobile
  menu, providers, FAQ, paused and reduced motion, the contact form and its delivery to Mailpit, metadata, no overflow from 320 to 2560 px, no
  console errors, and that every link of `/` and `/security` leads to a real place on the site.
- `demo.spec.ts`: all 19 demo pages render with no page errors and **no requests to Supabase,
  `/api` or `/app`**; client scoping; browser-local changes and reset; account-level actions
  refused; CSV export; an alert resolved in Azure that is open for the team; the details of a change;
  no horizontal overflow at 768 px and 390 px.
- `auth.spec.ts`: `/app` requires a session; generic error for wrong credentials; sign-up
  validation; first run — sign in, create an organization and a client, walk the connection steps
  to local validation (nothing is sent to Microsoft).
- `smoke.spec.ts`: health endpoint.
- `mfa.spec.ts`: first-time authenticator setup with the setup key (QR code shown), wrong
  codes refused, `/app` unreachable until verified, step-up dialog for a role change after 10
  minutes, public demo and onboarding without MFA, Settings → Security (add and remove an
  authenticator, sessions, sign out other sessions ends the other browser's access).
  All signed-in specs sign in with a TOTP code (`tests/e2e/support/sign-in.ts`).
- `access-changes.spec.ts` (CX-J-01): access taken away while pages are open. A client taken away in
  seven open tabs with details and a report, a role with fewer permissions, a removed member, sign-out
  in one tab, the next person in the same tab without a new document, tabs restored with the browser,
  five minutes without a connection (cover, print, keyboard, nothing typed is lost), and "Back" from
  the browser's own memory. The last one removes `no-store` from the answers, because Chromium keeps
  none of our pages otherwise.
- `auth-hardening.spec.ts` (Phase 6): nonce CSP on six pages with every served script carrying
  the request's nonce and no CSP or Permissions-Policy console errors; an injected script and
  event handler blocked; `no-store`, `no-referrer`, HSTS and API headers; the real Turnstile
  widget (test site key) gating sign-in; server refusal without a token; signing out one of
  three browsers; the MFA pause message without sign-out.
- `password-recovery.spec.ts`: reset request → link from Mailpit (`MAILPIT_URL`) → code step
  before the reset form; `/reset-password`, `/app` and Settings unreachable and a direct Supabase
  Auth call with the browser's session refused (`insufficient_aal`) until the code; new password
  → dashboard → sign-in with the new password still asks for the code. A reset session ended on
  the server → "expired" → **Request a new link** reaches the reset request form, not the app.

`screenshots.spec.ts` is not a test; it regenerates product screenshots
(`pnpm screenshots`).

## Negative, concurrency and partial-failure coverage (G-07)

Most defects found by the audit lived in paths the original suite never exercised:

- races between two requests;
- a provider read that fails part-way;
- a commit that fails after staging;
- a caller who loses access between a check and a write.

Every fix added a regression test for its path. Test names carry the finding ID, so
`git grep F-10 tests supabase/tests` finds the evidence.

| Category                      | What is exercised                                                                                                                                                                                                                                                                                                                                       | Tests                                                                                                                                 |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Concurrency and races         | Two owners removed or demoted at once (F-10); two consent completions (F-155); a re-claimed job and its former worker (F-501); key rotation racing a replacement or revocation (F-201); duplicate sync requests coalesced; email claims under `SKIP LOCKED` (G-03)                                                                                      | `org-admin`, `consent-binding`, `sync-fencing`, `credential-lifecycle`, `rls`; pgTAP `002`, `003`, `005`, `006`, `015`                |
| Time-of-check / time-of-use   | Member removed after the pre-check (F-242); a removed member's still-valid session (F-203); revocation during a run (F-202); lease lost mid-run (F-501)                                                                                                                                                                                                 | `credential-lifecycle`, `tenant-isolation`, `sync-fencing`                                                                            |
| Partial provider failure      | Truncated or refused inventory never deletes (F-12); one failed cost subscription is partial (F-503); incomplete Defender, Advisor, Health and Service Health results never resolve (F-188, F-14); unreadable security evidence stays unknown (F-15); capabilities an adapter lacks are `unsupported` (G-04)                                            | `read-completeness`, `cost-contract`, `service-health`, `security-evidence`, `sync-engine` › partial permissions, `provider-contract` |
| Failed commits and atomicity  | A change-event insert or commit fails, or its response is lost (F-505); a restated cost window commit fails (F-02); a lifecycle history write fails (F-508); a credential cannot be stored (F-254)                                                                                                                                                      | `transactional-snapshots`, `cost-contract`, `signal-semantics`, `credential-lifecycle`; pgTAP `007`, `008`, `009`                     |
| Missing versus zero           | HTTP 204 cost reads (F-156); settled zero days versus unreported days (F-13, F-24); missing evidence (F-07, F-153); missing values rendered as unavailable                                                                                                                                                                                              | `cost-contract`, `cost-days`, `recommendation-evidence`, `signal-semantics`; component tests                                          |
| Scale beyond API limits       | More than 1,000 rows per read for costs, groups, findings, topology, exports and budgets (F-502, F-531, F-402)                                                                                                                                                                                                                                          | `complete-reads`; pgTAP `010`                                                                                                         |
| Negative authorization        | Forged audit events (F-09); foreign budget scopes (F-20); spoofed attribution (F-270); ineligible assignees (F-243); cross-organization child rows (O-01); foreign report and inventory scopes (F-404, G-01); replayed or expired consent (F-155)                                                                                                       | `rls`, `tenant-isolation`, `scopes`, `consent-binding`; pgTAP `001`, `004`, `013`                                                     |
| Abuse limits and input bounds | Phase 6: parallel password and code guesses counted exactly, parallel rate-limit and invitation requests capped exactly, CAPTCHA refused by direct API calls; invitation guessing rate limit (F-21); organization settings bounds (F-22); connection check payload validation (G-02); outbox link and error constraints (G-03); worker arguments (G-05) | `auth-hardening`, `org-admin`, `notification-email`; pgTAP `005`, `014`, `015`, `024`; `tests/unit/worker-runtime.test.ts`            |
| Secret and error redaction    | Provider errors, network failures and unexpected exceptions never reach logs, jobs or the UI with secrets (F-240); credential forms never expose passwords (F-401)                                                                                                                                                                                      | `error-redaction`, `tests/unit/safe-errors.test.ts`, `tests/e2e/credential-forms.spec.ts`                                             |
| Read-only guard               | Every non-read request is refused before it is sent                                                                                                                                                                                                                                                                                                     | `tests/unit/azure-transport.test.ts`                                                                                                  |

## What is not automated

- **Live Microsoft Graph.** Automated tests use a synthetic service only. What was seen of the real service, and what is still
  open, is in [IDENTITY_V1_EXPANSION, section 12](./progress/IDENTITY_V1_EXPANSION.md#12-acceptance-with-the-real-tenants).
- **Live Azure.** Automated tests use fixtures and a fake reader only. Manual, owner-authorized live
  results are in [C1_C6_CLOSURE.md](./progress/C1_C6_CLOSURE.md). A live
  tenant test plan is in
  [AZURE_CONNECTION_GUIDE.md](./AZURE_CONNECTION_GUIDE.md#live-azure-integration-test-plan).
- **Visual review** beyond overflow checks. `pnpm visual-review` captures every public page
  at 1440, 1280, 768 and 390 px in both themes; a person reviews the captures. The last
  review is recorded in [VISUAL_REVIEW.md](./VISUAL_REVIEW.md) (G-08).
- **Accessibility** beyond automated rules. `tests/e2e/accessibility.spec.ts` runs axe-core
  (WCAG 2.0–2.2 A/AA, best practices, label-in-name) on 26 public pages in both themes and on
  24 signed-in pages (F-16). Automated rules do not prove conformance: keyboard-only and
  screen-reader passes are manual ([MANUAL_TESTING.md](./MANUAL_TESTING.md#8-accessibility)).
- **Load and performance.** No test runs many people at the same time. Two scale tests exist: cost summaries over a
  166,667-row year must answer every grouping within 5 s (`tests/integration/cost-summary-scale.test.ts`, F-530), and
  directories with 17,000 and 100,000 objects, 100 directories and 5,000 role assignments. The second takes about four
  minutes and runs only when asked for, on a disposable stack:

  ```powershell
  $env:GRAPH_SCALE = "1"; node scripts/test-stack.mjs run pnpm exec vitest run --project integration tests/integration/graph-scale.test.ts
  ```

- **Hosting.** The worker container image and any hosting platform (G-05) are untested.
- **Property-based and fuzz testing.** None.

## Conventions

- Never mark a requirement as verified in
  [REQUIREMENTS_TRACEABILITY.md](./REQUIREMENTS_TRACEABILITY.md) without a named, passing test.
- Integration tests, the E2E user helper and `seed:dev` refuse to run against a non-local
  Supabase URL.
- Test passwords are test-only constants; no real credentials exist anywhere in the tests.

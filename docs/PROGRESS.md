# CloudLedger V1.0 — Implementation Progress

This tracker is updated as work lands. Requirement-level evidence lives in
[REQUIREMENTS_TRACEABILITY.md](./REQUIREMENTS_TRACEABILITY.md).

| Milestone             | Scope                                                                      | Status                                                                                                                          |
| --------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| M0 Foundation         | Preflight, repository, toolchain, CI baseline, local Supabase              | Complete                                                                                                                        |
| M1 Identity & tenancy | Auth, organizations, roles, clients, RLS, security tests                   | Complete                                                                                                                        |
| M2 Cloud integration  | Provider contracts, Azure auth, wizard, encryption, sync engine            | Complete; real Azure acceptance 2026-12-22, limitations open                                                                    |
| M3 Infrastructure     | Inventory, details, projects, environments, classification, maps           | Complete                                                                                                                        |
| M4 Intelligence       | Costs, budgets, security, monitoring, changes, recommendations, governance | Complete                                                                                                                        |
| M5 Management         | Dashboard, reports, notifications, audit, settings, onboarding, auth demo  | Complete (notification emails via the worker and the local transport, G-03; production email provider configured at deployment) |
| M6 Public experience  | Landing page, public demo, dataset, tour, screenshots, SEO                 | Complete                                                                                                                        |
| M7 Quality            | Tests, security review, performance, visual QA, a11y, docs, CI             | Complete except automated accessibility (F-16), page-by-page visual review (G-08) and load testing (F-530)                      |

## Current state (2027-01-02)

- **Access taken away while a page is open (2027-01-02, CX-J-01):** an open page now notices within about 30 seconds that a role, a
  client or the membership was taken away, and removes what it had loaded from the page, its dialogs and the browser's memory, in every
  tab. Covers "Back", restored tabs, sign-out and the next person in the same tab. No migration, no change of the authorization rules.
  [How it works, its limits and tests](./progress/UI_UX_BACKLOG.md#application-wide-task-data-already-on-an-open-page-cx-j-01).
- **Corrections after the first real reads of two directories (2027-01-01):** on the same branch and draft pull request. Group members are
  complete only when no group has a limit; a request Microsoft always refused is not sent any more; Azure and Microsoft Graph connections
  with one name can be told apart; Microsoft's applications are recognized by published IDs; Connections says when a data set is incomplete.
  Tested with synthetic data. Migration `20270101000100` was applied to the development database on 2027-01-01 with its own approval.
  [Defects, corrections and limits](./progress/IDENTITY_V1_EXPANSION.md#16-corrections-after-the-first-real-reads-2027-01-01).
  Afterwards two display defects and related ones were corrected: the number of records of each data set is back in the details of a
  connection, and the state of a list no longer stands for the members, owners and permissions of its entries.
  [What each screen says](./progress/IDENTITY_V1_EXPANSION.md#17-numbers-and-completeness-on-the-screens-2027-01-01).
  The manual review with real data then led to the last corrections of wording and layout before hosting: exact texts for each
  permission, app registration and enterprise application always named apart, compact data sets, a shorter consent, technical values in
  words, and no zero for a month whose costs are not known yet.
  [All of them](./progress/IDENTITY_V1_EXPANSION.md#18-last-corrections-of-wording-and-layout-2027-01-01).

- **Identity expansion of V1 (2026-12-31):** the last planned functional expansion of V1, on the branch of the draft pull
  request. With the three existing permissions: owners, granted and requested permissions, federated credentials and direct
  group members; a history of changes; checks in Security; one simple row per service on Connections; identity information only
  with `identity.view` on every path. Migrations `20261231000100` to `20261231000300` were
  applied to the development database on 2027-01-01 with their own approval, and two directories were read once each.
  [Design, limits, evidence and acceptance](./progress/IDENTITY_V1_EXPANSION.md).

- **Corrections after the audit of Microsoft Graph usage (2026-12-30):** on the same branch and draft pull request. Search by the full
  user principal name, large numbers of affected resources, honest empty states, expired credentials that stay visible, the audit
  log limited to the reader's clients, and maintenance in small turns. Tested with synthetic data. Migrations `20261230000100` and
  `20261230000200` were applied to the development database on 2026-12-31 with their own approval, after a backup and a test
  restore.
  [Findings, evidence and limits](./progress/MICROSOFT_GRAPH_CORE_TRACEABILITY.md#20-corrections-after-the-audit-of-microsoft-graph-usage-2026-12-30).
- **Review of all modules (2026-12-29):** on the same branch and draft pull request. Every module was viewed in the browser
  and simplified: shorter texts, one state for each source, compact rows and one pagination for all lists. Counts, sorting and CSV files
  cover the complete list. Several wrong or missing numbers, names and states were corrected, among them C71-B2, B3, B6 and B7. No
  migration, permission or Microsoft request changed. Details: [UI/UX backlog](./progress/UI_UX_BACKLOG.md#status-after-the-review-of-all-modules-2026-12-29).
- **Redesign of connecting, Connections and Clients (2026-12-27):** on the same branch and draft pull request. Connecting has three
  steps instead of up to seven, starts from the client that is in view, and synchronizes only after the last action.
  Connections shows one main state for each service, with the rest under Details; a client without a connection has one action
  instead of empty numbers and tables. No permission, migration or worker rule changed. Synthetic data only.
  [Design](./progress/MICROSOFT_GRAPH_CORE_PLAN.md#312-redesign-of-connecting-and-connections),
  [checks, review and limits](./progress/MICROSOFT_GRAPH_CORE_TRACEABILITY.md#18-redesign-of-connecting-connections-and-clients-2026-12-27).
- **Client → tenant → Azure and Microsoft Graph (2026-12-26):** on the same branch and draft pull request. Connecting starts
  with the client and what to see; subscriptions are chosen before the first synchronization, and later ones need approval by
  default; Connections shows each tenant with its own Azure and Microsoft Graph state. Tested with synthetic data only. Migration
  `20261226000100` was applied to the development database on 2026-12-26 with its own approval.
  `pnpm sync:controlled --subscriptions-only` reads only the list of subscriptions, with one request
  ([how](./WORKER_OPERATIONS.md#only-the-list-of-subscriptions---subscriptions-only)).
  `pnpm worker:dev` is a development worker for one organization, for manual testing with real connections
  ([how](./WORKER_OPERATIONS.md#one-organization-pnpm-workerdev)). Open before a general worker may run on
  the development database: [test records not marked as synthetic](./KNOWN_LIMITATIONS.md#quality).
  [Design](./progress/MICROSOFT_GRAPH_CORE_PLAN.md#311-client-tenant-services-and-monitoring-scope),
  [requirements and limits](./progress/MICROSOFT_GRAPH_CORE_TRACEABILITY.md#17-client-tenant-services-and-monitoring-scope-2026-12-26).
- **Several directories of one client (2026-12-25):** on the same branch and draft pull request. Each Microsoft
  Entra directory is its own connection; Identity asks which one to show, and directories named by Azure but not connected
  are listed. Synthetic data only. Migration `20261225000300` was applied to the
  development database on 2026-12-25, after a backup, a test restore and a rehearsal on the copy.
  [Design](./progress/MICROSOFT_GRAPH_CORE_PLAN.md#310-several-directories-of-one-client),
  [requirements and limits](./progress/MICROSOFT_GRAPH_CORE_TRACEABILITY.md#16-several-directories-of-one-client-2026-12-25).
- **One or two App Registrations (GR-11, 2026-12-25):** on the same branch and draft pull request. A client can
  use one application for Azure and Microsoft Graph, also the one of an existing Azure connection, or two
  separate ones; status, data and synchronizations stay separate. New guidance in the forms and one clear
  state for each service. Synthetic data only; migration `20261225000200` was applied to the development
  database on 2026-12-25, after a backup and a test restore. [Design](./progress/MICROSOFT_GRAPH_CORE_PLAN.md#39-one-or-two-app-registrations-gr-11),
  [requirements and limits](./progress/MICROSOFT_GRAPH_CORE_TRACEABILITY.md#14-one-or-two-app-registrations-gr-11-2026-12-25).
- **Microsoft Graph Core phase 1 implemented (2026-12-25):** on `feature/microsoft-graph-core`, reviewed by an
  independent AI agent and corrected, waiting for the owner. A separate, optional, read-only connection with the customer's own application; Identity,
  names in Azure role assignments, Clients, Action Center, notices and a report. Tested with synthetic
  data; two real directories were read between 2026-12-25 and 2026-12-30. The rest of the live test (GR-02) and the release conditions are open. Migration `20261225000100` was
  applied to the development database on 2026-12-25. [Plan](./progress/MICROSOFT_GRAPH_CORE_PLAN.md),
  [requirements and gaps](./progress/MICROSOFT_GRAPH_CORE_TRACEABILITY.md),
  [guide](./ENTRA_CONNECTION_GUIDE.md).
- **C7.3 clear data states implemented (2026-12-24):** merged with PR #58. Unavailable, stale and unread data is explained in one short sentence with
  Microsoft's message under "View details"; O-2, O-3, UX-FORECAST-TEXT, C71-B1 and C71-B4 are answered,
  LIM-POLICY-ID partly; secrets inside provider configuration are recognized in more forms. Status and open
  proposals: [UI_UX_BACKLOG.md](./progress/UI_UX_BACKLOG.md#status-after-c73-2026-12-24).
- **C7.1 responsiveness implemented (2026-12-22):** on `feature/c7-1-global-responsiveness`, every page,
  dialog and report was measured at 43 screen sizes, repaired and covered by a regression suite in Chromium,
  Firefox and WebKit. Browser emulation only; no physical device was tested. Waiting for the owner's review;
  O-3 and the other C7 items stay open. Reports:
  [audit/c7-1-responsiveness](./audit/c7-1-responsiveness/00_EXECUTIVE_SUMMARY.md).
- **Business Core C1–C6 accepted (2026-12-22):** the owner accepted it as READY WITH DOCUMENTED
  NON-BLOCKING LIMITATIONS after isolated acceptance, independent verification and two controlled
  real Azure Full Syncs. Open: the Azure Portal comparison (pending), actual costs and forecast,
  and capabilities for which Microsoft returned no data. The owner approved the merge of PR #55.
  Closure: [C1_C6_CLOSURE.md](./progress/C1_C6_CLOSURE.md). The next phase was C7 (UI/UX);
  input: [UI_UX_BACKLOG.md](./progress/UI_UX_BACKLOG.md).
- **C2–C6 implemented (2026-12-21):** on `feature/c2-c6-azure-expansion`, all 13
  approved V1 Microsoft functions — Resource Graph change history, locks, RBAC role
  assignments, Cost Management forecast, subscription-level Defender plans, Azure Policy
  compliance, Monitor fired alerts (with Action Center workflow), Backup items and jobs,
  patch assessment, Service Health impacted resources and planned maintenance — are read by
  the Full Sync and shown across the 18 modules, reports, exports and the demo. Tested with
  unit, contract, guard, integration, pgTAP, an upgrade from C1, the network-isolated
  multi-tenant acceptance and Playwright. Tracker: `docs/progress/C2_C6_TRACKER.md`.
- **C1 closed (2026-12-20):** the owner accepted C1 (Azure integration and synchronization)
  and PR #54 was merged into `main`. The remaining live-provider limitations are accepted and
  open: no successful live cost ingestion or financial acceptance; no populated live Defender,
  Secure Score or Resource Health data; real Azure Identity token refresh not exercised;
  per-organization queue fairness as an observation. None is live-verified. The
  credential was rotated by the owner on 2026-12-22, before the real C2–C6 acceptance. Details:
  [C1 closure](./remediation/C1-B3.md#c1-closure).

- **V1 product contract (CBD-28, 2026-12-14):** on the C1 branch (draft PR #54), S1–S4 are
  implemented and locally tested: Microsoft Defender for Cloud and Secure Score only (CloudLedger
  checks and posture score retired and archived), Azure Advisor records only with individual,
  exact savings estimates and no total (CloudLedger rules and merge retired and archived),
  actual costs and budgets only (forecast and anomaly detection retired), no governance score,
  and documents aligned. Independent verification, CI on the final commit and live Azure
  validation (C1-B) are pending; nothing here is production-ready.
- **Core business phases (2026-12-13):** development now follows the phases C0–C10 in
  [DEVELOPMENT_FRAMEWORK.md](./DEVELOPMENT_FRAMEWORK.md). C0 is closed. C1 (Azure integration
  and synchronization) is in progress on draft PR #54: local functional acceptance (C1-A) is
  accepted as completed testing with documented findings; the completion plan is approved and
  its remediation round R1 is in progress; live Azure acceptance (C1-B) is blocked. Production readiness is tracked in the
  [release-readiness register](./DEPLOYMENT_READINESS.md#release-readiness-register).
- **Merged:** schema, RLS and grants (#1); domain engines, demo dataset, repositories (#2);
  application shell and all feature pages for `/demo` and `/app`, auth, onboarding, settings
  (#3); Azure read-only provider, credential vault, sync engine and worker (#4); connection
  wizard and credential lifecycle (#5); landing page, SEO, screenshots (#6); E2E coverage and
  responsive fixes (#7); V1.0 documentation set (#8); subscription selection (#9); audit
  remediation (#10–#37); sign-in layout and Google sign-in (#38, #39); registration and
  password UX (#40); account settings (#41); two-step verification and session security
  (#42, Phase 4); branded authentication, security and invitation emails (#43, Phase 5).
- **Test totals (2026-12-09, Phase 6):** 826 unit, 107 component, 392 pgTAP
  assertions, 333 integration and 105 E2E, all passing locally. See [TESTING.md](./TESTING.md).
- **Independent audit and remediation (2026-12):** the audit's findings and gaps are tracked
  with their evidence in
  [remediation/REMEDIATION_PROGRESS.md](./remediation/REMEDIATION_PROGRESS.md) and summarized in
  [remediation/REMEDIATION_REPORT.md](./remediation/REMEDIATION_REPORT.md). Fixes await
  independent verification. CloudLedger is **not** production-ready until that verification
  and live Azure validation are done.
- **Registration & password UX (2026-12-09, merged in #40):** confirm password, live
  requirements and strength, Terms/Privacy acceptance (drafts pending legal approval), email
  verification and recovery screens with resend limits, specific invitation outcomes. See
  [AUTH_FLOWS.md](./AUTH_FLOWS.md) and [LEGAL_REVIEW.md](./LEGAL_REVIEW.md).
- **Account & profile settings (2026-12-09, merged in #41):** name and private profile picture,
  secure email change (both addresses), password change with current-password verification
  and strength guidance, first password for Google accounts, Google linking/unlinking that
  never removes the last sign-in method, and account deletion with reauthentication and
  last-owner protection. Local Supabase now runs Storage. Security review: tokens of ended
  sessions (deleted user, signed out) are refused by the Data API and avatar Storage; Supabase
  Auth security notifications are on; the unlink guard checks the email identity. Cost
  summaries no longer depend on plan statistics to stay within the timeout (F-530
  follow-up). See
  [AUTH_FLOWS.md](./AUTH_FLOWS.md#account-settings).
- **Two-step verification & session security (Phase 4, merged in #42 on 2026-12-09; awaiting the comprehensive authentication and security audit, see [AUTH_SECURITY_AUDIT_SCOPE.md](./AUTH_SECURITY_AUDIT_SCOPE.md)):** TOTP
  (Microsoft/Google Authenticator) with QR code and setup key, second step after password and
  Google sign-in, mandatory for every role with real cloud data and enforced in RLS, RPCs,
  triggers and Storage policies; step-up within 10 minutes for connections, credentials,
  roles, members, invitations, authenticators and account deletion; session list, sign out
  other sessions or everywhere, immediate denial for revoked and downgraded sessions; security
  activity and authenticator emails; no MFA bypass (recovery: second authenticator or operator
  runbook). Platform limits documented. See [MFA_AND_SESSIONS.md](./MFA_AND_SESSIONS.md).
- **Branded emails (Phase 5, merged in #43 on 2026-12-09; awaiting the comprehensive authentication and security audit, see [AUTH_SECURITY_AUDIT_SCOPE.md](./AUTH_SECURITY_AUDIT_SCOPE.md)):** one self-contained email design (logo
  from table cells, no images or tracking, responsive, dark-mode aware) for every Supabase Auth
  email (verification, password reset, email change, reauthentication code, invite, magic link)
  and security notification (password and email changed, sign-in method linked and removed,
  authenticator added and removed), and for invitations and alert emails. Templates are
  generated from one source with expiry wording read from `config.toml`, verified by real
  delivery to Mailpit. Production SMTP, sender domain and SPF/DKIM/DMARC requirements are
  documented, not configured. See [EMAIL.md](./EMAIL.md). Fixed during manual testing:
  password reset for accounts with an authenticator now asks for the code before the new
  password (it was refused by Supabase Auth and reported as an expired session), and "Request a
  new link" restarts recovery instead of opening the dashboard.
- **Authentication hardening (Phase 6, merged in #44 on 2026-12-09; awaiting the comprehensive
  authentication and security audit; remaining manual checks deferred to Phase 7):** Cloudflare Turnstile enforced by
  Supabase Auth on sign-up, sign-in, reset, resend and OTP; per-account pause after 10 wrong
  passwords or 5 wrong codes in 15 minutes (Auth Hooks, Postgres, exact under concurrency,
  enumeration-safe, never permanent); invitation limits for every insert path; nonce CSP, HSTS,
  `no-store` on session pages, `no-referrer` on token pages, explicit cookie attributes;
  security events in Security activity; sign out one specific session; session time-box and
  inactivity limits locally. Paid-plan dependencies and residual risks documented. See
  [AUTH_HARDENING.md](./AUTH_HARDENING.md).
- **Evidence:** [REQUIREMENTS_TRACEABILITY.md](./REQUIREMENTS_TRACEABILITY.md).
- **Next:** live Azure validation with a
  dedicated test tenant (requires credentials and approval); see
  [KNOWN_LIMITATIONS.md](./KNOWN_LIMITATIONS.md).

## Environment preflight (2026-12-04)

| Tool         | Result                                                                                                      |
| ------------ | ----------------------------------------------------------------------------------------------------------- |
| Node.js      | v22.17.0                                                                                                    |
| npm          | 10.9.2                                                                                                      |
| pnpm         | Not installed globally; used through Corepack (`corepack pnpm`, pinned `pnpm@10.20.0` via `packageManager`) |
| Git          | 2.43.0                                                                                                      |
| GitHub CLI   | 2.103.3, authenticated (scopes: repo, workflow)                                                             |
| Docker       | Engine 25.0.3 (Docker Desktop)                                                                              |
| Supabase CLI | 3.1.0 (project devDependency, run through `npx`/`pnpm exec`)                                                |
| Supabase MCP | Connected, read-only; remote project has no tables or migrations yet                                        |

## Decisions log

| Date       | Decision                                                            | Rationale                                                                                                            |
| ---------- | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| 2026-12-04 | Next.js 16.4 (App Router), React 19.3, TypeScript 5.9, Tailwind 4.3 | Newest releases older than two weeks; TypeScript 7 (native) skipped until the ESLint/tooling ecosystem catches up.   |
| 2026-12-04 | `cacheComponents` disabled                                          | Almost every application route is per-user and authorization-dependent; marketing pages are static anyway.           |
| 2026-12-04 | TanStack Table 8, React Flow 12                                     | Mature majors with well-understood APIs; newer majors were released recently.                                        |
| 2026-12-04 | shadcn/ui components vendored by hand                               | The shadcn CLI could not run through `pnpm dlx` on this machine; components follow shadcn conventions on `radix-ui`. |

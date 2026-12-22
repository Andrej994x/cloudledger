# C2–C6 implementation tracker

> The persistent resume point for the C2–C6 master cycle (authorized 2026-12-20). After any
> interruption, read this file first; do not repeat completed work.

- **Branch:** `feature/c2-c6-azure-expansion` (from `main` `8e0ef62`)
- **Baseline docs:** `docs/analysis/azure-api-coverage/01`–`11` (approved; OD-AZ-01..18 as recommended)
- **Boundaries during implementation:** no real Azure or Entra requests; no dev DB migration; no
  dev Worker; no merge, deploy, Codex or V2 work. The later Codex verification, development
  migration and two real Full Syncs were each authorized separately by the owner.

## Current phase

`C2–C6` — accepted by the owner on 2026-12-22 as READY WITH DOCUMENTED NON-BLOCKING LIMITATIONS:
[closure](./C1_C6_CLOSURE.md). PR #55 waits for the owner's explicit merge approval.

## Design decisions (minor; documented deviations)

| #    | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Reason                                                                                                                    |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| D-01 | Snapshot and event records of 10 new sources share one RLS table `provider_records` (`source` discriminator, typed JSON `data` validated in TypeScript, per-permission RLS policies by source). Forecast (`cost_forecasts`) and Monitor alerts (`monitor_alerts`, with workflow and history) get their own tables                                                                                                                                                                                                                    | Reuses the C1 pattern (secure scores) without ~12 near-identical tables; financial values and workflow need typed columns |
| D-02 | Resource linkage by `resource_key` (lower-cased ARM id), not FK                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Deleted resources and resources outside inventory must still be shown (owner requirement)                                 |
| D-03 | New capabilities: `change_history`, `locks`, `rbac`, `defender_plans`, `policy`, `cost_forecast`, `monitor_alerts`, `backup_items`, `backup_jobs`, `patch_assessment`, `impacted_resources`, `maintenance` — each with its own status, freshness and coverage                                                                                                                                                                                                                                                                        | Owner §5: independently failing sources                                                                                   |
| D-04 | New narrow job kinds `changes`, `governance`, `monitoring` (retries); `cost_forecast` → `costs`, `defender_plans` → `security`                                                                                                                                                                                                                                                                                                                                                                                                       | Bounded retries re-read only the affected group                                                                           |
| D-05 | Worker contract 3 (claim functions)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | A worker built before this schema cannot claim jobs                                                                       |
| D-06 | Provider throttle waits are also recorded per **quota holder Microsoft documents** (`private.provider_quota_waits`, SHA-256 key; `resource_graph`: tenant + application id, per principal; `cost_management`: tenant, per-tenant QPU — corrected in the gap closure, I-11). A stage honours a wait recorded by **another** connection sharing the quota (its own waits stay per capability, as in C1). Within one run, a Cost Management wait from actual cost also skips the forecast (shared QPU quota). ARM limits are not shared | Owner §6 correction: connections may share a service principal; no scheduler redesign                                     |
| D-07 | New permission `monitoring.manage` (owner, admin, cloud engineer, security analyst) for alert workflow                                                                                                                                                                                                                                                                                                                                                                                                                               | Alerts need a workflow; no existing manage permission fits Monitoring                                                     |
| D-08 | Retention: change records and backup jobs follow the organization's `changes` retention (30–730 days, default 180); snapshot rows not returned for longer than that period and closed alerts likewise                                                                                                                                                                                                                                                                                                                                | OD-AZ-11; reuses `apply_retention`                                                                                        |
| D-09 | Connection check: new capabilities are recorded `unknown` ("checked during synchronization")                                                                                                                                                                                                                                                                                                                                                                                                                                         | Reader sufficiency is a live item per source; avoids extra probe requests                                                 |
| D-10 | Planned maintenance = Service Health `PlannedMaintenance` events (existing `service_health`) + their impacted resources + `maintenanceresources` `microsoft.maintenance/updates` (capability `maintenance`)                                                                                                                                                                                                                                                                                                                          | Owner: distinguish schedules, events, windows and lifecycle states                                                        |

## Checklist

### Schema

- [x] Migration `20261224000100_c2_c6_azure_expansion.sql` (tables, RLS, grants, kinds, capabilities, contract 3, retention, quota waits, permission)
- [x] Generated types
- [x] pgTAP `034_c2_c6_azure_expansion.test.sql`

### Provider layer

- [x] Transport: forecast POST path; consumption retry header
- [x] Client: Resource Graph queries; ARM list (`nextLink`) helper; forecast POST
- [x] Signals/normalizers per source + unit tests
- [x] Provider + contract methods
- [x] Probes: new capabilities `unknown`

### Engine

- [x] Stages C2 (activity n/a, change_history, locks, rbac)
- [x] Stage C3 cost_forecast
- [x] Stage C4 defender_plans
- [x] Stages C5 (policy, impacted_resources, maintenance, monitor_alerts, backup_items, backup_jobs, patch_assessment)
- [x] Identity quota waits; per-capability request and duration stats

### Data + UI

- [x] Repository (live, demo), mappers, domain types
- [x] C2 UI: Changes (Azure change history, Activity Log), Inventory typed views, Security Access, Governance Locks
- [x] C3 UI: Costs forecast, Budgets, Dashboard, Reports
- [x] C4 UI: Security Defender plans
- [x] C5 UI: Governance Policy; Monitoring alerts, Backup, Updates, impacted resources, maintenance; Action Center
- [x] C6: Dashboard, Clients, Map, Projects, Reports, Notifications, Connections, Resource detail, Settings, Audit
- [x] Demo data

### Tests and acceptance

- [x] Unit + contract + guard tests
- [x] Integration (disposable stack)
- [x] Isolated fixtures + multi-tenant acceptance (shared identity, concurrency)
- [x] Isolated Playwright functional acceptance (18 modules)
- [x] C1 → C2–C6 upgrade test
- [x] `pnpm check`, build, CI

### Docs

- [x] PRODUCT_CONTRACT, AZURE_PROVIDER_CONTRACTS, DEVELOPMENT_FRAMEWORK, PRIVACY, TESTING, PROGRESS, KNOWN_LIMITATIONS, SYNCHRONIZATION, DATABASE, ROLE_PERMISSIONS
- [x] Real Azure acceptance plan; Codex handover; final report

## Commits

| Commit    | Content                                                              |
| --------- | -------------------------------------------------------------------- |
| `4f56cef` | Azure API coverage analysis (baseline)                               |
| `de9714b` | Backend: schema, provider, engine, forecast, alerts, shared waits    |
| `469941d` | Repository and synthetic demo records                                |
| `c9a6ad5` | UI across modules, forecast, Action Center alerts                    |
| `04876c7` | Isolated acceptance, upgrade test, daily forecast, docs              |
| `f26705d` | Remaining docs, real Azure plan, Codex handover, client forecast     |
| `2b64363` | Gap closure: Map, Projects, Clients, forecast CSV, per-tenant quota  |
| `76789a3` | Scale scenario, final isolated acceptance, corrected live plan, docs |
| `f105d97` | Integration tests clear shared quota waits before each test          |
| `c86f1c3` | Tracker: final acceptance and CI results                             |
| `3af69d0` | IV-01..IV-06, PL-01, PL-02                                           |
| `371bf43` | CX-C2C6-01..03                                                       |
| `0039123` | Isolated fixture without Google Fonts; targeted SC-4 and SC-6 checks |
| `e820330` | D-1..D-4 from the first real sync                                    |

## Test results

| Date       | Suite                                                                               | Result                                                |
| ---------- | ----------------------------------------------------------------------------------- | ----------------------------------------------------- |
| 2026-12-20 | Fresh install (`test-stack reset`) and C1 → C2–C6 migration on the disposable stack | applied                                               |
| 2026-12-20 | pgTAP (34 files)                                                                    | 575/575 pass                                          |
| 2026-12-20 | Unit + UI (103 files)                                                               | 1034/1034 pass                                        |
| 2026-12-20 | Integration `c2-c6-sync.test.ts`                                                    | 10/10 pass                                            |
| 2026-12-20 | Isolated multi-tenant acceptance (MT-A..MT-E, network-isolated)                     | 13/13 pass                                            |
| 2026-12-20 | Isolated Playwright (6 users × 28 routes, exports, invitations)                     | 11/11 pass                                            |
| 2026-12-20 | Upgrade C1 (`20261223000200`) → C2–C6, data preservation                            | 3/3 pass                                              |
| 2026-12-20 | Full integration suite (disposable stack)                                           | 547/547 pass (52 files; upgrade file runs separately) |
| 2026-12-20 | pgTAP (34 files)                                                                    | 575/575 pass                                          |
| 2026-12-21 | `pnpm check` (format, lint, types, unit + UI, 105 files)                            | 1042/1042 pass                                        |
| 2026-12-21 | Integration `c2-c6-sync` after quota-scope fix and forecast recovery                | 10/10 pass                                            |
| 2026-12-21 | Isolated Vitest: MT-A..MT-E (14) + scale SC-1..SC-5 (5)                             | 19/19 pass                                            |
| 2026-12-21 | Isolated Playwright (incl. C2–C6 client, map, projects, audit, notification test)   | 12/12 pass                                            |
| 2026-12-21 | `pnpm check` (105 files)                                                            | 1042/1042 pass                                        |
| 2026-12-22 | `e820330`: unit 927, UI 167, targeted integration; CI (3 checks)                    | pass                                                  |
| 2026-12-22 | Two controlled real Full Syncs, 18 modules                                          | see the closure                                       |

## Findings and remediation

| #             | Finding                                                                                                             | Fix                                                                                                |
| ------------- | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| I-01          | Integration tests used worker contract 2 in raw SQL claims                                                          | Updated to 3 (contract bump is intended)                                                           |
| I-02          | Demo seed collided on inherited policy assignments listed per subscription                                          | Record id and key include the subscription (as the parser does)                                    |
| I-03          | A costs retry now also reads the forecast; C1 expectations named only `costs`                                       | Expectations updated; forecast skipped during an in-run Cost Management wait                       |
| I-04          | Forecast read on every Full Sync; Microsoft asks for at most one read a day                                         | Read once per subscription and UTC day; later runs keep it and say so                              |
| I-05          | Resource-group locks labelled "Not in inventory"                                                                    | Shown by name only                                                                                 |
| I-06          | Action Center alert titles repeated the target name                                                                 | Target named only when the alert has no linked resource                                            |
| I-07          | Alert notification linked to a non-existent `/action-center` route                                                  | Links to `/monitoring?tab=alerts`                                                                  |
| I-08          | Isolated reruns inherited a 900 s shared-identity wait from the previous run                                        | Test setup and teardown clear `private.provider_quota_waits`                                       |
| I-09          | Upgrade seed used C2–C6 notification categories on a C1 schema                                                      | Seed payload filtered to C1 categories (test fix only)                                             |
| I-10          | CI e2e expected the old Changes page heading "Change history"                                                       | Expectation updated to "Changes" (the page holds three separate sources)                           |
| I-11          | Cost Management waits keyed by tenant + app; Microsoft's QPU quota is per tenant                                    | Keyed by tenant for Cost Management, tenant + app for Resource Graph; pgTAP, integration, SC-4     |
| I-12          | Approved C6 mapping gaps: Map badges, Projects scoped views, Clients summary, forecast CSV                          | Implemented; isolated Playwright covers them                                                       |
| I-13          | Isolated fixtures had only Sev2 alerts, so the notification producer was never exercised                            | t1s1 alert is Sev1; MT-E checks recipients and link                                                |
| IV-01         | A Resource Graph 429 did not stop the connection's other Resource Graph reads in the run                            | In-run and cross-run wait on 429 (`throttled`), each capability keeps its status; integration test |
| IV-02         | Dashboard tiles showed 0 when the records query failed; partial coverage unmarked                                   | `tileCount`: error → Not available; "Counted from N of M connections"; unit tests                  |
| IV-03         | Map badges disappeared silently on errors or unread sources                                                         | `mapFactsNotice` in the legend; "no badge is not a statement"; unit tests                          |
| IV-04         | An empty successful forecast read was repeated every run that day                                                   | `cloud_subscriptions.forecast_read_at`; integration and pgTAP tests                                |
| IV-05         | Local e2e auth links led to port 3000 (test stack app URL)                                                          | Test stack uses `E2E_PORT` (3100) like CI; the 5 specs rerun                                       |
| IV-06         | Unsupported FINAL_REPORT annotations (token sharing, "Mailpit")                                                     | Corrected (local report)                                                                           |
| PL-01         | Live plan applied an in-place-edited migration without a freeze                                                     | SHA-256 frozen (plan P5, `tests/unit/migration-freeze.test.ts`)                                    |
| PL-02         | Controlled Full Sync invocation and follow-ups unspecified                                                          | `pnpm sync:controlled` with queue fingerprint; integration and isolated SC-6; plan §2              |
| CX-C2C6-01    | Codex: a Resource Graph 5xx with a retry delay was shared with the identity's other connections                     | Shared wait only for a 429; integration test                                                       |
| CX-C2C6-02    | Codex: a failed project/environment resource lookup left Dashboard tiles loading                                    | `scopedQueryState`: an error ends loading → Not available; UI test                                 |
| CX-C2C6-03    | Codex: a failed connections query dropped the Map's incomplete-badge notice                                         | Notice for unknown completeness; unit and hook tests                                               |
| CX-C2C6-R-01  | Codex (Low): while the connections load, the Map hides a known badge-records error                                  | Deferred to the UI/UX phase by the owner                                                           |
| D-1           | Real sync review: "No cloud connection" while connections load; endless loading or a false statement when they fail | `ConnectionsLookup` (loading, failed, ready) for all C2–C6 views; UI tests                         |
| D-2           | Real sync review: advisory end dates labelled "mitigated"                                                           | Neutral impact window end date; Microsoft's status stored as returned; unit and integration tests  |
| D-3           | Real sync review: impacted region and service lists cut at 300 characters                                           | Stored complete, no migration needed; the next complete read repairs stored rows; integration test |
| D-4           | Real sync review: a resource group scope labelled "Not in inventory"                                                | `armScopeLevel`; containers named by type; UI and unit tests                                       |
| O-1           | Event history says "Ended" while Microsoft still returns "Active"                                                   | Rule unchanged by owner decision; UI/UX phase                                                      |
| O-2           | Alerts resolved in Azure stay open in the Action Center                                                             | Rule unchanged by owner decision; UI/UX phase                                                      |
| LIM-POLICY-ID | Policy definitions are shown by id (GUID)                                                                           | Recorded in KNOWN_LIMITATIONS; later review                                                        |
| O-3           | Closure review: Microsoft report sections are left out without a message when their data cannot be loaded           | Open, non-blocking; recorded in the UI/UX backlog for an owner decision                            |

## Open uncertainties (live verification)

Two real Full Syncs answered part of the LIVE items of `docs/analysis/azure-api-coverage/10`. What
stays open, including the pending Azure Portal comparison, is listed in the
[closure](./C1_C6_CLOSURE.md#4-outstanding-live-verification).

## Continuation point

The Business Core is closed. Next: the owner's explicit merge approval for PR #55. Phase C7
(UI/UX) starts only with separate approval; its input is the [UI/UX backlog](./UI_UX_BACKLOG.md).

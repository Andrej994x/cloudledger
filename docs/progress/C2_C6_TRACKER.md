# C2–C6 implementation tracker

> The persistent resume point for the C2–C6 master cycle (authorized 2026-12-20). After any
> interruption, read this file first; do not repeat completed work.

- **Branch:** `feature/c2-c6-azure-expansion` (from `main` `8e0ef62`)
- **Baseline docs:** `docs/analysis/azure-api-coverage/01`–`11` (approved; OD-AZ-01..18 as recommended)
- **Boundaries:** no real Azure or Entra requests; no dev DB migration; no dev Worker; no merge,
  deploy, Codex or V2 work.

## Current phase

`C2–C6` — implemented; isolated acceptance complete; draft PR and CI; final report. Live items open.

## Design decisions (minor; documented deviations)

| #    | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Reason                                                                                                                    |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| D-01 | Snapshot and event records of 10 new sources share one RLS table `provider_records` (`source` discriminator, typed JSON `data` validated in TypeScript, per-permission RLS policies by source). Forecast (`cost_forecasts`) and Monitor alerts (`monitor_alerts`, with workflow and history) get their own tables                                                                                                                                                                                                                                                     | Reuses the C1 pattern (secure scores) without ~12 near-identical tables; financial values and workflow need typed columns |
| D-02 | Resource linkage by `resource_key` (lower-cased ARM id), not FK                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Deleted resources and resources outside inventory must still be shown (owner requirement)                                 |
| D-03 | New capabilities: `change_history`, `locks`, `rbac`, `defender_plans`, `policy`, `cost_forecast`, `monitor_alerts`, `backup_items`, `backup_jobs`, `patch_assessment`, `impacted_resources`, `maintenance` — each with its own status, freshness and coverage                                                                                                                                                                                                                                                                                                         | Owner §5: independently failing sources                                                                                   |
| D-04 | New narrow job kinds `changes`, `governance`, `monitoring` (retries); `cost_forecast` → `costs`, `defender_plans` → `security`                                                                                                                                                                                                                                                                                                                                                                                                                                        | Bounded retries re-read only the affected group                                                                           |
| D-05 | Worker contract 3 (claim functions)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | A worker built before this schema cannot claim jobs                                                                       |
| D-06 | Provider throttle waits are also recorded per **Microsoft principal and quota scope** (`private.provider_quota_waits`, keyed by a SHA-256 of tenant + application id; scopes `resource_graph` and `cost_management` only). A stage honours a wait recorded by **another** connection of the same principal (its own waits stay per capability, as in C1). Within one run, a Cost Management wait from actual cost also skips the forecast (shared QPU quota). Cost Management's tenant-wide quota across _different_ principals is not coordinated (known limitation) | Owner §6 correction: connections may share a service principal; no scheduler redesign                                     |
| D-07 | New permission `monitoring.manage` (owner, admin, cloud engineer, security analyst) for alert workflow                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Alerts need a workflow; no existing manage permission fits Monitoring                                                     |
| D-08 | Retention: change records and backup jobs follow the organization's `changes` retention (30–730 days, default 180); snapshot rows not returned for longer than that period and closed alerts likewise                                                                                                                                                                                                                                                                                                                                                                 | OD-AZ-11; reuses `apply_retention`                                                                                        |
| D-09 | Connection check: new capabilities are recorded `unknown` ("checked during synchronization")                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Reader sufficiency is a live item per source; avoids extra probe requests                                                 |
| D-10 | Planned maintenance = Service Health `PlannedMaintenance` events (existing `service_health`) + their impacted resources + `maintenanceresources` `microsoft.maintenance/updates` (capability `maintenance`)                                                                                                                                                                                                                                                                                                                                                           | Owner: distinguish schedules, events, windows and lifecycle states                                                        |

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

| Commit    | Content                                                           |
| --------- | ----------------------------------------------------------------- |
| `4f56cef` | Azure API coverage analysis (baseline)                            |
| `de9714b` | Backend: schema, provider, engine, forecast, alerts, shared waits |
| `469941d` | Repository and synthetic demo records                             |
| `c9a6ad5` | UI across modules, forecast, Action Center alerts                 |
| `04876c7` | Isolated acceptance, upgrade test, daily forecast, docs           |
| next      | Remaining docs, real Azure plan, Codex handover, client forecast  |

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

## Findings and remediation

| #    | Finding                                                                       | Fix                                                                          |
| ---- | ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| I-01 | Integration tests used worker contract 2 in raw SQL claims                    | Updated to 3 (contract bump is intended)                                     |
| I-02 | Demo seed collided on inherited policy assignments listed per subscription    | Record id and key include the subscription (as the parser does)              |
| I-03 | A costs retry now also reads the forecast; C1 expectations named only `costs` | Expectations updated; forecast skipped during an in-run Cost Management wait |
| I-04 | Forecast read on every Full Sync; Microsoft asks for at most one read a day   | Read once per subscription and UTC day; later runs keep it and say so        |
| I-05 | Resource-group locks labelled "Not in inventory"                              | Shown by name only                                                           |
| I-06 | Action Center alert titles repeated the target name                           | Target named only when the alert has no linked resource                      |
| I-07 | Alert notification linked to a non-existent `/action-center` route            | Links to `/monitoring?tab=alerts`                                            |
| I-08 | Isolated reruns inherited a 900 s shared-identity wait from the previous run  | Test setup and teardown clear `private.provider_quota_waits`                 |
| I-09 | Upgrade seed used C2–C6 notification categories on a C1 schema                | Seed payload filtered to C1 categories (test fix only)                       |

## Open uncertainties (live verification)

All LIVE items of `docs/analysis/azure-api-coverage/10` §1–13 stay open.

## Continuation point

All implementation, tests and docs done. Remaining: push, draft PR, CI green, final report
(`docs/progress/C2_C6_FINAL_REPORT.md`). Then stop: no merge, no live Azure.

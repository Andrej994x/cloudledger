> **REMAINING INDEPENDENT VERIFICATION — NOT STARTED.** Consolidated by Claude on 2026-12-07 after the broad parallel Codex audit was stopped at the owner's request. Each item lists where the unfinished work is recorded, what it needs, and a scope sized for **one focused Codex session at a time**. Unfinished work is not a pass.

# Verification backlog

## Operating rules for future verification sessions

- One Codex session at a time, `model_reasoning_effort="high"`, a narrow brief naming exact files, findings and evidence to reuse.
- Each session starts by reading this file, [01_FINDINGS_REGISTER.md](01_FINDINGS_REGISTER.md) and the referenced `STATUS.md`; it never re-runs work recorded as done.
- New finding IDs continue after the highest used ID in the relevant range (highest used: F-26, F-104, F-188, F-290, F-375, F-404, F-511, F-531).
- Database work only on a local disposable stack; ports verified before every command; no live Azure, hosted Supabase or deployment.
- Excluded after the OpenAI safety intervention (L-05): hand-crafted Server Action requests, forged cookies, other users' sessions, runtime probes of the consent callback and transport boundary. These stay owner-run.

Size: **S** ≈ one short session, **M** ≈ one full session, **L** = split into the listed parts.

## A. Before or alongside remediation (confirms unverified concerns that B1 will fix)

| ID | Activity | Needs | Size | Unfinished list | Notes |
|---|---|---|---|---|---|
| V-DB-1 | Execute the already written owner-run SQL/pgTAP diagnostics for F-243, F-270/F-280, F-271, O-01 and the function interleavings, with positive controls | Disposable stack | M | `sessions/s2-9/evidence/owner-run-diagnostics.sql`, `sessions/s2-8/evidence/connection-owner-diagnostic.sql`, `sessions/s2-10/evidence/owner-run-function-tests.md`, `sessions/s2-10/evidence/owner-run-lease.md`, `sessions/s2-5/REPORT.md` handoff | Turns 4 unverified concerns into confirmed/rejected. Fix the fixed invitation-hash collision noted in s2-9 first. |
| V-DB-2 | F-242 check-to-use interleaving (membership removal during credential replace/revoke/connect) | Disposable stack, mocked access check with barrier | S | `sessions/s2-4/FINDINGS.md` F-242 | Also needs your policy decision (immediate revocation or not). |

## B. After each remediation batch (regression verification)

| ID | Activity | Size |
|---|---|---|
| V-REM-1 | Independent verification of B1 fixes against each finding's acceptance criteria; re-run the original reproductions (`s2-2/s2-3/s2-4/s2-6/s4/s5` evidence) | M |
| V-REM-2 | Same for B2 (fake-transport probes in `s1b*/evidence`, `s2-6/evidence/pagination-probe.*`, `s5*/evidence/*-probe.ts`) | M |
| V-REM-3 | Same for B3 (s5-2/s5-3 worker probes, `round2/round3` unit tests) | M |
| V-REM-4 | F-08 gate review: every active rule and recommendation text has a correct Microsoft source and passes the S1a rule matrix | M |
| V-REM-5 | B5 product acceptance against the decisions taken | S |
| V-REM-6 | B6 accessibility/responsive/performance re-measurement in a correctly styled build | M |

## C. Remaining independent audit scope (unfinished when the audit stopped)

### C1. Requirements traceability (S3) — largest remaining item

| ID | Activity | Needs | Size | Unfinished list |
|---|---|---|---|---|
| V-S3a | Spec §§1–15 (274 bullets + prose), reduced method: critical §§8, 9, 11, 12, 13 in full; others 1-in-5 sample + money/credential/tenant/deletion bullets | No DB | L (split by section) | `sessions/s3a/BRIEF.md`, `S3_COMMON.md` "Reduced scope" — not started |
| V-S3b | Spec §§16–28 (348 bullets): critical §§20, 21, 28 in full | No DB | L | `sessions/s3b/BRIEF.md` — not started |
| V-S3c | Spec §§29–36 (330 bullets): critical §§30 (demo isolation), 32, 33 in full | No DB; public demo on a local port | L | `sessions/s3c/BRIEF.md` — not started |
| V-S3d | Spec §§37–50 (304 bullets): 255 rows still PENDING, 49 preliminary (§§42, 46, 48); hosting/CI/docs walkthrough (audit §§37–39); recheck the 28-case live-Azure plan | No DB | L | `sessions/s3d/STATUS.md` |

Recommendation: run V-S3 **after** B1–B3, so the matrix records post-remediation status instead of re-documenting known defects. Until then, the original specification and `02_SPECIFICATION_BULLET_INDEX.md` remain the acceptance baseline; no requirement has been dropped.

### C2. Security and authorization (S2 remainder)

| ID | Activity | Needs | Size | Unfinished list |
|---|---|---|---|---|
| V-SEC-1 | Role × operation matrix: 318 untested cells, all ordinary RPC role cases, remaining scoped FK edges, restricted-client and retained-session cases, invitation/ownership/settings races, export/report data boundaries | Disposable stack | L | `sessions/s2-3/STATUS.md`, `evidence/table-matrix.md` |
| V-SEC-2 | Per-operation (65 rows) and per-column (150 entries) contract judgments | No DB | M | `sessions/s2-8/STATUS.md`, `evidence/operation-matrix.md`, `column-matrix.md` |
| V-SEC-3 | Per-function review of 44 routines: executable test suite with fixtures and assertions | Disposable stack for execution | M | `sessions/s2-10/STATUS.md` |
| V-SEC-4 | Sensitive-output tracing (provider metadata, errors, one-time URLs → responses, DOM, notifications, logs), renderer/URL sinks, outbox deployment access | No DB | M | `sessions/s2-6/STATUS.md` items 1–3 |
| V-SEC-5 | PostgREST `.or/.not/.in`/JSON/URL filter inventory and parser/RLS tests; dynamic SQL in all 44 routines; mass assignment; outbound endpoints, redirects, links | No DB + stack for parser tests | M | `sessions/s2-6/STATUS.md` item 5 |
| V-SEC-6 | Runtime dependency advisory table (production-runtime packages only, reduced scope) and compiled Next provenance for F-263/F-264 | No DB | M | `sessions/s2-7/STATUS.md`, `BRIEF.md` "Reduced scope" |

### C3. Functional, UI and accessibility (S4 remainder; reduced scope already approved)

| ID | Activity | Needs | Size | Unfinished list |
|---|---|---|---|---|
| V-FUNC-0 | **Fix the audit build environment first:** a styled Next build that works with the `node_modules` junction (or a real install in the working copy) | — | S | `sessions/s4/STATUS.md` blocked section (L-09) |
| V-FUNC-1 | Functional flows × roles: signup/onboarding, wizard up to Azure contact, subscription selection, inventory, costs, recommendations, security, reports (all formats), audit log, member management | Disposable stack | L | `sessions/s4/STATUS.md` |
| V-FUNC-2 | States: empty, partial/unavailable, multi-currency on dashboard/inventory/costs | Disposable stack | S | same |
| V-FUNC-3 | Accessibility: axe light on every page, dark on 4 pages, keyboard sign-in/wizard/costs, zoom 200/400 % | Styled build | M | same |
| V-FUNC-4 | Responsive 375/1440 every page; 320/768/1024 on 4 pages; landing links/metadata/claims; demo interactions, reset, determinism and full network-isolation capture | Styled build | M | same |
| V-FUNC-5 | Re-run route matrix to resolve O-03 | Disposable stack | S | `sessions/s4/REPORT.md` route matrix |

Not covered by design (reduced scope): full admin/member matrix, loading/error/long-name states, full screen-reader/reduced-motion/target-size audit, other widths.

### C4. Domain engines, database and performance (S5 remainder)

| ID | Activity | Needs | Size | Unfinished list |
|---|---|---|---|---|
| V-ENG-1 | Per-type normalization and every `extractAzureRelationships` branch persisted to the map | Disposable stack | M | `sessions/s5-2/STATUS.md` |
| V-ENG-2 | Monitoring aggregation/units/freshness/time zones; change detection under failed and out-of-order snapshots; notification fan-out and dedup; audit actor attribution; retention per table | Disposable stack | L | `sessions/s5-2/STATUS.md`, `sessions/s5/STATUS.md` |
| V-ENG-3 | Post-429 recovery; multi-currency ordering, credits, large decimals; recommendation transitions under failure | Disposable stack | M | same |
| V-ENG-4 | Semantic review of every constraint in `catalog.log`; query plans for every live repository/report/worker variant; restricted/multi-client memberships | Disposable stack | M | `sessions/s5-3/STATUS.md` |
| V-ENG-5 | Performance: more routes, repeated samples, concurrent users, memory, worker sweeps > 3 workers / 500 resources | Disposable stack | M | same |
| V-ENG-6 | Map every requirement to test assertions; find tests asserting wrong behaviour (O-05 already found three) | No DB | M | same |

### C5. Azure contracts and Microsoft documentation (S1 remainder; documentation only)

| ID | Activity | Size | Unfinished list |
|---|---|---|---|
| V-AZ-1 | Per-endpoint least-privilege action/role, current stable versions, quotas, response field/fixture mapping | M | `sessions/s1b-2/STATUS.md`, `s1b-6/REPORT.md` matrix |
| V-AZ-2 | Metric specs: Redis aggregation, Load Balancer units, SQL mixed-SKU, AKS P1D vs sampling, `VipAvailability` | S | `sessions/s1b-5/STATUS.md` |
| V-AZ-3 | Advisor `savingsAmount` period/currency vs `annualSavingsAmount`; Activity Log `$select` omission of `caller`/`category`; ARG table rights and Resource Health coverage | S | same |
| V-AZ-4 | Resolve documentation conflicts (AKS node public IP, Storage TLS null semantics); portal navigation routes per rule | S | `sessions/s1a-2/STATUS.md` |

## D. Owner-run and external activities (cannot be done by an audit session)

| ID | Activity | Prerequisite |
|---|---|---|
| V-EXT-1 | Live Azure validation: base 28-case plan (`12_LIVE_AZURE_VALIDATION_PLAN.md`) plus `sessions/s3d/LIVE_AZURE_VALIDATION_PLAN.md` | B1–B4 remediated; separate written authorization; test tenant |
| V-EXT-2 | F-155 two-tenant consent substitution test | Authorized security environment with two test tenants |
| V-EXT-3 | `corepack pnpm audit --json` and `--prod --json` on the audited lockfile (SHA-256 in `sessions/s2-7/STATUS.md`) | Approved networked machine |
| V-EXT-4 | Hosted GitHub review: branch protection, PR history, Actions runs and artifacts for the audited commit | Repository owner access |
| V-EXT-5 | F-241 spreadsheet matrix (applications, versions, locales, save/reopen) | Spreadsheet applications |
| V-EXT-6 | Session expiry/refresh browser protocol (`sessions/s2-6/REPORT.md`) and Server Action negative tests in an authorized environment | Disposable stack; owner-run |
| V-EXT-7 | §48 attestations (no deployment, purchases or paid services during development) | Owner account records |
| V-EXT-8 | Microsoft sign-in (R9.4) and production email delivery once configured | External identity/email provider |

## Suggested sequence

1. *(Optional, recommended)* V-DB-1 and V-DB-2 — confirm the unverified B1 concerns before B1 is implemented.
2. Remediate B1 → V-REM-1 → B2 → V-REM-2 → B3 → V-REM-3 → B4 → V-REM-4.
3. V-FUNC-0, then C3 and C4 items one at a time (they now test remediated code).
4. C1 requirements traceability per section group, then B5 decisions and V-REM-5.
5. B6 and V-REM-6; C2 remainder; C5.
6. External items (D) when their prerequisites are met; V-EXT-1 last.

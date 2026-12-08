# Remediation report

Consolidated report of the remediation phase that followed the independent audit of commit `0878430`
(`docs/audit/consolidated/00–03`). Period: 2026-12-07 to 2026-12-08. All implementation was done by Claude Code.
No Codex session was used.

> **This is not a release statement.** None of the fixes below is independently verified. The application is
> **not** declared production-ready. That requires two things: the independent verification listed in
> [Remaining verification backlog](#remaining-verification-backlog), and real Azure validation (V-EXT-1).
> The version stays `1.0.0-rc.1`. No V1.0.0 release was made.

The per-finding record is [`REMEDIATION_PROGRESS.md`](./REMEDIATION_PROGRESS.md). For every finding it gives the root
cause, the fix, changed files, regression tests, the PR, CI, and the verification still open. This report summarizes
that record and does not replace it.

## Constraints observed

- **Tools and environments**
  - No Codex sessions.
  - No real Azure connection.
  - No hosted Supabase changes.
  - No deployment.
  - No purchases or subscription changes.
- **Databases**
  - All database work ran on the disposable stack `cloudledger-audit` (API 55321, DB 55322).
  - The developer database (54321/54322) was never reset.
- **Scope**
  - No feature was removed and no requirement was reduced (owner decision B5).
  - All 20 security rules were kept active (owner decision B4).
  - No test was disabled, no error was suppressed and no security policy was weakened.
- **Audit material**
  - Finding IDs and the original audit evidence are unchanged.
  - Remediation evidence is added under `docs/remediation/evidence/`.
- **Merging**
  - Every change went through a focused branch and PR.
  - Each PR was merged only after all three GitHub CI jobs passed on its head commit.

## Status of every finding

Status counts, from `REMEDIATION_PROGRESS.md` on `main` after PR #34:

| Category                        | Rows | Awaiting Independent Verification | Blocked | Duplicate |
| ------------------------------- | ---: | --------------------------------: | ------: | --------: |
| Findings (F-xx)                 |   77 |                                72 |       2 |         3 |
| Observations (O-01…O-06)        |    6 |                                 6 |       0 |         0 |
| Requirement gaps (G-01…G-08)    |    8 |                                 8 |       0 |         0 |
| Found during remediation (N-xx) |    5 |                                 5 |       0 |         0 |

- **Findings.** The 77 rows are 74 unique findings plus 3 duplicates:
  - F-280 → F-270
  - F-290 → F-501
  - F-507 → F-153

  The 74 unique findings are 67 confirmed defects, 6 unverified concerns (all investigated, see below) and the
  F-08 release gate.
  - By original severity: 36 High (including one "potential" and one "consolidated"), 32 Medium, 5 Low, and the
    F-08 gate.
  - All 67 confirmed defects are fixed and merged.
  - Every row is **Awaiting Independent Verification**, except the two **Blocked** rows.
- **Blocked.**
  - **F-263** (Medium) and **F-264** (Low): the vulnerable `ws` and `picomatch` copies are bundled inside Next.js
    itself, and no released Next.js version ships patched copies.
  - Mitigation: PR #16 enforces a boundary that keeps both packages off reachable paths in the supported
    configuration, and `tests/unit/dependency-boundaries.test.ts` guards that boundary.
  - Resolution needs a vendor fix.
- **No finding** is in Pending, In Progress, Fixed by Claude or Tested Locally.

### Per batch

| Batch | Scope                                                                         | Findings                                                                                                                                         | PRs     |
| ----- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------- |
| B1    | Tenant isolation, credentials, sync fencing, authorization, security boundary | 23 unique F (F-09, F-10, F-20…F-22, F-155, F-201…F-203, F-240…F-243, F-253…F-255, F-263, F-264, F-270, F-271, F-401, F-403, F-501), O-01, O-02 | #10–#17 |
| B2    | Provider-read completeness, atomic snapshots, cost ingestion, signal history  | 16 F (F-01, F-02, F-03, F-07, F-12, F-150…F-152, F-156, F-185, F-186, F-188, F-256, F-503…F-505), O-06                                           | #18–#21 |
| B3    | Complete reads past the row cap, explainable savings, per-currency costs      | 15 unique F (F-06, F-13, F-24, F-153, F-154, F-170, F-187, F-402, F-502, F-506, F-508…F-511, F-531), O-05                                        | #21–#24 |
| B4    | Security rules: Microsoft sources, evidence, Unknown on missing evidence      | F-08 gate, F-04, F-05, F-11, F-15, F-19, F-25, F-26, F-101…F-104                                                                                 | #25     |
| B5    | Agreed functionality and gaps                                                 | F-14, F-17, F-18, F-375, F-404, G-01…G-07                                                                                                        | #26–#33 |
| B6    | Accessibility, responsive layout, cost summary at scale, visual review        | F-16, F-23, F-530, O-03, O-04, G-08                                                                                                              | #34     |

### Owner decisions applied

| Decision | How it was applied                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F-242    | Credential replace, revoke and connect re-check authorization inside the same transaction that writes. Removal or revocation blocks an in-flight mutation (42501).                                                                                                                                                                                                                                                                                                                  |
| B4       | All 20 rules stay active. Each rule is re-derived from Microsoft Learn or a built-in Azure Policy definition. Each rule records its sources and verification date, and the evidence it reads and how absence is treated. Missing evidence gives **Unknown**, never Pass or Fail. Each rule is documented in `docs/SECURITY_RULES.md`. A rule is not to be treated as verified until V-REM-4 has re-checked it against those Microsoft sources and the audit's rule matrix. |
| B5       | Everything originally agreed was implemented without reducing scope:<br>- subscription/project/environment scopes (G-01)<br>- per-capability connection check (G-02)<br>- notification email delivery (G-03)<br>- provider-neutral sync engine (G-04)<br>- worker health and bounded runs (G-05)<br>- Service Health ingestion (F-14)<br>- inventory column selection and saved views (F-17)<br>- map collapse and full screen (F-18)<br>Hosting stays deferred: G-05 adds the runbook, health endpoint and container definition, but nothing is deployed.            |

## Unverified concerns (V-DB-1, V-DB-2)

All six were run on the disposable stack, each with a positive control. Evidence is in `docs/remediation/evidence/v-db-1/`
and `v-db-2/`.

| ID            | Result                                                                                                                                                                                            | Fixed in |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| F-242         | **Confirmed.** A manager removed between the access check and the write could still replace the ciphertext. The fixed writer rejects the same interleaving.                                       | #11      |
| F-243         | **Confirmed.** Findings and recommendations could be assigned to non-members.                                                                                                                     | #12      |
| F-263, F-264  | **Confirmed upstream.** They are not reachable in the supported production configuration (Node ≥ 22 has a native `WebSocket`; no image or proxy patterns reach `picomatch`). Blocked on a vendor fix. | #16      |
| F-270 (F-280) | **Confirmed.** Actor columns accepted non-members.                                                                                                                                                | #12      |
| F-271         | **Confirmed.** An owner could forge connection status and timestamps.                                                                                                                             | #12      |

O-01 (cross-organization parent references, privileged writers only) was confirmed in the same run and fixed in #12.

## Observations and gaps

| ID   | Outcome                                                                                                                                                                                                                                                                                                                                       | PR       |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| O-01 | Confirmed. Composite organization and parent foreign keys were added. Existing mismatches were repaired.                                                                                                                                                                                                                                      | #12      |
| O-02 | Confirmed at the mocked boundary. Proxy redirects now carry refreshed session cookies. A live session-refresh check remains (V-EXT-6).                                                                                                                                                                                                       | #14      |
| O-03 | Partly confirmed. The audit-log page had no heading for roles that cannot view it; this is fixed. Restricted-client routes were **not reproduced**: all 33 role × route cells render. The audit's unresolved cells came from its unstyled build and timeouts.                                                                                | #34      |
| O-04 | **Not reproduced.** The audit's exact sequence was replayed on the dev server, styled and with CSS blocked: 0 warnings. The audit environment was unstyled (L-09). Only evidence was added; no code change was needed.                                                                                                                     | #34      |
| O-05 | Confirmed. Tests that asserted the defects were rewritten to assert the correct behaviour, not deleted.                                                                                                                                                                                                                                      | #23, #24 |
| O-06 | Confirmed. The 200-resource metric cap is no longer silent: coverage is reported as partial and the rest is collected on the next run.                                                                                                                                                                                                       | #18      |
| G-01 | Implemented: scope by subscription, project and environment on every page, in reports and on the map.                                                                                                                                                                                                                                        | #27      |
| G-02 | Implemented: a read-only check of each capability when connecting.                                                                                                                                                                                                                                                                           | #29      |
| G-03 | Implemented through the provider-independent email transport. Production email delivery needs an email provider (V-EXT-8).                                                                                                                                                                                                                   | #30      |
| G-04 | Implemented: a provider-neutral sync engine contract.                                                                                                                                                                                                                                                                                        | #31      |
| G-05 | Implemented: the worker health endpoint, bounded runs, `Dockerfile.worker` and `docs/WORKER_OPERATIONS.md`. Not deployed.                                                                                                                                                                                                                    | #32      |
| G-06 | Implemented: traceability reconciled with the audit. Every Verified row cites a test. `tests/unit/docs-claims.test.ts` enforces the documentation claims.                                                                                                                                                                                    | #33      |
| G-07 | Implemented: negative, concurrency, partial-failure and time-of-check/time-of-use tests for each remediated defect; depth is catalogued in `docs/TESTING.md`.                                                                                                                                                                                | #33      |
| G-08 | Implemented: `pnpm visual-review` and the reviewed record `docs/VISUAL_REVIEW.md`, covering 21 pages × 4 widths × 2 themes. Two defects (V-1, V-3) were fixed. The phone map overview (V-2) is an accepted limitation. This is a developer review, not an independent one.                                                                    | #34      |

## Found during remediation (N-01…N-05)

| ID   | What                                                                                                                         | Outcome                                       |
| ---- | ---------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| N-01 | Finding and recommendation dedupe keys were not client-scoped. The same Azure resource under two clients collided.          | Fixed in #25                                  |
| N-02 | Lifecycle history was recorded twice (by the trigger and by the worker).                                                     | Fixed in #21                                  |
| N-03 | Live notification links were prefixed twice.                                                                                 | Fixed in #30                                  |
| N-04 | A CI flake from a query without `ORDER BY` in a test helper.                                                                 | Test fixed in #32; not a product defect       |
| N-05 | A CI flake at midnight UTC in a cost test's dates.                                                                           | Test fixed in #33; not a product defect       |

## Pull requests and CI

25 PRs (#10–#34). All are merged, and each merge followed a green run of all three CI jobs on the PR's head commit:

- lint, types, unit tests and build;
- migrations, RLS, integration and E2E tests;
- secret and dependency scanning.

Every CI failure during remediation is listed below. None was resolved by retrying, skipping a test or weakening a check.

- **PR runs that failed before merge.** Each was fixed by a new commit, and the merged head was green.
  - **#11:** `supabase db lint --fail-on warning` flagged a variable that was never read in the new `private.lock_manageable_connection`. The function was corrected.
  - **#27:** the G-01 E2E test found the Environment column by its position. Selecting a client hides the Client
    column, so the position shifted. The test now finds the column by its header.
  - **#32:** N-04.
  - **#33:** N-05.
- **Runs on `main` after a merge.** Three runs failed (after #25, #28 and #30) at "Start local Supabase", before any
  test ran: the runner reported "failed to set up container networking". This is a GitHub runner infrastructure error.
  - The same commits had passed the full CI on their PRs.
  - The next run on `main` passed each time.
  - Every other run on `main` in the period passed, including the one for the final merge, `22e6a9d`.
- **Cancelled runs.** These were superseded by a newer push to the same branch.

| PR  | Title                                                                                        |
| --- | -------------------------------------------------------------------------------------------- |
| #10 | fix(sync): fence sync jobs by claim generation (F-501, F-253, F-202)                         |
| #11 | fix(credentials): transactional, re-authorized credential lifecycle (F-201, F-242, F-254, F-255) |
| #12 | fix(db): tenant isolation and actor binding (B1-W3)                                          |
| #13 | fix(db): owner race, validated settings, rate-limited invitation failures (B1-W4)            |
| #14 | fix(security): credential forms, error redaction, CSV guard, session cookies (B1-W5)         |
| #15 | fix(reports): record report generation before showing or exporting it (B1-W6)               |
| #16 | B1-W7: enforce the boundary around Next's bundled ws and picomatch (F-263, F-264)            |
| #17 | B1-W8: bind consent connections only to a verified Microsoft tenant (F-155)                  |
| #18 | B2-W1: completeness model for provider reads                                                 |
| #19 | B2-W2: atomic inventory snapshots and change history (F-505)                                 |
| #20 | B2-W3: cost ingestion contract                                                               |
| #21 | B2-W4/W5: provider signal semantics and atomic lifecycle history                             |
| #22 | B3-W1: complete reads beyond the 1,000-row Data API cap (F-502, F-531, F-402)                |
| #23 | B3-W2: explainable savings, per-currency costs, evidence-gated retirement                    |
| #24 | fix(costs): confirmed zero vs unknown cost days; exact demo sums (F-13, F-24, F-511, O-05)   |
| #25 | fix(security): evidence-based rules, unknown on missing evidence, posture provenance (B4)    |
| #26 | B5-W1: Azure Service Health ingestion; qualified demo hosting cost (F-14, F-375)             |
| #27 | B5-W2: subscription/project/environment scopes across pages, reports and map (G-01, F-404, F-18) |
| #28 | feat(inventory): column selection and saved views (F-17)                                     |
| #29 | feat(connections): read-only per-capability check when connecting (G-02)                     |
| #30 | feat(notifications): deliver notification emails through the email transport (G-03, N-03)    |
| #31 | G-04: provider-neutral sync engine contract                                                  |
| #32 | G-05: worker health endpoint, bounded runs and hosting runbook                               |
| #33 | docs: reconcile traceability with the audit and catalogue test depth (G-06, G-07)            |
| #34 | B6: accessibility, phone header, cost summary scale and visual review (F-16, F-23, F-530, O-03, O-04, G-08) |

Overall change from the audited commit to `main` after #34:

- 265 files changed (+26,992, −2,697);
- 18 new migrations;
- 15 new pgTAP files;
- 22 new integration test files;
- 29 new unit/UI test files;
- 6 new E2E specs.

## Regression results

Final full regression on `main` at `22e6a9d` (the merge of #34), 2026-12-08. The disposable stack was used for every
suite that needs a database.

| Suite                                  | Result                                                                                                    |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Format, lint, types                    | Pass                                                                                                      |
| Unit and UI (Vitest)                   | 659/659 in 52 files (unit and component projects)                                                                                                |
| Migrations                             | All 26 applied to the disposable stack; `supabase db lint` clean; generated types current                  |
| pgTAP (RLS, grants, functions)         | 137/137 in 16 files                                                                                       |
| Integration (Vitest, real Postgres)    | 262/262 in 28 files                                                                                       |
| E2E (Playwright, production build)     | 78/78 in 9 specs, including axe on every demo page in both themes and on 19 signed-in pages, the responsive matrix and the role matrix                                                                                              |
| Secret and dependency scanning         | Pass in CI on every PR (gitleaks, `pnpm audit`)                                                           |

Per-batch focused regression results are recorded per finding in the tracker.

## Updated documentation

- **New**
  - `docs/SECURITY_RULES.md`: per-rule Microsoft sources, evidence and Unknown semantics.
  - `docs/WORKER_OPERATIONS.md`: hosting models, health, scaling, monitoring.
  - `docs/VISUAL_REVIEW.md`: R41.
  - `docs/remediation/REMEDIATION_PROGRESS.md` and this report.
- **Updated**
  - `README.md`
  - `ARCHITECTURE.md`
  - `AZURE_CONNECTION_GUIDE.md`
  - `CLOUD_PROVIDER_EXTENSION_GUIDE.md`
  - `COST_MANAGEMENT.md`
  - `DATABASE.md`
  - `DEMO_MODE.md`
  - `DEPLOYMENT_READINESS.md`
  - `KNOWN_LIMITATIONS.md`
  - `LOCAL_DEVELOPMENT.md`
  - `PROGRESS.md`
  - `REQUIREMENTS_TRACEABILITY.md`: reconciled with the audit; no row cites "Verified" without a test.
  - `SECURITY.md`: F-155 limitation and the F-263/F-264 boundary.
  - `SYNCHRONIZATION.md`
  - `TESTING.md`
- **Unchanged:** the audit's own documents under `docs/audit/` (evidence preserved).

## Remaining verification backlog

Defined in `docs/audit/consolidated/03_VERIFICATION_BACKLOG.md`. Nothing below has been done; every item needs an
independent reviewer or the owner.

| Item                    | What                                                                                                                                                                                                                                                                                  | Covers                            |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| V-REM-1                 | Independent verification of B1 against each finding's acceptance criteria; re-run the original reproductions                                                                                                                                                                          | 27 rows                           |
| V-REM-2                 | Same for B2                                                                                                                                                                                                                                                                           | 17 rows                           |
| V-REM-3                 | Same for B3                                                                                                                                                                                                                                                                           | 17 rows                           |
| V-REM-4                 | F-08 gate: every rule and recommendation text against its Microsoft source and the S1a rule matrix                                                                                                                                                                                    | 12 rows                           |
| V-REM-5                 | B5 product acceptance                                                                                                                                                                                                                                                                 | 12 rows                           |
| V-REM-6                 | B6 accessibility, responsive and performance re-measurement in a styled build                                                                                                                                                                                                         | 6 rows                            |
| V-S3a…d                 | Remaining requirements traceability (spec §§1–50)                                                                                                                                                                                                                                     | Audit scope not finished          |
| V-SEC-1…6               | Remaining security scope: role × operation matrix, contracts, routines, sensitive output, filters, dependency provenance                                                                                                                                                              | Audit scope not finished          |
| V-FUNC-0…5, V-ENG-1…6   | Remaining functional, UI, engine and performance scope                                                                                                                                                                                                                               | Audit scope not finished          |
| V-AZ-1…4                | Azure contract and documentation review                                                                                                                                                                                                                                               | Audit scope not finished          |
| V-EXT-1                 | **Live Azure validation** (28-case plan). Requires separate written authorization and a test tenant                                                                                                                                                                                  | F-01, F-02, F-03, F-155 and others |
| V-EXT-2                 | F-155 two-tenant consent-substitution test                                                                                                                                                                                                                                            | F-155                             |
| V-EXT-3…8               | `pnpm audit` on the audited lockfile, GitHub owner review (branch protection), F-241 spreadsheet matrix, session refresh, §48 attestations, Microsoft sign-in and production email                                                                                                    | Owner-run                         |

## Blockers and limitations

| Item                                    | Kind                     | Detail                                                                                                                                                                                                                                                 |
| --------------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| F-263, F-264                            | Vendor                   | Patched `ws`/`picomatch` are not bundled in any released Next.js. The boundary is enforced by tests. Upgrade Next.js when a release ships them.                                                                                                       |
| Independent verification                | Process                  | Codex was excluded from this phase, so no finding can be classified as independently verified.                                                                                                                                                          |
| Live Azure validation (V-EXT-1, V-EXT-2) | External access          | No real Azure connection was allowed. Provider behaviour is verified only against documented contracts and test doubles in `tests/`.                                                                                                                  |
| F-155 recorded limitation               | Design (documented)      | Subscription access that a client tenant grants to the shared application after consent is synchronized without a new approval. Documented in `docs/SECURITY.md` §6.                                                                                  |
| Hosting                                 | Deferred by owner        | Production hosting and deployment are out of scope. G-05 provides the runbook and artefacts only.                                                                                                                                                      |
| Production email, Microsoft sign-in     | External provider        | The code paths exist. Delivery through a real provider needs configuration and an account (V-EXT-8).                                                                                                                                                   |
| Branch protection on `main`             | Owner setting            | Not changed. Review is part of V-EXT-4.                                                                                                                                                                                                                |
| V-2 phone map overview                  | Accepted limitation      | At 390 px the fitted overview is too small to read. Zoom, full screen, filters and the Relationships table remain available. See `docs/VISUAL_REVIEW.md`.                                                                                             |

No product decision is pending. The next step is the owner's: approve the remediation outcome, and schedule independent
verification (V-REM-1…6) and live Azure validation.

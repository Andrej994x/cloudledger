# Remediation progress

Source of truth for scope: `docs/audit/consolidated/00–03` (audited commit `0878430`). Every finding ID, observation and gap
from the consolidated register is listed once, under the batch it was assigned to. Finding IDs and the original audit
evidence are preserved unchanged.

**No item here is independently verified.** "Fixed by Claude" / "Tested Locally" mean that Claude implemented the fix and
ran the regression tests on a disposable local database; independent verification (V-REM-1…6 in
`docs/audit/consolidated/03_VERIFICATION_BACKLOG.md`) is still required. Real Azure validation (V-EXT-1) has not happened.

Statuses: Pending · In Progress · Fixed by Claude · Tested Locally · Blocked · Awaiting Independent Verification.
Once a fix is merged with green CI its status becomes **Awaiting Independent Verification**.

Environment: disposable Supabase stack `cloudledger-audit` (API 55321, DB 55322). The developer database (54321/54322)
is never reset. No Codex, no real Azure, no hosted Supabase, no deployment.

## Unverified-concern investigation (V-DB-1 / V-DB-2)

| ID | Result | Evidence |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| F-243 | **Confirmed.** An owner assigned a finding and a recommendation to a user who is not a member of the organization; positive control with an eligible member succeeded. | `evidence/v-db-1/01-attribution-assignment.{sql,log}` |
| F-270 (F-280) | **Confirmed.** `governance_policies.updated_by` accepted a non-member; an invitation row accepted a foreign `accepted_by`. | same |
| F-271 | **Confirmed.** An owner inserted a connection with forged `status_message`, credential/validation timestamps and `created_at`/`updated_at`; a viewer was denied by RLS. | `evidence/v-db-1/02-connection-metadata.{sql,log}` |
| O-01 | **Confirmed** (privileged writers only). `sync_job_events`, `resource_changes` and `budget_alerts` accept a parent from another organization via INSERT and UPDATE. | `evidence/v-db-1/03-parent-scope-insert.{sql,log}`, `01b-budget-alert.sql` |
| F-242 | **Confirmed.** Replaying the check-to-use interleaving against the pre-fix writer (verbatim body of `store_connection_credential`): the manager passes `can_manage_connection`, is removed, and the service-role write still replaces the ciphertext. The fixed `replace_connection_credential` rejects the same interleaving with 42501. Policy (owner decision): removal must block in-flight mutations. | `evidence/v-db-2/f242-check-to-use.{sql,log}` |
| F-263, F-264 | Pending — upstream/bundled dependency provenance, checked in B1-W7. | — |

## B1

| ID | Title | Orig. severity | Audit classification | Status | Fix summary | Changed files | Regression tests | PR | CI | Remaining independent verification |
| ----- | --------------------------------------------------------------------------------------------------------------- | ---------------- | -------------------------------------------------------------- | ----------------------------------- | ----------- | ------------- | ---------------- | --- | --- | ---------------------------------- |
| F-09 | Members can forge selected audit events | Medium | Confirmed | Awaiting Independent Verification | `record_audit_event` dropped: every event is written by its operation (credential/consent functions, report and subscription triggers); consent validation audit moved into `complete_consent_connection` | `supabase/migrations/20261207000300_tenant_isolation.sql`, `src/app/api/azure/consent/callback/route.ts` | `tests/integration/rls.test.ts` (members cannot write events), `supabase/tests/database/004_tenant_isolation.test.sql` | #12 (merged) | Pass | V-REM-1 |
| F-10 | Concurrent last-owner race leaves organization ownerless | High | Confirmed | Tested Locally | Owner removals/demotions take a per-organization transaction-scoped advisory lock in `guard_membership_change` before counting the remaining owners, so a concurrent change is serialized and sees the committed result | `supabase/migrations/20261207000400_org_admin.sql`; `tests/integration/helpers.ts` (`rawDb`); `package.json` (dev: `postgres`); CI env `SUPABASE_DB_URL` | `tests/integration/org-admin.test.ts` › F-10 (deterministic interleaving: second transaction blocks, then 23514; demotion+removal; concurrent API self-removal); pgTAP `005_org_admin`. Negative control: pre-fix function → both interleaving tests fail | B1-W4 (pending) | — | V-REM-1 |
| F-20 | Environment budgets accept cross-tenant scope references | High | Confirmed | Awaiting Independent Verification | Mutually exclusive budget scopes (subscription/project only with a client, environment without subscription/project), so the tenant-aware composite FKs always apply; existing mixed rows repaired | `supabase/migrations/20261207000300_tenant_isolation.sql` | `tests/integration/tenant-isolation.test.ts` (7 invalid incl. the original reproduction, 6 valid), `supabase/tests/database/004_tenant_isolation.test.sql` | #12 (merged) | Pass | V-REM-1 |
| F-21 | Failed invitation attempts do not count against the rate limit | Medium | Confirmed | Tested Locally | `accept_invitation` returns `(outcome, organization_id)` (`accepted`/`invalid`/`wrong_account`/`rate_limited`) instead of raising after the rate-limit hit, so failed attempts commit their hit; identity and replay checks unchanged; app maps outcomes to the same messages | `supabase/migrations/20261207000400_org_admin.sql`; `src/server/actions.ts`; `src/types/database.ts` | `tests/integration/org-admin.test.ts` › F-21 (25 invalid guesses → 20 invalid then rate_limited, persisted hits ≥ 25, valid token then also limited; other account accepts; wrong account; replay; session required); updated `rls.test.ts`, `live-admin.test.ts`; pgTAP `005_org_admin` | B1-W4 (pending) | — | V-REM-1 |
| F-22 | One tenant can abort global retention/scheduler via settings | High | Confirmed | Tested Locally | `organizations_settings_valid` CHECK (`private.valid_org_settings`, bounds = settings form); existing invalid values repaired to column defaults; non-raising accessor `private.org_setting_int`; `apply_retention` isolates each organization (subtransaction, skips unreadable settings, returns `failed_organizations`); `enqueue_scheduled_syncs` falls back to 24 h; worker logs skipped organizations | `supabase/migrations/20261207000400_org_admin.sql`; `src/lib/sync/worker.ts` | `tests/integration/org-admin.test.ts` › 13 malformed shapes rejected, valid bounds accepted, pre-existing bad tenant does not block retention/scheduling of another (rolled-back transaction); `tests/unit/worker-maintenance.test.ts`; pgTAP `005_org_admin`. Negative control: pre-fix functions → isolation test fails | B1-W4 (pending) | — | V-REM-1 |
| F-155 | Admin-consent callback binds a browser-supplied Azure tenant without proving authority over it | High | Confirmed (mocked boundary; cross-tenant read not live-tested) | Pending | — | — | — | — | — | V-REM-1 |
| F-201 | Stale key rotation overwrites a replacement or restores a revoked credential | High | Confirmed | Awaiting Independent Verification | Credentials carry a never-reused revision (global sequence); rotation is a compare-and-swap (`rotate_connection_credential`) that skips replaced/revoked credentials and never touches expiry; the rotation script reports skipped records | `supabase/migrations/20261207000200_credential_lifecycle.sql`, `src/server/connection-actions.ts`, `src/lib/encryption/vault.ts`, `scripts/rotate-credentials.ts` | `tests/integration/credential-lifecycle.test.ts` (rotation: 4), `supabase/tests/database/003_credential_lifecycle.test.sql` | #11 (merged) | Pass | V-REM-1 |
| F-202 | Running sync reactivates a revoked connection | High | Confirmed | Awaiting Independent Verification | Estate writes of a job whose connection is disabled are rejected (PT410); the worker never moves a connection out of `disabled`; the job records its own failure | `supabase/migrations/20261207000100_sync_job_fencing.sql`, `src/lib/sync/worker.ts`, `src/lib/sync/engine.ts`, `src/lib/supabase/admin.ts`, `scripts/worker.ts` | `supabase/tests/database/002_sync_fencing.test.sql` (14), `tests/integration/sync-fencing.test.ts` (5) | #10 (merged) | Pass | V-REM-1 |
| F-203 | Former members keep reading/deleting their org-scoped saved views and preferences | High | Confirmed | Awaiting Independent Verification | SELECT/DELETE of saved views and SELECT/UPDATE of notification preferences require current membership; removing a member deletes their per-org state | `supabase/migrations/20261207000300_tenant_isolation.sql` | `tests/integration/tenant-isolation.test.ts` (same session before/after removal, other member, re-invitation) | #12 (merged) | Pass | V-REM-1 |
| F-240 | Provider/worker errors reach logs, job events and connection status unsanitized | High | Confirmed (synthetic canary) | Pending | — | — | — | — | — | V-REM-1 |
| F-241 | CSV formula guard omits line-feed and full-width prefixes | Medium | Confirmed (bytes); spreadsheet execution unverified | Pending | — | — | — | — | — | V-REM-1 |
| F-253 | Worker periodic heartbeat request is never executed | High | Confirmed | Awaiting Independent Verification | Heartbeat is an awaited loop that actually executes (the `void` builder was never sent), matches the claim generation and aborts the run on 0 rows | `supabase/migrations/20261207000100_sync_job_fencing.sql`, `src/lib/sync/worker.ts`, `src/lib/sync/engine.ts`, `src/lib/supabase/admin.ts`, `scripts/worker.ts` | `supabase/tests/database/002_sync_fencing.test.sql` (14), `tests/integration/sync-fencing.test.ts` (5) | #10 (merged) | Pass | V-REM-1 |
| F-254 | Connection actions report success/clean-up despite failed DB writes | Medium | Confirmed (mocked) | Awaiting Independent Verification | Connect, replace and revoke are each one transaction including status and audit; revoke also cancels queued/running jobs; actions report the actual result ("Nothing was saved", "previous credential is unchanged", "Nothing was changed") | `supabase/migrations/20261207000200_credential_lifecycle.sql`, `src/server/connection-actions.ts`, `src/lib/encryption/vault.ts`, `scripts/rotate-credentials.ts` | `tests/integration/credential-lifecycle.test.ts` (atomic connect/revoke/replace), `tests/unit/credential-actions.test.ts` (6) | #11 (merged) | Pass | V-REM-1 |
| F-255 | Failed demo seeding can leave a partially populated workspace | Medium | Confirmed (mocked) | Awaiting Independent Verification | Demo seeding is one transactional function `seed_demo_workspace` (all rows or none; rows must belong to the demo org; owner re-checked); cleanup of the empty organization is verified and a failed cleanup is reported to the user | `supabase/migrations/20261207000200_credential_lifecycle.sql`, `src/lib/demo/seed.ts`, `src/server/demo-workspace.ts`, `scripts/seed-dev.ts` | `tests/integration/credential-lifecycle.test.ts` (rollback on late failure, foreign rows, non-owner), `tests/unit/credential-actions.test.ts` (4) | #11 (merged) | Pass | V-REM-1 |
| F-401 | Auth forms submit passwords in URL query strings before hydration / without JS | High | Confirmed | Pending | — | — | — | — | — | V-REM-1 |
| F-403 | Report generation proceeds without its audit event | Medium | Confirmed | Pending | — | — | — | — | — | V-REM-1 |
| F-501 | Recovered sync job is not fenced from its former worker | High | Confirmed (runtime, disposable DB) | Awaiting Independent Verification | Claim generation + lease header on every job write; DB statement trigger rejects writes of a stale lease (PT409), locking job/connection rows FOR SHARE; finish matches generation and treats 0 rows as lease lost | `supabase/migrations/20261207000100_sync_job_fencing.sql`, `src/lib/sync/worker.ts`, `src/lib/sync/engine.ts`, `src/lib/supabase/admin.ts`, `scripts/worker.ts` | `supabase/tests/database/002_sync_fencing.test.sql` (14), `tests/integration/sync-fencing.test.ts` (5) | #10 (merged) | Pass | V-REM-1 |
| F-290 | Recovered sync jobs have no fencing against the original worker | — | **Duplicate → F-501** | Duplicate (tracked under canonical) | Covered by F-501 (incl. same-worker-id and stale-progress cases) | — | — | — | — | V-REM-1 |
| F-242 | Credential actions have an authorization check-to-use window | High (potential) | V-DB-2: CONFIRMED | Awaiting Independent Verification | Credential changes are SECURITY DEFINER functions called with the user's session that re-check `connections.manage` for auth.uid() in the write transaction while holding the membership/client-grant rows FOR SHARE; the trusting service-role writers were dropped | `supabase/migrations/20261207000200_credential_lifecycle.sql`, `src/server/connection-actions.ts`, `src/lib/encryption/vault.ts`, `scripts/rotate-credentials.ts` | `tests/integration/credential-lifecycle.test.ts` (removal/downgrade/restricted × replace/revoke/create + control), `supabase/tests/database/003_credential_lifecycle.test.sql`, evidence `v-db-2` | #11 (merged) | Pass | V-REM-1 |
| F-243 | Finding/recommendation assignees not constrained to the organization | Medium | V-DB-1: CONFIRMED | Awaiting Independent Verification | Trigger requires an assignee with access to the item's client (security.view / recommendations.view); removal clears assignments; existing ineligible assignments cleared | `supabase/migrations/20261207000300_tenant_isolation.sql` | `tests/integration/tenant-isolation.test.ts` (non-member, restricted member, random id, eligible, removal) | #12 (merged) | Pass | V-REM-1 |
| F-263 | Next.js bundles a `ws` copy matching an affected upstream version | Medium | Unverified | Pending | — | — | — | — | — | V-REM-1 |
| F-264 | Next.js bundles Picomatch generating advisory-affected regexes | Low | Unverified | Pending | — | — | — | — | — | V-REM-1 |
| F-270 | Governance `updated_by` and invitation `accepted_by` accept caller-supplied identities | Medium | V-DB-1: CONFIRMED | Awaiting Independent Verification | Governance `updated_by` stamped from auth.uid() by trigger (service writes must name a member); invitations cannot be inserted with `accepted_by`/`accepted_at` (policy + column grants); existing rows repaired | `supabase/migrations/20261207000300_tenant_isolation.sql` | `tests/integration/tenant-isolation.test.ts`, `supabase/tests/database/004_tenant_isolation.test.sql` | #12 (merged) | Pass | V-REM-1 |
| F-280 | Governance updater and invitation acceptor can be unrelated accounts | — | **Duplicate → F-270** | Duplicate (tracked under canonical) | Covered by F-270 | — | — | — | — | V-REM-1 |
| F-271 | Connection INSERT accepts caller-supplied validation/credential timestamps | Medium | V-DB-1: CONFIRMED | Awaiting Independent Verification | Users cannot insert connection rows: creation only via `create_service_principal_connection` / `start_consent_connection`, which set every system column | `supabase/migrations/20261207000300_tenant_isolation.sql`, `src/server/connection-actions.ts` | `tests/integration/connections.test.ts` (forged insert refused; function permission checks), `supabase/tests/database/004_tenant_isolation.test.sql` | #12 (merged) | Pass | V-REM-1 |
| O-01 | `sync_job_events`, `budget_alerts`, `resource_changes` reference organization and parent (job/budget) through … | Observation | V-DB-1: CONFIRMED | Awaiting Independent Verification | Composite (organization_id, parent) FKs for sync_job_events, budget_alerts and resource_changes; existing mismatches repaired | `supabase/migrations/20261207000300_tenant_isolation.sql` | `tests/integration/tenant-isolation.test.ts`, `supabase/tests/database/004_tenant_isolation.test.sql` | #12 (merged) | Pass | V-REM-1 |
| O-02 | Auth proxy builds new redirect responses without copying refreshed session cookies; effect on expiry/refresh u… | Observation | Unverified concern | Pending | — | — | — | — | — | V-REM-1 |

## B2

| ID | Title | Orig. severity | Audit classification | Status | Fix summary | Changed files | Regression tests | PR | CI | Remaining independent verification |
| ----- | ---------------------------------------------------------------------------------------------------- | -------------- | ---------------------------------------------- | ------- | ----------- | ------------- | ---------------- | --- | --- | ---------------------------------- |
| F-01 | Cost query sends six group-bys; documented limit is two | High | Confirmed (contract); live response unverified | Pending | — | — | — | — | — | V-REM-2 |
| F-02 | Incomplete/malformed cost result can prune valid history | High | Confirmed | Pending | — | — | — | — | — | V-REM-2 |
| F-03 | Missing cost amount coerced to zero | High | Confirmed | Pending | — | — | — | — | — | V-REM-2 |
| F-07 | Missing provider properties given default meanings | High | Confirmed | Pending | — | — | — | — | — | V-REM-2 |
| F-12 | Partial Resource Graph snapshots cause false deletion | High | Confirmed | Pending | — | — | — | — | — | V-REM-2 |
| F-150 | GET pagination stops with continuation outstanding and reports success | Medium | Confirmed | Pending | — | — | — | — | — | V-REM-2 |
| F-151 | Retry-After capped at 60 s; Consumption retry header ignored | Medium | Confirmed | Pending | — | — | — | — | — | V-REM-2 |
| F-152 | Activity sync discards state-changing `/action` events | Medium | Confirmed (source) | Pending | — | — | — | — | — | V-REM-2 |
| F-156 | Cost Query HTTP 204 misclassified as JSON error | Medium | Confirmed (contract + trace) | Pending | — | — | — | — | — | V-REM-2 |
| F-185 | Advisor `recommendationStatus` ignored on import | Medium | Confirmed | Pending | — | — | — | — | — | V-REM-2 |
| F-186 | Metric-level errors and partial collection reported as available | Medium | Confirmed | Pending | — | — | — | — | — | V-REM-2 |
| F-188 | Defender failure hidden behind a successful security capability | Medium | Confirmed | Pending | — | — | — | — | — | V-REM-2 |
| F-256 | Resource Graph pagination can loop without progress | Medium | Confirmed (mock) | Pending | — | — | — | — | — | V-REM-2 |
| F-503 | One failed subscription reported as successful cost sync | High | Confirmed (runtime) | Pending | — | — | — | — | — | V-REM-2 |
| F-504 | Partial initial sync permanently skips older cost history | High | Confirmed (runtime) | Pending | — | — | — | — | — | V-REM-2 |
| F-505 | Failed change-history write leaves new baseline without its event | High | Confirmed (runtime) | Pending | — | — | — | — | — | V-REM-2 |
| O-06 | Metric collection is limited to the first 200 candidate resources per run without a coverage signal. | Observation | Confirmed (covered by F-153/F-186 remediation) | Pending | — | — | — | — | — | V-REM-2 |

## B3

| ID | Title | Orig. severity | Audit classification | Status | Fix summary | Changed files | Regression tests | PR | CI | Remaining independent verification |
| ----- | --------------------------------------------------------------------------------------------------------------- | ------------------- | ------------------------ | ----------------------------------- | ----------- | ------------- | ---------------- | --- | --- | ---------------------------------- |
| F-06 | Savings use unsupported fixed multipliers; overlapping savings summed | High | Confirmed | Pending | — | — | — | — | — | V-REM-3 |
| F-13 | Genuine zero-cost days treated as missing | High | Confirmed | Pending | — | — | — | — | — | V-REM-3 |
| F-24 | Missing cost days become zeros in charts and forecasts | High | Confirmed | Pending | — | — | — | — | — | V-REM-3 |
| F-153 | Missing/failed metrics auto-complete rightsizing recommendations | High (consolidated) | Confirmed | Pending | — | — | — | — | — | V-REM-3 |
| F-507 | Partial metric failures falsely resolve recommendations | — | **Duplicate → F-153** | Duplicate (tracked under canonical) | — | — | — | — | — | V-REM-3 |
| F-154 | Estimated/incomplete cost presented as "actual billed" | Medium | Confirmed | Pending | — | — | — | — | — | V-REM-3 |
| F-170 | Advisor merge drops its action and mismatches the savings basis | Medium | Confirmed | Pending | — | — | — | — | — | V-REM-3 |
| F-187 | Application Gateway successful requests charted as generic "Requests" | Low | Confirmed | Pending | — | — | — | — | — | V-REM-3 |
| F-402 | Inventory exports and reports silently stop at 5,000 resources | High | Confirmed (runtime) | Pending | — | — | — | — | — | V-REM-3 |
| F-502 | Cost queries silently truncate at the 1,000-row Data API cap | High | Confirmed (runtime) | Pending | — | — | — | — | — | V-REM-3 |
| F-506 | Recommendation silently drops one currency of a resource's cost | High | Confirmed (runtime) | Pending | — | — | — | — | — | V-REM-3 |
| F-508 | Failed recommendation-history insert not recovered on retry | Medium | Confirmed (runtime) | Pending | — | — | — | — | — | V-REM-3 |
| F-509 | Automatic recommendation transitions recorded twice | Low | Confirmed (runtime) | Pending | — | — | — | — | — | V-REM-3 |
| F-510 | Seven same-day metric points counted as seven days | Medium | Confirmed (runtime) | Pending | — | — | — | — | — | V-REM-3 |
| F-511 | Demo cost aggregation loses micro-units at large totals | Low | Confirmed | Pending | — | — | — | — | — | V-REM-3 |
| F-531 | Optimization report omits recommendations beyond the 1,000-row cap | High | Confirmed (runtime) | Pending | — | — | — | — | — | V-REM-3 |
| O-05 | Existing unit tests assert defective behaviour or miss the defect: `tests/unit/domain/costs.test.ts:30`, `:61`… | Observation | Confirmed (test quality) | Pending | — | — | — | — | — | V-REM-3 |

## B4

| ID | Title | Orig. severity | Audit classification | Status | Fix summary | Changed files | Regression tests | PR | CI | Remaining independent verification |
| ----- | ------------------------------------------------------------------------- | -------------- | -------------------- | ------- | ----------- | ------------- | ---------------- | --- | --- | ---------------------------------- |
| F-08 | Microsoft source attribution and rule-by-rule review incomplete | Gate | Release gate | Pending | — | — | — | — | — | V-REM-4 |
| F-04 | NSG plural source prefix falsely passes | High | Confirmed | Pending | — | — | — | — | — | V-REM-4 |
| F-05 | Absent/null Key Vault purge protection reported as disabled | High | Confirmed | Pending | — | — | — | — | — | V-REM-4 |
| F-11 | SQL TLS `None` misreported as allowing outdated TLS | High | Confirmed | Pending | — | — | — | — | — | V-REM-4 |
| F-15 | Several checks lack a live evidence collection path | Medium | Confirmed | Pending | — | — | — | — | — | V-REM-4 |
| F-19 | Null evidence produces passing checks | High | Confirmed | Pending | — | — | — | — | — | V-REM-4 |
| F-25 | Role guidance recommends roles with non-read actions | Medium | Confirmed | Pending | — | — | — | — | — | V-REM-4 |
| F-26 | Missing AKS private-cluster evidence asserted as public | High | Confirmed | Pending | — | — | — | — | — | V-REM-4 |
| F-101 | Incomplete VM network evidence can resolve a public-IP finding | High | Confirmed | Pending | — | — | — | — | — | V-REM-4 |
| F-102 | Unmatched accepted findings credit unrelated posture failures | High | Confirmed | Pending | — | — | — | — | — | V-REM-4 |
| F-103 | Posture provenance and missing connections disappear from populated views | Medium | Confirmed | Pending | — | — | — | — | — | V-REM-4 |
| F-104 | Storage network rule ignores Network Security Perimeter | High | Confirmed | Pending | — | — | — | — | — | V-REM-4 |

## B5

| ID | Title | Orig. severity | Audit classification | Status | Fix summary | Changed files | Regression tests | PR | CI | Remaining independent verification |
| ----- | ---------------------------------------------------------------------------------------------------------------- | -------------- | -------------------- | ------- | ----------- | ------------- | ---------------- | --- | --- | ---------------------------------- |
| F-14 | Monitoring page claims Azure Service Health ingestion | Medium | Confirmed | Pending | — | — | — | — | — | V-REM-5 |
| F-17 | Inventory saved views and column selection absent | Medium | Confirmed | Pending | — | — | — | — | — | V-REM-5 |
| F-18 | Map scopes and interactions incomplete | Medium | Confirmed | Pending | — | — | — | — | — | V-REM-5 |
| F-404 | Reports lack subscription/project/environment scopes | Medium | Confirmed | Pending | — | — | — | — | — | V-REM-5 |
| F-375 | Hosting docs promise no per-visitor demo cost | Low | Confirmed | Pending | — | — | — | — | — | V-REM-5 |
| G-01 | R8.4 — Subscription/project/environment scoping across all pages not established (client switchin | Gap | Requirement gap | Pending | — | — | — | — | — | V-REM-5 |
| G-02 | R10.2, R11.1, R11.3 — Wizard validates sign-in and subscription access only; per-capability validation happens o | Gap | Requirement gap | Pending | — | — | — | — | — | V-REM-5 |
| G-03 | R27 — Production email delivery not implemented (file/console transport only). | Gap | Requirement gap | Pending | — | — | — | — | — | V-REM-5 |
| G-04 | R7.1, R10.1 — Provider-neutral extension incomplete; sync engine depends on `AzureReader`. | Gap | Requirement gap | Pending | — | — | — | — | — | V-REM-5 |
| G-05 | R37 — Worker hosting and production operational architecture unresolved. | Gap | Requirement gap | Pending | — | — | — | — | — | V-REM-5 |
| G-06 | R43 — Documentation and `docs/REQUIREMENTS_TRACEABILITY.md` mark requirements verified that have | Gap | Requirement gap | Pending | — | — | — | — | — | V-REM-5 |
| G-07 | R40 — Test suite lacks negative, concurrency and partial-failure cases (the gaps that produced m | Gap | Requirement gap | Pending | — | — | — | — | — | V-REM-5 |

## B6

| ID | Title | Orig. severity | Audit classification | Status | Fix summary | Changed files | Regression tests | PR | CI | Remaining independent verification |
| ----- | --------------------------------------------------------------------------------------------------------------- | -------------- | ------------------------- | ------- | ----------- | ------------- | ---------------- | --- | --- | ---------------------------------- |
| F-16 | Accessibility defects in shared controls and status colours | Medium | Confirmed (axe) | Pending | — | — | — | — | — | V-REM-6 |
| F-23 | Authenticated header overflows at 390 px | Medium | Confirmed | Pending | — | — | — | — | — | V-REM-6 |
| F-530 | Cost summaries time out (PostgreSQL 57014) on a 166,667-row year | Medium | Confirmed (runtime) | Pending | — | — | — | — | — | V-REM-6 |
| O-03 | Route-render matrix shows unresolved outcomes (`H?`: heading missing or timeout) for the restricted-client use… | Observation | Unverified (needs re-run) | Pending | — | — | — | — | — | V-REM-6 |
| O-04 | 13 React Flow parent-dimension console warnings on the demo map. | Observation | Observation (low) | Pending | — | — | — | — | — | V-REM-6 |
| G-08 | R41 — Page-by-page visual review at the specified widths incomplete. | Gap | Requirement gap | Pending | — | — | — | — | — | V-REM-6 |

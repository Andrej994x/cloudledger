# CloudLedger C1 acceptance handover

> **Status 2026-12-20.** Claude resumed development and reviewed this handover against the code
> and the local evidence (`744448e` → `197703c`, four commits, no migration, CI green). It is
> accurate, with these additions:
>
> - The Second Full Sync job was requested by a direct local `request_sync` call under the owner's
>   existing MFA session (owner-approved), because B2-S01 then blocked Sync now in the UI.
> - The controlled-run wrapper and the isolated fixture harness were kept only in the local,
>   Git-ignored evidence folder; the reusable harness is now tracked (`tests/isolated/`).
> - `SubscriptionCostDisabled` was stored as `Other` and shown as a generic failed read; it is
>   handled as a provider-reported restriction from C1-B3 on (`docs/remediation/C1-B3.md`).
> - **Credential rotation: unconfirmed.** The preflight asked the owner to replace a credential
>   shared in chat; no confirmation is recorded. No tester accessed or rotated it.
> - The protected development queue still holds three queued jobs (zero running).

## Repository and next phase

Branch `feature/c1-azure-integration-sync` carries the C1 Azure integration work in open [draft PR #54](https://github.com/Andrej994x/cloudledger/pull/54). The EXT-01 remediation follows `ff9b520`. The PR lists the current head and its CI checks. The product contract keeps Microsoft as the source of cloud intelligence and CloudLedger responsible for organization, visibility and workflow.

**GO for isolated multi-tenant testing after owner approval.** Use synthetic tenants, mock credentials, a labelled disposable database and an internal network with verified blocked egress. The last verified development queue contained three protected jobs, including the pending cost retry. The regular development Worker was stopped at acceptance close. Recheck current state before any future authorized development execution.

## Completed acceptance

- The First Full Sync collected eight of nine capabilities. It exposed cost throttling and Service Health date, label and entity issues. Remediation covered the date and presentation findings, partial-coverage handling, retry delay reporting and controlled single-attempt ARM reads.
- Pre-second-sync functional testing covered projects, environments, manual and rule-based classification, budgets, Advisor workflow, governance, reports, exports and notification preferences. Remediation covered scoped report lookups, current-state report labels and budget validation.
- The controlled Second Full Sync used a scoped manual job, made 45 read-only ARM calls and completed partial in 33.25 seconds. All three queued jobs retained their fingerprints. The comparison found 57 resources, 33 Advisor records, 277 added metric points and one added activity event. All 18 sidebar modules were inspected. User configurations and history survived. Microsoft returned HTTP 400 SubscriptionCostDisabled for the cost query. Secure Score and Resource Health returned empty results for this scope.
- B2-S01 aligned Sync Now with pending cost retries while retaining running-job and duplicate-Full protections. B2-S02 decoded Service Health title entities once as React text. Both were verified in Playwright.
- Isolated lifecycle acceptance covered scheduling, manual requests, claim races, duplication, retries, throttling, interruption at four process barriers, stale leases, recovery, replay and cross-organization isolation. Results included 962 unit/component tests, 111 integration tests, 62 database assertions and four Chromium scenarios.
- The isolated coverage extension exercised 401, real aborted loopback HTTP requests, 500 exhaustion and recovery, populated Secure Score and controls, and successful empty Activity and Service Health feeds. Six jobs made 51 loopback HTTP calls. The 401 diagnostics produced EXT-01.

## EXT-01 remediation

ARM 401 now records a failed authentication read through the existing capability error state. The diagnostic identifies the rejected access token. Subscription validation returns an authentication reason. HTTP 403 records missing_permission and retains read-permission guidance. A metric-definition probe preserves a definitive authentication failure. The connection mapper corrects the known legacy 401 message/status combination on read, preserving stored rows and freshness.

Targeted verification used the isolated loopback ARM server, real transport, Worker, sync engine, disposable database and Chromium. A successful baseline stored EUR 12.25. Two independent Full jobs then returned 401 InvalidAuthenticationToken and 403 AuthorizationFailed on Costs. Each Full finished partial with a degraded connection, advanced the attempt time, retained the complete timestamp and prior cost row, sent the affected request once and left the retry queue empty. Chromium verified authentication guidance for 401 and permission guidance for 403. All 72 tests in the three targeted unit suites passed. The signed-in test fixture used local MFA and synthetic credentials.

## Limits and evidence

Production Entra token caching, refresh and expiry remain unverified. The subscription's cost restriction limits live verification of spend ingestion and budget thresholds. Populated scores and controls were exercised with simulated Microsoft responses. The timeout fixture shortened deadlines and accelerated backoffs. Multi-tenant load and extended daemon operation await their own acceptance.

The [lifecycle plan](WORKER_LIFECYCLE_TEST_PLAN.md) is tracked in Git. Local acceptance evidence is under `docs/audit/core-business/C1-B2-20261218/`, including report 14 for the Second Full Sync, `lifecycle-ff9b520/ACCEPTANCE.md`, its `extension/ACCEPTANCE.md` and `ext01-remediation/` for the corrected behavior. These local artifacts contain test evidence for the workspace owner.

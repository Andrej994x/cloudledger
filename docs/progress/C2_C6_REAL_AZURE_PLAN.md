# C2–C6 real Azure acceptance plan (prepared, not executed)

> **Status:** prepared 2026-12-21, corrected the same day. **Nothing in this plan has been
> executed.** It runs only after explicit owner authorization; every step marked _owner_ is
> done by the owner. Until it has run, every C2–C6 live item stays open
> (`docs/KNOWN_LIMITATIONS.md`, `docs/AZURE_PROVIDER_CONTRACTS.md` P-20..P-30,
> `docs/analysis/azure-api-coverage/10`). **PR #55 is merged only after this acceptance has
> passed and the owner has approved the merge explicitly.**

## Boundaries

- Read-only: only `GET`, plus the documented read `POST`s of Resource Graph, Cost Management
  query and the exact subscription-level Cost Management forecast. The transport guard is not
  changed or bypassed.
- No Azure write, role, permission, policy, plan, pricing-tier, billing or resource change; no
  paid capability enabled; nothing that can incur charges (CBD-29 rules apply verbatim).
- The previously exposed client secret is never used. No credential, token, tenant,
  subscription, application or principal id is written to tracked files, chat or reports;
  evidence stays in the git-excluded `docs/audit/c2-c6/live/`, with ids shown only as
  SHA-256 prefixes.
- **Existing organization only:** the run uses the existing **Active Azure Testing**
  organization and its existing Azure connection (client **Azure Active Test**). No new
  organization, client or connection is created, and no other organization is touched.
- **All existing queued jobs are preserved** (including the three protected development jobs
  and the pending cost retry): none is claimed, changed, cancelled or re-prioritized.

## 1. Preconditions (each must PASS before any live request)

| #   | Step                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Who                      | Evidence (local, excluded)                                  |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ | ----------------------------------------------------------- |
| P1  | **Credential rotation before any live access.** Create a new client secret for the test application in Entra ID and revoke the exposed one. Enter the new secret only through CloudLedger's replace-credential flow on the existing connection. No live request is made until the owner confirms the rotation in writing                                                                                                                                                                                                                                                                                                                | owner                    | Owner confirmation; audit `connection.credentials_replaced` |
| P2  | **Permissions (OD-AZ-18).** Reader is the only required role. Cost Management Reader is optional (costs and forecast); any other per-source 403 is recorded as "missing permission" and does not fail the sync. The owner confirms which roles the identity has on the test subscription; nothing is assigned or changed for this test                                                                                                                                                                                                                                                                                                  | owner                    | Owner statement of assigned roles                           |
| P3  | **Exact tenant, subscription and state preflight.** Before the sync, confirm (by fingerprint) that the connection's tenant and application are the expected ones; a fresh, read-only subscription discovery returns exactly the expected subscription, `Enabled`; it is the only selected subscription; the connection is enabled, non-synthetic and consent-verified (or service principal)                                                                                                                                                                                                                                            | dev                      | Fingerprints and discovery result                           |
| P4  | **Database backup, restore test and fingerprints.** Dump the development database (schema and data). Restore the dump into a disposable database and verify it matches (row counts and per-table digests). Record the baseline: row counts and digests per public table, the queued and running jobs (ids hashed, kind, status, `run_after`), connection settings and user configuration                                                                                                                                                                                                                                                | dev                      | Dump, restore check, baseline JSON                          |
| P5  | **Approved, frozen migration (PL-01).** All schema remediation is finished first. With owner approval, apply `20261224000100_c2_c6_azure_expansion.sql` to the development database from the PR branch (not from `main`), after checking that its SHA-256 (LF line endings) is the frozen value `1490ad356553697bf4d279a8ee960cf3828474747d3f9a553e7da9b46f9b5810`, also enforced by `tests/unit/migration-freeze.test.ts`. Once applied, the file is never edited again: any later schema change is a new migration. Rerun the baseline: every C1 table's digest is unchanged, the queued jobs are unchanged, the new tables are empty | owner approves, dev runs | Before/after digests                                        |
| P6  | **Scoped Worker preflight.** Build at the PR head (worker contract 3). `pnpm sync:controlled --connection <id> --job <authorized job id> --preflight` (after §2.1) passes for the existing connection: local Supabase only, no email delivery, the organization's data attributable to this connection alone. The regular Worker, scheduler, maintenance and retention are **not** started                                                                                                                                                                                                                                              | dev                      | Preflight output                                            |

## 2. Authorized Full Sync (one job, one connection)

1. The owner requests one **Full Sync** for the existing connection; its job id is recorded and
   fingerprinted, and the owner authorizes **that job id**.
2. Run it with the controlled Full Sync command (PL-02, `scripts/controlled-sync.ts`):
   `pnpm sync:controlled --connection <id> --job <authorized job id>`. It refuses (exit 2,
   nothing claimed) unless: the environment is local (Supabase API, app, email and database
   URLs), the connection is the only one of its client and organization, and the job is that
   connection's queued, untouched manual Full Sync and the first in its queue (an existing due
   job of the connection with a higher priority makes it refuse; it is never reordered). It
   claims and runs only that job with the single-attempt reader; no polling, maintenance,
   scheduled syncs, retention, email delivery or follow-up scheduling.
3. **Existing and potential follow-up jobs.** Existing queued jobs are never claimed,
   reordered, cancelled or re-timed: the command fingerprints every other queued or running job
   before and after and exits 3 if anything changed. If the run asks for a follow-up (a
   temporary failure), the follow-up is recorded on the job (`follow_up_state = 'pending'`,
   with its capabilities) but **not queued**; the command prints it. It stays unscheduled
   until the owner decides: a later regular Worker's maintenance would queue it (and could
   move the `run_after` of an existing retry of that connection), so no regular Worker runs
   against this database until the owner has decided how to handle the pending follow-up.
4. Record per capability: status, message, `checkedAt`, `lastCompleteAt`, coverage, and the
   job statistics `api_requests`, `requests_<cap>`, `ms_<cap>`, waits and follow-ups; total
   duration and peak memory.
5. Verify afterwards that every other queued job is unchanged against the baseline (P4), in
   addition to the command's own before/after fingerprint.

## 3. Per-capability verification (compare with the Azure portal)

| Source (P-#)              | Check in CloudLedger                                                                     | Portal comparison                                                |
| ------------------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Change history (P-20)     | Changes › Azure change history: ids, timestamps, actor, property changes                 | Resource › Change analysis / Resource Graph `resourcechanges`    |
| Forecast (P-21)           | Costs, Dashboard, Budgets, Clients, Reports: values, currency, dates, `CostStatus`       | Cost Management › Cost analysis forecast (same scope)            |
| Defender plans (P-22)     | Security › Defender plans: tier, sub-plan, extensions, enablement time                   | Defender for Cloud › Environment settings › plans                |
| Policy (P-23)             | Governance › Policy: assignments, NonCompliant/Error/Conflicting counts, states          | Policy › Compliance (same subscription)                          |
| RBAC (P-24)               | Security › Access: principal id and type, role, scope, inheritance; exclusions explained | Subscription › Access control (IAM) › Role assignments           |
| Locks (P-25)              | Governance › Locks; Map lock badge only where the lock is defined on the resource        | Subscription / resource group / resource › Locks                 |
| Monitor alerts (P-26)     | Monitoring › Alerts, Action Center, Sev0/Sev1 notification and its link                  | Monitor › Alerts (last 30 days)                                  |
| Backup (P-27)             | Monitoring › Backup: items and jobs, both vault types                                    | Backup center › Backup instances / Jobs                          |
| Patch assessment (P-28)   | Monitoring › Updates                                                                     | Azure Update Manager › Machines                                  |
| Impacted resources (P-29) | Monitoring › Maintenance › impacted resources                                            | Service Health › Health history › Impacted resources             |
| Maintenance (P-30)        | Monitoring › Maintenance: schedules, events, windows, lifecycle kept separate            | Service Health › Planned maintenance; maintenance configurations |

For each, record **available / complete-empty / partial / missing permission / unsupported /
temporary / permanent**, and whether the roles of P2 were sufficient (OD-AZ-18). An empty
result is documented as empty, never as healthy, compliant, protected or unaffected; data the
subscription cannot produce (no vault, no fired alert, no maintenance configuration) is
recorded as unavailable, not as passed.

## 4. Forecast failure and recovery

- **Same-day reuse:** a second authorized run the same UTC day makes no forecast request and
  keeps the stored forecast (run note "already read today").
- **Failure:** if the live forecast fails (403, 204/unsupported offer, 429 or 5xx), actual
  costs are unchanged, the previous forecast is kept, and the capability shows Microsoft's
  reason.
- **Recovery:** after the cause has passed (a later authorized run after `waitUntil`, or the
  next UTC day), the forecast is requested again for the subscriptions not read that day and
  the capability returns to available. No failure is induced artificially in Azure; if no
  failure occurs, this item is recorded as "not observed live" (it is covered by the isolated
  acceptance SC-5).

## 5. Comparison with C1 data and preservation of configuration

- C1 data after the sync matches the pre-migration baseline apart from genuine provider
  changes.
- Projects, environments, classification rules, budgets, saved views, workflow states and
  notes, notification preferences and subscription selection are unchanged (digests).

## 6. Outstanding C1 live verification gaps (verify in the same authorized run where possible)

| C1 gap                                                        | What would close it                                             |
| ------------------------------------------------------------- | --------------------------------------------------------------- |
| No successful live cost ingestion and no financial acceptance | Costs available; totals match Cost analysis for the same period |
| No populated live Defender, Secure Score or Resource Health   | Records present and matching the portal, or documented as empty |
| Real Azure Identity token refresh not exercised               | A run longer than the token lifetime, or recorded as still open |
| Per-organization queue fairness is an observation only        | Stays an observation (not measurable with one connection)       |

## 7. Repeat sync (separately authorized)

A second authorized Full Sync of the same connection (new job id, same procedure): no
forecast call the same day, alert workflow kept, no duplicate change or Backup-job events,
nothing marked not returned unless Microsoft stopped returning it after a complete read.

## 8. Close-out and merge gate

1. Record each P-20..P-30 item as LIVE-VERIFIED, LIVE-PARTIAL (with reason) or
   LIVE-UNAVAILABLE (with Microsoft's reason) in `docs/AZURE_PROVIDER_CONTRACTS.md`, and the
   C1 gaps of §6.
2. Verify the queued jobs and user configuration against the baseline one final time.
3. Report to the owner. **PR #55 is merged only after live acceptance has passed and the owner
   approves the merge explicitly**; until then it stays a draft.

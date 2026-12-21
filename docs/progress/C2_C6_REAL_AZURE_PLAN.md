# C2–C6 real Azure acceptance plan (prepared, not executed)

> **Status:** prepared on 2026-12-21. **Nothing in this plan has been executed.** It runs only
> after explicit owner authorization, and every step marked _owner_ is done by the owner.
> Until then all C2–C6 live items stay open (`docs/KNOWN_LIMITATIONS.md`,
> `docs/AZURE_PROVIDER_CONTRACTS.md` P-20..P-30, `docs/analysis/azure-api-coverage/10`).

## Boundaries (unchanged)

- Read-only: only `GET`, plus the documented read `POST`s of Resource Graph, Cost Management
  query and the exact subscription-level Cost Management forecast. The transport guard is
  not changed or bypassed for this plan.
- No Azure write, role, permission, policy, plan, pricing-tier, billing or resource change;
  no paid capability enabled; nothing that can incur charges (CBD-29 rules apply verbatim).
- The previously exposed client secret is never used. No credential, token, tenant,
  subscription, application or principal id is written to tracked files, logs shared in
  chat or reports; evidence stays in the git-excluded `docs/audit/c2-c6/live/`.
- The protected queued development jobs are not claimed, changed or cancelled unless the
  owner decides so separately.

## 1. Preconditions

| #   | Step                                                                                                                                                                                | Who   | Evidence                                    |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ------------------------------------------- |
| P1  | Rotate the client secret of the test application in Entra ID; revoke the exposed one. Enter the new secret only through the CloudLedger connection wizard (replace credential flow) | owner | Owner's confirmation; audit `credential.*`  |
| P2  | Confirm the role assignments of the test identity: **Reader** on the test subscription(s) only (optional roles per OD-AZ-07 only if the owner wants to test them)                   | owner | Portal screenshot kept locally              |
| P3  | Back up the development database (`supabase db dump` of data and schema) and record a baseline: row counts per public table, the three protected queued jobs, connection settings   | dev   | Dump file + baseline JSON (local, excluded) |
| P4  | Merge decision: the C2–C6 PR is reviewed (Codex verification) and the owner approves applying `20261224000100_c2_c6_azure_expansion.sql` to the development database                | owner | Approval message                            |
| P5  | Apply the migration to the development database (`supabase migration up`), regenerate nothing, and rerun the baseline counts: every C1 table unchanged                              | dev   | Before/after counts                         |
| P6  | Preflight: worker contract 3 build; `.env` points at the development stack; the Worker is started **scoped** to the test organization only (C1 scoped worker)                       | dev   | Worker start log (scope check passed)       |

## 2. Scoped Full Sync

1. Owner requests **Sync now** (Full Sync) for the test connection only.
2. Record per capability: status, message, `checkedAt`, `lastCompleteAt`, coverage, and the job
   statistics `requests_<cap>`, `ms_<cap>`, retries and waits; total duration and peak memory
   of the Worker.
3. Stop the scoped Worker when the job reaches a final state.

## 3. Per-capability verification (compare with the Azure portal)

| Source (P-#)              | Check in CloudLedger                                                                     | Portal comparison                                                      |
| ------------------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Change history (P-20)     | Changes › Azure change history: ids, timestamps, actor, property changes                 | Resource › Change analysis / Resource Graph Explorer `resourcechanges` |
| Forecast (P-21)           | Costs, Dashboard, Budgets, Reports: values, currency, dates, `CostStatus`; one per day   | Cost Management › Cost analysis forecast (same scope, ActualCost)      |
| Defender plans (P-22)     | Security › Defender plans: tier, sub-plan, extensions, enablement time                   | Defender for Cloud › Environment settings › subscription plans         |
| Policy (P-23)             | Governance › Policy: assignments, NonCompliant/Error/Conflicting counts, states          | Policy › Compliance (same subscription)                                |
| RBAC (P-24)               | Security › Access: principal id and type, role, scope, inheritance; exclusions explained | Subscription › Access control (IAM) › Role assignments                 |
| Locks (P-25)              | Governance › Locks: direct vs inherited applicability                                    | Subscription/RG/resource › Locks                                       |
| Monitor alerts (P-26)     | Monitoring › Alerts and Action Center: condition, state, severity, workflow kept         | Monitor › Alerts (last 30 days)                                        |
| Backup (P-27)             | Monitoring › Backup: items and jobs for Recovery Services and Backup vaults              | Backup center › Backup instances / Jobs                                |
| Patch assessment (P-28)   | Monitoring › Updates: assessment per machine, counts as returned                         | Azure Update Manager › Machines                                        |
| Impacted resources (P-29) | Monitoring/Service Health: impacted resources per event                                  | Service Health › Health history › Impacted resources                   |
| Maintenance (P-30)        | Monitoring › Maintenance: schedules, events, windows, lifecycle kept separate            | Service Health › Planned maintenance; Maintenance configurations       |

For each: record **available / complete-empty / partial / missing permission / unsupported /
temporary / permanent**, and whether **Reader alone** was sufficient (OD-AZ-07). Empty results
are documented as empty, never as healthy, compliant, protected or unaffected.

## 4. Comparison with C1 data and preservation of user configuration

- C1 data (inventory, costs, Defender, Secure Score, Advisor, health, metrics, activity) after
  the sync matches the pre-migration baseline apart from genuine provider changes.
- Projects, environments, classification rules, budgets, saved views, workflow states and
  notes, notification preferences and subscription selection are unchanged.

## 5. Measurements

Requests per capability and per sync, paging and retry overhead, duration, memory, throttling
or waits recorded (including `private.provider_quota_waits`), and Cost Management QPU
headers if returned. Compare with the synthetic figures in the final report; claim nothing
beyond what was measured.

## 6. Repeat sync (separately authorized)

After owner authorization, a second Full Sync the same UTC day must: make **no** forecast call
(kept, note shown), keep alert workflow, not duplicate change or backup-job events, and mark
nothing as not returned unless Microsoft stopped returning it after a complete read.

## 7. Close-out

Record each P-20..P-30 item as LIVE-VERIFIED, LIVE-PARTIAL (with reason) or LIVE-UNAVAILABLE
(with Microsoft's reason) in `docs/AZURE_PROVIDER_CONTRACTS.md`; document data the test
subscription cannot produce (for example no Backup vault, no fired alert, no maintenance
configuration) as unavailable, not as passed. Stop the Worker; leave the protected queued
jobs as they were.

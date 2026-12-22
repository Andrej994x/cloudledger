# Business Core closure (C1–C6)

**Owner decision, 2026-12-22:** the C1–C6 Business Core is accepted as **READY WITH DOCUMENTED
NON-BLOCKING LIMITATIONS**. C1 was closed on 2026-12-20 ([C1 closure](../remediation/C1-B3.md#c1-closure)).
C2–C6 are delivered in PR #55; the owner approved its merge into `main` on 2026-12-22.

This document holds conclusions only. Detailed live evidence (job ids, record counts, resource
names, screenshots) stays in the local, git-excluded audit folder.

## 1. What was delivered

All 13 approved V1 Microsoft functions, read by the Full Sync and shown across the 18 modules,
reports, exports and the demo. Decisions, commits and every finding are in the
[C2–C6 tracker](./C2_C6_TRACKER.md); scope is in the [product contract](../PRODUCT_CONTRACT.md).

One additive migration, `20261224000100_c2_c6_azure_expansion.sql`, is frozen by checksum
(`tests/unit/migration-freeze.test.ts`). The later remediation needed no schema change.

## 2. How it was verified

| Stage                            | Result                                                                                                             |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Automated tests                  | Unit, UI, contract, guard, pgTAP, integration and end-to-end suites pass in CI                                     |
| Isolated acceptance              | Multi-tenant, scale, browser and C1 upgrade scenarios passed on synthetic data                                     |
| Internal verification            | IV-01 to IV-06, PL-01 and PL-02 found and fixed                                                                    |
| Independent Codex verification   | First verdict NOT READY; CX-C2C6-01 to 03 fixed. Targeted recheck: READY WITH NON-BLOCKING FINDINGS (CX-C2C6-R-01) |
| Real Azure acceptance            | Two controlled, read-only Full Syncs on one approved subscription                                                  |
| Remediation after the first sync | D-1 to D-4 fixed with regression tests and confirmed after the second sync                                         |

D-1 to D-4 were verified by tests, CI and the second real sync, not by a further independent
review. The final independent verification remains phase C8.

## 3. Real Azure acceptance

- Before the syncs: the database was backed up and the restore verified, the credential was
  rotated by the owner, and the migration changed no existing data.
- Each approved job ran once. Both finished `partial` with 19 of 21 capabilities read. Only actual
  cost and cost forecast were not.
- The second sync created no duplicates and removed no records. Values Microsoft had updated were
  changed in place. History, user configuration and workflow states were preserved.
- Protected queued jobs and all other organizations were unchanged. No Azure resource was modified.
- All 18 modules worked, without browser or server errors.

| #   | Capability              | Live result                                                                     |
| --- | ----------------------- | ------------------------------------------------------------------------------- |
| 1   | Activity Log            | Verified with real data                                                         |
| 2   | Typed inventory         | Verified with real data; no backup vaults or maintenance configurations existed |
| 3   | Resource change history | Verified with real data                                                         |
| 4   | Resource locks          | Read works; Microsoft returned none                                             |
| 5   | Azure RBAC              | Verified with real data                                                         |
| 6   | Cost forecast           | Not available: `SubscriptionCostDisabled`                                       |
| 7   | Defender plans          | Verified with real data                                                         |
| 8   | Azure Policy            | Verified with real data                                                         |
| 9   | Impacted resources      | Verified with real data                                                         |
| 10  | Planned maintenance     | Partly: events verified, no per-resource updates returned                       |
| 11  | Monitor alerts          | Verified for resolved alerts; no fired alert existed                            |
| 12  | Azure Backup            | Read works; Microsoft returned no items or jobs                                 |
| 13  | Patch assessment        | Read works; Microsoft returned none                                             |

"Verified with real data" means that the records Microsoft returned are stored with matching ids or
counts and shown in the application. It does not mean that every field was compared with the
Azure Portal. An empty result never means unlocked, protected, patched or healthy.

## 4. Outstanding live verification

| Item                                                                                        | State                                                         | Needed                                           |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------ |
| **Azure Portal comparison**                                                                 | **PENDING** (owner sign-in was not available)                 | Read-only comparison by the owner                |
| Actual costs and financial acceptance                                                       | Not verified; requests were throttled (HTTP 429) in both runs | A subscription for which Microsoft returns costs |
| Cost forecast values                                                                        | Not verified; `SubscriptionCostDisabled`                      | The same                                         |
| Populated Defender assessments, Secure Score, Resource Health                               | Not verified; Microsoft returned none                         | A tenant where Microsoft returns them            |
| Locks, backup, patch assessment, per-resource maintenance updates                           | Not verified with records                                     | A subscription that has them                     |
| Reader sufficiency for backup, patch assessment and maintenance updates                     | Open: an empty answer does not prove access                   | The same                                         |
| Fired alert and its notification                                                            | Not exercised live                                            | A fired Sev0 or Sev1 alert                       |
| Multi-page responses, disappearing records, recovery of a failed capability, forecast reuse | Not exercised live; covered by automated tests                | A larger or changing subscription                |
| Multi-tenant admin consent flow                                                             | Not exercised live; the runs used a service principal         | A consented tenant                               |
| Token refresh during a long run                                                             | Not exercised live                                            | A run longer than the token lifetime             |

## 5. Open findings

O-1, O-2, O-3, LIM-POLICY-ID and CX-C2C6-R-01 are open and non-blocking. They are recorded in the
[UI/UX backlog](./UI_UX_BACKLOG.md), with O-3 as a mandatory early fix in C7. Other known limits are in
[KNOWN_LIMITATIONS.md](../KNOWN_LIMITATIONS.md).

## 6. What this closure does not mean

CloudLedger is not production-ready. Phases C7 (UI/UX), C8 (final independent verification), C9 and
C10 (hosting and release) have not started, and each needs separate owner approval.

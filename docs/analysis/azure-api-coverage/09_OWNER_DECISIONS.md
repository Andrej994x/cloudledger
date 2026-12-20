# 09 — Owner decisions required

Recommendations are given; nothing changes until the owner decides. Updated after the full
documentation review (`10`, `11`).

## 1. Scope

| ID       | Decision                                                                                                                                                                            | Recommendation                                                                                        | Changes an earlier decision?         |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------ |
| OD-AZ-01 | Approve the final V1 scope in `07` §1 (adds Activity Log presentation, typed views, RBAC, locks, Monitor alerts, Backup, patch assessment, impacted resources, planned maintenance) | **Approve** — every item is Reader-readable (DOC or DOC-I), free to read, and fits an existing module | **Yes**: extends PRODUCT_CONTRACT §5 |
| OD-AZ-08 | Keep the V2 list in `07` §1                                                                                                                                                         | **Keep**                                                                                              | Adds items to V2 only                |
| OD-AZ-09 | Retail Prices                                                                                                                                                                       | **Never** for pricing or estimates (PC-1, PC-10)                                                      | No                                   |
| OD-AZ-10 | New sidebar module                                                                                                                                                                  | **None in V1**; reassess at C6–C7                                                                     | No                                   |

## 2. Technical

| ID       | Decision                                                           | Recommendation                                                                                                                                                                                                      | Changes an earlier decision? |
| -------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| OD-AZ-03 | Allow the forecast POST in the read-only guard                     | **Approve** the exact path `/subscriptions/{uuid}/providers/Microsoft.CostManagement/forecast` only, with guard tests; add the documented `consumption` retry header                                                | Clarifies AGENTS.md rule 1   |
| OD-AZ-16 | Forecast API version                                               | **Use the version already used for Query (2023-11-01)**, which Forecast also lists as supported; move Query and Forecast to 2026-06-01 together later, after a contract test                                        | No                           |
| OD-AZ-17 | Resource Graph API version (2022-10-01 in use; 2024-04-01 current) | **Keep 2022-10-01** for V1; upgrade as a separate tested change                                                                                                                                                     | No                           |
| OD-AZ-06 | Policy compliance storage scope                                    | **Assignment summaries + non-compliant, error and conflicting resource states**; measure volume live before storing all states                                                                                      | Refines P-23                 |
| OD-AZ-15 | Policy compliance percentage                                       | **Show state counts only** in V1. If a percentage is wanted, use Microsoft's documented formula (compliance-states page), label it as such, and show its inputs. The Resource Graph sample uses a different formula | No (new)                     |
| OD-AZ-14 | Defender plans at resource level (one GET per VM)                  | **Defer to V2**; V1 reads subscription-level plans                                                                                                                                                                  | No (new)                     |
| OD-AZ-07 | Which items enter the Action Center                                | **Monitor alerts only** (Microsoft lifecycle exists); Policy states stay in Governance                                                                                                                              | No (new)                     |
| OD-AZ-05 | Microsoft Graph principal names                                    | **V2**                                                                                                                                                                                                              | No                           |

## 3. Data and permissions

| ID       | Decision                                                                       | Recommendation                                                                                                                                                                                                                       |
| -------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| OD-AZ-11 | Personal data: `changedBy`, Activity Log callers, alert `lastModifiedUserName` | Store as returned; visible only to roles that can see the resource; retention aligned with provider windows plus audit need; update PRIVACY.md                                                                                       |
| OD-AZ-18 | Onboarding role guidance                                                       | Keep **Reader** as the only required role. Document **Cost Management Reader** as optional (costs and forecast) and treat any other per-source 403 as "missing permission" without failing the sync; revise after the first live run |

## 4. Process

| ID       | Decision                    | Recommendation                                                                                                                                                                                                                                                  |
| -------- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OD-AZ-12 | Live testing plan (`08` §3) | Approve. Starts only after owner-managed credential rotation and written per-run authorization; owner names the subscriptions that have readable costs, Backup, fired alerts, policy assignments, locks below subscription level, and periodic patch assessment |
| OD-AZ-13 | Roadmap order (`07` §2)     | Approve; C2 starts with Activity Log, typed views and change history                                                                                                                                                                                            |

## Not decided here

- C2 phase entry itself (separate approval).
- Contract text changes: on approval of OD-AZ-01, PRODUCT_CONTRACT §5 and the provider register
  are updated in the C2 entry step.

OD-AZ-02 and OD-AZ-04 from the first version are merged into OD-AZ-01.

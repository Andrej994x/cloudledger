# 07 — Final V1 scope and dependency-aware roadmap

> Respects the C2–C10 roadmap (DEVELOPMENT_FRAMEWORK §5). Items marked **CHANGE** extend the
> owner-approved V1 list (PRODUCT_CONTRACT §5) and take effect only on owner approval (`09`).

## 1. Proposed final V1 scope

| Module     | Integration                                                | Status                               |
| ---------- | ---------------------------------------------------------- | ------------------------------------ |
| Changes    | Resource Graph change history (P-20)                       | Approved V1                          |
| Changes    | Activity Log presentation (P-11 data)                      | **CHANGE**                           |
| Inventory  | Typed resource views                                       | **CHANGE**                           |
| Security   | Defender plan coverage (P-22)                              | Approved V1                          |
| Security   | RBAC role assignments and definitions (no Microsoft Graph) | **CHANGE**                           |
| Governance | Azure Policy compliance via Resource Graph (P-23)          | Approved V1                          |
| Governance | Resource locks                                             | **CHANGE**                           |
| Costs      | Cost Management forecast (P-21)                            | Approved V1 (guard change, OD-AZ-03) |
| Monitoring | Azure Monitor fired alerts                                 | **CHANGE**                           |
| Monitoring | Azure Backup protected items and jobs                      | **CHANGE**                           |
| Monitoring | Update Manager patch assessment                            | **CHANGE**                           |
| Monitoring | Service Health impacted resources                          | **CHANGE**                           |
| Monitoring | Planned maintenance                                        | **CHANGE**                           |

**Kept in V2:** Defender security alerts, regulatory compliance, Azure budgets, Cost Management
alerts, reservations and savings plans, quotas, management groups, diagnostic settings,
Resource Health REST per resource, Microsoft Graph principal names, attack paths, resource-level
Defender plan reads, scheduled events.
**Not implemented:** Retail Prices, cost anomalies, Advisor score.

## 2. Sequence

Each step: provider contract in `AZURE_PROVIDER_CONTRACTS.md` (from `10`) → recorded fixtures and
contract tests → capability, migration, RLS, pgTAP → repository and tab → secondary surfaces →
demo fixtures → acceptance tests → independent verification → owner acceptance.

| Step | Phase     | Scope                                                                                                                                                                    | Depends on                                 | Size    |
| ---- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------ | ------- |
| 0    | C2 entry  | Owner decisions (`09`); PRODUCT_CONTRACT §5 and provider register updated; personal-data rules (OD-AZ-11); shared provider-table and commit pattern for new capabilities | —                                          | S       |
| 1    | C2        | Activity Log tab and resource panel; typed inventory views                                                                                                               | Step 0                                     | S       |
| 2    | C2        | Change history capability, table, Changes tab, correlation with Activity Log                                                                                             | Step 1                                     | M       |
| 3    | C2        | Locks; RBAC assignments and definitions                                                                                                                                  | Step 0                                     | M       |
| 4    | C3        | Forecast: guard change, `costs` stage, Costs tab, Budgets and Dashboard display                                                                                          | OD-AZ-03                                   | M       |
| 5    | C4        | Defender plan coverage; Security tab; Connections explanation of missing Defender data                                                                                   | —                                          | S       |
| 6    | C5        | Policy compliance (Governance tab, Clients and Reports)                                                                                                                  | OD-AZ-06, OD-AZ-15                         | M       |
| 7    | C5        | Service Health impacted resources and planned maintenance                                                                                                                | —                                          | S       |
| 8    | C5        | Monitor fired alerts (Monitoring tab, Action Center, Notifications)                                                                                                      | Step 7 pattern; OD-AZ-07                   | M       |
| 9    | C5        | Backup items and jobs; patch assessment                                                                                                                                  | Step 8 pattern                             | M       |
| 10   | C6        | Cross-module surfaces: Dashboard, Clients, Infrastructure Map, Projects & Environments, Reports, Notifications                                                           | Steps 1–9                                  | M       |
| Live | Per phase | Controlled live runs (`08` §3)                                                                                                                                           | Credential rotation; per-run authorization | per run |

C7 (UI/UX redesign) to C10 continue unchanged.

## 3. Acceptance criteria

### Generic (every integration)

1. **Contract:** provider contract row with endpoint, version, permission, fields, evidence
   labels and the LIVE items from `10`.
2. **Read-only:** only GET, the existing Resource Graph POST, or the approved forecast POST;
   guard tests prove every other path is rejected.
3. **States:** available, empty with complete read, partial, missing permission, unsupported,
   error and never read are distinct in the UI and exports; none renders as zero, healthy,
   compliant, protected or "none".
4. **Isolation:** RLS and grants on every new table; cross-tenant and restricted-client tests
   pass; Worker writes stay inside the leased connection.
5. **Provider vs workflow:** Microsoft identity, values and timestamps are stored unchanged;
   workflow changes never alter them; absence from a later read is never resolution.
6. **No CloudLedger conclusions:** no new verdict, score, estimate or forecast (PC-1, PC-2, PC-10).
7. **C1 guarantees:** partial and failed reads keep stored data; bounded retries and follow-ups;
   permanent failures classified as in C1.
8. **Tests:** unit and contract fixtures, integration on the disposable stack, isolated
   multi-tenant scenario with mock endpoints, E2E for the new tab.
9. **Evidence:** EV-S/EV-N at implementation; EV-P/EV-R only after a live run; LIVE items left
   open until verified.
10. **CI green**, independent verification and owner acceptance per phase.

### Specific

| Integration                      | Additional criterion                                                                                                                |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Change history                   | 14-day provider window stated; older entries only from stored observations; actor access per OD-AZ-11                               |
| Activity Log                     | Filters by resource, caller, status, category; portal grouping difference explained                                                 |
| Typed views                      | Only stored inventory properties; no new inference                                                                                  |
| Defender plans                   | Missing plan = "not returned"; coverage status shown raw; wording rule from `05` §3                                                 |
| RBAC                             | Exclusions (Lighthouse, deny, PIM eligible) shown on the tab; no "effective access" claim                                           |
| Locks                            | Direct locks with scope; inherited coverage labelled by scope containment rule                                                      |
| Policy                           | States never merged with organization requirements; counts per Microsoft state; percentage per OD-AZ-15                             |
| Forecast                         | Never added to actual totals; CostStatus stored raw; currencies separate; 204 → "no forecast returned"; unsupported offers labelled |
| Alerts                           | Monitor condition, alert state and workflow in three fields; 30-day provider retention stated                                       |
| Backup                           | Both vault types; no "unprotected" label; 14-day job window stated                                                                  |
| Patch                            | Counts by Microsoft classification with assessment time; 7-day window; no assessment triggered                                      |
| Impacted resources / maintenance | "No impacted resources listed" ≠ "not affected"; sensitive events show "details withheld by Microsoft"                              |

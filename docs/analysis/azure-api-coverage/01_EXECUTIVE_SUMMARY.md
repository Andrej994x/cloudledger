# Azure API Coverage & Business Value Analysis — Executive summary

> Research and technical planning only (2026-12-20). Baseline `main` at `8e0ef62` (C1 closed).
> No implementation, migration, Worker run, live Azure request or credential access took place.
> Round 1 produced `02`–`09`; round 2 ("Final Azure API Technical Research & V1 Scope") read
> the official Microsoft documentation in full for every proposed V1 integration and added
> `10` (provider contract drafts) and `11` (readiness matrix).

## Documents

| #   | Document                                                                                 |
| --- | ---------------------------------------------------------------------------------------- |
| 01  | This summary                                                                             |
| 02  | [Current API and product coverage](./02_CURRENT_COVERAGE.md)                             |
| 03  | [Microsoft API research (round 1, all candidates)](./03_MICROSOFT_API_RESEARCH.md)       |
| 04  | [Business value and feasibility matrix](./04_VALUE_AND_FEASIBILITY.md)                   |
| 05  | [Module and feature mapping](./05_MODULE_MAPPING.md)                                     |
| 06  | [Architecture and dependencies](./06_ARCHITECTURE_AND_DEPENDENCIES.md)                   |
| 07  | [Final V1 scope, roadmap and acceptance criteria](./07_ROADMAP.md)                       |
| 08  | [Testing and acceptance strategy](./08_TESTING_AND_ACCEPTANCE.md)                        |
| 09  | [Owner decisions](./09_OWNER_DECISIONS.md)                                               |
| 10  | [Provider contract drafts (full documentation review)](./10_PROVIDER_CONTRACT_DRAFTS.md) |
| 11  | [API readiness matrix](./11_API_READINESS_MATRIX.md)                                     |

## Proposed final V1 scope

Thirteen items in seven existing modules (no new sidebar module):

- **Changes:** change history and Activity Log.
- **Inventory:** typed views.
- **Security:** Defender plans and RBAC.
- **Governance:** Azure Policy compliance and locks.
- **Costs:** Microsoft forecast.
- **Monitoring:** Monitor alerts, Backup, patch assessment, impacted resources and planned
  maintenance.

They are reused in Dashboard, Clients, Action Center, Infrastructure Map, Projects &
Environments, Budgets, Reports, Notifications and Connections. Earlier V2 items stay in V2.

## Key findings from the full documentation review

1. **No V1 item needs a new permission class.** None needs billing, tenant, management-group or
   Microsoft Graph access. Reader's `*/read` covers every read action (DOC-I). Several product
   pages name a dedicated reader role (Monitoring Reader, Backup Reader, Cost Management Reader)
   instead. Policy is the only source where Reader is stated explicitly. Reader sufficiency is
   therefore a live check per source.
2. **The guard needs one change:** the forecast POST. Everything else is a GET or the existing
   Resource Graph POST. PolicyInsights REST, `fetchEventDetails` and on-demand assessments are
   POST actions and are not used.
3. **Forecast** is documented at 2026-06-01 and also lists 2023-11-01, the version CloudLedger
   already uses for Query. Only `CostStatus = Forecast` is documented. The docs name Cost
   Management Reader; Reader is not named, which is the same open item as costs. Forecast horizon
   is not documented.
4. **Retention windows are short and documented:**

   | Source                 | Window  |
   | ---------------------- | ------- |
   | Patch assessment       | 7 days  |
   | Change history         | 14 days |
   | Backup jobs            | 14 days |
   | Alerts                 | 30 days |
   | Service Health history | 90 days |

   History beyond these windows exists only from CloudLedger's own observations.

5. **Microsoft samples sometimes go beyond facts:**
   - an "unprotected VMs" join;
   - a compliance percentage that conflicts with the documented formula;
   - a malformed tracking-id expression.

   CloudLedger keeps to facts. It shows no "unprotected" label and shows Policy state counts.

6. **Costs to customers:**
   - Reading is free for every V1 source.
   - Update Manager bills Arc-enabled servers on days an assessment runs. CloudLedger never
     triggers assessments.
   - Defender plans are paid. CloudLedger never changes them.
7. **Excluded as technically unsuitable for V1:**
   - scheduled events in Resource Graph, which are preview and opt-in;
   - resource-level Defender plan reads, at one request per VM;
   - Microsoft Graph names.
8. **Footprint and sync load:**
   - about 14 new tables and 8 capabilities or stages;
   - about 10 extra Resource Graph queries plus about 4 GETs per subscription per sync, which is
     roughly 50 requests at 10 subscriptions, within the C1 request budget.

## Readiness

| Status                    | Items                                                                                                                                                                                              |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ready (7)                 | Change history, Activity Log, typed views, Defender plans, Monitor alerts, impacted resources, planned maintenance                                                                                 |
| Ready with conditions (6) | RBAC (exclusion wording), locks (child-scope check), Policy (storage scope and percentage decision), forecast (guard change and permission), Backup (two schemas), patch assessment (Reader check) |
| Not ready                 | None                                                                                                                                                                                               |

## Roadmap

| Phase | Work                                                              |
| ----- | ----------------------------------------------------------------- |
| C2    | Activity Log, typed views, change history, locks, RBAC            |
| C3    | Forecast                                                          |
| C4    | Defender plans                                                    |
| C5    | Policy, impacted resources and maintenance, alerts, Backup, patch |
| C6    | Cross-module surfaces                                             |

Acceptance criteria are in `07` §3.

## Live testing

Live testing starts only after the owner has rotated the credential exposed during the C1-B
preflight (it must not be reused) and authorized each run in writing. Runs only observe existing
data; nothing is created to produce test cases.

## Next step

The owner decides OD-AZ-01 to OD-AZ-18 (`09`). C2 is not started.

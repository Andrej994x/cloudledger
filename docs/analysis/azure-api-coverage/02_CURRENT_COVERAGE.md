# 02 — Current API and product coverage

> Baseline: `main` at `8e0ef62` (C1 closed, 2026-12-20). Static review of the repository and its
> binding documents; the C1 audit is not repeated.

## 1. Microsoft integrations in production code

Source: `docs/AZURE_PROVIDER_CONTRACTS.md` §1, `src/lib/cloud/providers/azure/client.ts`
(`API_VERSIONS`, Resource Graph queries), `src/lib/domain/types.ts` (`CAPABILITIES`).

| Contract | Source                                                         | API version        | Sync capability                     | Stored in                                                                 | Shown in                                      |
| -------- | -------------------------------------------------------------- | ------------------ | ----------------------------------- | ------------------------------------------------------------------------- | --------------------------------------------- |
| P-01     | Microsoft Entra ID token (client secret; multi-tenant consent) | n/a                | every job                           | —                                                                         | Connections                                   |
| P-02     | `GET /subscriptions`                                           | 2022-12-01         | discovery                           | `cloud_subscriptions`                                                     | Connections, scope selectors                  |
| P-03     | Resource Graph `resources`                                     | 2022-10-01         | `inventory`                         | `resources`, `resource_relationships`, `resource_changes` (snapshot diff) | Inventory, Map, Projects, Governance, Changes |
| P-04     | ARM resource groups and `…/resources`                          | 2021-04-01         | `inventory` (deletion confirmation) | —                                                                         | —                                             |
| P-05     | Resource Graph `healthresources`                               | 2022-10-01         | `resource_health`                   | `health_events`                                                           | Monitoring, Action Center                     |
| P-06     | Resource Graph `servicehealthresources` (events)               | 2022-10-01         | `service_health`                    | `health_events`                                                           | Monitoring, Action Center, Notifications      |
| P-07     | Resource Graph `securityresources` assessments                 | 2022-10-01         | `defender`                          | `security_findings`, `security_finding_history`                           | Security, Action Center                       |
| P-08     | Resource Graph `advisorresources`                              | 2022-10-01         | `advisor`                           | `recommendations`, `recommendation_history`                               | Recommendations, Action Center                |
| P-10     | Cost Management Query (POST)                                   | 2023-11-01         | `costs`                             | `cost_records`                                                            | Costs, Budgets, Reports, Dashboard            |
| P-11     | Activity Log `…/eventtypes/management/values`                  | 2015-04-01         | `activity`                          | `provider_activity_events`                                                | **Not exposed** (see §3)                      |
| P-12     | Azure Monitor metrics                                          | 2023-10-01         | `metrics`                           | `metric_records`                                                          | Monitoring, resource detail                   |
| P-19     | Resource Graph `securityresources` secure scores and controls  | 2022-10-01 (Graph) | `secure_score`                      | `secure_scores`                                                           | Security, Dashboard, Reports                  |

Retired (V1 product contract, CBD-28) and no longer read: P-09, P-13, P-14, P-15, P-17, P-18.
They served CloudLedger's own security rules.

**Read-only guard** (`transport.ts`): only `https://management.azure.com`; `GET`, plus `POST` to
exactly two paths: `/providers/Microsoft.ResourceGraph/resources` and
`/subscriptions/{id}/providers/Microsoft.CostManagement/query`. Any new POST read (Cost
Management Forecast) or non-ARM origin (Retail Prices) needs a reviewed change to this guard.

**Live evidence.** No provider contract has a raw live response (EV-R). C1-B.2 produced
normalized live evidence for some sources; cost data was blocked by `SubscriptionCostDisabled`.

## 2. The 18 modules

From `src/components/layout/nav-config.ts`.

| Group        | Module                  | Microsoft data used today                                                  |
| ------------ | ----------------------- | -------------------------------------------------------------------------- |
| Overview     | Dashboard               | Costs, Secure Score, Advisor, Defender, health (summaries)                 |
| Overview     | Action Center           | Defender findings, Advisor recommendations, health events (workflow queue) |
| Estate       | Clients                 | Connections, subscriptions, per-client summaries                           |
| Estate       | Inventory               | Resource Graph inventory, tags, properties                                 |
| Estate       | Infrastructure Map      | Relationships derived from Resource Graph properties                       |
| Estate       | Projects & Environments | Inventory plus customer classification                                     |
| Intelligence | Costs                   | Cost Management actual costs                                               |
| Intelligence | Budgets                 | Actual costs against customer budgets (internal)                           |
| Intelligence | Security                | Defender assessments, Secure Score and controls                            |
| Intelligence | Monitoring              | Metrics, Resource Health, Service Health                                   |
| Intelligence | Changes                 | Snapshot differences between syncs (`resource_changes`)                    |
| Intelligence | Recommendations         | Advisor recommendations                                                    |
| Intelligence | Governance              | Customer governance policies (tags, classification)                        |
| Operate      | Connections             | Connection status, capabilities, sync jobs                                 |
| Operate      | Reports                 | Exports of the above                                                       |
| Operate      | Notifications           | Provider facts and customer conditions                                     |
| Operate      | Audit Log               | CloudLedger's own audit trail                                              |
| Operate      | Settings                | Organization, members, preferences                                         |

## 3. Data collected but not exposed

| Data                                                                                                                                                                             | Collected by                 | Gap                                                                                                                                                                                                                                                            |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Activity Log events (`provider_activity_events`: operation, status, caller, correlation id, category)                                                                            | `activity` capability (P-11) | No repository method reads the table and no page shows the events. Changes shows only CloudLedger's snapshot differences; the source label `activity_log` exists in `change-diff.tsx` but individual events are not listed. **Presentation only; no new API.** |
| Resource properties already in the inventory (for example, alert rules, action groups, Recovery Services vaults, Log Analytics workspaces, locks if Resource Graph returns them) | `inventory`                  | Shown as generic inventory rows. Typed views (for example, "alert rules" with their target and enabled flag as facts) are not built. PC-3 allows facts, not verdicts.                                                                                          |
| Capability status history per sync (`sync_job_events`)                                                                                                                           | Worker                       | Shown per job in Connections; no coverage-over-time view. Low business value; not proposed.                                                                                                                                                                    |

## 4. Approved features not yet implemented

| Item                                                  | Approved in                  | Phase | State                                                                                                                                         |
| ----------------------------------------------------- | ---------------------------- | ----- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Resource Graph change history (P-20)                  | PRODUCT_CONTRACT §5          | C2    | Contract not written; not implemented                                                                                                         |
| Cost Management Forecast (P-21)                       | PRODUCT_CONTRACT §5          | C3    | Not implemented; needs a guard change (POST)                                                                                                  |
| Defender plan coverage (P-22)                         | PRODUCT_CONTRACT §5          | C4    | Not implemented                                                                                                                               |
| Azure Policy compliance through Resource Graph (P-23) | PRODUCT_CONTRACT §5          | C5    | Not implemented                                                                                                                               |
| Resource Health for every type Microsoft returns      | PRODUCT_CONTRACT §5 (C1, S4) | C1    | Implemented for whatever `healthresources` returns; whether it returns types other than VMs is **not verified live** (KNOWN_LIMITATIONS)      |
| Deferred to V2 by the owner                           | PRODUCT_CONTRACT §5          | V2    | Defender security alerts; Defender regulatory compliance; Azure budgets; Cost Management alerts; reservation and savings-plan recommendations |

## 5. Current limitations that shape new work

- **Live verification.** Live cost ingestion, populated Defender/Secure Score/Resource Health
  data and real token refresh are accepted open limitations (C1 closure). New integrations
  inherit the same need for a controlled live run.
- **Permissions.** Connections are documented with Reader (plus Cost Management Reader for
  costs, Reader sufficiency not live-validated). Anything needing billing-scope, management-group
  or Microsoft Graph permissions changes the onboarding contract.
- **Request budget.** Security evidence reads were capped at 600 HTTP requests per run; per-resource
  REST reads (diagnostic settings, locks per resource) scale badly. Resource Graph reads are
  batched per connection and paged.
- **Resource Graph semantics.** Results contain only what the caller may read, without a
  partial-result indication; absence is never deletion or resolution (P-03 contract).
- **Read-only guard.** Two POST paths only; ARM origin only.
- **Scheduler.** No per-organization fairness (observation). More capabilities per sync increase
  job duration; follow-ups are bounded per capability.
- **Retention windows.** Several Microsoft sources keep short histories (change history 14 days,
  fired alerts 30 days, Activity Log 90 days). History beyond that exists only if CloudLedger
  stores observations.

# 03 — Microsoft API research and source references

> **Round 2 update (2026-12-20):** for the proposed V1 items, the full documentation review in
> [`10`](./10_PROVIDER_CONTRACT_DRAFTS.md) supersedes this document where they differ (corrections
> listed in `10` §14). This document remains the record for the V2 and rejected candidates.

> Research date 2026-12-20. Documentation only: **no Azure request was made**. This document
> builds on the C0.3 coverage study of 2026-12-14 (local evidence,
> `docs/audit/core-business/C0.3/02_MICROSOFT_PORTAL_AND_API_COVERAGE.md`) and re-checks or
> extends it with current Microsoft Learn search results.

## Evidence classes used here

| Mark             | Meaning                                                                                                                  |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------ |
| **DOC**          | Stated on an official Microsoft Learn page (reference or concept page), located 2026-12-20 or read in C0.3 on 2026-12-14 |
| **DOC-S**        | Shown in an official Microsoft sample query or response example; the field set is indicative, not a schema guarantee     |
| **COMM**         | Only in Microsoft Q&A community answers. Never relied on without confirmation                                            |
| **ASSUMED**      | CloudLedger reasoning, not documented                                                                                    |
| **NOT VERIFIED** | Open; needs a full page read, a contract test or a live response                                                         |

A full read of each reference page is a precondition of each provider contract (P-20 onward,
`AZURE_PROVIDER_CONTRACTS.md` §5). The values below are the planning baseline, not the contract.

**Permission note.** The built-in Reader role grants `*/read` and no write action (DOC, Azure
built-in roles). Most read operations below are therefore covered by Reader **at the scope where
they are called**. Exceptions are billing-scope, tenant-scope and Microsoft Graph reads.

---

## AZ-01 Resource Graph change history (approved V1, P-20, C2)

| Item                | Finding                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Portal              | Resource → Change analysis; Resource Graph Explorer `resourcechanges`                                                                                                                                                                                                                                                                                                      |
| Endpoint            | Resource Graph POST query on tables `resourcechanges` and `resourcecontainerchanges` (existing guard path) — DOC                                                                                                                                                                                                                                                           |
| Fields              | `changeType` (Create, Update, Delete), `timestamp`, `changedBy` (application id or user e-mail), `clientType` (for example "Azure Portal"; can be "Unknown" or "Unspecified"), `operation`, property-level `changes` with previous and new values — DOC                                                                                                                    |
| Retention / latency | **14 days**; changes available in under 5 minutes (C0.3) — DOC                                                                                                                                                                                                                                                                                                             |
| Permissions         | Reader (Resource Graph returns what the caller may read) — DOC                                                                                                                                                                                                                                                                                                             |
| Licensing / cost    | No charge stated for Resource Graph — DOC (C0.3)                                                                                                                                                                                                                                                                                                                           |
| Limits              | Resource Graph throttling and paging (P-16, P-03); deleted resources have no snapshot (C0.3)                                                                                                                                                                                                                                                                               |
| Notes               | `changedBy` holds personal data (e-mail). Same handling as Activity Log callers (P-11 dependency note). Microsoft Q&A reports duplicate Create records for disks and snapshots — COMM, NOT VERIFIED                                                                                                                                                                        |
| References          | [Get resource changes](https://learn.microsoft.com/en-us/azure/governance/resource-graph/changes/get-resource-changes); [Change Analysis](https://learn.microsoft.com/en-us/azure/governance/resource-graph/changes/resource-graph-changes); [View changes in the portal](https://learn.microsoft.com/en-us/azure/governance/resource-graph/changes/view-resource-changes) |

## AZ-02 Activity Log presentation (existing source P-11)

| Item                | Finding                                                                                                                                                          |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Portal              | Monitor → Activity log; resource → Activity log                                                                                                                  |
| Endpoint            | Already read: `GET /subscriptions/{id}/providers/Microsoft.Insights/eventtypes/management/values`, 2015-04-01, `$filter` required — DOC (P-11)                   |
| Fields              | Already stored: event id, operation, status, caller, category, correlation id, resource, timestamp                                                               |
| Retention / latency | 90 days; typical latency minutes (P-11) — DOC                                                                                                                    |
| Permissions         | Reader — DOC (P-11)                                                                                                                                              |
| Cost                | None new; no extra requests                                                                                                                                      |
| Notes               | Portal groups the events of one operation; CloudLedger counts individual events (CB-15, KNOWN_LIMITATIONS). Caller is personal data. **Presentation-only work.** |

## AZ-03 Cost Management Forecast (approved V1, P-21, C3)

| Item             | Finding                                                                                                                                                                                                                                                                 |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Portal           | Cost Management → Cost analysis → Forecast                                                                                                                                                                                                                              |
| Endpoint         | `POST {scope}/providers/Microsoft.CostManagement/forecast` — DOC. Reference shown at **2025-03-01**; C0.3 recorded 2026-06-01 as latest; the 2026-06-01 page found today covers the external-cloud variant. Exact latest version for Forecast – Usage: **NOT VERIFIED** |
| Fields           | Rows with cost, date, `CostStatus` (actual vs forecast), currency; `includeActualCost`, `includeFreshPartialCost` options — DOC (C0.3)                                                                                                                                  |
| Filters          | `$filter` supports eq, lt, gt, le, ge, and; not ne, or, not — DOC                                                                                                                                                                                                       |
| Permissions      | Cost Management read actions; Reader vs Cost Management Reader for the forecast: **NOT VERIFIED** (only COMM)                                                                                                                                                           |
| Licensing / cost | Not stated; Cost Management is documented as no-charge (C0.3)                                                                                                                                                                                                           |
| Limits           | 429 with retry header; 503; `nextLink` (C0.3). Accuracy method and history requirements not stated                                                                                                                                                                      |
| Architecture     | **POST not in the read-only guard** — needs an owner-approved addition of the exact forecast path (it is a documented Cost Management read, which AGENTS.md rule 1 already names in spirit)                                                                             |
| References       | [Forecast – Usage](https://learn.microsoft.com/en-us/rest/api/cost-management/forecast/usage)                                                                                                                                                                           |

## AZ-04 Defender plan coverage (approved V1, P-22, C4)

| Item             | Finding                                                                                                                                                                                                                |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Portal           | Defender for Cloud → Environment settings → Defender plans                                                                                                                                                             |
| Endpoint         | `GET {scope}/providers/Microsoft.Security/pricings?api-version=2024-01-01`; optional `$filter=name in (…)` — DOC                                                                                                       |
| Fields           | Per plan (VirtualMachines, CloudPosture, Containers, StorageAccounts, …): `pricingTier` Free or Standard, `subPlan` (for example P1, P2), extensions, enablement time — DOC / DOC-S. Full field list: **NOT VERIFIED** |
| Permissions      | Reader assumed sufficient for GET (`*/read`); REST page does not state the role — ASSUMED                                                                                                                              |
| Licensing / cost | Reading is free; the plans themselves are paid. Reading coverage triggers no charge — ASSUMED from read-only GET                                                                                                       |
| Request volume   | One GET per subscription per sync (≈10–20 plans per response)                                                                                                                                                          |
| Value note       | Explains **why** Defender data is absent or thin ("plan not enabled"), which today is indistinguishable from "nothing found"                                                                                           |
| References       | [Pricings – List](https://learn.microsoft.com/en-us/rest/api/defenderforcloud/pricings/list)                                                                                                                           |

## AZ-05 Azure Policy compliance (approved V1, P-23, C5)

| Item             | Finding                                                                                                                                                                                                                                          |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Portal           | Policy → Compliance                                                                                                                                                                                                                              |
| Endpoint         | Resource Graph `policyresources`, type `microsoft.policyinsights/policystates` (existing guard path) — DOC-S. Alternative REST `POST …/policyStates/latest/queryResults` and `summarize` (2024-10-01) is a POST **outside** the guard (C0.3)     |
| Fields           | `complianceState` (Compliant, NonCompliant, Exempt, Conflict, Unknown, …), policy assignment, definition, set definition, resource id, evaluation details — DOC-S                                                                                |
| Permissions      | Reader for the Resource Graph route — DOC (C0.3)                                                                                                                                                                                                 |
| Licensing / cost | Free for Azure resources — **NOT VERIFIED** on a fetched page (C0.3)                                                                                                                                                                             |
| Limits           | Evaluation latency and retention not stated; Resource Graph paging. Policy states per resource and assignment can be large in governed tenants (scale **NOT VERIFIED**)                                                                          |
| Contract note    | PC-6: Microsoft compliance must be labelled as Azure Policy and kept separate from customer governance requirements                                                                                                                              |
| References       | [Resource Graph samples for Azure Policy](https://learn.microsoft.com/en-us/azure/governance/policy/samples/resource-graph-samples); [Get compliance data](https://learn.microsoft.com/en-us/azure/governance/policy/how-to/get-compliance-data) |

## AZ-06 Azure RBAC role assignments and definitions

| Item             | Finding                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Portal           | Access control (IAM) on every scope                                                                                                                                                                                                                                                                                                                                                                  |
| Endpoint         | Resource Graph `authorizationresources`, types `microsoft.authorization/roleassignments`, `…/roledefinitions` (also `classicadministrators`) — DOC. REST alternative: Role Assignments – List (2022-04-01) — DOC                                                                                                                                                                                     |
| Fields           | Assignment: role definition id, principal id, principal type, scope, created/updated. Definition: role name, type (built-in/custom), assignable scopes, actions, notActions, dataActions — DOC-S                                                                                                                                                                                                     |
| Permissions      | Reader (`Microsoft.Authorization/roleAssignments/read` is within `*/read`) — ASSUMED from built-in role definition                                                                                                                                                                                                                                                                                   |
| Principal names  | **Not in ARM.** Display names of users, groups and service principals require Microsoft Graph (`Directory.Read.All` or equivalent application permission) — a new permission class, and personal data                                                                                                                                                                                                |
| Licensing / cost | None                                                                                                                                                                                                                                                                                                                                                                                                 |
| Value            | MSP access review: who has Owner/Contributor on a client's subscription, custom roles, assignments at subscription scope. Facts only; no "excessive permission" verdict (PC-1)                                                                                                                                                                                                                       |
| References       | [Supported Resource Graph tables](https://learn.microsoft.com/en-us/azure/governance/resource-graph/reference/supported-tables-resources); [Samples by category](https://learn.microsoft.com/en-us/azure/governance/resource-graph/samples/samples-by-category); [Role Assignments – List For Resource](https://learn.microsoft.com/en-us/rest/api/authorization/role-assignments/list-for-resource) |

## AZ-07 Resource locks

| Item           | Finding                                                                                                                                                                                                                 |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Portal         | Resource / resource group / subscription → Locks                                                                                                                                                                        |
| Endpoint       | `GET /subscriptions/{id}/providers/Microsoft.Authorization/locks?api-version=2016-09-01` (also at resource group and resource level) — DOC. Whether locks are also returned by a Resource Graph table: **NOT VERIFIED** |
| Fields         | Lock name, `level` (NotSpecified, CanNotDelete, ReadOnly), notes, owners, scope (from id) — DOC                                                                                                                         |
| Permissions    | `Microsoft.Authorization/locks/read`, within Reader `*/read` — ASSUMED                                                                                                                                                  |
| Request volume | One paged GET per subscription (subscription-level list returns locks at all child scopes — **NOT VERIFIED**; the reference says "all management locks for a subscription")                                             |
| Value          | Shows which resources are protected against deletion or change; frequently asked by MSPs. Facts only                                                                                                                    |
| References     | [Management Locks – List At Subscription Level](https://learn.microsoft.com/en-us/rest/api/resources/management-locks/list-at-subscription-level)                                                                       |

## AZ-08 Azure Backup

| Item          | Finding                                                                                                                                                                                                                                                                                                      |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Portal        | Backup center / Business continuity center; Recovery Services vaults                                                                                                                                                                                                                                         |
| Endpoint      | Resource Graph `recoveryservicesresources`: protected items, backup jobs for Recovery Services vaults and Backup vaults (`microsoft.recoveryservices/vaults/backupjobs`, `microsoft.dataprotection/backupvaults/backupjobs`) — DOC / DOC-S. REST: Backup Protected Items – List (2025-02-01 and later) — DOC |
| Fields        | Protected item: vault, protection state, policy, last backup status and time, workload type. Job: operation, status, start/end, duration, entity — DOC-S; property names differ by vault type                                                                                                                |
| Permissions   | Reader (Resource Graph) — ASSUMED; Backup Reader is the dedicated role                                                                                                                                                                                                                                       |
| Retention     | Job history window in Resource Graph: **NOT VERIFIED** (samples use 7 days)                                                                                                                                                                                                                                  |
| Contract note | Former CloudLedger rule `vm.no_backup` is retired (PC-1, PC-13). Showing Microsoft's protection state and job outcomes is a fact; labelling an unprotected resource as a finding is not allowed (PC-3)                                                                                                       |
| References    | [Query backups using Azure Resource Graph](https://learn.microsoft.com/en-us/azure/backup/query-backups-using-azure-resource-graph); [Backup Protected Items – List](https://learn.microsoft.com/en-us/rest/api/backup/backup-protected-items/list)                                                          |

## AZ-09 Azure Monitor alerts (fired)

| Item        | Finding                                                                                                                                                                                                                                        |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Portal      | Monitor → Alerts                                                                                                                                                                                                                               |
| Endpoint    | Resource Graph `alertsmanagementresources` — DOC-S. Alerts Management REST reference: C0.3 found the page at 404 (**NOT VERIFIED**)                                                                                                            |
| Fields      | `essentials`: severity (Sev0–Sev4), `monitorCondition` (Fired, Resolved), `alertState` (New, Acknowledged, Closed), target resource, signal type, start/last-modified times, alert rule — DOC-S                                                |
| Retention   | **30 days** — DOC                                                                                                                                                                                                                              |
| Semantics   | Resource Graph returns the latest state of each alert, not its transitions — COMM, NOT VERIFIED. CloudLedger observations over time would supply the history                                                                                   |
| Permissions | Reader — ASSUMED (Monitoring Reader is the dedicated role)                                                                                                                                                                                     |
| Value       | Customer-defined Azure alert rules firing on client estates; high operational value for MSPs. These are the **customer's** alert rules evaluated by Azure, attributed to Azure Monitor                                                         |
| References  | [Resource Graph samples for Azure Monitor](https://learn.microsoft.com/en-us/azure/azure-monitor/resource-graph-samples); [Manage alert instances](https://learn.microsoft.com/en-us/azure/azure-monitor/alerts/alerts-manage-alert-instances) |

## AZ-10 Diagnostic settings

| Item           | Finding                                                                                                                                                                                                                                                                          |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Portal         | Resource → Diagnostic settings                                                                                                                                                                                                                                                   |
| Endpoint       | `GET {resourceUri}/providers/Microsoft.Insights/diagnosticSettings?api-version=2021-05-01-preview`; subscription-level settings at `subscriptions/{id}/providers/Microsoft.Insights/diagnosticSettings` — DOC. **Only a preview version is documented**; no stable version found |
| Fields         | Destination (workspace, storage, event hub), log categories and groups, metrics (P-15 contract) — DOC                                                                                                                                                                            |
| Request volume | **One GET per resource**; no documented Resource Graph table — high volume                                                                                                                                                                                                       |
| History        | Read in C1 for the retired rule `monitoring.no_diagnostics` (P-15)                                                                                                                                                                                                               |
| Contract note  | Facts only ("sends Administrative logs to workspace X"); no "missing diagnostics" finding                                                                                                                                                                                        |
| References     | [Diagnostic Settings – List](https://learn.microsoft.com/en-us/rest/api/monitor/diagnostic-settings/list); [Subscription Diagnostic Settings – List](https://learn.microsoft.com/en-us/rest/api/monitor/subscription-diagnostic-settings/list)                                   |

## AZ-11 Defender security alerts (owner: V2)

| Item        | Finding                                                                                                                                                                              |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Endpoint    | `GET /subscriptions/{id}/providers/Microsoft.Security/alerts?api-version=2022-01-01` — DOC. Resource Graph `securityresources` type `microsoft.security/locations/alerts` — DOC-S    |
| Fields      | Alert type, display name, severity, status, entities, remediation steps, start/end times, `SystemAlertId` — DOC (alerts schema)                                                      |
| Permissions | Reader and Security Reader may view alerts — DOC (C0.3, Defender permissions)                                                                                                        |
| Licensing   | Alerts come from paid Defender workload plans — **NOT VERIFIED** on a fetched page                                                                                                   |
| Notes       | Security incidents are personal-data-adjacent (entities: hosts, accounts, IPs)                                                                                                       |
| References  | [Alerts – List](https://learn.microsoft.com/en-us/rest/api/defenderforcloud/alerts/list); [Alerts schema](https://learn.microsoft.com/en-us/azure/defender-for-cloud/alerts-schemas) |

## AZ-12 Defender regulatory compliance (owner: V2)

| Item        | Finding                                                                                                                                                                                                                                            |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Endpoint    | Resource Graph `securityresources` types `microsoft.security/regulatorycompliancestandards` and `…/regulatorycompliancecontrols/regulatorycomplianceassessments` — DOC-S. REST `regulatoryComplianceStandards`: **2019-01-01-preview only** (C0.3) |
| Fields      | Standard state; passed, failed, skipped, unsupported control counts; per assessment passed/failed/skipped resources — DOC-S                                                                                                                        |
| Licensing   | Standards beyond the default Microsoft cloud security benchmark need **Defender CSPM (paid)** — DOC (C0.3)                                                                                                                                         |
| Permissions | Reader for viewing — DOC (C0.3); assigning standards needs Security Admin (not needed)                                                                                                                                                             |
| References  | [Regulatory compliance](https://learn.microsoft.com/en-us/azure/defender-for-cloud/concept-regulatory-compliance-standards); [Defender Resource Graph samples](https://learn.microsoft.com/en-us/azure/defender-for-cloud/resource-graph-samples)  |

## AZ-13 Quotas and usage

| Item           | Finding                                                                                                                                                                                                                                                                                     |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Portal         | Subscription → Usage + quotas; Quotas hub                                                                                                                                                                                                                                                   |
| Endpoint       | `GET {scope}/providers/Microsoft.Quota/usages?api-version=2025-09-01`, scope = subscription + resource provider + **location** — DOC. Per-provider legacy usages (for example `Microsoft.Compute/locations/{l}/usages`) also exist — ASSUMED from common use. No Resource Graph table found |
| Fields         | Usage value, limit, unit, quota name, whether a quota applies — DOC-S                                                                                                                                                                                                                       |
| Request volume | **One GET per subscription × provider × region in use** — moderate to high                                                                                                                                                                                                                  |
| Permissions    | `Microsoft.Quota/usages/read`, within Reader — ASSUMED                                                                                                                                                                                                                                      |
| Value          | Capacity planning for MSPs (vCPU limits before deployments). Factual ratio "used of limit" is a calculation over Microsoft values (PC-9), not a risk verdict                                                                                                                                |
| References     | [Usages – List](https://learn.microsoft.com/en-us/rest/api/quota/usages/list); [Quota REST API](https://learn.microsoft.com/en-us/rest/api/quota/)                                                                                                                                          |

## AZ-14 Service Health impacted resources

| Item        | Finding                                                                                                                                                                                                                                                                                                                                                             |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Portal      | Service Health → Service issues → Impacted resources                                                                                                                                                                                                                                                                                                                |
| Endpoint    | Resource Graph `servicehealthresources`, type `microsoft.resourcehealth/events/impactedresources` (same table as P-06) — DOC                                                                                                                                                                                                                                        |
| Fields      | `targetResourceId`, `targetResourceType`, `targetRegion`, resource name and group, event link — DOC (field table has duplicate rows and a typo; schema to be confirmed)                                                                                                                                                                                             |
| Retention   | 90 days — DOC                                                                                                                                                                                                                                                                                                                                                       |
| Scope note  | The portal shows impacted resources only for active service issues — DOC; whether Resource Graph has the same restriction: **NOT VERIFIED**                                                                                                                                                                                                                         |
| Permissions | Reader — DOC (Resource Graph)                                                                                                                                                                                                                                                                                                                                       |
| Value       | Links an Azure incident to the exact client resources affected. Extends existing Service Health with no new permission                                                                                                                                                                                                                                              |
| References  | [Impacted resources samples](https://learn.microsoft.com/en-us/azure/service-health/resource-graph-impacted-samples); [Impacted resources from outages](https://learn.microsoft.com/en-us/azure/service-health/impacted-resources-outage); [Service Health in Resource Graph](https://learn.microsoft.com/en-us/azure/service-health/azure-resource-graph-overview) |

## AZ-15 Azure budgets (Cost Management budgets; owner: V2)

| Item        | Finding                                                                                                                                                                                                                   |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Endpoint    | `GET {scope}/providers/Microsoft.CostManagement/budgets` (2023-11-01 to 2025-03-01 pages) — DOC. Legacy `Microsoft.Consumption/budgets` — DOC                                                                             |
| Fields      | Amount, time grain, period, current spend, **forecast spend**, notifications (thresholds, contact e-mails), filter — DOC (C0.3)                                                                                           |
| Permissions | `Microsoft.CostManagement/budgets/read`; "Reader and Cost Management Reader can view budgets" — DOC (budget tutorial)                                                                                                     |
| Notes       | Notification contact e-mails are personal data; `forecastSpend` is a Microsoft estimate (PC-10 labelling). Complements, never replaces, CloudLedger internal budgets (PC-6)                                               |
| References  | [Budgets – List](https://learn.microsoft.com/en-us/rest/api/cost-management/budgets/list); [Create and manage budgets](https://learn.microsoft.com/en-us/azure/cost-management-billing/costs/tutorial-acm-create-budgets) |

## AZ-16 Reservations and savings plans (owner: V2 for recommendations)

| Item        | Finding                                                                                                                                                                                                                                                                                                                                                                  |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Endpoints   | Reservations: `GET /providers/Microsoft.Capacity/reservationOrders` and Reservation – List All (2022-11-01) — DOC. Benefit (savings plan) recommendations: `GET {billingScope}/providers/Microsoft.CostManagement/benefitRecommendations` (C0.3) — DOC. Utilization: Cost Management benefit utilization summaries — NOT VERIFIED                                        |
| Permissions | **Not covered by subscription Reader.** Reservations are visible by default only to the purchaser; tenant-wide visibility needs Reservations Reader at tenant level or billing roles — DOC (reservation APIs page) and COMM. Recommendations at billing scope need billing roles                                                                                         |
| Licensing   | None for reading                                                                                                                                                                                                                                                                                                                                                         |
| Notes       | Advisor already returns reservation recommendations (P-08). Utilization is a high-value FinOps fact for MSPs, but the permission model differs per agreement type (EA, MCA, CSP)                                                                                                                                                                                         |
| References  | [Reservation automation APIs](https://learn.microsoft.com/en-us/azure/cost-management-billing/reservations/reservation-apis); [Reservation – List All](https://learn.microsoft.com/en-us/rest/api/reserved-vm-instances/reservation/list-all); [Benefit Recommendations – List](https://learn.microsoft.com/en-us/rest/api/cost-management/benefit-recommendations/list) |

## AZ-17 Management groups

| Item        | Finding                                                                                                                                                                                                   |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Endpoints   | `GET /providers/Microsoft.Management/managementGroups`; Entities – List (2020-05-01) — DOC. Resource Graph `resourcecontainers` for management groups: **NOT VERIFIED**                                   |
| Permissions | `Microsoft.Management/managementGroups/read` (Management Group Reader) — DOC. Reader on a subscription alone does not grant management-group visibility — ASSUMED                                         |
| Value       | Shows the client's hierarchy above subscriptions; also the natural scope for Policy and Cost Management queries. Requires a scope change in onboarding                                                    |
| References  | [Management groups overview](https://learn.microsoft.com/en-us/azure/governance/management-groups/overview); [Entities – List](https://learn.microsoft.com/en-us/rest/api/managementgroups/entities/list) |

## AZ-18 Azure Retail Prices

| Item              | Finding                                                                                                                                                                                                                            |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Endpoint          | `GET https://prices.azure.com/api/retail/prices` with OData `$filter` — DOC. **Unauthenticated, outside ARM**                                                                                                                      |
| Fields            | Retail price, unit, SKU, meter, region, currency, effective date — DOC                                                                                                                                                             |
| Limits            | Commercial cloud only; first-party services only; paging via next link — DOC / COMM                                                                                                                                                |
| Contract conflict | Prices are **retail list prices**, not the customer's negotiated rates. Any CloudLedger use to price resources or estimate savings would be a CloudLedger financial projection (PC-1, PC-10). Also outside the ARM-only read guard |
| References        | [Retail Prices API](https://learn.microsoft.com/en-us/rest/api/cost-management/retail-prices/azure-retail-prices)                                                                                                                  |

---

## Additional candidates found

| ID    | Candidate                                                                                     | Endpoint                                                                                                                                                                                    | Evidence     | Notes                                                                                                 |
| ----- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ | ----------------------------------------------------------------------------------------------------- |
| AZ-19 | Resource Health event history and REST availability for all supported types                   | Resource Health Events – List By Subscription (2022-05-01); `availabilityStatuses` REST per resource (C0.3)                                                                                 | DOC (C0.3)   | Closes the "VM-only" doubt of `healthresources` (KNOWN_LIMITATIONS); REST per resource is high volume |
| AZ-20 | Azure Update Manager patch assessment                                                         | Resource Graph `patchassessmentresources`, `patchinstallationresources` (VMs and Arc servers; summary and per-patch rows; install states Installed, Failed, Pending, NotSelected, Excluded) | DOC          | Facts on pending updates by classification as reported by Microsoft; Reader assumed                   |
| AZ-21 | Planned maintenance and maintenance configurations                                            | Resource Graph `maintenanceresources`, joined with `servicehealthresources` in Microsoft samples                                                                                            | DOC-S        | Extends Service Health planned maintenance to affected VMs and hosts                                  |
| AZ-22 | Cost Management alerts                                                                        | `GET {scope}/providers/Microsoft.CostManagement/alerts` (C0.3: budget, forecast, invoice, credit, quota types; no anomaly type)                                                             | DOC (C0.3)   | Owner: V2                                                                                             |
| AZ-23 | Cost anomalies                                                                                | No documented read API; anomaly alerts are e-mail scheduled actions                                                                                                                         | DOC (C0.3)   | Not implementable as a read                                                                           |
| AZ-24 | Advisor score                                                                                 | No documented REST API (C0.3)                                                                                                                                                               | NOT VERIFIED | Not proposed                                                                                          |
| AZ-25 | Microsoft Graph principal names (for AZ-06)                                                   | Microsoft Graph `directoryObjects/getByIds` or users/servicePrincipals                                                                                                                      | ASSUMED      | New permission class (Graph application permission, admin consent); personal data                     |
| AZ-26 | Typed views of alert rules, action groups, Log Analytics workspaces, Recovery Services vaults | Already in `resources` (inventory)                                                                                                                                                          | DOC (P-03)   | Presentation only; no new API                                                                         |
| AZ-27 | Defender attack paths and cloud security graph                                                | Paid (Defender CSPM)                                                                                                                                                                        | NOT VERIFIED | V2 at most; overlaps PC-1 risk scoring if misused                                                     |

## Reference list (all sources consulted 2026-12-20)

Microsoft Learn: Resource Graph supported tables; samples by category; Get resource changes;
Change Analysis; View resource changes; Forecast – Usage (2025-03-01); Pricings – List
(2024-01-01); Azure Policy Resource Graph samples; Get compliance data; Role Assignments – List
For Resource (2022-04-01); Management Locks – List At Subscription Level (2016-09-01); Query
backups using Resource Graph; Backup Protected Items – List; Resource Graph samples for Azure
Monitor; Manage alert instances; Diagnostic Settings – List (2021-05-01-preview); Subscription
Diagnostic Settings – List; Alerts – List (Defender, 2022-01-01); Alerts schema; Regulatory
compliance standards; Defender Resource Graph samples; Quota Usages – List (2025-09-01);
Service Health impacted resources samples and article; Service Health Resource Graph overview;
Budgets – List; Create and manage budgets; Reservation APIs; Reservation – List All
(2022-11-01); Management groups overview; Entities – List (2020-05-01); Retail Prices API;
Update Manager query logs and samples; Azure built-in roles. Plus the C0.3 reference list
(local evidence) for M-01 to M-16.

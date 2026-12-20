# 05 — Module and feature mapping (final V1 scope)

> The 18 sidebar modules stay; no new module in V1. Every surface follows PC-2 (attribution and
> original values), PC-4 (missing is not a value) and PC-7 (provider state separate from
> workflow). The current design system is reused; the comprehensive UI/UX redesign stays in C7.

## 1. Primary placement

| Module     | New tab or section                                                                                    | Integration               |
| ---------- | ----------------------------------------------------------------------------------------------------- | ------------------------- |
| Changes    | "Azure change history" (separate from CloudLedger's observed differences)                             | Change history            |
| Changes    | "Activity Log"                                                                                        | Activity Log presentation |
| Inventory  | Typed views: alert rules, action groups, vaults, Log Analytics workspaces, maintenance configurations | Typed inventory views     |
| Security   | "Defender plans"                                                                                      | Defender plan coverage    |
| Security   | "Access (Azure RBAC)" — assignments and role definitions, principals by type and id                   | RBAC                      |
| Governance | "Azure Policy compliance" (separate from "Organization requirements")                                 | Policy compliance         |
| Governance | "Resource locks"                                                                                      | Locks                     |
| Costs      | "Microsoft forecast" series and table, labelled as a Microsoft estimate                               | Forecast                  |
| Monitoring | "Azure Monitor alerts"                                                                                | Monitor fired alerts      |
| Monitoring | "Backup" (protected items, recent jobs)                                                               | Azure Backup              |
| Monitoring | "Updates" (patch assessment per machine)                                                              | Patch assessment          |
| Monitoring | Service Health event detail: "Impacted resources"                                                     | Impacted resources        |
| Monitoring | Service Health: "Planned maintenance" with affected resources                                         | Planned maintenance       |

## 2. Secondary integration points

| Module                      | Uses                                                               | What is shown                                                                                                                                                                                 |
| --------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dashboard                   | Alerts, impacted resources, planned maintenance, forecast          | Counts of fired alerts by Microsoft severity; active incidents with impacted resource count; upcoming maintenance; Microsoft forecast tile per currency. All with source and freshness labels |
| Clients                     | Plans, RBAC, Policy, Backup, alerts                                | Per-client summary of Microsoft facts (plan settings, assignment counts, non-compliant counts, failed backup jobs in window, open alerts) — counts only, no scores                            |
| Action Center               | Alerts (OD-AZ-07); existing Defender, Advisor, Service Health      | Fired alerts as provider items with separate workflow                                                                                                                                         |
| Infrastructure Map          | Locks, alerts, Backup, impacted resources                          | Badges on nodes: locked, fired alert, backup item present, impacted by event — each a fact with a link                                                                                        |
| Projects & Environments     | Change history, alerts, Policy, Backup, forecast                   | Filters by project/environment over the same data; forecast shown only per subscription (not allocated)                                                                                       |
| Budgets                     | Forecast                                                           | Microsoft forecast shown next to the organization's own budget, labelled as Microsoft's; no CloudLedger projection; currencies separate                                                       |
| Reports                     | All                                                                | Exports with the same states and labels (change log, access review, Policy compliance, backup jobs, alerts, patch status, forecast)                                                           |
| Notifications               | Alerts, Backup jobs, Service Health, Policy                        | Customer-defined rules on Microsoft facts (for example "notify on Sev0 alert", "notify on failed backup job") — PC-6                                                                          |
| Connections                 | All                                                                | Per-capability status, missing permission, unsupported offer and last complete read                                                                                                           |
| Inventory (resource detail) | Change history, Activity Log, locks, Policy, Backup, alerts, patch | Panels on the resource page                                                                                                                                                                   |

## 3. Wording rules per integration

| Integration        | Must say                                                                                       | Must never say                               |
| ------------------ | ---------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Defender plans     | "Plan setting reported by Defender for Cloud"                                                  | "Protected", "unprotected"                   |
| RBAC               | "Role assignments returned by Azure; excludes Lighthouse, deny and eligible (PIM) assignments" | "Effective access", "excessive", risk labels |
| Policy             | Microsoft compliance state names, assignment, evaluation time                                  | Merged score with organization requirements  |
| Forecast           | "Microsoft Cost Management forecast"                                                           | Totals that add forecast to actual cost      |
| Backup             | "No backup item returned by Azure Backup"                                                      | "Unprotected"                                |
| Alerts             | Monitor condition, alert state (Azure) and workflow (CloudLedger) as three fields              | "Resolved" when only the workflow is closed  |
| Patch              | Counts by Microsoft classification and assessment time                                         | Patch compliance score                       |
| Impacted resources | "Microsoft listed no impacted resources"                                                       | "Not affected"                               |

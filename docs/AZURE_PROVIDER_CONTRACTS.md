# Azure provider contract register

> **Status: authoritative register.** Approved by the owner on 2026-12-13 (CBD-18). It lists
> every Azure source CloudLedger reads, what Microsoft documents about it, what CloudLedger
> assumes, and how far each contract has been verified. §5 says how the register and the
> rules built on it are kept current.
>
> The detailed C1 contract review (`docs/audit/core-business/C1/02_AZURE_PROVIDER_CONTRACTS.md`,
> local only) remains the evidence behind this register. Code: `src/lib/cloud/providers/azure/`
> (`client.ts` holds `API_VERSIONS` and the Resource Graph queries).

**No provider contract has been verified against a live Azure response.** Every code path is
covered by synthetic fixtures (EV-S) modelled on documentation. Some downstream behaviour is
also covered by recorded normalized records (EV-N). No raw responses (EV-R) exist. Evidence
classes are defined in the [integrity contract](./DATA_INTEGRITY_CONTRACT.md) (I-11).

## 1. Sources

| ID   | Source and endpoint                                                                        | API version        | Permission                                                               | Used by (sync stage)                            |
| ---- | ------------------------------------------------------------------------------------------ | ------------------ | ------------------------------------------------------------------------ | ----------------------------------------------- |
| P-01 | Microsoft Entra ID token (`ClientSecretCredential`); multi-tenant admin consent            | n/a                | App registration secret, or admin consent                                | Every job                                       |
| P-02 | `GET /subscriptions`                                                                       | 2022-12-01         | Reader                                                                   | Discover subscriptions                          |
| P-03 | Resource Graph `resources` (POST query)                                                    | 2022-10-01         | Reader                                                                   | Inventory                                       |
| P-04 | ARM resource groups and `…/resources` listings                                             | 2021-04-01         | Reader                                                                   | Inventory (deletion confirmation only)          |
| P-05 | Resource Graph `healthresources` (`microsoft.resourcehealth/availabilitystatuses`)         | 2022-10-01         | Reader                                                                   | Resource Health                                 |
| P-06 | Resource Graph `servicehealthresources` (`Microsoft.ResourceHealth/events`)                | 2022-10-01         | Reader                                                                   | Service Health                                  |
| P-07 | Resource Graph `securityresources` (`microsoft.security/assessments`, Unhealthy; Healthy)  | 2022-10-01         | Reader                                                                   | Defender                                        |
| P-08 | Resource Graph `advisorresources` (`microsoft.advisor/recommendations`)                    | 2022-10-01         | Reader                                                                   | Advisor                                         |
| P-09 | Resource Graph `recoveryservicesresources` (Azure VM protected items)                      | 2022-10-01         | Reader                                                                   | Security evidence (`vm.no_backup`)              |
| P-10 | Cost Management Query (POST), two queries per subscription                                 | 2023-11-01         | Reader or Cost Management Reader (Reader sufficiency not live-validated) | Costs                                           |
| P-11 | Activity Log `…/eventtypes/management/values`                                              | 2015-04-01         | Reader                                                                   | Activity                                        |
| P-12 | Azure Monitor metrics; `metricDefinitions` in the connection check                         | 2023-10-01         | Reader (`Microsoft.Insights/metrics/read`)                               | Metrics                                         |
| P-13 | SQL `…/firewallRules` and `…/auditingSettings/default`                                     | 2023-08-01         | Reader                                                                   | Security evidence (`sql.*`)                     |
| P-14 | App Service `…/config/web`                                                                 | 2023-12-01         | Reader                                                                   | Security evidence (`app.*`)                     |
| P-15 | Diagnostic settings `…/providers/Microsoft.Insights/diagnosticSettings` (Key Vaults, NSGs) | 2021-05-01-preview | Reader                                                                   | Security evidence (`monitoring.no_diagnostics`) |
| P-16 | ARM and Resource Graph throttling (cross-cutting)                                          | n/a                | n/a                                                                      | Every read                                      |
| P-17 | ARM `GET` of a virtual machine (`networkProfile.networkInterfaces`)                        | 2026-04-01         | Reader                                                                   | Security evidence (`vm.public_ip_exposure`)     |
| P-18 | ARM `GET` of each network interface the VM lists (`ipConfigurations`)                      | 2026-03-01         | Reader                                                                   | Security evidence (`vm.public_ip_exposure`)     |

Least-privilege roles: [AZURE_CONNECTION_GUIDE.md](./AZURE_CONNECTION_GUIDE.md). Read-only
guarantee: `AGENTS.md` rule 1.

## 2. Contracts and verification status

"Documented" means stated on the Microsoft page referenced. "Assumed" means CloudLedger relies
on it without documentation, and it stays NOT VERIFIED until EV-P or EV-R evidence exists.

| ID   | Documented behaviour relied on                                                                                                                                         | Assumed, or not documented                                                                              | Missing or ambiguous data handling                                                                                                   | Evidence reached                | Last reviewed |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------- | ------------- |
| P-01 | Token errors                                                                                                                                                           | Error classification messages                                                                           | Fixed messages; secrets never logged                                                                                                 | EV-S                            | Not recorded  |
| P-02 | `nextLink` paging                                                                                                                                                      | —                                                                                                       | Listing failure fails the job; the user's selection is never overwritten                                                             | EV-S, EV-N                      | Not recorded  |
| P-03 | `$top` up to 1000, `$skipToken`, `resultTruncated`, `totalRecords`; caller sees only what it may read                                                                  | Pacing by quota headers is not used (C1-BL-03)                                                          | Incomplete → partial, no deletion inferred; a missing property set must give "incomplete" (C2)                                       | EV-S, EV-N                      | 2026-12-11    |
| P-04 | `ResourceGroupNotFound`; listing                                                                                                                                       | —                                                                                                       | ARM unreachable or 403 → partial, no deletion                                                                                        | EV-S                            | Not recorded  |
| P-05 | Covers virtual machines; "Unknown" after about 10 minutes without a signal                                                                                             | —                                                                                                       | No signal → "unknown", never "healthy"                                                                                               | EV-S, EV-N                      | 2026-12-11    |
| P-06 | Event types and states; emerging issues are not in Resource Graph                                                                                                      | —                                                                                                       | Unreadable start time → partial; resolve only from a complete result                                                                 | EV-S                            | 2026-12-11    |
| P-07 | Reader may view recommendations                                                                                                                                        | Status codes documented (2026-12-13); freshness: **NOT VERIFIED**                                       | Resolve only on Healthy or confirmed deletion (F-12)                                                                                 | EV-S, EV-N                      | 2026-12-11    |
| P-08 | Statuses New, InProgress, Completed, Postponed, Dismissed; Resource Graph availability                                                                                 | Why one portal item was not returned (CB-16)                                                            | Inactive states honoured                                                                                                             | EV-S, EV-N                      | 2026-12-11    |
| P-09 | Backup item shape (Microsoft sample)                                                                                                                                   | —                                                                                                       | Incomplete → `vm.no_backup` unknown                                                                                                  | EV-S                            | 2026-12-07    |
| P-10 | HTTP 204; `nextLink`; at most two group-bys; 429 with retry-after; latency 8–24 hours (EA/MCA) and up to 72 hours (pay-as-you-go); rerating until day 5 or the invoice | 204 meaning per endpoint; precision (sources say 8 or 15 decimals); quota header values                 | 204 → "unknown: no content returned"; a failed read keeps existing data; page cap 200                                                | EV-S, EV-N                      | 2026-12-11    |
| P-11 | `$filter` required; 90-day retention; latency of minutes                                                                                                               | Category cannot be filtered or selected; portal grouping differs (CB-15)                                | 1-hour overlap; idempotent by `eventDataId`                                                                                          | EV-S, EV-N                      | 2026-12-11    |
| P-12 | At most 20 metric names; no AutoAdjustTimegrain unless asked; 93-day retention                                                                                         | Bucket alignment for an aligned start and end inclusivity: **NOT DOCUMENTED** (F-510 check enforces it) | Misaligned, duplicate or other-grain points rejected → partial; "no data" is not zero                                                | EV-S (no metric points in EV-N) | 2026-12-11    |
| P-13 | Firewall rule and auditing policy shapes                                                                                                                               | —                                                                                                       | Failure → affected checks unknown, with the reason                                                                                   | EV-S                            | 2026-12-07    |
| P-14 | Site configuration shape                                                                                                                                               | —                                                                                                       | Failure → unknown                                                                                                                    | EV-S                            | 2026-12-07    |
| P-15 | Settings, destinations, log categories and groups                                                                                                                      | Preview API version                                                                                     | Missing destination or logs, unreadable entries → unknown                                                                            | EV-S                            | 2026-12-13    |
| P-16 | ARM token bucket (250, refill 25 per second); Retry-After                                                                                                              | —                                                                                                       | Retry-After respected up to 5 minutes, then deferred with a bounded follow-up; otherwise back-off of 1–30 seconds, at most 4 retries | EV-S                            | 2026-12-11    |
| P-17 | NIC references in `networkProfile.networkInterfaces`, no `$expand` needed                                                                                              | —                                                                                                       | Unreadable or empty list, or failed read → unknown, never a pass                                                                     | EV-S                            | 2026-12-13    |
| P-18 | `publicIPAddress` is a reference `{id}`, omitted when nothing is bound (response example); Static or Dynamic allocation                                                | —                                                                                                       | Failed read or unreadable configuration → unknown; separate reads are not one snapshot; Resource Graph conflict → unknown            | EV-S                            | 2026-12-13    |

Dates for P-09, P-13 and P-14 are the security rule catalog's verification date
(`SECURITY_RULES.md`). The 2026-12-11 review is the C1 contract review.

## 3. Dependencies and limitations

| ID                 | Downstream modules                                                                  | Known limitations                                                                         |
| ------------------ | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| P-03, P-04         | Every module; changes; governance; map; finding resolution                          | Resource Graph can lag ARM and silently omits what the caller may not read                |
| P-05, P-06         | Monitoring, Action Center, resource-health notifications                            | Resource Health documented for VMs only; emerging Service Health issues not available     |
| P-07               | Security, Action Center, security notifications                                     | Defender alerts and Secure Score not read; absence never resolves                         |
| P-08               | Recommendations, Action Center, savings                                             | One known count difference (CB-16)                                                        |
| P-09, P-13 to P-15 | Security rules (evidence is evaluated, not stored)                                  | At most 600 HTTP requests per run (retries and pages count); a skipped read gives unknown |
| P-17, P-18         | Security rules (`vm.public_ip_exposure`; evaluated, not stored)                     | At most 200 of the 600 requests per run (retries count); a skipped read gives unknown     |
| P-10               | Costs, budgets, forecasts, anomalies, savings, reports, governance, notifications   | Provider latency and rerating; storage precision `numeric(18,6)`                          |
| P-11               | Changes (counts and correlation)                                                    | Caller identities are personal data                                                       |
| P-12               | Monitoring; underutilized VM, oversized plan and no-monitoring-data recommendations | At most 200 resources per run, oldest attempt first                                       |

## 4. Microsoft references

| ID                   | References (Microsoft Learn)                                                                                                                                                                                                                                                                                                                                                  |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P-03                 | [Resource Graph overview](https://learn.microsoft.com/en-us/azure/governance/resource-graph/overview), [paging](https://learn.microsoft.com/en-us/azure/governance/resource-graph/concepts/paging-results), [large data sets](https://learn.microsoft.com/en-us/azure/governance/resource-graph/concepts/work-with-data)                                                      |
| P-05                 | [Resource Health overview](https://learn.microsoft.com/en-us/azure/service-health/resource-health-overview), [supported resource types](https://learn.microsoft.com/en-us/azure/service-health/resource-health-checks-resource-types)                                                                                                                                         |
| P-06                 | [Service Health in Resource Graph](https://learn.microsoft.com/en-us/azure/service-health/azure-resource-graph-overview), [samples](https://learn.microsoft.com/en-us/azure/service-health/resource-graph-samples)                                                                                                                                                            |
| P-07                 | [Defender for Cloud permissions](https://learn.microsoft.com/en-us/azure/defender-for-cloud/permissions)                                                                                                                                                                                                                                                                      |
| P-08                 | [Advisor in Resource Graph](https://learn.microsoft.com/en-us/azure/advisor/advisor-azure-resource-graph), [state management](https://learn.microsoft.com/en-us/azure/advisor/advisor-azure-state-management)                                                                                                                                                                 |
| P-09                 | [Azure VM backup support matrix](https://learn.microsoft.com/en-us/azure/backup/backup-support-matrix-iaas)                                                                                                                                                                                                                                                                   |
| P-10                 | [Query – Usage (2023-11-01)](https://learn.microsoft.com/en-us/rest/api/cost-management/query/usage?view=rest-cost-management-2023-11-01), [understand cost data](https://learn.microsoft.com/en-us/azure/cost-management-billing/costs/understand-cost-mgt-data)                                                                                                             |
| P-11                 | [Activity Logs – List (2015-04-01)](https://learn.microsoft.com/en-us/rest/api/monitor/activity-logs/list?view=rest-monitor-2015-04-01), [activity log](https://learn.microsoft.com/en-us/azure/azure-monitor/essentials/activity-log), [schema](https://learn.microsoft.com/en-us/azure/azure-monitor/essentials/activity-log-schema)                                        |
| P-12                 | [Metrics – List (2023-10-01)](https://learn.microsoft.com/en-us/rest/api/monitor/metrics/list?view=rest-monitor-2023-10-01), [Metric Definitions – List](https://learn.microsoft.com/en-us/rest/api/monitor/metric-definitions/list?view=rest-monitor-2023-10-01), [aggregation](https://learn.microsoft.com/en-us/azure/azure-monitor/metrics/metrics-aggregation-explained) |
| P-13                 | [Firewall Rules – List By Server](https://learn.microsoft.com/en-us/rest/api/sql/firewall-rules/list-by-server?view=rest-sql-2023-08-01), [server auditing policy](https://learn.microsoft.com/en-us/rest/api/sql/server-blob-auditing-policies/get?view=rest-sql-2023-08-01)                                                                                                 |
| P-14                 | [Web Apps – Get Configuration](https://learn.microsoft.com/en-us/rest/api/appservice/web-apps/get-configuration)                                                                                                                                                                                                                                                              |
| P-15                 | [Diagnostic Settings – List](https://learn.microsoft.com/en-us/rest/api/monitor/diagnostic-settings/list)                                                                                                                                                                                                                                                                     |
| P-16                 | [ARM throttling](https://learn.microsoft.com/en-us/azure/azure-resource-manager/management/request-limits-and-throttling), [Resource Graph throttling](https://learn.microsoft.com/en-us/azure/governance/resource-graph/concepts/guidance-for-throttled-requests)                                                                                                            |
| P-17                 | [Virtual Machines – Get](https://learn.microsoft.com/en-us/rest/api/compute/virtual-machines/get)                                                                                                                                                                                                                                                                             |
| P-18                 | [Network Interfaces – Get](https://learn.microsoft.com/en-us/rest/api/virtualnetwork/network-interfaces/get)                                                                                                                                                                                                                                                                  |
| Security rules       | Per rule, in [SECURITY_RULES.md](./SECURITY_RULES.md) (generated from the rule definitions)                                                                                                                                                                                                                                                                                   |
| Recommendation basis | Per rule, in `src/lib/domain/recommendation-basis.ts`                                                                                                                                                                                                                                                                                                                         |

P-01, P-02 and P-04 have no reference recorded in the table yet. Adding them is part of the
next quarterly review.

**R1 references (C1, 2026-12-13).** Read for the C1 remediation round R1 (CBD-22):

- [Assessments – List](https://learn.microsoft.com/en-us/rest/api/defenderforcloud/assessments/list)
  (P-07): `AssessmentStatusCode` is Healthy, Unhealthy or NotApplicable; NotApplicable is
  documented as an assessment that did not happen. Only Healthy resolves a finding.
- [Subscriptions – List](https://learn.microsoft.com/en-us/rest/api/resources/subscriptions/list)
  (P-02): `SubscriptionState` is Enabled, Warned, PastDue, Disabled or Deleted. The page does
  not state why a subscription stops being listed, so CloudLedger names no cause for it.
- [Resource Graph overview](https://learn.microsoft.com/en-us/azure/governance/resource-graph/overview)
  (P-03, P-07, P-08): results are limited to what the caller may read, without an indication
  that they may be partial, and are indexed with a short latency. Absence from a result is
  therefore not evidence of deletion or resolution.
- [Advisor overview](https://learn.microsoft.com/en-us/azure/advisor/advisor-overview) (P-08):
  Advisor can take up to a day to recognize an action; the page does not state what happens to
  a recommendation once its issue is fixed. Advisor absence never retires a recommendation.
- [Reactivate a disabled subscription](https://learn.microsoft.com/en-us/azure/cost-management-billing/manage/subscription-disabled)
  (P-02): the page does not describe read access to a Disabled subscription. CloudLedger does
  not read one and keeps its stored data (C1-14); live behaviour is a C1-B.1 question.

## 5. Documentation and rule lifecycle

The goal is to notice Microsoft changes that matter, without building monitoring
infrastructure. **A documentation change triggers an engineering review. It never changes
evaluation logic automatically.**

### 5.1 What is tracked

- **Provider contracts:** the rows above, each with its API version, references, documented
  behaviour, assumptions, evidence class, dependents, limitations and last-reviewed date.
- **Security rules:** identifier, Microsoft sources and `verifiedOn` date are recorded in
  `src/lib/domain/security-rules.ts`; the catalog is generated into `SECURITY_RULES.md`.
- **Recommendation bases:** sources and `verifiedOn` in `recommendation-basis.ts`.
- **Rule versions:** not yet recorded. Proposal for C4: add a version number to each rule and
  basis, increased whenever its logic or basis changes, with an entry in §5.5.

### 5.2 Review cadence

| Review                    | When                                                                                                                                          | What                                                                                                                                                                               | Effort     |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| **Monthly change review** | Once a month                                                                                                                                  | Check Azure update and retirement notices for the services and pinned API versions in §1, and the preview API (P-15) first. Record "no change" or open an engineering review item. | Short      |
| **Quarterly review**      | Once a quarter                                                                                                                                | Re-read every reference in §4 and every rule and basis source. Update "last reviewed" and `verifiedOn` only where the page was actually read. Record differences.                  | Detailed   |
| **Mandatory review**      | Before a release (C10 onward); before changing an endpoint, API version or parser; when a contract test or live run contradicts an assumption | Review the affected rows and rules. The release or change does not proceed with an unreviewed affected row.                                                                        | Per change |

### 5.3 From documentation change to code change

1. **Record** the change in §5.4, with the page, the date and what changed.
2. **Identify impact** from §3 (downstream modules) and the rules citing the page.
3. **Classify** it as a finding under [DEVELOPMENT_FRAMEWORK.md](./DEVELOPMENT_FRAMEWORK.md):
   a safety blocker, a correctness or accuracy defect, a future-phase item, a limitation, or
   no impact.
4. **Change** the contract or rule only through the owning phase: fixtures updated,
   regression tests, an increased rule version, and independent verification against
   pre-written acceptance criteria.
5. **Deprecations:** a retired API version is planned into the owning phase before the
   retirement date. A preview version is replaced when a stable version covers the fields
   used.

### 5.4 Review log

| Date       | Scope                                                                                                                | Result                                                                                    |
| ---------- | -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| 2026-12-07 | Security rule sources (20 rules); SQL API version                                                                    | Recorded in the rule catalog. The full source review of all 20 rules (F-08) is still open |
| 2026-12-11 | C1 contract review (P-03, P-05 to P-08, P-10 to P-12, P-16)                                                          | Documented and assumed behaviour recorded; see §2                                         |
| 2026-12-13 | Diagnostic settings fields (P-15); NSG, network interface and public IP documents for the VM and NSG rules (CBD-17d) | Omission semantics adopted only where documented and the documents agree                  |

### 5.5 Rule change log

| Date       | Rule                                                | Change                                                                                                                         |
| ---------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 2026-12-13 | `nsg.management_ports_open`                         | Evaluated per address family; unrecognized values and incomplete allows give unknown (CX-VREM-R-01, R2-01b, R2-01c)            |
| 2026-12-13 | `monitoring.no_diagnostics`                         | Missing destination or logs, and entries with neither category nor group, give unknown (CX-VREM-R-02, R2-02)                   |
| 2026-12-13 | `vm.public_ip_exposure`                             | The network interface and public IP documents must agree (CX-VREM-R-01). Open: CX-VREM-F-03 (public IP without properties)     |
| 2026-12-13 | `cost.unused_public_ip`; recommendation basis texts | Corroborated against network interfaces; bases follow Microsoft wording; unknown basis shown as "unrecorded" (CX-VREM-R-03/04) |

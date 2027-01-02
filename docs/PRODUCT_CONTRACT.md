# CloudLedger V1 product contract

> **Status: binding.** Approved by the owner on 2026-12-14 (C0.3 decisions OD-C03-01 to
> OD-C03-22). It ranks with [DATA_INTEGRITY_CONTRACT.md](./DATA_INTEGRITY_CONTRACT.md); the
> two are read together. Where another document conflicts with this one, this one wins until
> the owner decides otherwise. `AGENTS.md` summarizes it.
>
> **Amended by the owner on 2026-12-24 (GR-01):** Microsoft Graph Core is part of the product as a
> separate, optional, read-only connection (§1, PC-12, PC-15, §5). Phase 1 (the customer's own
> application) was implemented on 2026-12-25; the live test with Microsoft and the release are open.
>
> **Amended with the owner's approval of 2026-12-31:** identity facts, history and checks within the same three
> permissions (PC-16, §5).

## 1. Product identity

CloudLedger is a **unified Azure visibility, organization, reporting and management platform
for MSPs and cloud teams**.

**Microsoft provides the technical intelligence. CloudLedger provides organization,
visibility and workflow. The customer makes the decisions.**

CloudLedger is not:

- an independent cloud advisor;
- a security assessment engine;
- an infrastructure optimization engine;
- a technical risk assessment engine;
- an automated remediation platform;
- a financial prediction engine.

Microsoft Azure is the authoritative source of Azure technical information:

- assessments and recommendations;
- compliance and health states;
- technical severities;
- provider scores and provider estimates.

CloudLedger retrieves, synchronizes, stores, normalizes, organizes, aggregates, explains and presents that information without changing its meaning. It also implements customer-defined business management. It is strictly read-only toward Azure and Microsoft Graph.

Microsoft Entra ID, read through the optional Microsoft Graph connection, is the authoritative source of
directory information: users, groups and applications.

## 2. Rules

| #         | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **PC-1**  | **No CloudLedger technical conclusions.** CloudLedger does not generate:<br>• infrastructure, configuration, optimization or remediation recommendations;<br>• advice to delete, resize, stop or replace resources;<br>• security findings, verdicts or severities;<br>• compliance or health verdicts;<br>• savings estimates, forecasts or anomaly conclusions;<br>• technical risk, posture or urgency scores.<br>It never substitutes its own conclusion when Microsoft information is unavailable                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **PC-2**  | **Microsoft information is attributed and keeps its meaning.** Every Microsoft assessment, recommendation, score, state, forecast or estimate is shown with:<br>• its Microsoft service;<br>• its original identifier, values, state, timestamps, category, units and currency;<br>• the time CloudLedger last observed it.<br>A friendly label never replaces access to the original provider value. Different Microsoft lifecycle states are not interchangeable                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **PC-3**  | **Facts are allowed; unsupported conclusions are not.** Resource properties already returned by Azure may be shown as values (for example "Public network access: Enabled"). They are not turned into pass/fail, risk, severity, health or advice, and no extra collection is added to recreate a retired assessment                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| **PC-4**  | **Missing is not a value.** Missing information never silently becomes:<br>• zero or false;<br>• healthy, compliant or passed;<br>• a "medium" severity or confidence;<br>• resolved;<br>• "no recommendations" or "no findings".<br>The states of `DATA_INTEGRITY_CONTRACT.md` I-4 and I-5 apply, and a value Microsoft omits is "not provided"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| **PC-5**  | **Explanation is not recommendation.** Explanations of Azure services, properties, metrics and Microsoft findings rest on linked official Microsoft documentation and do not tell the customer what to change. Microsoft-provided actions are shown as Microsoft guidance                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **PC-6**  | **Customer rules are the customer's.** Budgets, thresholds, governance policies, classifications and triage decisions are labelled as the organization's own. Results against them are never presented as Microsoft security, Azure Policy or Azure compliance results, and they are not mixed with Microsoft states into a score                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **PC-7**  | **Provider state is separate from workflow.** Microsoft's state (for example Advisor Completed, Defender Healthy, "not returned since") is stored and shown separately from the customer's workflow status. Synchronization never changes any of these, and a provider record missing from a response is not resolved:<br>• the customer's workflow status;<br>• the assignee;<br>• notes;<br>• decisions;<br>• history                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| **PC-8**  | **One record per provider item, never merged.** Advisor recommendations and Defender assessments are separate records, each keeping its Microsoft identity, evidence, state and history. Related records may be linked or navigated, never merged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **PC-9**  | **Factual calculations over stated coverage.** Counts, totals, percentages and comparisons state their coverage. They never sum different currencies, never present a partial aggregate as complete and current, and never present a historical value as current                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| **PC-10** | **Estimates only from Microsoft.** Forecasts and savings are Microsoft's (Cost Management forecast, Advisor savings), attributed and labelled as estimates with Microsoft's basis (for example Advisor's retail prices):<br>• each Advisor savings estimate is shown individually, with its amount at the precision Microsoft returned, currency, period only where official Microsoft documentation establishes it (otherwise "Period not specified by Microsoft"; never inferred from a field name), Microsoft identity and documented limitations;<br>• CloudLedger calculates and presents **no aggregate of Advisor savings estimates** (no "potential savings" total) on any surface (OD-C03-15 as amended, CBD-28a). An authoritative Microsoft aggregate may be considered separately, with its own provider contract;<br>• forecasts are never actual costs;<br>• CloudLedger computes no financial projection in V1                                                                                                                                                                                     |
| **PC-11** | **Ordering is not judgment.** Lists may be sorted by Microsoft severity or impact, by date, by status, by assignee or by a customer-defined value. CloudLedger computes no urgency, importance or risk score                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| **PC-12** | **Read-only Microsoft access.** `AGENTS.md` rule 1 applies. Azure: GET, plus the documented Resource Graph and Cost Management POST queries. Microsoft Graph: GET only. CloudLedger changes only its own application data and authorized customer workflow                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **PC-13** | **Retired CloudLedger conclusions stay history.** Records produced by retired CloudLedger engines are kept with their workflow and history, marked retired, excluded from current views and aggregates, and never relabelled as Microsoft records. Missing Microsoft identities or evidence are never reconstructed by inference                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| **PC-14** | **Demo and test data stay synthetic and isolated.** Synthetic data exists only in the public demo and on labelled disposable test stacks. It is marked synthetic wherever shown, including synthetic Microsoft-attributed items, and never enters a real workspace                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **PC-15** | **Microsoft Graph is a separate, optional connection.** Azure works without it, and neither connection gives access to the other or changes it:<br>• the customer chooses its own application for it, or one application for Azure and Microsoft Graph of one client (GR-11). One application is one identity: whoever has its secret can use both, and CloudLedger says so before the choice and never calls it isolated;<br>• it uses only read permissions that an administrator of the customer's tenant consented to;<br>• the access covers the whole tenant, and CloudLedger says so before the customer connects;<br>• CloudLedger never asks for a further permission on its own; a new one is an owner decision;<br>• directory data is shown as Microsoft returned it, without a conclusion about risk, privilege or effective access;<br>• a name is shown for an Azure principal only on a sure match within the same organization, client and tenant; otherwise the id stays, with the reason;<br>• directory data is personal data and is handled under [PRIVACY.md](./PRIVACY.md#microsoft-graph) |
| **PC-16** | **Identity checks state facts, not findings.** From complete reads CloudLedger may say that a credential expired or expires, that an application has no owner, and that an application holds a permission on a fixed, documented list (`docs/progress/IDENTITY_V1_EXPANSION.md` §5):<br>• each is labelled as a CloudLedger check, with its directory and the time of the read, and never as a finding of Microsoft;<br>• none has a severity or a score. Recommendations shows, apart from Azure Advisor and named as CloudLedger's, the usual step for each check with Microsoft's own guidance (owner approval 2026-12-31);<br>• requested permissions are never called granted, and incomplete reads never support "none";<br>• a change is what two complete reads returned differently, worded "no longer returned", never "deleted"                                                                                                                                                                                                                                                                        |

## 3. Provider-state rules

| Event                                                                                                | Provider state                                                                            | Customer workflow                   |
| ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ----------------------------------- |
| Microsoft returns the item, active                                                                   | Current state and time recorded; "not returned" mark cleared                              | Unchanged. A new item starts `open` |
| Microsoft returns it in a closed state (Advisor Completed, Postponed or Dismissed; Defender Healthy) | State and time recorded; the item leaves current Microsoft views as "closed in Microsoft" | **Unchanged**                       |
| Complete read, item not returned                                                                     | "Not returned since <time>"; the first time is kept                                       | Unchanged                           |
| Incomplete read: items it returned                                                                   | As in the two rows above (`DATA_INTEGRITY_CONTRACT.md` I-7)                               | Unchanged                           |
| Incomplete read: items it did not return; read failed; subscription not read                         | Unchanged                                                                                 | Unchanged                           |
| The customer changes status, assignee or note                                                        | —                                                                                         | Changed, with history               |
| Severity, impact, savings or text changes                                                            | The current value replaces the previous one                                               | Unchanged                           |

**Current views and totals** contain only records that meet all of the following:

- not retired;
- not closed in Microsoft;
- returned by the latest complete read of their source;
- otherwise flagged with their "not returned since" time.

Counts use current records only. Advisor savings estimates are never totalled (PC-10,
OD-C03-15 as amended, CBD-28a).

## 4. Allowed CloudLedger value

- Multi-tenant and multi-client management.
- Connections and subscriptions.
- Inventory, relationships supported by provider evidence, and maps.
- Projects, environments, classification and ownership.
- Actual costs and factual aggregation.
- Internal budgets and thresholds.
- Customer governance requirements with factual indicators.
- RBAC.
- Search, filter, group and compare.
- Assignment and workflow.
- Notifications from provider facts or customer-defined conditions.
- Reports and exports with the same semantics as the application.
- Audit history.
- Data availability, completeness and freshness.
- Historical observations and changes.

## 5. Microsoft sources in V1

| Source                                                                                               | Phase                                           | Provider contract                        |
| ---------------------------------------------------------------------------------------------------- | ----------------------------------------------- | ---------------------------------------- |
| Resource Graph inventory, ARM deletion confirmation                                                  | C1 (implemented)                                | `AZURE_PROVIDER_CONTRACTS.md` P-03, P-04 |
| Cost Management actual costs                                                                         | C1 (implemented)                                | P-10                                     |
| Azure Advisor recommendations                                                                        | C1 (implemented)                                | P-08                                     |
| Defender for Cloud assessments                                                                       | C1 (implemented)                                | P-07                                     |
| **Microsoft Secure Score and Secure Score controls**                                                 | C1 (S1)                                         | P-19                                     |
| Resource Health, every type Microsoft returns                                                        | C1 (S4)                                         | P-05                                     |
| Service Health, Activity Log, Azure Monitor metrics                                                  | C1 (implemented)                                | P-06, P-11, P-12                         |
| Resource Graph change history, Activity Log presentation, typed inventory views                      | C2 (implemented; live data read)                | P-20, P-11, P-03                         |
| Azure RBAC role assignments (principal ids and types; not effective access)                          | C2 (implemented; live data read)                | P-24                                     |
| Management locks (where defined; no child-scope claim)                                               | C2 (implemented; live read empty)               | P-25                                     |
| Cost Management Forecast (subscription level, once a day, apart from actual cost)                    | C3 (implemented; LIVE open)                     | P-21                                     |
| Defender plan settings (subscription level; configuration, not protection)                           | C4 (implemented; live data read)                | P-22                                     |
| Azure Policy compliance (assignment summaries; NonCompliant, Error, Conflicting states; counts only) | C5 (implemented; live data read)                | P-23                                     |
| Azure Monitor fired alerts (Microsoft condition and state beside the customer's workflow)            | C5 (implemented; live data read, resolved only) | P-26                                     |
| Azure Backup items and jobs (Recovery Services and Backup vaults)                                    | C5 (implemented; live read empty)               | P-27                                     |
| Update Manager patch assessment (latest summary)                                                     | C5 (implemented; live read empty)               | P-28                                     |
| Service Health impacted resources and planned maintenance                                            | C5 (implemented; live data read, partly)        | P-06, P-29, P-30                         |

C2–C6 sources (OD-AZ-01..18): Reader is the only mandatory role; Reader sufficiency of each
source is confirmed only by live reads. The acceptance of 2026-12-22 confirmed it where Microsoft
returned data; an empty answer does not prove access ([closure](./progress/C1_C6_CLOSURE.md)). The Azure
connection makes no Microsoft Graph lookup (principals stay ids; names can come only from the optional
connection below). No Retail Prices, no CloudLedger estimate, anomaly or score, and no percentage computed over Microsoft's records. Absence of a Microsoft record is never shown as healthy,
compliant, protected, up to date, unaffected or resolved. Provider state never overwrites the
customer's workflow (alerts keep their own status and assignee).

### Microsoft Graph Core (phase 1 implemented 2026-12-25, not live-verified)

An optional connection beside the Azure sources above (PC-15). All permissions are **application**
permissions with admin consent, and each covers the whole Entra tenant.

| Source                                                                                             | Permission             | Status                                                                                |
| -------------------------------------------------------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------- |
| Users: basic profile                                                                               | `User.ReadBasic.All`   | P-31; implemented. Microsoft's documentation is contradictory, so a live test decides |
| Groups: basic properties, no memberships                                                           | `Group.ReadBasic.All`  | P-32; implemented                                                                     |
| Direct members of groups, by id; never called the complete or effective membership                 | `Group.ReadBasic.All`  | P-40; implemented                                                                     |
| App registrations, enterprise applications and the dates of their credentials; never secret values | `Application.Read.All` | P-33, P-34; implemented                                                               |
| Owners, granted and requested application permissions, federated credentials                       | `Application.Read.All` | P-33, P-36 to P-39, P-41; implemented                                                 |

- **Phase 1** is customer managed: the customer's own application, separate from the one for Azure or, by
  the customer's choice, the same one for one client (GR-11, 2026-12-25). Implemented and tested with synthetic data; the live test needs its own approval.
- **Phase 2**, a CloudLedger-managed application, is only designed and needs its own approval.
- Each source is in the [provider register](./AZURE_PROVIDER_CONTRACTS.md) (P-31 to P-41).
- A connection whose application holds a permission that can change something is refused; further read
  permissions are only named (GR-10).
- Design and decisions: [plan](./progress/MICROSOFT_GRAPH_CORE_PLAN.md); evidence and gaps:
  [traceability](./progress/MICROSOFT_GRAPH_CORE_TRACEABILITY.md).

Deferred to V2:

- Defender security alerts;
- Defender regulatory compliance;
- Azure budgets;
- Cost Management alerts;
- reservation and savings-plan recommendations.

## 6. Acceptance

Every phase report shows, for each surface it changes:

- the source class of each displayed value (Microsoft, factual calculation, customer-defined, synthetic);
- that no PC-1 output remains;
- that PC-4 states render in the application and in its exports;
- that PC-7 holds under §3.

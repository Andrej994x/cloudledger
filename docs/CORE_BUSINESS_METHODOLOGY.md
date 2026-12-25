# Core business methodology

> **Status: authoritative.** Approved by the owner on 2026-12-13 (CBD-18). This document
> describes what each CloudLedger module does, which Azure data it needs, what CloudLedger
> derives, and how correctness is established. Every module is bound by the
> [data and recommendation integrity contract](./DATA_INTEGRITY_CONTRACT.md). Provider details
> are in the [Azure provider contract register](./AZURE_PROVIDER_CONTRACTS.md). Phases and
> finding ownership are in [DEVELOPMENT_FRAMEWORK.md](./DEVELOPMENT_FRAMEWORK.md).
>
> The full feature specification remains [PRODUCT_SPECIFICATION.md](./PRODUCT_SPECIFICATION.md).
> Where the specification and this methodology differ on how a conclusion is reached, this
> document and the integrity contract win.

## 1. Product

CloudLedger is a multi-tenant SaaS for managed service providers and cloud teams. It connects
read-only to customer Azure tenants and consolidates inventory, cost, security, health,
change, governance and recommendation data, organized by organization, client,
subscription, project and environment.

### 1.1 Scope status (2026-12-14, CBD-28 S1–S3 implemented on the C1 branch)

| Area                                                                       | Status                                                                                                                                           |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Authentication, organizations, roles, MFA, RLS, audit triggers             | Implemented. Independent verification of R1–R7 pending; OD-02 open                                                                               |
| Azure connection (service principal; multi-tenant consent)                 | Implemented. Not live-validated; multi-tenant consent is owner-run (V-EXT-2)                                                                     |
| Synchronization engine and worker, including the scoped development worker | Implemented on the C1 branch. Not live-validated                                                                                                 |
| Nine capabilities (see §2)                                                 | Implemented. Live status: not verified                                                                                                           |
| Microsoft Defender for Cloud and Secure Score (V1)                         | Implemented and locally tested; CloudLedger rules and posture score retired and archived (S1). Not live-validated                                |
| Azure Advisor recommendations (V1)                                         | Implemented and locally tested; CloudLedger rules, merge and savings summary retired (S2). Individual savings estimates only. Not live-validated |
| Actual costs and budgets (V1)                                              | Implemented and locally tested; forecast and anomaly detection retired (S3). Azure Budgets and the Cost Management forecast APIs are not used    |
| Change detection                                                           | Implemented as configuration snapshot comparison. Desired-state (IaC) drift is not implemented                                                   |
| Governance, Action Center, notifications, reports and CSV, audit log       | Implemented. Open items are owned by C5 and C6                                                                                                   |
| Landing page, public demo, onboarding                                      | Implemented                                                                                                                                      |
| Production hosting, hosted worker, production email                        | Not done (C10, [DEPLOYMENT_READINESS.md](./DEPLOYMENT_READINESS.md))                                                                             |
| Other cloud providers                                                      | Planned, not started ([KNOWN_LIMITATIONS.md](./KNOWN_LIMITATIONS.md))                                                                            |

**Not read today:** Azure Budgets, Cost Management forecast and anomaly APIs, Defender
alerts, Azure Policy compliance, Log Analytics, reservation and savings-plan APIs. Reading any of them needs a
provider contract entry and an owner decision.

### 1.2 Module dependencies

```
Connection and credentials ─► Sync engine ─► Inventory (relationships, snapshots)
                                             ├─► Security evidence ─► Security rules ─► Posture ─┐
                                             ├─► Defender ────────────────────────────────────────┤
                                             ├─► Resource and Service Health ─► Monitoring ───────┤
                                             ├─► Metrics ─► Monitoring, recommendations ──────────┤
                                             ├─► Costs ─► Budgets, forecasts, anomalies, savings ─┤
                                             ├─► Advisor ─► Recommendations ──────────────────────┤
                                             └─► Activity Log ─► Changes (counts, correlation)    │
Inventory snapshots ─► Changes, governance denominators, classification ──────────────────────────┤
All of the above ─► Action Center, notifications, dashboard, reports and CSV, audit ◄──────────────┘
```

Inventory completeness gates everything downstream: an incomplete inventory never infers a
deletion or resolves a finding (integrity contract I-7).

## 2. Methodology by module

Each module lists: the problem it solves; the Azure data it needs; what Microsoft supplies,
what CloudLedger derives and what is organization policy; the method; the evidence a
conclusion requires; how uncertainty is shown; how correctness is tested; and the owning
phase.

### 2.1 Cloud connections and synchronization

- **Problem:** reliable, read-only, tenant-isolated collection.
- **Azure data:** token, subscription list, every capability read
  ([register](./AZURE_PROVIDER_CONTRACTS.md) rows P-01 to P-04).
- **Microsoft:** HTTP, paging and throttling semantics.
- **CloudLedger:** capability states (available, partial, missing permission, unsupported,
  error, unknown), coverage, follow-up retries, connection status.
- **Policy:** sync interval, 1 to 168 hours.
- **Method:** staged jobs with lease fencing; each stage fails in isolation
  ([SYNCHRONIZATION.md](./SYNCHRONIZATION.md)).
- **Evidence:** a job outcome must match its capability results.
- **Uncertainty:** `partial`, with one reason per affected item.
- **Tested by:** synthetic integration tests on the disposable stack; pgTAP for leases and
  RLS; live acceptance (C1-B) for actual 429 and 204 behaviour.
- **Phase:** C1.

### 2.2 Inventory and relationships

- **Problem:** what exists and how it is connected.
- **Azure data:** Resource Graph `resources`; ARM listings to confirm deletions.
- **Microsoft:** resource documents.
- **CloudLedger:** normalized resources, relationships (network interface to VM, public IP
  to network interface, subnet membership), the map, change events.
- **Policy:** classification rules. A manual assignment always wins.
- **Evidence:** a complete snapshot; a deletion also needs ARM confirmation.
- **Uncertainty:** `missing_since`, partial inventory. A resource returned without its
  property set must be shown as incomplete, never as "none".
- **Tested by:** reconciliation against recorded portal evidence; recorded normalized
  records; synthetic deletion and missing-resource fixtures.
- **Phase:** C2.

### 2.3 Costs, budgets and forecasts

- **Problem:** what was spent, against what plan, and where it is heading.
- **Azure data:** Cost Management Query, daily `ActualCost`.
- **Microsoft:** cost amounts and currencies.
- **CloudLedger:**
  - per-currency daily totals;
  - **month-end forecast:** known month-to-date amounts plus the trailing 7-day average
    daily spend multiplied by the remaining and unknown days; unknown days are never zero;
  - **anomalies:** a day above the trailing 14-day median by more than 3 scaled MADs, by at
    least 25% and by a minimum amount, with at least 10 days of history;
  - budget utilization.
- **Policy:** budget amounts and thresholds. CloudLedger budgets are internal and never
  touch Azure Budgets.
- **Evidence:** each day used must be covered, and amounts combined must share a currency.
- **Uncertainty:** the value dimensions (I-4); "incomplete: x of y days".
- **Tested by:** property tests for formatting and aggregation; synthetic edge cases
  (sub-cent, zero versus unknown, several currencies, month boundaries); hand-calculated
  reconciliation.
- **Phase:** C3. Details: [COST_MANAGEMENT.md](./COST_MANAGEMENT.md).

### 2.4 Security and compliance (CloudLedger checks) — retired

Retired by the V1 product contract (CBD-28, OD-C03-02, OD-C03-03): CloudLedger no longer
evaluates security configuration or computes a posture score. Findings of the former checks
are archived (`retired_reason = 'cloudledger_check_retired'`) with their workflow history and
are excluded from every current figure. Microsoft security data is covered by §2.5 and the
Secure Score contract P-19 ([PRODUCT_CONTRACT.md](./PRODUCT_CONTRACT.md)).

### 2.5 Microsoft Defender for Cloud

- **Problem:** Microsoft's own security assessments.
- **Azure data:** Resource Graph `securityresources` (assessments with status Unhealthy).
- **Microsoft:** the findings themselves.
- **CloudLedger:** nothing beyond display and lifecycle. Defender is a separate capability,
  and its failure is never hidden behind CloudLedger's checks.
- **Policy:** notification threshold (CBD-02: high and critical).
- **Evidence:** a complete result before resolving a finding by its absence.
- **Tested by:** contract fixtures (status codes and freshness are not yet verified);
  deduplication against Advisor security items; count reconciliation.
- **Phase:** C4.

### 2.6 Azure Advisor

- **Problem:** Microsoft's own recommendations.
- **Azure data:** Resource Graph `advisorresources`.
- **Microsoft:** recommendation text, impact and savings estimate.
- **CloudLedger:** merge with CloudLedger rules per concern and resource, keeping the larger
  estimate in the same currency, with each source's basis shown.
- **Evidence:** Advisor's inactive states (Completed, Postponed, Dismissed) are honoured.
- **Uncertainty:** recorded count differences stay open until reconciled (CB-16).
- **Tested by:** count reconciliation against the portal; merge fixtures.
- **Phase:** C4. CB-16 stays in C1.

### 2.7 Recommendations and optimization (CloudLedger rules)

- **Problem:** savings and hygiene opportunities that Advisor does not cover.
- **Azure data:** inventory, costs, metrics.
- **CloudLedger:** 10 rules (unattached disk, unused public IP, stopped but not deallocated,
  underutilized VM, oversized App Service plan, missing required tag, unclassified
  environment, missing budget, stale connection, no monitoring data); savings estimates
  from billed charges; an overlap-free savings summary.
- **Microsoft:** the guidance each rule cites (`recommendation-basis.ts`). An unknown basis is
  shown as "unrecorded".
- **Policy:** governance rules feed the governance recommendations.
- **Evidence:** CPU rules need at least 7 distinct, day-aligned days; no savings without a
  priced basis.
- **Tested by:** unit rules; savings property tests; basis text review against sources.
- **Phase:** C4. The savings aggregation is shared with C3.

### 2.8 Monitoring and metrics

- **Problem:** utilization and monitoring coverage.
- **Azure data:** Azure Monitor metrics.
- **Microsoft:** metric values.
- **CloudLedger:** per-resource metric status (collected, no data, rejected, partial,
  deferred, failed), charts, and the monitoring-gap recommendation (only "no data" counts).
- **Evidence:** complete, aligned buckets; the bucket in progress is never stored.
- **Tested by:** synthetic fixtures (done); live confirmation of bucket alignment (C1-B).
- **Phase:** C1 for collection, C5 for views.

### 2.9 Resource Health and Service Health

- **Problem:** whether Azure reports a resource or service problem.
- **Azure data:** Resource Graph `healthresources` and `servicehealthresources`.
- **Microsoft:** the health states and events.
- **CloudLedger:** state mapping only. Health is never inferred from absence: no signal is
  "unknown", not "healthy". A status is recorded for every resource type the source returns,
  with Microsoft's labels (Available, Degraded, Unavailable, Unknown); a resource without one
  shows "No Resource Health data returned" (OD-C03-13). Microsoft documents the Resource Graph
  table for virtual machines only; reading the REST availability statuses for every supported
  type would be a new provider contract (not implemented).
- **Tested by:** contract fixtures; comparison with the portal.
- **Phase:** C1 for collection, C5 for views.

### 2.10 Governance

- **Problem:** tagging, classification, ownership and budget coverage.
- **Azure data:** inventory tags; costs for budget coverage.
- **CloudLedger:** a 0–100 composite score of tag, environment, ownership and budget coverage;
  governance recommendations.
- **Policy:** this module is organization policy and says so ("not a Microsoft requirement").
- **Evidence:** denominators based on applicability, stated in the UI (CBD-04).
- **Tested by:** recomputing scores from stored data; policy precedence fixtures.
- **Phase:** C5.

### 2.11 Infrastructure changes and drift

- **Problem:** what changed, when, and who did it.
- **Azure data:** inventory snapshots; Activity Log events.
- **CloudLedger:** created, changed and deleted events with a field-level diff. Volatile
  metadata and anything that looks like a secret are removed before storage. Activity Log
  supports counts and correlation.
- **Not implemented:** desired-state drift against infrastructure as code (backlog).
- **Evidence:** a complete snapshot; a confirmed deletion.
- **Tested by:** synthetic change fixtures; Activity Log reconciliation (CB-15).
- **Phase:** C2. Activity reconciliation stays in C1.

### 2.12 Action Center

- **Problem:** what to look at first across all clients.
- **CloudLedger:** a transparent score, impact × urgency, across findings, recommendations,
  budgets and sync problems (`action-center.ts`).
- **Policy:** the weights are CloudLedger defaults.
- **Tested by:** unit tests on the score; consistency with module pages.
- **Phase:** C6.

### 2.13 Notifications

- **Problem:** telling people when something needs attention.
- **CloudLedger:** eight categories (budget threshold, cost anomaly, security finding,
  resource health, sync failed, credential expiring, infrastructure change,
  recommendation), with deduplication and user preferences.
- **Policy:** CBD-02 requires a producer for every category and partial-sync notifications.
- **Tested by:** a producer test per category.
- **Phase:** C6 (CB-60, CB-61).

### 2.14 Reports and dashboards

- **Problem:** shareable, consistent summaries.
- **CloudLedger:** eight reports, CSV export, dashboard KPIs.
- **Evidence:** each section states its period or effective time and its scope; currencies
  are never combined.
- **Tested by:** a field-by-field consistency matrix across dashboard, module pages, Action
  Center, reports and CSV.
- **Phase:** C6. Presentation in C7.

### 2.15 Identity (Microsoft Entra ID)

- **Source:** Microsoft Graph, through the optional connection (P-31 to P-35). Without it, everything
  else works.
- **What is shown:** users, groups, app registrations and enterprise applications as Microsoft returned
  them, with the date of the last complete read of each list.
- **Counts** are stored objects of one connection that Microsoft returned in the last complete read. A
  list that was never read completely has no count. Tenants are never added up.
- **Credentials:** the end date Microsoft returned, compared with today. The entries of one single
  sign-on certificate count once. "No credentials" only when Microsoft returned both lists empty.
- **Names in Azure role assignments:** only on a match of organization, client, tenant, principal type
  and object id.
- **No conclusions:** nothing is called risky, privileged, unused or inactive, and an expiry date is a
  date, not a severity.

### 2.16 Audit logging

- **Problem:** who did what inside CloudLedger.
- **Data:** application events only; no Azure data.
- **CloudLedger:** the `audit_logs` trail, written by database triggers.
- **Policy:** audit semantics per CBD-05.
- **Tested by:** pgTAP and integration tests.
- **Phase:** C6 (CB-63). Security aspects are on the release-readiness register.

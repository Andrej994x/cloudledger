# 04 — Business value and feasibility matrix

> **Round 2 update (2026-12-20):** the owner's proposed final V1 scope is in `07` §1; readiness
> per integration, based on full documentation reads, is in [`11`](./11_API_READINESS_MATRIX.md).
> Ratings below are unchanged except: Policy permission is now DOC (Reader stated); Backup job
> window is 14 days; patch assessment window is 7 days; Monitor alerts have a stable REST API
> (2019-03-01) besides Resource Graph.

> Ratings are planning judgements (ASSUMED) built on the facts in `03`. Target users: MSP
> engineers and account managers, MSP finance, client cloud teams, auditors (read-only roles).

## 1. Scoring

| Dimension    | High / Low means                                                                                                                                                             |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Value        | How directly it answers an MSP's recurring question about a client estate                                                                                                    |
| Complexity   | S: query plus existing patterns; M: new table, capability and UI tab; L: new permission model, new scope or new guard path plus several surfaces                             |
| Permission   | R: Reader on the subscription is enough (DOC or ASSUMED); R+: Cost Management Reader or a dedicated read role; X: billing, tenant, management-group or Microsoft Graph scope |
| Availability | Whether typical client tenants return data without paid plans or special setup                                                                                               |
| Op. cost     | Requests per sync and storage growth (CloudLedger side; Microsoft reads cost nothing)                                                                                        |
| Maturity     | Stable API, preview, or sample-only schema                                                                                                                                   |

## 2. Matrix

| ID    | Candidate                           | Value                                | Cx                                  | Perm                      | Availability                                                                   | Op. cost                            | Maturity                             | Contract fit                                                   |
| ----- | ----------------------------------- | ------------------------------------ | ----------------------------------- | ------------------------- | ------------------------------------------------------------------------------ | ----------------------------------- | ------------------------------------ | -------------------------------------------------------------- |
| AZ-01 | Change history                      | High                                 | M                                   | R                         | Every tenant                                                                   | Low (1 paged query; 14-day window)  | Stable (Resource Graph)              | Good; personal data in `changedBy`                             |
| AZ-02 | Activity Log presentation           | High                                 | S                                   | R                         | Every tenant (already stored)                                                  | None                                | Stable (2015-04-01)                  | Good                                                           |
| AZ-03 | Cost forecast                       | Medium-high                          | M                                   | R+ (NOT VERIFIED)         | Tenants with readable costs                                                    | Low (1 POST per subscription)       | Stable                               | Good if labelled Microsoft estimate (PC-10); guard change      |
| AZ-04 | Defender plan coverage              | High (explains absent security data) | S                                   | R (ASSUMED)               | Every tenant                                                                   | Low (1 GET per subscription)        | Stable (2024-01-01)                  | Good                                                           |
| AZ-05 | Policy compliance                   | High                                 | M                                   | R                         | Tenants with policy assignments (most have default initiatives — NOT VERIFIED) | Medium (can be large)               | Sample-based schema                  | Good; separate from customer governance (PC-6)                 |
| AZ-06 | RBAC assignments and definitions    | High for MSPs                        | M (ids only) / L (with names)       | R (ids); X (names, Graph) | Every tenant                                                                   | Low                                 | Stable                               | Good as facts; no "excessive access" verdict                   |
| AZ-07 | Resource locks                      | Medium                               | S                                   | R (ASSUMED)               | Tenants that use locks                                                         | Low (1 GET per subscription)        | Stable (2016-09-01)                  | Good                                                           |
| AZ-08 | Azure Backup                        | High                                 | M                                   | R (ASSUMED)               | Tenants using Azure Backup                                                     | Low-medium                          | Sample-based schema; two vault types | Good as facts; retired `vm.no_backup` rule must not return     |
| AZ-09 | Monitor fired alerts                | High                                 | M                                   | R (ASSUMED)               | Tenants with alert rules                                                       | Low; 30-day window                  | Sample-based; REST page NOT VERIFIED | Good; attributed to Azure Monitor and the customer's own rules |
| AZ-10 | Diagnostic settings                 | Low-medium                           | M                                   | R                         | Every tenant                                                                   | **High** (per resource)             | **Preview API only**                 | Facts only; preview risk                                       |
| AZ-11 | Defender alerts                     | High (security teams)                | M                                   | R                         | Paid Defender plans                                                            | Low                                 | Stable (2022-01-01)                  | Owner V2                                                       |
| AZ-12 | Regulatory compliance               | Medium-high (auditors)               | M                                   | R                         | Paid Defender CSPM beyond MCSB                                                 | Low                                 | REST preview; Resource Graph samples | Owner V2                                                       |
| AZ-13 | Quotas and usage                    | Medium                               | M                                   | R (ASSUMED)               | Every tenant                                                                   | Medium-high (per provider × region) | Stable (2025-09-01)                  | Good as factual ratio                                          |
| AZ-14 | Service Health impacted resources   | High                                 | S                                   | R                         | Tenants with incidents                                                         | Low                                 | Stable table; schema to confirm      | Good                                                           |
| AZ-15 | Azure budgets                       | Medium                               | S-M                                 | R / R+ (DOC)              | Tenants with Azure budgets                                                     | Low                                 | Stable                               | Owner V2                                                       |
| AZ-16 | Reservations, savings plans         | High (FinOps)                        | L                                   | X                         | EA/MCA/CSP-dependent                                                           | Low                                 | Stable but permission varies         | Owner V2 (recommendations)                                     |
| AZ-17 | Management groups                   | Medium                               | M                                   | X                         | Enterprise tenants                                                             | Low                                 | Stable                               | Needs onboarding scope change                                  |
| AZ-18 | Retail Prices                       | Low for this product                 | M                                   | none (public)             | n/a                                                                            | Low                                 | Stable                               | **Conflicts** with PC-1/PC-10 and the ARM-only guard           |
| AZ-19 | Resource Health all types / history | Medium-high                          | M (history) / L (REST per resource) | R                         | Every tenant                                                                   | Low (events) / High (per resource)  | Stable                               | Already approved in principle (S4)                             |
| AZ-20 | Update Manager patch assessment     | Medium-high                          | M                                   | R (ASSUMED)               | Tenants with periodic assessment enabled                                       | Low                                 | Stable tables                        | Facts only                                                     |
| AZ-21 | Planned maintenance                 | Medium                               | S                                   | R                         | Every tenant with VMs                                                          | Low                                 | Samples                              | Good                                                           |
| AZ-22 | Cost Management alerts              | Low-medium                           | S                                   | R+                        | Tenants with budgets/alerts                                                    | Low                                 | Stable                               | Owner V2                                                       |
| AZ-23 | Cost anomalies                      | —                                    | —                                   | —                         | No read API                                                                    | —                                   | —                                    | Not implementable                                              |
| AZ-24 | Advisor score                       | —                                    | —                                   | —                         | No documented API                                                              | —                                   | —                                    | Not proposed                                                   |
| AZ-25 | Graph principal names               | Medium (makes AZ-06 readable)        | L                                   | X                         | Every tenant                                                                   | Low                                 | Stable                               | Personal data; consent change                                  |
| AZ-26 | Typed views of existing inventory   | Medium                               | S                                   | R                         | Every tenant                                                                   | None                                | Stable                               | Good                                                           |
| AZ-27 | Attack paths                        | Medium                               | L                                   | R                         | Paid Defender CSPM                                                             | Low                                 | NOT VERIFIED                         | V2 at most                                                     |

## 3. Evaluation cards

Each card answers the remaining evaluation questions. Database, placement and verification
details are in `05`, `06` and `08`.

### AZ-01 Change history

- **Purpose:** who changed what, when, and through which client, for every resource.
- **Value:** answers the first question in every incident review and client escalation; makes
  the existing Changes module authoritative (today it diffs CloudLedger snapshots between syncs
  and cannot name the actor).
- **Reader sufficient:** yes (DOC). **Cost:** none.
- **Volume / frequency:** one paged Resource Graph query per connection per sync, window since the
  last complete read, overlap like P-11; every full sync.
- **Depends on:** inventory (resource mapping); Activity Log for correlation (shared correlation id — NOT VERIFIED).
- **Unavailable / empty / denied:** empty result with a complete read → "no changes returned by
  Microsoft in the window", never "no changes"; history older than 14 days exists only from
  stored observations and is labelled with its observation window; 403 → capability
  `missing_permission`; failure keeps stored rows.

### AZ-02 Activity Log presentation

- **Purpose:** control-plane operations (deployments, role changes, deletes, policy actions).
- **Value:** high; data is already collected and paid for in requests.
- **Reader sufficient:** yes. **Volume:** none new.
- **Unavailable:** existing capability states; portal grouping difference explained (CB-15).

### AZ-03 Cost forecast

- **Purpose:** Microsoft's forecast of month-end cost per subscription.
- **Value:** finance users ask for it; replaces nothing (CloudLedger forecasting is retired).
- **Reader sufficient:** NOT VERIFIED (same open question as P-10).
- **Volume:** one POST per subscription per costs run (daily at most is enough).
- **Depends on:** costs capability, currency handling.
- **Unavailable:** `SubscriptionCostDisabled` or 204 → "forecast unavailable" with Microsoft's
  reason; never computed by CloudLedger; never mixed into actual totals; currencies never summed.

### AZ-04 Defender plan coverage

- **Purpose:** which Defender plans are on (Free/Standard, sub-plan) per subscription.
- **Value:** turns "no security findings" into "Defender for Servers is not enabled on this
  subscription" — a fact, not advice.
- **Volume:** one GET per subscription per full sync.
- **Unavailable:** 403 → missing permission; a plan absent from the response → "not returned",
  never "off".

### AZ-05 Policy compliance

- **Purpose:** Azure Policy's own compliance states per assignment and resource.
- **Value:** high for regulated clients; gives Governance a Microsoft-sourced counterpart to
  customer rules.
- **Volume:** one paged query; possibly large — store per assignment summary plus non-compliant
  resource states first (scope decision OD-06 in `09`).
- **Unavailable:** no assignments → "no policy assignments returned"; Unknown/Conflict shown as
  Microsoft states; never "compliant" by default.

### AZ-06 RBAC

- **Purpose:** who has which role at which scope on each client subscription.
- **Value:** MSP access reviews and offboarding checks; audit evidence.
- **Reader sufficient:** yes for assignments and definitions; **no** for principal names.
- **Volume:** one paged query per connection.
- **Unavailable:** principal shown by id and type when no name source is authorized; denied →
  missing permission.

### AZ-07 Resource locks

- **Purpose:** which scopes are locked (CanNotDelete, ReadOnly).
- **Volume:** one GET per subscription.
- **Unavailable:** no locks with a complete read → "no locks returned"; denied → missing permission.

### AZ-08 Azure Backup

- **Purpose:** protection state, last backup result and recent job outcomes as Microsoft reports.
- **Value:** recurring MSP reporting item ("were backups successful last week?").
- **Volume:** two paged queries per connection (items, jobs).
- **Unavailable:** a resource without a protected item is "no backup item returned by Azure
  Backup", not "unprotected"; failed jobs are Microsoft job states.

### AZ-09 Monitor fired alerts

- **Purpose:** alerts fired by the client's Azure Monitor alert rules, with severity and state.
- **Value:** high; gives the Action Center operational events beyond Defender/Advisor.
- **Volume:** one paged query per connection per sync, 30-day window.
- **Unavailable:** no alert rules → "no fired alerts returned"; history older than 30 days only
  from observations.

### AZ-10 Diagnostic settings

- **Purpose:** where each resource sends logs and metrics.
- **Value:** low-medium; mostly feeds compliance evidence. Preview API and per-resource
  volume make it a V2 candidate.

### AZ-13 Quotas

- **Purpose:** used vs limit per quota per region.
- **Volume:** grows with regions × providers; restrict to compute and network in regions where
  inventory has resources.

### AZ-14 Service Health impacted resources

- **Purpose:** which client resources an Azure incident affects.
- **Volume:** one query, same table as P-06.
- **Unavailable:** no rows → "Microsoft listed no impacted resources", never "not affected".

### AZ-19 to AZ-21

- **AZ-19:** Resource Health event history gives context to current states; REST per resource only if
  `healthresources` proves VM-only in a live run.
- **AZ-20:** patch compliance facts per machine; only where periodic assessment is enabled —
  otherwise "no assessment returned".
- **AZ-21:** upcoming maintenance per VM/host; joins existing Service Health planned maintenance.

### Not proposed

- **AZ-18 Retail Prices:** pricing resources from list prices would be a CloudLedger estimate.
- **AZ-23, AZ-24:** no read API.
- **AZ-27:** paid, and close to risk scoring.

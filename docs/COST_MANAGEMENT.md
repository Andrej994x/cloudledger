# Cost management (FinOps)

CloudLedger shows actual cloud spend per organization, client, subscription, project,
environment, service, resource group, region and resource; forecasts the month-end; detects
spikes; and tracks internal budgets. All logic is in pure, unit-tested functions
(`src/lib/domain/costs.ts`, `cost-aggregate.ts`, `budgets.ts`; tests in `tests/unit/domain`).

Two rules apply everywhere:

1. **Amounts in different currencies are never added together.** CloudLedger has no
   exchange-rate source in V1. Totals, charts and budgets are computed per currency; a
   multi-currency view shows one figure per currency (for example `€571 + $61.7`).
2. **Missing data is never zero.** If Cost Management is not permitted or did not answer, the
   UI says "data unavailable" with the reason; a day whose cost is unknown is shown as a gap,
   not as €0 — and a day Azure confirmed as free is shown as 0, not as a gap (see "Zero versus
   unknown days").

## Ingestion

The sync engine queries Azure Cost Management for each selected subscription
(`POST …/providers/Microsoft.CostManagement/query`, a read operation):

| Setting     | Value                                                                             |
| ----------- | --------------------------------------------------------------------------------- |
| Type        | `ActualCost`, in the billing currency — estimated until invoiced (see below)      |
| Granularity | Daily                                                                             |
| Grouping    | Two queries, each within the documented limit of two group-by clauses (see below) |
| Window      | Per subscription (see "Coverage and backfill")                                    |
| Permission  | Cost read on the subscription: Reader (`*/read`), else Cost Management Reader     |

**What the amounts are (F-154).** CloudLedger shows Cost Management's actual-cost data, not
invoice amounts. Microsoft
([Understand Cost Management data](https://learn.microsoft.com/en-us/azure/cost-management-billing/costs/understand-cost-mgt-data),
verified 2026-12-07): all costs are estimated until an invoice is generated and do not include
free or prepaid credits (nor support charges or taxes); open-month data is estimated only and
can change until the fifth day after the billing period ends, and current-period charges can be
rerated until the invoice closes; usage typically appears within 8–24 hours (EA, MCA) or up to
72 hours (pay-as-you-go); which purchases (Marketplace, commitment discounts) are included
depends on the agreement and offer. The cost pages say so, and the incremental cost window
re-reads the previous month during its first five days.

**Two queries (F-01).** The Query API accepts at most two group-by clauses
([Query – Usage, 2023-11-01](https://learn.microsoft.com/en-us/rest/api/cost-management/query/usage?view=rest-cost-management-2023-11-01),
verified 2026-12-07). CloudLedger therefore asks for (ResourceId, ServiceName) and
(ResourceId, ChargeType) and joins them per resource, day and currency:

- both breakdowns must add up to the same total (compared in exact micro-units), otherwise
  the read is treated as incomplete and the previous data is kept;
- with one service the charge-type split applies to it; with one charge type the service
  split applies; when Azure reports several of both for one resource and day, the service
  amounts are kept exactly and the charge type is stored as `mixed` ("Mixed (split not
  reported)") — the split is never guessed;
- the **resource group** is taken from the ARM resource ID (exact); the **region** is the
  location of the inventoried resource, and "None" when the resource is not in inventory;
  the meter category is no longer collected.

The Cost Details API (`generateCostDetailsReport`) would return every column in one report, but
Microsoft documents it only for Enterprise Agreement and Microsoft Customer Agreement
customers, so it cannot replace the query for pay-as-you-go, MSDN or Visual Studio
subscriptions.

**Strict parsing (F-02, F-03).** Every row must carry a numeric amount, a date and a
three-letter currency, and the required columns must be present; otherwise the whole read is
treated as malformed. A missing amount is never read as zero and no row is silently dropped.
A documented **HTTP 204** ("Resource is not available") is reported as cost data unavailable
for that subscription (capability "unsupported"), never as zero cost (F-156).

**Atomic replacement (F-02).** The rows of one subscription and window are staged and then
replaced in one database transaction (`sync_commit_costs`), together with the subscription's
coverage. A failure keeps the previous rows and coverage. Re-running a sync is idempotent.

**Coverage and backfill (F-504).** `cloud_subscriptions.cost_history_from` and
`cost_complete_at` record each subscription's contiguous history of complete reads. A
subscription whose history does not reach 90 days back (first sync, missing permission, an
unavailable or failed read) is read for the full 90 days on the next run. Otherwise the
window starts at the earliest of: 10 days back, the start of the current month (and of the
previous month during the first 5 days of a month, while it can still be restated), and the
day before the last complete read, so missed runs never leave a gap.

**Partial results (F-503).** When some subscriptions can be read and others cannot, the cost
capability, the job and the connection are reported as partial with the affected
subscriptions named; their previous data is kept, and budget evaluation and anomaly detection
are skipped for that run. The Costs and Budgets pages show which connections' cost data is
incomplete or unavailable, so totals are never presented as complete.

Cost rows are linked to inventory resources by resource ID, which lets costs roll up to
projects and environments through classification.

## Zero versus unknown days (F-13, F-24)

A day without cost records means one of two things, and CloudLedger keeps them apart
(`costCoverage` and `denseDailySeries` in `src/lib/domain/costs.ts`):

- **Confirmed zero** — the day lies inside the scope's coverage: on or after the latest
  `cost_history_from` and at least `COST_SETTLE_DAYS` (3) days before the earliest
  `cost_complete_at` of the scope's selected subscriptions that have been read completely.
  Azure was asked for that day after its usage had time to arrive (up to 72 hours,
  [Understand Cost Management data](https://learn.microsoft.com/en-us/azure/cost-management-billing/costs/understand-cost-mgt-data),
  verified 2026-12-07) and returned nothing: the cost is 0.
- **Unknown** — any other day: before the history, within the last three days of the last
  complete read, or after it. Charts show a gap ("No data" in the tooltip).

A day **with** records always shows their sum, including an explicit 0.

| Calculation        | Confirmed zero day         | Unknown day                                                   |
| ------------------ | -------------------------- | ------------------------------------------------------------- |
| Totals, charts     | 0                          | not added; a gap; the chart summary counts them               |
| "Data through"     | counts as data             | does not                                                      |
| 7-day run rate     | included (lowers the rate) | excluded from the average                                     |
| Month-end forecast | —                          | projected at the run rate, like the days not yet billed       |
| Budget spend       | 0                          | not added; projected in the forecast; the budget card says so |
| Anomaly baseline   | included                   | excluded; an unknown day is never flagged                     |
| Month over month   | compared                   | the comparison is marked incomplete                           |

Subscriptions that were never read completely have no coverage; their costs are missing and the
cost coverage notice names them.

## Analytics

| Metric             | Definition                                                                                                                                           |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Spend this month   | Month-to-date actual cost                                                                                                                            |
| Month over month   | Month-to-date vs the **same number of days** of the previous month (avoids a misleading "−60 %" early in the month)                                  |
| Month-end forecast | Month-to-date + trailing 7-day average daily spend (known days, zeros included) × (days not yet billed + unknown days). Labelled as an estimate.     |
| Anomaly            | A day above the trailing 14-day median by more than 3 scaled MADs **and** by ≥ 25 % **and** by a minimum absolute amount; needs ≥ 10 days of history |
| Top contributors   | Largest resources/services by cost in the selected currency                                                                                          |

Anomalies found during a sync create notifications for members with `costs.view`.

## Budgets

Budgets are **internal to CloudLedger** — they do not create or read Azure budgets.

- **Scope:** organization, client, subscription, project or environment.
- **Period:** monthly, quarterly or annual; amount and currency; alert thresholds in percent
  (default 50 / 80 / 90 / 100).
- **Status:** `on_track`, `forecast_over` (forecast above the amount), `warning` (from the
  first threshold ≥ 80 %), `exceeded` (≥ 100 %), `no_data`.
- **Spend:** only cost rows in the budget's currency count; rows in other currencies are
  excluded and the budget shows that limitation.
- **Alerts:** each threshold crossed by **actual** spend alerts once per period
  (`budget_alerts`) and notifies members with `costs.view` (high priority at 100 %). A
  forecast above the amount is shown as the `forecast_over` status and in the Action Center; it
  does not send a separate notification.
- Permission: `budgets.manage` (Owner, Administrator, Finance).

## Cost-based recommendations

The recommendation engine (`src/lib/domain/recommendations.ts`) receives each resource's
last-30-day cost **per currency and per Azure service** (`resource_cost_breakdown`) and only
gives an amount it can explain (B3-W2):

| Rule                          | Estimated monthly savings                                                                                                                                                      |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Unattached disk               | The charges billed to the disk (deleting it ends them)                                                                                                                         |
| Unassociated public IP        | The charges billed to the address                                                                                                                                              |
| Stopped but allocated VM      | The VM's own **Virtual Machines** (compute) charges: a deallocated VM is not billed for compute, while disks and networking continue (Microsoft, VM states and billing) — F-06 |
| Underutilized VM, plan sizing | **None.** Savings depend on a target size CloudLedger has no price for; the current cost is shown as evidence instead of a fixed percentage (F-06)                             |

- A resource billed in several currencies gets **no single estimate**; every currency is
  listed in the evidence and the limitation says why (F-506).
- Every recommendation shows its **basis** (F-08, CX-VREM4-04, `src/lib/domain/recommendation-basis.ts`):
  - for CloudLedger cost rules, the Microsoft Learn page it rests on, the date that page was
    verified and where CloudLedger's rule differs from it;
  - for governance items, that they are the organization's own policy, not a Microsoft
    requirement;
  - for Azure Advisor items, that the content is Advisor's;
  - for operational notices, that no Microsoft recommendation applies.
- Azure Advisor cost recommendations keep Advisor's own estimate. When Advisor and a
  CloudLedger rule describe the same concern, the merged item keeps both actions (labelled by
  source), takes the larger same-currency estimate and records its source
  (`evidence.savingsSource`) with that source's limitations first (F-170).
- Savings totals (recommendations page, executive and optimization reports) never add
  estimates that may overlap (F-06, CX-VREM3-02):
  - for one resource, the largest estimate counts, because alternatives for the same resource
    cannot both be realized;
  - a subscription-wide estimate (for example a reservation) may cover the same usage as the
    resource estimates under it, so the larger of the two — the subscription estimate or the
    sum below it — counts; a client-wide estimate is weighed against its subscriptions the
    same way;
  - a resource estimate whose subscription is not recorded may belong to any of the client's
    subscriptions, so those estimates together are weighed against the subscriptions as one
    alternative, never added to them (CX-VREM-R-04).

  The total is therefore conservative. The number of estimates left out is shown, and
  currencies are never combined.

- CPU-based rules count **distinct, day-aligned** daily buckets (F-510) and are retired only
  for a resource with at least seven such days of CPU history; missing or partial metrics keep
  an open item open (F-153).

## Reports

The cost report (Reports → Cost) exports the selected period as CSV (formula-injection safe)
or a print-optimized page, grouped per currency.

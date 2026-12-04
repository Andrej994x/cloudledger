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
   UI says "data unavailable" with the reason; a day without billing data is shown as a gap,
   not as €0.

## Ingestion

The sync engine queries Azure Cost Management for each selected subscription
(`POST …/providers/Microsoft.CostManagement/query`, a read operation):

| Setting     | Value                                                                              |
| ----------- | ---------------------------------------------------------------------------------- |
| Type        | `ActualCost` (what was billed, including purchases, in the billing currency)       |
| Granularity | Daily                                                                              |
| Grouping    | Resource ID, service name, meter category, resource group, location, charge type   |
| Window      | 90 days on the first sync, then the last 10 days on each sync (restatement window) |
| Permission  | Cost Management Reader on the subscription                                         |

Each row gets a `dedupe_key` (SHA-256 of its grouping dimensions); rows are
upserted on `(subscription_id, usage_date, dedupe_key)`. Azure restates recent days as billing
settles, so after each sync rows inside the queried window that were **not** returned again
are deleted. Re-running a sync is idempotent.

Cost rows are linked to inventory resources by resource ID, which lets costs roll up to
projects and environments through classification.

Billing data typically lags 24–72 hours. Pages show "billing data through `<date>`" based on
the last day that has data.

## Analytics

| Metric             | Definition                                                                                                                                           |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Spend this month   | Month-to-date actual cost                                                                                                                            |
| Month over month   | Month-to-date vs the **same number of days** of the previous month (avoids a misleading "−60 %" early in the month)                                  |
| Month-end forecast | Month-to-date + trailing 7-day average daily spend (days with data) × days not yet billed. Labelled as an estimate.                                  |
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

The recommendation engine (`src/lib/domain/recommendations.ts`) estimates monthly savings for
stopped-but-allocated VMs, unattached disks, idle public IPs and similar waste, using the
resource's own recent cost — never list prices. Azure Advisor cost recommendations are
imported with Advisor's own estimate. Estimates are labelled as estimates and keep their
currency.

## Reports

The cost report (Reports → Cost) exports the selected period as CSV (formula-injection safe)
or a print-optimized page, grouped per currency.

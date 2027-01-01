import { addDays, daysInMonth, diffDays, eachDay, startOfMonth } from "./dates";
import type { CostRow, Subscription } from "./types";

/**
 * Cost analytics. Every function keeps amounts separated by currency: CloudLedger has no
 * exchange-rate source in V1, so amounts in different currencies are never added together.
 */

export type CurrencyTotals = Record<string, number>;

export function totalsByCurrency(
  rows: readonly Pick<CostRow, "currency" | "amount">[],
): CurrencyTotals {
  const out: CurrencyTotals = {};
  for (const r of rows) out[r.currency] = (out[r.currency] ?? 0) + r.amount;
  return out;
}

/** The currency with the largest absolute total, used as the primary display currency. */
export function primaryCurrency(totals: CurrencyTotals, fallback = "EUR"): string {
  let best = fallback;
  let bestAbs = -1;
  for (const [c, v] of Object.entries(totals)) {
    if (Math.abs(v) > bestAbs) {
      best = c;
      bestAbs = Math.abs(v);
    }
  }
  return best;
}

/**
 * One day of cost. `amount` is null when the day's cost is unknown — never 0 (F-24); a 0 is a
 * confirmed zero (F-13).
 */
export interface DailyPoint {
  date: string;
  amount: number | null;
}

/**
 * Azure Cost Management can take up to 72 hours to report usage (Microsoft, "Understand Cost
 * Management data": 8–24 h for EA and MCA, up to 72 h for pay-as-you-go). A day without
 * records is only a confirmed zero once it is older than this.
 */
export const COST_SETTLE_DAYS = 3;

/**
 * Which days of a scope's cost are known: from the latest `cost_history_from` to the earliest
 * complete read (minus the settling time) among the scope's selected subscriptions that have
 * been read completely. Within it, a day without records is a confirmed zero; outside it, it
 * is unknown. `uncovered` counts subscriptions never read completely (their costs are missing
 * and disclosed by the cost coverage notice).
 */
export interface CostCoverage {
  from: string | null;
  settledThrough: string | null;
  covered: number;
  uncovered: number;
}

export function costCoverage(
  subscriptions: readonly Pick<
    Subscription,
    "id" | "isSelected" | "costHistoryFrom" | "costCompleteAt"
  >[],
  subscriptionId?: string | null,
): CostCoverage {
  const inScope = subscriptions.filter(
    (s) => s.isSelected && (!subscriptionId || s.id === subscriptionId),
  );
  const covered = inScope.filter((s) => s.costHistoryFrom && s.costCompleteAt);
  if (covered.length === 0)
    return { from: null, settledThrough: null, covered: 0, uncovered: inScope.length };
  const from = covered
    .map((s) => s.costHistoryFrom!)
    .sort()
    .at(-1)!;
  const through = covered.map((s) => s.costCompleteAt!.slice(0, 10)).sort()[0]!;
  return {
    from,
    settledThrough: addDays(through, -COST_SETTLE_DAYS),
    covered: covered.length,
    uncovered: inScope.length - covered.length,
  };
}

/** Every day is known (complete synthetic data, tests). */
export const FULL_COVERAGE: CostCoverage = {
  from: "0000-01-01",
  settledThrough: "9999-12-31",
  covered: 1,
  uncovered: 0,
};

/**
 * Converts `day` grouped rows for ONE currency into a daily series: a day with records has
 * their sum; a day without records is 0 only inside the coverage, otherwise unknown (null).
 */
export function denseDailySeries(
  rows: readonly CostRow[],
  currency: string,
  from: string,
  to: string,
  coverage: Pick<CostCoverage, "from" | "settledThrough">,
): DailyPoint[] {
  const byDay = new Map<string, number>();
  for (const r of rows)
    if (r.currency === currency) byDay.set(r.key, (byDay.get(r.key) ?? 0) + r.amount);
  const known = (d: string) =>
    coverage.from != null &&
    coverage.settledThrough != null &&
    d >= coverage.from &&
    d <= coverage.settledThrough;
  return eachDay(from, to).map((date) => ({
    date,
    amount: byDay.get(date) ?? (known(date) ? 0 : null),
  }));
}

/** Sum of the known amounts (unknown days contribute nothing; callers disclose them). */
export function knownSum(points: readonly DailyPoint[]): number {
  return points.reduce((s, p) => s + (p.amount ?? 0), 0);
}

/** Days whose cost is unknown. */
export function unknownDays(points: readonly DailyPoint[]): number {
  return points.filter((p) => p.amount == null).length;
}

/**
 * Last date whose cost is known — a confirmed zero counts (F-13). Provider billing data lags
 * up to 72 hours, so recent days without records are unknown, not zero.
 */
export function lastDataDate(series: readonly DailyPoint[]): string | null {
  for (let i = series.length - 1; i >= 0; i--)
    if (series[i]!.amount != null) return series[i]!.date;
  return null;
}

export interface PeriodComparison {
  current: number;
  previous: number;
  /** Ratio change, null when the previous value is zero. */
  change: number | null;
}

export function compare(current: number, previous: number): PeriodComparison {
  return {
    current,
    previous,
    change: previous === 0 ? null : (current - previous) / Math.abs(previous),
  };
}

/**
 * Month-over-month on a like-for-like basis: month-to-date vs the same number of days of the
 * previous month (avoids the misleading "−60%" early in a month).
 */
export function monthOverMonth(
  series: readonly DailyPoint[],
  dataThrough: string,
): PeriodComparison & { incomplete: boolean } {
  const monthStart = startOfMonth(dataThrough);
  const elapsed = diffDays(dataThrough, monthStart) + 1;
  const prevStart = startOfMonth(addDays(monthStart, -1));
  const prevDays = daysInMonth(prevStart);
  const prevComparableEnd = addDays(prevStart, Math.min(elapsed, prevDays) - 1);
  const range = (from: string, to: string) => series.filter((p) => p.date >= from && p.date <= to);
  const current = range(monthStart, dataThrough);
  const previous = range(prevStart, prevComparableEnd);
  return {
    ...compare(knownSum(current), knownSum(previous)),
    // Unknown days on either side make the comparison incomplete (F-24).
    incomplete: unknownDays(current) + unknownDays(previous) > 0,
  };
}

/**
 * This month and the last one, counted from today and not from the last day with data: in the
 * first days of a month Azure has returned costs of the last month only, and then this month is
 * unknown (null), never zero. `series` starts on the first day of last month.
 */
export function monthTotals(series: readonly DailyPoint[], today: string) {
  const monthStart = startOfMonth(today);
  const dataThrough = lastDataDate(series);
  const month = series.filter((p) => p.date >= monthStart);
  const last = series.filter((p) => p.date < monthStart);
  const known = (points: readonly DailyPoint[]) =>
    points.some((p) => p.amount != null) ? knownSum(points) : null;
  const lastUnknown = unknownDays(last);
  return {
    dataThrough,
    monthToDate: known(month),
    lastMonth: known(last),
    /** Days of last month whose cost is unknown; its total is then not the whole month. */
    lastMonthUnknownDays: lastUnknown,
    /** Only once a day of this month is known: nothing can be compared before. */
    mom: dataThrough && dataThrough >= monthStart ? monthOverMonth(series, dataThrough) : null,
    /** Days of this month up to the last known one whose cost is unknown. */
    unknownDays: unknownDays(month.filter((p) => !dataThrough || p.date <= dataThrough)),
  };
}

export function topContributors(rows: readonly CostRow[], currency: string, n = 10): CostRow[] {
  return rows
    .filter((r) => r.currency === currency)
    .sort((a, b) => b.amount - a.amount)
    .slice(0, n);
}

export function share(part: number, total: number): number {
  return total === 0 ? 0 : part / total;
}

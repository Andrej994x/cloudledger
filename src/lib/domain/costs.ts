import { addDays, daysInMonth, diffDays, eachDay, endOfMonth, startOfMonth } from "./dates";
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

export interface MonthForecast {
  monthStart: string;
  monthEnd: string;
  monthToDate: number;
  forecast: number;
  /** Average daily spend used for the projection. */
  dailyRunRate: number;
  basisDays: number;
  /** Days without billing data yet (current month). */
  remainingDays: number;
  /** Days of the month up to `dataThrough` whose cost is unknown; projected at the run rate. */
  unknownDays: number;
  dataThrough: string | null;
  method: "run_rate_7d";
  isEstimate: true;
}

/**
 * End-of-month forecast: month-to-date known amounts + trailing 7-day average daily spend
 * (over days whose cost is known, zeros included) × (days not yet billed + unknown days of the
 * month). Unknown days are never counted as zero (F-24). Simple, explainable and clearly
 * labeled as an estimate.
 */
export function forecastMonthEnd(
  series: readonly DailyPoint[],
  today: string,
): MonthForecast | null {
  const monthStart = startOfMonth(today);
  const monthEnd = endOfMonth(today);
  const dataThrough = lastDataDate(series.filter((p) => p.date <= today));
  if (!dataThrough) return null;
  const month = series.filter((p) => p.date >= monthStart && p.date <= dataThrough);
  const monthToDate = knownSum(month);
  const window = series.filter(
    (p) => p.date > addDays(dataThrough, -7) && p.date <= dataThrough && p.amount != null,
  );
  const basisDays = window.length;
  if (basisDays === 0) return null;
  const dailyRunRate = knownSum(window) / basisDays;
  const unknown = unknownDays(month);
  const remainingDays = Math.max(
    0,
    diffDays(monthEnd, dataThrough < monthStart ? addDays(monthStart, -1) : dataThrough),
  );
  return {
    monthStart,
    monthEnd,
    monthToDate,
    forecast: monthToDate + dailyRunRate * (remainingDays + unknown),
    dailyRunRate,
    basisDays,
    remainingDays,
    unknownDays: unknown,
    dataThrough,
    method: "run_rate_7d",
    isEstimate: true,
  };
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
): PeriodComparison & { previousFullMonth: number; incomplete: boolean } {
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
    previousFullMonth: knownSum(range(prevStart, endOfMonth(prevStart))),
    // Unknown days on either side make the comparison incomplete (F-24).
    incomplete: unknownDays(current) + unknownDays(previous) > 0,
  };
}

export interface Anomaly {
  date: string;
  key: string;
  label: string | null;
  actual: number;
  expected: number;
  /** (actual − expected) / expected */
  deviation: number;
  currency: string;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/**
 * Robust spike detection on a daily series: a day is anomalous when it exceeds the trailing
 * 14-day median by more than 3 scaled MADs AND by at least 25% AND by a minimum absolute
 * amount (filters out noise on tiny spends). Needs at least 10 days of history.
 */
export function detectAnomalies(
  series: readonly DailyPoint[],
  opts: {
    key: string;
    label?: string | null;
    currency: string;
    minAbsolute?: number;
    lookbackDays?: number;
    window?: number;
  },
): Anomaly[] {
  const window = opts.window ?? 14;
  const minAbs = opts.minAbsolute ?? 10;
  const lookback = opts.lookbackDays ?? 30;
  const out: Anomaly[] = [];
  const start = Math.max(window, series.length - lookback);
  for (let i = start; i < series.length; i++) {
    const actual = series[i]!.amount;
    if (actual == null) continue;
    // Unknown days are left out of the baseline, never treated as zero (F-24).
    const history = series
      .slice(Math.max(0, i - window), i)
      .flatMap((p) => (p.amount == null ? [] : [p.amount]));
    if (history.length < 10) continue;
    const med = median(history);
    const mad = median(history.map((v) => Math.abs(v - med))) * 1.4826;
    const threshold = med + Math.max(3 * mad, 0.25 * Math.abs(med), minAbs);
    if (actual > threshold && med > 0) {
      out.push({
        date: series[i]!.date,
        key: opts.key,
        label: opts.label ?? null,
        actual,
        expected: med,
        deviation: (actual - med) / med,
        currency: opts.currency,
      });
    }
  }
  return out;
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

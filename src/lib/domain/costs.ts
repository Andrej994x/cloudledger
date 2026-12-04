import { addDays, daysInMonth, diffDays, eachDay, endOfMonth, startOfMonth } from "./dates";
import type { CostRow } from "./types";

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

export interface DailyPoint {
  date: string;
  amount: number;
}

/** Converts `day` grouped rows for ONE currency into a dense daily series. */
export function denseDailySeries(
  rows: readonly CostRow[],
  currency: string,
  from: string,
  to: string,
): DailyPoint[] {
  const byDay = new Map<string, number>();
  for (const r of rows)
    if (r.currency === currency) byDay.set(r.key, (byDay.get(r.key) ?? 0) + r.amount);
  return eachDay(from, to).map((date) => ({ date, amount: byDay.get(date) ?? 0 }));
}

/** Last date that has any data — provider billing data typically lags 24–72 hours. */
export function lastDataDate(
  series: readonly DailyPoint[],
  hasData: (p: DailyPoint) => boolean = (p) => p.amount !== 0,
): string | null {
  for (let i = series.length - 1; i >= 0; i--) if (hasData(series[i]!)) return series[i]!.date;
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
  dataThrough: string | null;
  method: "run_rate_7d";
  isEstimate: true;
}

/**
 * End-of-month forecast: month-to-date actuals + trailing 7-day average daily spend
 * (over days that have billing data) × days not yet billed. Simple, explainable and
 * clearly labeled as an estimate.
 */
export function forecastMonthEnd(
  series: readonly DailyPoint[],
  today: string,
): MonthForecast | null {
  const monthStart = startOfMonth(today);
  const monthEnd = endOfMonth(today);
  const dataThrough = lastDataDate(series.filter((p) => p.date <= today));
  if (!dataThrough) return null;
  const monthToDate = series
    .filter((p) => p.date >= monthStart && p.date <= dataThrough)
    .reduce((s, p) => s + p.amount, 0);
  const window = series.filter((p) => p.date > addDays(dataThrough, -7) && p.date <= dataThrough);
  const basisDays = window.length;
  if (basisDays === 0) return null;
  const dailyRunRate = window.reduce((s, p) => s + p.amount, 0) / basisDays;
  const remainingDays = Math.max(
    0,
    diffDays(monthEnd, dataThrough < monthStart ? addDays(monthStart, -1) : dataThrough),
  );
  return {
    monthStart,
    monthEnd,
    monthToDate,
    forecast: monthToDate + dailyRunRate * remainingDays,
    dailyRunRate,
    basisDays,
    remainingDays,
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
): PeriodComparison & { previousFullMonth: number } {
  const monthStart = startOfMonth(dataThrough);
  const elapsed = diffDays(dataThrough, monthStart) + 1;
  const prevStart = startOfMonth(addDays(monthStart, -1));
  const prevDays = daysInMonth(prevStart);
  const prevComparableEnd = addDays(prevStart, Math.min(elapsed, prevDays) - 1);
  const sum = (from: string, to: string) =>
    series.filter((p) => p.date >= from && p.date <= to).reduce((s, p) => s + p.amount, 0);
  return {
    ...compare(sum(monthStart, dataThrough), sum(prevStart, prevComparableEnd)),
    previousFullMonth: sum(prevStart, endOfMonth(prevStart)),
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
    const history = series.slice(Math.max(0, i - window), i).map((p) => p.amount);
    if (history.length < 10) continue;
    const med = median(history);
    const mad = median(history.map((v) => Math.abs(v - med))) * 1.4826;
    const actual = series[i]!.amount;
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

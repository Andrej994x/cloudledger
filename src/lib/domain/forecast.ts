import type { CurrencyTotals } from "./costs";
import type { ForecastPoint } from "./types";

/**
 * Presentation of Microsoft Cost Management forecasts (C3). CloudLedger computes no forecast:
 * it only adds up Microsoft's own daily forecast values of one currency over a date range, and
 * keeps them apart from actual cost (never added to it). Currencies are never combined.
 */
export interface ForecastSummary {
  /** Sum of Microsoft's daily forecast values per currency over [from, to]. */
  totals: CurrencyTotals;
  /** Subscriptions with at least one forecast day in range. */
  subscriptions: number;
  /** Earliest retrieval time among the points used (the forecast is as of then). */
  retrievedAt: string | null;
  /** Distinct Microsoft CostStatus values among the points used ("null" when not returned). */
  costStatuses: string[];
  /** First and last forecast day in range. */
  firstDay: string | null;
  lastDay: string | null;
}

export function summarizeForecast(
  points: readonly ForecastPoint[],
  range: { from: string; to: string },
  subscriptionIds?: ReadonlySet<string> | null,
): ForecastSummary {
  const totals: CurrencyTotals = {};
  const subs = new Set<string>();
  const statuses = new Set<string>();
  let retrievedAt: string | null = null;
  let firstDay: string | null = null;
  let lastDay: string | null = null;
  for (const p of points) {
    if (p.usageDate < range.from || p.usageDate > range.to) continue;
    if (subscriptionIds && !subscriptionIds.has(p.subscriptionId)) continue;
    totals[p.currency] = (totals[p.currency] ?? 0) + p.cost;
    subs.add(p.subscriptionId);
    statuses.add(p.costStatus ?? "null");
    if (!retrievedAt || p.retrievedAt < retrievedAt) retrievedAt = p.retrievedAt;
    if (!firstDay || p.usageDate < firstDay) firstDay = p.usageDate;
    if (!lastDay || p.usageDate > lastDay) lastDay = p.usageDate;
  }
  return {
    totals,
    subscriptions: subs.size,
    retrievedAt,
    costStatuses: [...statuses].sort(),
    firstDay,
    lastDay,
  };
}

/** Microsoft's daily forecast of one currency, summed across subscriptions per day. */
export function forecastDaily(
  points: readonly ForecastPoint[],
  currency: string,
  subscriptionIds?: ReadonlySet<string> | null,
): { date: string; amount: number }[] {
  const byDay = new Map<string, number>();
  for (const p of points) {
    if (p.currency !== currency) continue;
    if (subscriptionIds && !subscriptionIds.has(p.subscriptionId)) continue;
    byDay.set(p.usageDate, (byDay.get(p.usageDate) ?? 0) + p.cost);
  }
  return [...byDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, amount]) => ({ date, amount: Math.round(amount * 100) / 100 }));
}

/** Last day of the month of an ISO date. */
export function monthEnd(isoDate: string): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
}

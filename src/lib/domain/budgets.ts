import { addMonths, endOfMonth, parseISODate, startOfMonth, toISODate } from "./dates";
import type { Budget } from "./types";

/** CloudLedger budgets are internal; nothing here touches provider-side budgets. */

export function budgetPeriod(
  period: Budget["period"],
  today: string,
): { start: string; end: string } {
  if (period === "monthly") return { start: startOfMonth(today), end: endOfMonth(today) };
  const d = parseISODate(today);
  if (period === "quarterly") {
    const q = Math.floor(d.getUTCMonth() / 3) * 3;
    const start = toISODate(new Date(Date.UTC(d.getUTCFullYear(), q, 1)));
    return { start, end: endOfMonth(addMonths(start, 2)) };
  }
  const start = `${d.getUTCFullYear()}-01-01`;
  return { start, end: `${d.getUTCFullYear()}-12-31` };
}

export type BudgetState = "on_track" | "warning" | "exceeded" | "no_data";

export interface BudgetStatus {
  spent: number | null;
  utilization: number | null;
  state: BudgetState;
  /** Thresholds (percent) already crossed by actual spend, ascending. */
  crossed: number[];
  nextThreshold: number | null;
}

/**
 * Actual spend against the budget. `spent` must already be expressed in the budget's currency
 * (cost rows in other currencies are excluded by the caller and reported as a limitation).
 * There is no forecast (V1 product contract PC-1, PC-10): only actual spend.
 */
export function evaluateBudget(
  budget: Pick<Budget, "amount" | "thresholds">,
  spent: number | null,
): BudgetStatus {
  const thresholds = [...budget.thresholds].sort((a, b) => a - b);
  if (spent == null) {
    return {
      spent: null,
      utilization: null,
      state: "no_data",
      crossed: [],
      nextThreshold: thresholds[0] ?? null,
    };
  }
  const utilization = spent / budget.amount;
  const pct = utilization * 100;
  const crossed = thresholds.filter((t) => pct >= t);
  // "Warning" starts at the first configured threshold at or above 80% (80% if none).
  const warnAt = thresholds.find((t) => t >= 80 && t < 100) ?? 80;
  let state: BudgetState = "on_track";
  if (pct >= 100) state = "exceeded";
  else if (pct >= warnAt) state = "warning";
  return {
    spent,
    utilization,
    state,
    crossed,
    nextThreshold: thresholds.find((t) => t > pct) ?? null,
  };
}

/** Thresholds newly crossed compared with those already alerted for the period. */
export function newlyCrossed(status: BudgetStatus, alreadyAlerted: readonly number[]): number[] {
  const seen = new Set(alreadyAlerted);
  return status.crossed.filter((t) => !seen.has(t));
}

export const BUDGET_STATE_LABELS: Record<BudgetState, string> = {
  on_track: "On track",
  warning: "Warning",
  exceeded: "Exceeded",
  no_data: "No data",
};

/**
 * Spend in the budget period up to the last day whose cost is known (a confirmed zero counts,
 * F-13). Unknown days inside the period are never counted as zero (F-24): `unknownDays` lets
 * the UI say the figure is incomplete. `spent` is null when no day of the period is known.
 */
export function budgetSpend(
  series: readonly { date: string; amount: number | null }[],
  period: Budget["period"],
  today: string,
): {
  start: string;
  end: string;
  spent: number | null;
  unknownDays: number;
} {
  const { start, end } = budgetPeriod(period, today);
  const inPeriod = series.filter((p) => p.date >= start && p.date <= today);
  let dataThrough: string | null = null;
  for (const p of inPeriod)
    if (p.amount != null && (!dataThrough || p.date > dataThrough)) dataThrough = p.date;
  if (!dataThrough) return { start, end, spent: null, unknownDays: 0 };
  const upTo = inPeriod.filter((p) => p.date <= dataThrough!);
  const spent = upTo.reduce((s, p) => s + (p.amount ?? 0), 0);
  const unknown = upTo.filter((p) => p.amount == null).length;
  return {
    start,
    end,
    spent,
    unknownDays: unknown,
  };
}

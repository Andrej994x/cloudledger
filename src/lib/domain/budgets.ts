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

export type BudgetState = "on_track" | "forecast_over" | "warning" | "exceeded" | "no_data";

export interface BudgetStatus {
  spent: number | null;
  forecast: number | null;
  utilization: number | null;
  forecastUtilization: number | null;
  state: BudgetState;
  /** Thresholds (percent) already crossed by actual spend, ascending. */
  crossed: number[];
  nextThreshold: number | null;
}

/**
 * `spent` and `forecast` must already be expressed in the budget's currency (cost rows in
 * other currencies are excluded by the caller and reported as a limitation).
 */
export function evaluateBudget(
  budget: Pick<Budget, "amount" | "thresholds">,
  spent: number | null,
  forecast: number | null,
): BudgetStatus {
  const thresholds = [...budget.thresholds].sort((a, b) => a - b);
  if (spent == null) {
    return {
      spent: null,
      forecast,
      utilization: null,
      forecastUtilization: null,
      state: "no_data",
      crossed: [],
      nextThreshold: thresholds[0] ?? null,
    };
  }
  const utilization = spent / budget.amount;
  const forecastUtilization = forecast == null ? null : forecast / budget.amount;
  const pct = utilization * 100;
  const crossed = thresholds.filter((t) => pct >= t);
  // "Warning" starts at the first configured threshold at or above 80% (80% if none).
  const warnAt = thresholds.find((t) => t >= 80 && t < 100) ?? 80;
  let state: BudgetState = "on_track";
  if (pct >= 100) state = "exceeded";
  else if (pct >= warnAt) state = "warning";
  else if (forecastUtilization != null && forecastUtilization > 1) state = "forecast_over";
  return {
    spent,
    forecast,
    utilization,
    forecastUtilization,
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
  forecast_over: "Forecast over",
  warning: "Warning",
  exceeded: "Exceeded",
  no_data: "No data",
};

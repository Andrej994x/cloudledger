import { describe, expect, it } from "vitest";
import { budgetPeriod, budgetSpend, evaluateBudget, newlyCrossed } from "@/lib/domain/budgets";
import { addDays } from "@/lib/domain/dates";

const b = { amount: 1000, thresholds: [50, 80, 90, 100] };

describe("budgets", () => {
  it("computes monthly, quarterly and annual periods", () => {
    expect(budgetPeriod("monthly", "2026-02-14")).toEqual({
      start: "2026-02-01",
      end: "2026-02-28",
    });
    expect(budgetPeriod("quarterly", "2026-11-14")).toEqual({
      start: "2026-10-01",
      end: "2026-12-31",
    });
    expect(budgetPeriod("annual", "2026-11-14")).toEqual({
      start: "2026-01-01",
      end: "2026-12-31",
    });
  });

  it("reports no_data instead of zero spend when costs are unavailable", () => {
    expect(evaluateBudget(b, null)).toMatchObject({
      state: "no_data",
      spent: null,
      utilization: null,
    });
  });

  it.each([
    [400, "on_track", [], 50],
    [600, "on_track", [50], 80],
    [850, "warning", [50, 80], 90],
    [1000, "exceeded", [50, 80, 90, 100], null],
  ] as const)("spent %d → %s (actual spend only, no forecast)", (spent, state, crossed, next) => {
    const s = evaluateBudget(b, spent);
    expect(s).not.toHaveProperty("forecast");
    expect(s.state).toBe(state);
    expect(s.crossed).toEqual(crossed);
    expect(s.nextThreshold).toBe(next);
  });

  it("returns only thresholds that were not alerted yet", () => {
    expect(newlyCrossed(evaluateBudget(b, 950), [50, 80])).toEqual([90]);
  });
});

describe("budgetSpend", () => {
  const series = (from: string, days: number, amount: number) =>
    Array.from({ length: days }, (_, i) => ({ date: addDays(from, i), amount }));

  it("sums the period through the last billed day and projects nothing", () => {
    // Billing data through 2026-12-03 (today 2026-12-04 not yet billed).
    const s = series("2026-11-01", 33, 10);
    const r = budgetSpend(s, "monthly", "2026-12-04");
    expect(r).toEqual({ start: "2026-12-01", end: "2026-12-31", spent: 30, unknownDays: 0 });
  });

  it("handles quarterly periods", () => {
    const s = series("2026-10-01", 64, 5);
    const r = budgetSpend(s, "quarterly", "2026-12-04");
    expect(r.start).toBe("2026-10-01");
    expect(r.spent).toBe(64 * 5);
  });

  it("returns nulls without billing data (never zero)", () => {
    expect(budgetSpend([], "monthly", "2026-12-04")).toMatchObject({ spent: null });
    const unknown = [{ date: "2026-12-01", amount: null }];
    expect(budgetSpend(unknown, "monthly", "2026-12-04")).toMatchObject({ spent: null });
  });

  it("counts confirmed zero days as spend data (F-13)", () => {
    const zeros = series("2026-12-01", 3, 0);
    expect(budgetSpend(zeros, "monthly", "2026-12-04")).toMatchObject({
      spent: 0,
      unknownDays: 0,
    });
  });

  it("counts unknown days as unknown, never as zero (F-24)", () => {
    const s = [
      { date: "2026-12-01", amount: 10 },
      { date: "2026-12-02", amount: null },
      { date: "2026-12-03", amount: 10 },
    ];
    const r = budgetSpend(s, "monthly", "2026-12-04");
    expect(r).toMatchObject({ spent: 20, unknownDays: 1 });
  });
});

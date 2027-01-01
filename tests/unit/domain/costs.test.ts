import { describe, expect, it } from "vitest";
import {
  compare,
  COST_SETTLE_DAYS,
  costCoverage,
  denseDailySeries,
  lastDataDate,
  monthOverMonth,
  monthTotals,
  FULL_COVERAGE,
  primaryCurrency,
  totalsByCurrency,
  type DailyPoint,
} from "@/lib/domain/costs";
import { addDays } from "@/lib/domain/dates";

const series = (from: string, values: (number | null)[]): DailyPoint[] =>
  values.map((amount, i) => ({ date: addDays(from, i), amount }));

describe("currency handling", () => {
  it("never sums different currencies", () => {
    const totals = totalsByCurrency([
      { currency: "EUR", amount: 10 },
      { currency: "USD", amount: 7 },
      { currency: "EUR", amount: 5 },
    ]);
    expect(totals).toEqual({ EUR: 15, USD: 7 });
    expect(primaryCurrency(totals)).toBe("EUR");
    expect(primaryCurrency({})).toBe("EUR");
  });

  const rows = [
    { key: "2026-12-01", label: null, currency: "EUR", amount: 3, resourceCount: 1 },
    { key: "2026-12-01", label: null, currency: "USD", amount: 99, resourceCount: 1 },
    { key: "2026-12-03", label: null, currency: "EUR", amount: 4, resourceCount: 1 },
  ];

  it("builds a daily series for one currency; a covered day without records is zero (F-13)", () => {
    expect(denseDailySeries(rows, "EUR", "2026-12-01", "2026-12-03", FULL_COVERAGE)).toEqual([
      { date: "2026-12-01", amount: 3 },
      { date: "2026-12-02", amount: 0 },
      { date: "2026-12-03", amount: 4 },
    ]);
  });

  it("leaves a day without records unknown outside the coverage, never zero (F-24)", () => {
    const none = { from: null, settledThrough: null };
    expect(denseDailySeries(rows, "EUR", "2026-12-01", "2026-12-03", none)).toEqual([
      { date: "2026-12-01", amount: 3 },
      { date: "2026-12-02", amount: null },
      { date: "2026-12-03", amount: 4 },
    ]);
    // Recent days inside the 72-hour reporting delay are unknown until settled.
    const settling = { from: "2026-11-01", settledThrough: "2026-12-01" };
    expect(
      denseDailySeries(rows, "EUR", "2026-11-30", "2026-12-04", settling).map((p) => p.amount),
    ).toEqual([0, 3, null, 4, null]);
  });
});

describe("costCoverage", () => {
  const sub = (id: string, from: string | null, at: string | null, isSelected = true) => ({
    id,
    isSelected,
    costHistoryFrom: from,
    costCompleteAt: at,
  });

  it("is the intersection of the completely read subscriptions, minus the settling time", () => {
    const c = costCoverage([
      sub("a", "2026-09-01", "2026-12-05T10:00:00Z"),
      sub("b", "2026-09-10", "2026-12-04T08:00:00Z"),
      sub("c", null, null), // never read completely
      sub("d", "2026-01-01", "2026-12-06T00:00:00Z", false), // not monitored
    ]);
    expect(c).toEqual({
      from: "2026-09-10",
      settledThrough: "2026-12-01",
      covered: 2,
      uncovered: 1,
    });
    expect(COST_SETTLE_DAYS).toBe(3);
    expect(costCoverage([sub("a", "2026-09-01", "2026-12-05T10:00:00Z")], "c").covered).toBe(0);
    expect(costCoverage([sub("c", null, null)])).toMatchObject({
      from: null,
      settledThrough: null,
    });
  });
});

describe("comparisons", () => {
  it("reports null change when the previous period is zero", () => {
    expect(compare(10, 0).change).toBeNull();
    expect(compare(15, 10).change).toBeCloseTo(0.5);
  });

  it("compares month-to-date like-for-like", () => {
    const nov = series("2026-11-01", Array(30).fill(10));
    const dec = series("2026-12-01", [20, 20, 20]);
    const mom = monthOverMonth([...nov, ...dec], "2026-12-03");
    expect(mom.current).toBe(60);
    expect(mom.previous).toBe(30);
    expect(mom.change).toBeCloseTo(1);
    expect(monthTotals([...nov, ...dec], "2026-12-03").lastMonth).toBe(300);
    expect(mom.incomplete).toBe(false);
    const gap = monthOverMonth([...nov, ...series("2026-12-01", [20, null, 20])], "2026-12-03");
    expect(gap).toMatchObject({ current: 40, incomplete: true });
  });

  it("before the first cost of a month: this month is unknown, last month is the one before", () => {
    const dec = series("2026-12-01", Array<number>(31).fill(10));
    const jan = monthTotals([...dec, ...series("2027-01-01", [null, null])], "2027-01-02");
    expect(jan).toEqual({
      dataThrough: "2026-12-31",
      monthToDate: null,
      lastMonth: 310,
      lastMonthUnknownDays: 0,
      mom: null,
      unknownDays: 0,
    });
    // A confirmed zero of this month is a value.
    const zero = monthTotals([...dec, ...series("2027-01-01", [0, null])], "2027-01-02");
    expect(zero).toMatchObject({ monthToDate: 0, lastMonth: 310, unknownDays: 0 });
    expect(zero.mom).toMatchObject({ current: 0, previous: 10, change: -1 });
  });

  it("unknown days of last month are named, and a month without a known day has no amount", () => {
    const tail = series("2026-12-01", [...Array<null>(30).fill(null), 7]);
    expect(monthTotals([...tail, ...series("2027-01-01", [1])], "2027-01-01")).toMatchObject({
      monthToDate: 1,
      lastMonth: 7,
      lastMonthUnknownDays: 30,
    });
    const none = series("2026-12-01", Array<null>(31).fill(null));
    expect(monthTotals([...none, ...series("2027-01-01", [1])], "2027-01-01").lastMonth).toBeNull();
  });

  it("finds the last known day; a confirmed zero counts (F-13)", () => {
    expect(lastDataDate(series("2026-12-01", [1, 2, 0]))).toBe("2026-12-03");
    expect(lastDataDate(series("2026-12-01", [1, 2, null]))).toBe("2026-12-02");
    expect(lastDataDate([])).toBeNull();
  });
});

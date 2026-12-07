import { describe, expect, it } from "vitest";
import {
  compare,
  COST_SETTLE_DAYS,
  costCoverage,
  denseDailySeries,
  detectAnomalies,
  forecastMonthEnd,
  lastDataDate,
  monthOverMonth,
  FULL_COVERAGE,
  primaryCurrency,
  totalsByCurrency,
  type DailyPoint,
} from "@/lib/domain/costs";
import { addDays, eachDay } from "@/lib/domain/dates";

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

describe("forecastMonthEnd", () => {
  it("projects month-to-date plus the trailing 7-day run rate", () => {
    // 10/day from Nov 20 through Dec 3; Dec 4 and 5 are not reported yet (unknown, not zero).
    const s = series("2026-11-20", Array(14).fill(10));
    const f = forecastMonthEnd(
      [...s, { date: "2026-12-04", amount: null }, { date: "2026-12-05", amount: null }],
      "2026-12-05",
    );
    expect(f).not.toBeNull();
    expect(f!.dataThrough).toBe("2026-12-03");
    expect(f!.monthToDate).toBe(30);
    expect(f!.dailyRunRate).toBe(10);
    expect(f!.remainingDays).toBe(28);
    expect(f!.forecast).toBe(310);
    expect(f!.unknownDays).toBe(0);
    expect(f!.isEstimate).toBe(true);
  });

  it("returns null without any known day", () => {
    expect(forecastMonthEnd(series("2026-12-01", [null, null, null]), "2026-12-03")).toBeNull();
  });

  it("treats confirmed zero days as data (F-13)", () => {
    const f = forecastMonthEnd(series("2026-12-01", [10, 0, 0]), "2026-12-03");
    expect(f).toMatchObject({ dataThrough: "2026-12-03", monthToDate: 10, basisDays: 3 });
    expect(f!.dailyRunRate).toBeCloseTo(10 / 3);
    expect(forecastMonthEnd(series("2026-12-01", [0, 0, 0]), "2026-12-03")).toMatchObject({
      monthToDate: 0,
      forecast: 0,
    });
  });

  it("never counts an unknown interior day as zero (F-24)", () => {
    // $10 on Dec 1 and 3, Dec 2 unknown: run rate 10 over two known days, and Dec 2 is
    // projected at that rate instead of diluting it.
    const f = forecastMonthEnd(series("2026-12-01", [10, null, 10]), "2026-12-03");
    expect(f).toMatchObject({ monthToDate: 20, basisDays: 2, dailyRunRate: 10, unknownDays: 1 });
    expect(f!.forecast).toBe(20 + 10 * (28 + 1));
  });

  it("handles a month with no data yet by projecting the whole month", () => {
    const f = forecastMonthEnd(series("2026-11-24", Array(7).fill(5)), "2026-12-01");
    expect(f!.monthToDate).toBe(0);
    expect(f!.remainingDays).toBe(31);
    expect(f!.forecast).toBe(155);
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
    expect(mom.previousFullMonth).toBe(300);
    expect(mom.incomplete).toBe(false);
    const gap = monthOverMonth([...nov, ...series("2026-12-01", [20, null, 20])], "2026-12-03");
    expect(gap).toMatchObject({ current: 40, incomplete: true });
  });

  it("finds the last known day; a confirmed zero counts (F-13)", () => {
    expect(lastDataDate(series("2026-12-01", [1, 2, 0]))).toBe("2026-12-03");
    expect(lastDataDate(series("2026-12-01", [1, 2, null]))).toBe("2026-12-02");
    expect(lastDataDate([])).toBeNull();
  });
});

describe("detectAnomalies", () => {
  const days = eachDay("2026-11-01", "2026-11-30");
  const base = days.map((date, i) => ({ date, amount: 100 + (i % 3) }));

  it("flags a clear spike with its expected baseline", () => {
    const s = base.map((p) => (p.date === "2026-11-25" ? { ...p, amount: 400 } : p));
    const anomalies = detectAnomalies(s, { key: "total", currency: "EUR" });
    expect(anomalies).toHaveLength(1);
    expect(anomalies[0]).toMatchObject({ date: "2026-11-25", currency: "EUR" });
    expect(anomalies[0]!.expected).toBeGreaterThan(99);
    expect(anomalies[0]!.deviation).toBeGreaterThan(2);
  });

  it("ignores normal noise and small absolute changes", () => {
    expect(detectAnomalies(base, { key: "total", currency: "EUR" })).toEqual([]);
    const tiny = days.map((date, i) => ({ date, amount: i === 25 ? 3 : 1 }));
    expect(detectAnomalies(tiny, { key: "t", currency: "EUR", minAbsolute: 10 })).toEqual([]);
  });

  it("leaves unknown days out of the baseline and never flags them (F-24)", () => {
    // Unknown days instead of zeros: still no anomaly, and the spike is still found.
    const gaps = base.map((p, i) => (i % 4 === 1 ? { ...p, amount: null } : p));
    expect(detectAnomalies(gaps, { key: "total", currency: "EUR" })).toEqual([]);
    const spike = gaps.map((p) => (p.date === "2026-11-28" ? { ...p, amount: 400 } : p));
    expect(detectAnomalies(spike, { key: "total", currency: "EUR" })).toHaveLength(1);
  });

  it("needs at least 10 days of history", () => {
    const short = series("2026-11-01", [10, 10, 10, 10, 10, 10, 10, 10, 500]);
    expect(detectAnomalies(short, { key: "t", currency: "EUR" })).toEqual([]);
  });
});

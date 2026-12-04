import { describe, expect, it } from "vitest";
import {
  compare,
  denseDailySeries,
  detectAnomalies,
  forecastMonthEnd,
  lastDataDate,
  monthOverMonth,
  primaryCurrency,
  totalsByCurrency,
  type DailyPoint,
} from "@/lib/domain/costs";
import { addDays, eachDay } from "@/lib/domain/dates";

const series = (from: string, values: number[]): DailyPoint[] =>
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

  it("builds a dense daily series for one currency only", () => {
    const rows = [
      { key: "2026-12-01", label: null, currency: "EUR", amount: 3, resourceCount: 1 },
      { key: "2026-12-01", label: null, currency: "USD", amount: 99, resourceCount: 1 },
      { key: "2026-12-03", label: null, currency: "EUR", amount: 4, resourceCount: 1 },
    ];
    expect(denseDailySeries(rows, "EUR", "2026-12-01", "2026-12-03")).toEqual([
      { date: "2026-12-01", amount: 3 },
      { date: "2026-12-02", amount: 0 },
      { date: "2026-12-03", amount: 4 },
    ]);
  });
});

describe("forecastMonthEnd", () => {
  it("projects month-to-date plus the trailing 7-day run rate", () => {
    // 10/day from Nov 20 through Dec 3 (billing lags; today is Dec 5).
    const s = series("2026-11-20", Array(14).fill(10));
    const f = forecastMonthEnd(
      [...s, { date: "2026-12-04", amount: 0 }, { date: "2026-12-05", amount: 0 }],
      "2026-12-05",
    );
    expect(f).not.toBeNull();
    expect(f!.dataThrough).toBe("2026-12-03");
    expect(f!.monthToDate).toBe(30);
    expect(f!.dailyRunRate).toBe(10);
    expect(f!.remainingDays).toBe(28);
    expect(f!.forecast).toBe(310);
    expect(f!.isEstimate).toBe(true);
  });

  it("returns null without any billing data", () => {
    expect(forecastMonthEnd(series("2026-12-01", [0, 0, 0]), "2026-12-03")).toBeNull();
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
  });

  it("finds the last day with data", () => {
    expect(lastDataDate(series("2026-12-01", [1, 2, 0]))).toBe("2026-12-02");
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

  it("needs at least 10 days of history", () => {
    const short = series("2026-11-01", [10, 10, 10, 10, 10, 10, 10, 10, 500]);
    expect(detectAnomalies(short, { key: "t", currency: "EUR" })).toEqual([]);
  });
});

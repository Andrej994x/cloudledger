import { describe, expect, it } from "vitest";
import { forecastDaily, monthEnd, summarizeForecast } from "@/lib/domain/forecast";
import type { ForecastPoint } from "@/lib/domain/types";

const p = (
  sub: string,
  day: string,
  cost: number,
  currency = "EUR",
  costStatus: string | null = "Forecast",
): ForecastPoint => ({
  clientId: "c",
  subscriptionId: sub,
  usageDate: day,
  cost,
  currency,
  costStatus,
  retrievedAt: `${day}T01:00:00Z`,
});

describe("forecast presentation (C3)", () => {
  const points = [
    p("s1", "2026-12-20", 10),
    p("s1", "2026-12-21", 11),
    p("s2", "2026-12-21", 5, "USD", null),
    p("s1", "2027-01-01", 99),
  ];

  it("adds Microsoft's daily values per currency only, never across currencies", () => {
    const s = summarizeForecast(points, { from: "2026-12-20", to: "2026-12-31" });
    expect(s.totals).toEqual({ EUR: 21, USD: 5 });
    expect(s.subscriptions).toBe(2);
    expect(s.costStatuses).toEqual(["Forecast", "null"]);
    expect([s.firstDay, s.lastDay]).toEqual(["2026-12-20", "2026-12-21"]);
    expect(s.retrievedAt).toBe("2026-12-20T01:00:00Z");
  });

  it("restricts to the subscriptions in scope; nothing in scope is empty, not zero", () => {
    expect(
      summarizeForecast(points, { from: "2026-12-20", to: "2026-12-31" }, new Set(["s2"])).totals,
    ).toEqual({ USD: 5 });
    const none = summarizeForecast(
      points,
      { from: "2026-12-20", to: "2026-12-31" },
      new Set(["s9"]),
    );
    expect(none.totals).toEqual({});
    expect(none.retrievedAt).toBeNull();
  });

  it("daily series per currency", () => {
    expect(forecastDaily(points, "EUR")).toEqual([
      { date: "2026-12-20", amount: 10 },
      { date: "2026-12-21", amount: 11 },
      { date: "2027-01-01", amount: 99 },
    ]);
  });

  it("month end", () => {
    expect(monthEnd("2026-12-20")).toBe("2026-12-31");
    expect(monthEnd("2028-02-03")).toBe("2028-02-29");
  });
});

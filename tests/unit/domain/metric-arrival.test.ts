import { describe, expect, it } from "vitest";
import {
  METRIC_ARRIVAL_EMPTY,
  metricArrival,
  metricArrivalHint,
  metricArrivalSummary,
  summarizeHealth,
} from "@/lib/domain/health";
import { resource } from "../factories";

/**
 * F-03 (CBD-31): one definition of metric arrival for Monitoring, the Operational health report
 * and their exports, judged with the organization's `stale_after_hours`, never a fixed 48 h,
 * and never a health statement.
 */
const NOW = new Date("2026-12-15T12:00:00Z");
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
const vm = (o: Parameters<typeof resource>[0] = {}) =>
  resource({ providerType: "microsoft.compute/virtualmachines", status: "running", ...o });

describe("metric arrival (F-03)", () => {
  it("uses the organization's threshold, not a fixed 48 hours", () => {
    const r = vm({ metricsStatus: "collected" });
    expect(metricArrival(r, hoursAgo(30), NOW, 24).state).toBe("stale");
    expect(metricArrival(r, hoursAgo(30), NOW, 48).state).toBe("recent");
    expect(metricArrival(r, hoursAgo(60), NOW, 72).state).toBe("recent");
    expect(metricArrival(r, hoursAgo(60), NOW, 48).state).toBe("stale");
  });

  it("distinguishes not read, no points returned, failed, stale and recent", () => {
    expect(metricArrival(vm(), null, NOW, 48).state).toBe("never_attempted");
    expect(metricArrival(vm({ metricsStatus: "no_data" }), null, NOW, 48).state).toBe("no_points");
    expect(metricArrival(vm({ metricsStatus: "failed" }), null, NOW, 48).state).toBe("failed");
    expect(metricArrival(vm({ metricsStatus: "deferred" }), null, NOW, 48).state).toBe("failed");
    expect(metricArrival(vm({ metricsStatus: "rejected" }), null, NOW, 48).state).toBe("failed");
    const partial = metricArrival(vm({ metricsStatus: "partial" }), hoursAgo(1), NOW, 48);
    expect(partial).toEqual({ state: "recent", latestAt: hoursAgo(1), incomplete: true });
  });

  it("excludes resources outside the collection scope or not expected to emit metrics", () => {
    expect(
      metricArrival(resource({ providerType: "microsoft.network/dnszones" }), null, NOW, 48).state,
    ).toBe("excluded");
    expect(metricArrival(vm({ status: "deallocated" }), null, NOW, 48).state).toBe("excluded");
    expect(metricArrival(vm({ deletedAt: hoursAgo(1) }), null, NOW, 48).state).toBe("excluded");
  });

  it("summarizes with one eligible denominator shared with the health summary", () => {
    const rs = [
      vm({ id: "a", metricsStatus: "collected" }),
      vm({ id: "b", metricsStatus: "collected" }),
      vm({ id: "c", metricsStatus: "no_data" }),
      vm({ id: "d" }),
      vm({ id: "e", metricsStatus: "partial" }),
      resource({ id: "f", providerType: "microsoft.network/dnszones" }),
    ];
    const latest = new Map([
      ["a", hoursAgo(1)],
      ["b", hoursAgo(100)],
      ["e", hoursAgo(2)],
    ]);
    const s = metricArrivalSummary(rs, latest, NOW, 48);
    expect(s.eligible).toBe(5);
    expect(s.counts).toEqual({ never_attempted: 1, failed: 0, no_points: 1, stale: 1, recent: 2 });
    expect(s.incomplete).toBe(1);
    expect(s.gaps.map((g) => g.resource.id).sort()).toEqual(["b", "c", "d"]);
    expect(metricArrivalHint(s, 48)).toBe(
      "1 stale (older than 48 h) · 1 no points returned · 1 not read yet · 1 with an incomplete latest read",
    );
    const h = summarizeHealth(rs, latest, NOW, 48);
    expect(h.staleMetrics).toBe(s.counts.stale);
    expect(h.withoutMetrics).toBe(s.counts.no_points + s.counts.never_attempted + s.counts.failed);
  });

  it("never states anything about health", () => {
    for (const text of [
      METRIC_ARRIVAL_EMPTY,
      metricArrivalHint(metricArrivalSummary([], new Map(), NOW, 48), 48),
    ])
      expect(text).not.toMatch(/unhealthy|healthy|down|unavailable/i);
  });
});

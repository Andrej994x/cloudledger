import { describe, expect, it } from "vitest";
import { buildActionItems } from "@/lib/domain/action-center";
import {
  capabilityFreshness,
  connectionFreshness,
  formatAge,
  listCapabilities,
} from "@/lib/domain/freshness";
import type { CapabilityStatus } from "@/lib/domain/types";
import { connection, recommendation } from "../factories";

/**
 * C1-13 / C1-16: capability freshness (DATA_INTEGRITY_CONTRACT.md "Freshness contract"). Pure
 * read-time evaluation: only stored timestamps and the clock, no synchronization involved.
 */
const NOW = new Date("2026-12-13T12:00:00Z");
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
const complete = (h: number, extra: Partial<CapabilityStatus> = {}): CapabilityStatus => ({
  status: "available",
  lastCompleteAt: hoursAgo(h),
  ...extra,
});

describe("capabilityFreshness", () => {
  it("is fresh up to and including the threshold, stale one second after", () => {
    expect(capabilityFreshness("costs", complete(48), NOW, 48)!.state).toBe("fresh");
    const justOver = {
      status: "available" as const,
      lastCompleteAt: new Date(NOW.getTime() - 48 * 3_600_000 - 1000).toISOString(),
    };
    expect(capabilityFreshness("costs", justOver, NOW, 48)!.state).toBe("stale");
  });

  it("never completed is 'never_collected', not stale and not zero", () => {
    for (const status of [
      { status: "error" as const, message: "403" },
      { status: "partial" as const },
      { status: "missing_permission" as const },
    ]) {
      const f = capabilityFreshness("inventory", status, NOW, 48)!;
      expect(f.state).toBe("never_collected");
      expect(f.lastCompleteAt).toBeNull();
      expect(f.ageHours).toBeNull();
    }
  });

  it("a later partial or failed attempt does not refresh it and is reported beside it", () => {
    const f = capabilityFreshness(
      "advisor",
      {
        status: "partial",
        message: "1 of 1 selected subscriptions not read",
        lastCompleteAt: hoursAgo(100),
        checkedAt: hoursAgo(1),
      },
      NOW,
      48,
    )!;
    expect(f.state).toBe("stale");
    expect(f.latestAttempt).toBe("partial");
    expect(f.latestMessage).toMatch(/not read/);
    const failed = capabilityFreshness(
      "costs",
      { status: "error", lastCompleteAt: hoursAgo(10) },
      NOW,
      48,
    )!;
    expect(failed.state).toBe("fresh");
    expect(failed.latestAttempt).toBe("error");
  });

  it("a provider wait keeps the last complete time and ages normally", () => {
    const f = capabilityFreshness(
      "costs",
      { status: "error", lastCompleteAt: hoursAgo(60), waitUntil: hoursAgo(-2) },
      NOW,
      48,
    )!;
    expect(f.state).toBe("stale");
  });

  it("unsupported capabilities are not applicable (excluded)", () => {
    expect(capabilityFreshness("metrics", { status: "unsupported" }, NOW, 48)).toBeNull();
  });

  // CX-R1-07: never checked, never collected, unavailable and not applicable stay distinct.
  it("no status, or 'not checked yet', is never_checked, not omitted", () => {
    expect(capabilityFreshness("metrics", undefined, NOW, 48)).toMatchObject({
      state: "never_checked",
      lastCompleteAt: null,
      latestAttempt: null,
    });
    expect(capabilityFreshness("metrics", { status: "unknown" }, NOW, 48)!.state).toBe(
      "never_checked",
    );
    // Checked and failed: never collected, with its outcome.
    expect(capabilityFreshness("metrics", { status: "missing_permission" }, NOW, 48)).toMatchObject(
      { state: "never_collected", latestAttempt: "missing_permission" },
    );
  });

  it("an unparseable timestamp is not a complete result", () => {
    expect(
      capabilityFreshness("costs", { status: "available", lastCompleteAt: "not a date" }, NOW, 48)!
        .state,
    ).toBe("never_collected");
  });

  it("follows the organization threshold (one configurable value, each capability on its own)", () => {
    const status = complete(30);
    expect(capabilityFreshness("costs", status, NOW, 24)!.state).toBe("stale");
    expect(capabilityFreshness("costs", status, NOW, 48)!.state).toBe("fresh");
  });
});

describe("connectionFreshness", () => {
  it("is stale when any capability with a complete result is stale, oldest first", () => {
    const f = connectionFreshness(
      connection({
        capabilities: {
          inventory: complete(10),
          costs: complete(200),
          advisor: complete(72),
          metrics: { status: "error" },
          activity: { status: "unsupported" },
        },
      }),
      NOW,
      48,
    );
    expect(f.state).toBe("stale");
    expect(f.stale.map((x) => x.capability)).toEqual(["costs", "advisor"]);
    expect(f.neverCollected).toEqual(["metrics"]);
    expect(f.oldestStaleAt).toBe(hoursAgo(200));
    expect(f.byCapability.activity).toBeUndefined();
    // CX-R1-07: capabilities without a stored status are listed as never checked.
    expect(f.neverChecked).toEqual([
      "secure_score",
      "defender",
      "resource_health",
      "service_health",
      // C2–C6 capabilities of a connection that was not synchronized since the upgrade.
      "change_history",
      "locks",
      "rbac",
      "cost_forecast",
      "defender_plans",
      "policy",
      "monitor_alerts",
      "backup_items",
      "backup_jobs",
      "patch_assessment",
      "impacted_resources",
      "maintenance",
    ]);
    expect(f.byCapability.secure_score?.state).toBe("never_checked");
  });

  it("never_checked, then never_collected, then fresh", () => {
    expect(connectionFreshness(connection({ capabilities: {} }), NOW, 48).state).toBe(
      "never_checked",
    );
    expect(
      connectionFreshness(connection({ capabilities: { inventory: { status: "error" } } }), NOW, 48)
        .state,
    ).toBe("never_collected");
    expect(
      connectionFreshness(connection({ capabilities: { inventory: complete(1) } }), NOW, 48).state,
    ).toBe("fresh");
  });

  it("depends on the clock only: the same stored data becomes stale with time (no sync needed)", () => {
    const c = connection({ capabilities: { inventory: complete(0) } });
    expect(connectionFreshness(c, NOW, 48).state).toBe("fresh");
    const later = new Date(NOW.getTime() + 49 * 3_600_000);
    expect(connectionFreshness(c, later, 48).state).toBe("stale");
  });
});

describe("wording helpers", () => {
  it("lists capabilities and ages", () => {
    expect(listCapabilities(["costs"])).toBe("costs");
    expect(listCapabilities(["costs", "inventory", "advisor"])).toBe(
      "costs, inventory and Advisor recommendations",
    );
    expect(formatAge(5.9)).toBe("5 hours");
    expect(formatAge(1)).toBe("1 hour");
    expect(formatAge(49)).toBe("2 days");
  });
});

describe("Action Center connection freshness (C1-13)", () => {
  const base = {
    findings: [],
    budgets: [],
    syncStates: [],
    healthEvents: [],
    resources: new Map(),
    staleAfterHours: 48,
  };

  it("raises a read-time item for a stale connection, none for fresh, never-collected or disabled", () => {
    const items = buildActionItems({
      ...base,
      now: NOW,
      recommendations: [],
      connections: [
        connection({ id: "s", displayName: "Stale", capabilities: { costs: complete(100) } }),
        connection({ id: "f", capabilities: { costs: complete(1) } }),
        connection({ id: "n", capabilities: {} }),
        connection({ id: "d", status: "disabled", capabilities: { costs: complete(500) } }),
      ],
    });
    const fresh = items.filter((i) => i.id.startsWith("freshness:"));
    expect(fresh.map((i) => i.id)).toEqual(["freshness:s"]);
    expect(fresh[0]).toMatchObject({
      kind: "connection",
      severity: null,
      title: "Data from Stale (Azure) is stale",
      href: "/connections?connection=s",
      detectedAt: hoursAgo(52),
    });
    expect(fresh[0]!.why).toMatch(
      /costs data is older than the 48-hour threshold \(oldest: 4 days\)/,
    );
  });

  it("does not repeat the sync-time stale-connection recommendation", () => {
    const items = buildActionItems({
      ...base,
      now: NOW,
      connections: [],
      recommendations: [
        recommendation({
          // An earlier CloudLedger rule record: archived by the V1 product contract.
          ruleId: "operational.stale_connection",
          impact: "high",
          sources: ["cloudledger"],
          retiredAt: hoursAgo(1),
          isCurrent: false,
          firstDetectedAt: hoursAgo(1),
        }),
      ],
    });
    expect(items).toEqual([]);
  });
});

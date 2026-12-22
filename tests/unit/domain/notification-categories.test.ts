import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEFERRED_NOTIFICATION_CATEGORIES, NOTIFICATION_CATEGORIES } from "@/lib/domain/types";

/**
 * F-04 (OD-30-7): only categories CloudLedger produces are offered as preferences. The single
 * producer is the synchronization's `notify` (src/lib/sync/engine.ts).
 */
describe("notification categories (F-04)", () => {
  const engine = readFileSync("src/lib/sync/engine.ts", "utf8");
  const produced = new Set(
    [
      ...engine.matchAll(
        /notify\([^)]*?"(budget_threshold|security_finding|resource_health|sync_failed|credential_expiring|infrastructure_change|recommendation|cost_anomaly|monitor_alert)"/gs,
      ),
    ].map((m) => m[1]),
  );

  it("offers exactly the categories the synchronization produces", () => {
    expect([...produced].sort()).toEqual([...NOTIFICATION_CATEGORIES].sort());
  });

  it("defers the three categories without a producer and keeps them out of the preferences", () => {
    expect(DEFERRED_NOTIFICATION_CATEGORIES.sort()).toEqual(
      ["credential_expiring", "infrastructure_change", "recommendation"].sort(),
    );
    for (const c of DEFERRED_NOTIFICATION_CATEGORIES) {
      expect(NOTIFICATION_CATEGORIES).not.toContain(c);
      expect(produced.has(c)).toBe(false);
    }
  });
});

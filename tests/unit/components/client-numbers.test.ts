import { describe, expect, it } from "vitest";
import { dataAge, incompleteCounts } from "@/features/clients/client-stats";
import { noHealthReason } from "@/features/inventory/nothing-for-resource";
import { tileCount } from "@/features/shared/tile-count";
import { sourceReads } from "@/lib/domain/read-status";
import { withoutResource } from "@/lib/domain/record-state";
import type { CapabilityStatus, Connection } from "@/lib/domain/types";

/** The numbers of a client card (owner request 2026-12-30): how old, and whether complete. */
const now = new Date("2026-12-30T12:00:00Z");
const at = { now, staleAfterHours: 48 };
const ago = (hours: number) => new Date(now.getTime() - hours * 3_600_000).toISOString();
const read = (hours: number): CapabilityStatus => ({
  status: "available",
  checkedAt: ago(hours),
  lastCompleteAt: ago(hours),
});
const reading = (defender: CapabilityStatus | undefined, id = "a") =>
  ({
    id,
    displayName: id,
    status: "active",
    capabilities: { inventory: read(1), costs: read(1), ...(defender ? { defender } : {}) },
  }) as unknown as Connection;
const incomplete = (n: number, connections: Connection[]) =>
  incompleteCounts({
    resources: tileCount(3, "inventory", { state: "ready", connections }, "x", null, at),
    findings: tileCount(n, "defender", { state: "ready", connections }, "x", null, at),
  });

describe("the numbers of a client card", () => {
  it("name a count that one of the connections, or the latest attempt, did not complete", () => {
    expect(incomplete(5, [reading(read(1))])).toEqual([]);
    expect(incomplete(5, [reading(read(1)), reading(undefined, "b")])).toEqual([
      "Defender findings",
    ]);
    const failedAfter: CapabilityStatus = { ...read(5), status: "error", checkedAt: ago(1) };
    expect(incomplete(5, [reading(failedAfter)])).toEqual(["Defender findings"]);
    // An old read whose repetition failed is both.
    const failedLong: CapabilityStatus = { ...read(200), status: "error", checkedAt: ago(1) };
    expect(incomplete(5, [reading(failedLong)])).toEqual(["Defender findings"]);
    // Stale has a sign of its own; without a number the count says "not read yet" itself.
    expect(incomplete(5, [reading(read(200))])).toEqual([]);
    expect(incomplete(0, [reading(undefined)])).toEqual([]);
  });

  it("are as old as their oldest complete read", () => {
    expect(dataAge([reading(read(200))], now, 48)).toEqual({
      oldest: ago(200),
      stale: ["Defender findings"],
      sources: 3,
    });
  });
});

describe("a resource without a Resource Health state", () => {
  const reads = (health: CapabilityStatus | undefined) =>
    sourceReads(
      [{ ...reading(undefined), capabilities: health ? { resource_health: health } : {} }],
      "resource_health",
      now,
      48,
    );

  it("says that Azure returned nothing only for a current complete read", () => {
    expect(noHealthReason("ready", reads(read(1)))).toBe(
      "Azure Resource Health returned nothing for it",
    );
    expect(noHealthReason("ready", reads(read(200)))).toMatch(
      /^Nothing for it at the last complete read, .*\d\.$/,
    );
    expect(
      noHealthReason("ready", reads({ ...read(5), status: "error", checkedAt: ago(1) })),
    ).toMatch(/last complete read, .* A later attempt did not complete\.$/);
    expect(noHealthReason("ready", reads(undefined))).toMatch(/not read completely/);
    expect(noHealthReason("ready", [])).toMatch(/not active/);
    expect(noHealthReason("loading", [])).toBeNull();
  });
});

describe("a record without a resource", () => {
  it("concerns the subscription only when Microsoft's ID says so", () => {
    const sub = "/subscriptions/00000000-0000-4000-8000-000000000001";
    expect(withoutResource(`${sub}/providers/Microsoft.Advisor/recommendations/x`)).toBe(
      "Concerns the subscription",
    );
    for (const id of [
      `${sub}/resourceGroups/rg/providers/Microsoft.Web/sites/a/providers/Microsoft.Advisor/recommendations/x`,
      null,
    ])
      expect(withoutResource(id)).toBe("Resource not in the inventory");
  });
});

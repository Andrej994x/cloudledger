import { describe, expect, it } from "vitest";
import { layoutTopology, neighborhood, TIER_ORDER } from "@/lib/domain/topology";
import type { Relationship, Resource } from "@/lib/domain/types";

const res = (id: string, category: Resource["category"], rg = "rg-a"): Resource =>
  ({ id, name: id, category, resourceGroup: rg }) as Resource;
const rel = (sourceId: string, targetId: string): Relationship =>
  ({ id: `${sourceId}-${targetId}`, sourceId, targetId }) as Relationship;

describe("layoutTopology", () => {
  const resources = [
    res("db", "databases"),
    res("vm2", "compute", "rg-b"),
    res("vm1", "compute"),
    res("vnet", "networking"),
  ];

  it("places tiers left to right and is deterministic", () => {
    const a = layoutTopology(resources, "tier");
    const b = layoutTopology([...resources].reverse(), "tier");
    expect(a.columns.map((c) => c.key)).toEqual(["network", "compute", "data"]);
    expect(a.positions.get("vnet")!.x).toBeLessThan(a.positions.get("vm1")!.x);
    expect(a.positions.get("vm1")!.x).toBeLessThan(a.positions.get("db")!.x);
    for (const id of ["db", "vm1", "vm2", "vnet"])
      expect(b.positions.get(id)).toEqual(a.positions.get(id));
  });

  it("does not overlap nodes in a column", () => {
    const { positions } = layoutTopology(resources, "tier");
    expect(positions.get("vm1")!.x).toBe(positions.get("vm2")!.x);
    expect(positions.get("vm1")!.y).not.toBe(positions.get("vm2")!.y);
  });

  it("wraps long columns into sub-columns", () => {
    const many = Array.from({ length: 25 }, (_, i) =>
      res(`vm${String(i).padStart(2, "0")}`, "compute"),
    );
    const { columns, positions, width, height } = layoutTopology(many, "tier", 1.4);
    expect(columns[0]!.width).toBeGreaterThan(220);
    // The chosen wrap keeps the map close to the requested aspect ratio.
    expect(width / height).toBeGreaterThan(0.5);
    expect(width / height).toBeLessThan(4);
    const keys = new Set([...positions.values()].map((p) => `${p.x}:${p.y}`));
    expect(keys.size).toBe(25);
  });

  it("groups by resource group when asked", () => {
    const { columns } = layoutTopology(resources, "resource_group");
    expect(columns.map((c) => [c.key, c.count])).toEqual([
      ["rg-a", 3],
      ["rg-b", 1],
    ]);
  });

  it("covers every category in a tier", () => {
    const covered = TIER_ORDER.flatMap((t) => t.categories).sort();
    expect(covered).toHaveLength(12);
  });
});

describe("neighborhood", () => {
  const rels = [rel("a", "b"), rel("b", "c"), rel("d", "a")];
  it("follows edges in both directions up to the depth", () => {
    expect([...neighborhood("a", rels, 1)].sort()).toEqual(["a", "b", "d"]);
    expect([...neighborhood("a", rels, 2)].sort()).toEqual(["a", "b", "c", "d"]);
    expect([...neighborhood("z", rels, 2)]).toEqual(["z"]);
  });
});

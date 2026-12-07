import { describe, expect, it } from "vitest";
import {
  fromMicros,
  summarizeCosts,
  toMicros,
  type CostContext,
} from "@/lib/domain/cost-aggregate";
import type { CostRecord } from "@/lib/domain/types";

const ctx: CostContext = {
  clients: new Map([
    ["c1", { name: "Client One" }],
    ["c2", { name: "Client Two" }],
  ]),
  subscriptions: new Map([["s1", { displayName: "Sub One" }]]),
  resources: new Map([
    ["r1", { name: "vm-1", projectId: "p1", environmentId: "e1", category: "compute" }],
    ["r2", { name: "db-1", projectId: null, environmentId: "e1", category: "databases" }],
  ]),
  projects: new Map([["p1", { name: "Portal" }]]),
  environments: new Map([["e1", { name: "Production" }]]),
};

function rec(p: Partial<CostRecord>): CostRecord {
  return {
    clientId: "c1",
    subscriptionId: "s1",
    resourceId: "r1",
    usageDate: "2026-11-10",
    cost: 10,
    currency: "EUR",
    serviceName: "Virtual Machines",
    resourceGroup: "RG-App",
    region: "westeurope",
    chargeType: "usage",
    ...p,
  };
}

const q = { from: "2026-11-01", to: "2026-11-30" } as const;

describe("summarizeCosts", () => {
  it("groups per key and currency without summing currencies", () => {
    const rows = summarizeCosts(
      [rec({}), rec({ cost: 5 }), rec({ clientId: "c2", currency: "USD", cost: 7 })],
      ctx,
      { ...q, groupBy: "client" },
    );
    expect(rows).toEqual([
      { key: "c1", label: "Client One", currency: "EUR", amount: 15, resourceCount: 1 },
      { key: "c2", label: "Client Two", currency: "USD", amount: 7, resourceCount: 1 },
    ]);
  });

  it("keeps the same key in two currencies as two rows", () => {
    const rows = summarizeCosts([rec({}), rec({ currency: "USD" })], ctx, {
      ...q,
      groupBy: "total",
    });
    expect(rows.map((r) => [r.key, r.currency])).toEqual([
      ["total", "EUR"],
      ["total", "USD"],
    ]);
  });

  it("applies the date window inclusively", () => {
    const rows = summarizeCosts(
      [
        rec({ usageDate: "2026-10-31" }),
        rec({ usageDate: "2026-11-01" }),
        rec({ usageDate: "2026-11-30" }),
        rec({ usageDate: "2026-12-01" }),
      ],
      ctx,
      { ...q, groupBy: "total" },
    );
    expect(rows[0]!.amount).toBe(20);
  });

  it("uses unassigned / unattributed buckets", () => {
    const records = [rec({}), rec({ resourceId: "r2" }), rec({ resourceId: null })];
    expect(summarizeCosts(records, ctx, { ...q, groupBy: "project" }).map((r) => r.key)).toEqual([
      "(unassigned)",
      "p1",
    ]);
    expect(summarizeCosts(records, ctx, { ...q, groupBy: "resource" }).map((r) => r.key)).toEqual([
      "(unattributed)",
      "r1",
      "r2",
    ]);
    expect(summarizeCosts(records, ctx, { ...q, groupBy: "category" }).map((r) => r.key)).toEqual([
      "(unattributed)",
      "compute",
      "databases",
    ]);
  });

  it("filters by project and environment through the resource", () => {
    const records = [rec({}), rec({ resourceId: "r2", cost: 3 }), rec({ resourceId: null })];
    const byProject = summarizeCosts(records, ctx, { ...q, groupBy: "total", projectId: "p1" });
    expect(byProject[0]!.amount).toBe(10);
    const byEnv = summarizeCosts(records, ctx, { ...q, groupBy: "total", environmentId: "e1" });
    expect(byEnv[0]!.amount).toBe(13);
  });

  it("lower-cases resource-group keys but keeps the original label", () => {
    const rows = summarizeCosts([rec({}), rec({ resourceGroup: "rg-app" })], ctx, {
      ...q,
      groupBy: "resource_group",
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ key: "rg-app", label: "rg-app", amount: 20 });
  });

  it("groups by month and labels projects and environments", () => {
    const rows = summarizeCosts([rec({}), rec({ usageDate: "2026-10-05" })], ctx, {
      from: "2026-10-01",
      to: "2026-11-30",
      groupBy: "month",
    });
    expect(rows.map((r) => r.key)).toEqual(["2026-10", "2026-11"]);
    const env = summarizeCosts([rec({})], ctx, { ...q, groupBy: "environment" });
    expect(env[0]).toMatchObject({ key: "e1", label: "Production" });
  });

  it("sums exactly, independent of record order (F-511)", () => {
    const amounts = [10_000_000_000, 0.000001, -10_000_000_000];
    const perms = [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
    ];
    for (const p of perms) {
      const rows = summarizeCosts(
        [
          ...p.map((i) => rec({ cost: amounts[i]!, currency: "USD" })),
          rec({ cost: 0.1, currency: "EUR" }),
          rec({ cost: 0.2, currency: "EUR" }),
        ],
        ctx,
        { ...q, groupBy: "total" },
      );
      expect(rows.map((r) => [r.currency, r.amount])).toEqual([
        ["EUR", 0.3],
        ["USD", 0.000001],
      ]);
    }
  });

  it("converts to and from exact micro-units", () => {
    expect(toMicros(0.1)).toBe(100_000n);
    expect(toMicros(-12.345678)).toBe(-12_345_678n);
    expect(toMicros(-0.5)).toBe(-500_000n);
    expect(toMicros(1_234_567.891234)).toBe(1_234_567_891_234n);
    expect(fromMicros(-500_000n)).toBe(-0.5);
    expect(fromMicros(toMicros(0.1) + toMicros(0.2))).toBe(0.3);
  });
});

/**
 * Authenticated demo workspace + repository parity.
 *
 * Seeds the deterministic synthetic estate into a real demo organization, then reads it back
 * through the LiveRepository with the owner's own JWT (Row Level Security applies) and
 * compares the results with the browser-local DemoRepository over the same dataset. This
 * proves the SQL `cost_summary` / `inventory_facets` functions and the in-memory
 * implementations agree, and that the public demo shows exactly what the product shows.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { DemoRepository, memoryOverlayStore } from "@/lib/data/demo-repository";
import { LiveRepository } from "@/lib/data/live-repository";
import type { CostSummaryQuery } from "@/lib/domain/cost-aggregate";
import type { CostGroupBy, CostRow } from "@/lib/domain/types";
import { generateDemoDataset, type DemoDataset } from "@/lib/demo";
import { buildDemoSeedRows, insertDemoSeed } from "@/lib/demo/seed";
import { admin, createOrg, createTestUser, type TestUser } from "./helpers";

let owner: TestUser;
let outsider: TestUser;
let orgId: string;
let data: DemoDataset;
let live: LiveRepository;
let demo: DemoRepository;

beforeAll(async () => {
  [owner, outsider] = await Promise.all([
    createTestUser("demo-owner"),
    createTestUser("demo-outsider"),
  ]);
  orgId = await createOrg(owner, "Demo workspace", true);
  await createOrg(outsider, "Outsider org");
  data = generateDemoDataset(new Date());
  const { data: envs, error } = await admin()
    .from("environments")
    .select("id, name")
    .eq("organization_id", orgId);
  if (error) throw error;
  const rows = buildDemoSeedRows(data, {
    organizationId: orgId,
    ownerId: owner.id,
    environments: envs,
  });
  await insertDemoSeed(admin(), rows, orgId, owner.id);
  live = new LiveRepository(owner.client, orgId, owner.id);
  demo = new DemoRepository(data, memoryOverlayStore());
}, 120_000);

const round = (rows: CostRow[]) =>
  rows
    .map((r) => ({ ...r, amount: Math.round(r.amount * 100) / 100 }))
    .sort((a, b) =>
      `${a.label ?? a.key}|${a.currency}`.localeCompare(`${b.label ?? b.key}|${b.currency}`),
    );

/** Groupings whose keys are identifiers compare by label (ids are remapped per org). */
const ID_KEYED: CostGroupBy[] = ["client", "subscription", "resource", "project", "environment"];

describe("demo workspace seeding", () => {
  it("is visible to its owner through RLS and invisible to others", async () => {
    const page = await live.listResources({ pageSize: 500 });
    expect(page.total).toBe(data.resources.filter((r) => !r.deletedAt).length);
    const { count } = await outsider.client
      .from("resources")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", orgId);
    expect(count ?? 0).toBe(0);
  });

  it("uses only synthetic connections, which can never hold credentials", async () => {
    const connections = await live.listConnections();
    expect(connections).toHaveLength(data.connections.length);
    expect(connections.every((c) => c.isSynthetic && c.authMethod === "synthetic")).toBe(true);
  });

  it("refuses a second demo workspace for the same user", async () => {
    await expect(createOrg(owner, "Another demo", true)).rejects.toMatchObject({ code: "23505" });
  });
});

describe("LiveRepository ↔ DemoRepository parity", () => {
  const from = () => data.today.slice(0, 8) + "01";
  const groups: CostGroupBy[] = [
    "total",
    "day",
    "month",
    "client",
    "subscription",
    "resource_group",
    "resource",
    "service",
    "region",
    "project",
    "environment",
    "category",
    "charge_type",
  ];

  it.each(groups)("cost_summary grouped by %s matches summarizeCosts", async (groupBy) => {
    const q: CostSummaryQuery = { from: "2000-01-01", to: data.today, groupBy };
    const [sql, mem] = await Promise.all([live.costSummary(q), demo.costSummary(q)]);
    const strip = (rows: CostRow[]) =>
      round(rows).map((r) => (ID_KEYED.includes(groupBy) ? { ...r, key: "" } : r));
    expect(sql.length).toBeGreaterThan(0);
    expect(strip(sql)).toEqual(strip(mem));
  });

  it("cost_summary respects client and month filters", async () => {
    const client = data.clients[0]!;
    const liveClient = (await live.listClients()).find((c) => c.name === client.name)!;
    const base = { from: from(), to: data.today, groupBy: "service" as const };
    const [sql, mem] = await Promise.all([
      live.costSummary({ ...base, clientId: liveClient.id }),
      demo.costSummary({ ...base, clientId: client.id }),
    ]);
    expect(round(sql)).toEqual(round(mem));
  });

  it("inventory facets match", async () => {
    const norm = (f: { facet: string; value: string; count: number }[]) =>
      [...f].sort((a, b) => `${a.facet}|${a.value}`.localeCompare(`${b.facet}|${b.value}`));
    expect(norm(await live.resourceFacets())).toEqual(norm(await demo.resourceFacets()));
  });

  it("findings, recommendations, changes and health events match", async () => {
    for (const view of [
      "current",
      "closed_in_microsoft",
      "not_returned",
      "archived",
      "all",
    ] as const)
      expect((await live.listFindings({ view })).length, view).toBe(
        (await demo.listFindings({ view })).length,
      );
    expect((await live.listSecureScores(null)).length).toBe(
      (await demo.listSecureScores(null)).length,
    );
    expect((await live.listRecommendations({})).length).toBe(
      (await demo.listRecommendations({})).length,
    );
    expect((await live.listChanges({ pageSize: 500 })).total).toBe(
      (await demo.listChanges({ pageSize: 500 })).total,
    );
    expect((await live.listHealthEvents({})).length).toBe((await demo.listHealthEvents({})).length);
  });

  it("searches resources the same way", async () => {
    const names = async (r: LiveRepository | DemoRepository, search: string) =>
      (await r.listResources({ search, pageSize: 500 })).rows.map((x) => x.name).sort();
    for (const term of ["sql", "vm-web", "westeurope"]) {
      expect(await names(live, term)).toEqual(await names(demo, term));
    }
  });
});

import { describe, expect, it, vi } from "vitest";
import { AzureReadClient } from "@/lib/cloud/providers/azure/client";
import { probeCapabilities, PROBE_SUBSCRIPTION_LIMIT } from "@/lib/cloud/providers/azure/probes";
import { ArmTransport } from "@/lib/cloud/providers/azure/transport";
import { CAPABILITIES } from "@/lib/domain/types";

/**
 * G-02 (R10.2, R11.3): the connect-time capability check makes one read-only request per
 * capability with the same endpoints as the synchronization, reports each capability, and
 * never reports a capability it could not check as available.
 */

const SUB1 = "00000000-0000-0000-0000-000000000001";
const SUB2 = "00000000-0000-0000-0000-000000000002";
const RES = `/subscriptions/${SUB1}/resourceGroups/rg/providers/Microsoft.Web/sites/app1`;
const NOW = new Date("2026-12-07T12:00:00Z");

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const denied = () => json({ error: { code: "AuthorizationFailed" } }, 403);
const COST_COLUMNS = ["Cost", "UsageDate", "ResourceId", "ServiceName", "ChargeType", "Currency"];

type Call = { method: string; url: URL; body: { query?: string; subscriptions?: string[] } | null };
type Route = (call: Call) => Response | undefined;

function setup(route: Route = () => undefined, opts: { resources?: unknown[] } = {}) {
  const calls: Call[] = [];
  const fetchMock = vi.fn((input: URL | RequestInfo, init?: RequestInit) => {
    const call: Call = {
      method: init?.method ?? "GET",
      url: new URL(String(input)),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
    };
    calls.push(call);
    const custom = route(call);
    if (custom) return Promise.resolve(custom);
    const path = call.url.pathname;
    if (path.endsWith("/Microsoft.ResourceGraph/resources"))
      return Promise.resolve(
        json({
          data: call.body?.query?.startsWith("resources") ? (opts.resources ?? [{ id: RES }]) : [],
        }),
      );
    if (path.endsWith("/Microsoft.CostManagement/query"))
      return Promise.resolve(
        json({ properties: { columns: COST_COLUMNS.map((name) => ({ name })), rows: [] } }),
      );
    return Promise.resolve(json({ value: [] }));
  });
  const transport = new ArmTransport(async () => "TEST_ONLY_token", {
    fetch: fetchMock as unknown as typeof fetch,
    sleep: async () => {},
    maxRetries: 0,
  });
  return { reader: new AzureReadClient(transport), calls };
}

const C2_C6: string[] = [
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
];

describe("connect-time capability check (G-02)", () => {
  it("reports every capability from read-only requests to the sync endpoints", async () => {
    const { reader, calls } = setup();
    const out = await probeCapabilities(reader, [SUB1], NOW);
    for (const cap of CAPABILITIES) {
      // C2–C6 capabilities are not probed at connect time (D-09): the first synchronization
      // reads them. They are never reported as available before a read.
      const probed = !C2_C6.includes(cap);
      expect(out[cap], cap).toMatchObject({
        status: probed ? "available" : "unknown",
        source: "connection_check",
        checkedAt: NOW.toISOString(),
      });
    }
    // Only GET, or POST to the documented Resource Graph and Cost Management query endpoints.
    for (const c of calls) {
      if (c.method === "GET") continue;
      expect(c.method).toBe("POST");
      expect(c.url.pathname).toMatch(
        /\/providers\/Microsoft\.(ResourceGraph\/resources|CostManagement\/query)$/,
      );
    }
    for (const c of calls.filter((x) => x.url.pathname.endsWith("ResourceGraph/resources")))
      expect(c.body?.query).toMatch(/\| take 1$/);
    const metric = calls.find((c) => c.url.pathname.endsWith("/metricDefinitions"));
    expect(metric?.method).toBe("GET");
    expect(metric?.url.pathname).toBe(`${RES}/providers/Microsoft.Insights/metricDefinitions`);
    expect(metric?.url.searchParams.get("api-version")).toBe("2023-10-01");
    const activity = calls.find((c) => c.url.pathname.includes("/eventtypes/management/values"));
    expect(activity?.url.searchParams.get("$filter")).toContain("2026-12-07T11:00:00.000Z");
  });

  it("reports a refused capability as a missing permission with the role to assign", async () => {
    const { reader } = setup((c) =>
      c.url.pathname.endsWith("/Microsoft.CostManagement/query") ? denied() : undefined,
    );
    const out = await probeCapabilities(reader, [SUB1], NOW);
    expect(out.costs.status).toBe("missing_permission");
    expect(out.costs.message).toContain("Cost Management Reader");
    expect(out.inventory.status).toBe("available");
  });

  it("reports a capability refused on some subscriptions as partial", async () => {
    const { reader } = setup((c) =>
      c.url.pathname.startsWith(`/subscriptions/${SUB2}/providers/Microsoft.Insights/eventtypes`)
        ? denied()
        : undefined,
    );
    const out = await probeCapabilities(reader, [SUB1, SUB2], NOW);
    expect(out.activity.status).toBe("partial");
    expect(out.activity.message).toMatch(/Available on 1 of 2 checked subscriptions/);
    expect(out.activity.message).toContain("Reader role");
  });

  it("reports Cost Management's documented 204 as unsupported, never as zero cost", async () => {
    const { reader } = setup((c) =>
      c.url.pathname.endsWith("/Microsoft.CostManagement/query")
        ? new Response(null, { status: 204 })
        : undefined,
    );
    const out = await probeCapabilities(reader, [SUB1], NOW);
    expect(out.costs.status).toBe("unsupported");
  });

  it("never reports what it could not check as available", async () => {
    const empty = setup(undefined, { resources: [] });
    const noResources = await probeCapabilities(empty.reader, [SUB1], NOW);
    expect(noResources.inventory.status).toBe("available");
    expect(noResources.metrics.status).toBe("unknown");
    expect(empty.calls.some((c) => c.url.pathname.endsWith("/metricDefinitions"))).toBe(false);

    const none = setup();
    const noSubs = await probeCapabilities(none.reader, [], NOW);
    for (const cap of CAPABILITIES) expect(noSubs[cap].status, cap).toBe("unknown");
    expect(none.calls).toHaveLength(0);
  });

  it("treats only a refusal of metric definitions as conclusive", async () => {
    const bad = setup((c) =>
      c.url.pathname.endsWith("/metricDefinitions")
        ? json({ error: { code: "BadRequest" } }, 400)
        : undefined,
    );
    expect((await probeCapabilities(bad.reader, [SUB1], NOW)).metrics.status).toBe("unknown");
    const refused = setup((c) =>
      c.url.pathname.endsWith("/metricDefinitions") ? denied() : undefined,
    );
    expect((await probeCapabilities(refused.reader, [SUB1], NOW)).metrics.status).toBe(
      "missing_permission",
    );
  });

  it(`checks at most ${PROBE_SUBSCRIPTION_LIMIT} subscriptions and says so`, async () => {
    const subs = Array.from({ length: 5 }, (_, i) => `00000000-0000-0000-0000-00000000000${i + 1}`);
    const { reader, calls } = setup();
    const out = await probeCapabilities(reader, subs, NOW);
    const graph = calls.filter((c) => c.url.pathname.endsWith("ResourceGraph/resources"));
    for (const c of graph) expect(c.body?.subscriptions).toEqual(subs.slice(0, 3));
    const costSubs = new Set(
      calls
        .filter((c) => c.url.pathname.endsWith("/Microsoft.CostManagement/query"))
        .map((c) => c.url.pathname.split("/")[2]),
    );
    expect(costSubs.size).toBe(3);
    expect(out.costs.message).toContain("Checked on 3 of 5 subscriptions.");
  });
});

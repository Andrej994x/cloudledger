import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { AzureProvider } from "@/lib/cloud/providers/azure/provider";
import { LiveRepository } from "@/lib/data/live-repository";
import { buildActionItems } from "@/lib/domain/action-center";
import { connectionFreshness } from "@/lib/domain/freshness";
import { runSyncJob } from "@/lib/sync/engine";
import { addMember, admin, createOrg, createTestUser, type TestUser } from "./helpers";
import { ScriptedReader, setSubscription, TENANT, vm } from "./scripted-reader";

/**
 * C1-13 / C1-16: freshness is evaluated at read time, from what a Viewer can read through the
 * user-scoped client, with no synchronization job present or running. And a synchronization
 * does not flag its own connection as stale from timestamps of before the run.
 */
describe("C1-13: freshness without a running synchronization", () => {
  const db = admin();
  let viewer: TestUser;
  let orgId: string;

  beforeAll(async () => {
    const owner = await createTestUser("freshness-owner");
    orgId = await createOrg(owner, "Freshness Org");
    viewer = await createTestUser("freshness-viewer");
    await addMember(orgId, viewer, "viewer");
  });

  async function connection(capabilities: Record<string, unknown>) {
    const client = await db
      .from("clients")
      .insert({ organization_id: orgId, name: `Client ${randomUUID().slice(0, 6)}` })
      .select("id")
      .single();
    const conn = await db
      .from("cloud_connections")
      .insert({
        organization_id: orgId,
        client_id: client.data!.id,
        provider: "azure",
        display_name: "Fresh?",
        auth_method: "service_principal",
        external_tenant_id: TENANT,
        application_id: randomUUID(),
        status: "active",
        capabilities: capabilities as never,
      })
      .select("id")
      .single();
    if (conn.error) throw conn.error;
    return { clientId: client.data!.id, connectionId: conn.data.id };
  }

  it("a Viewer reads a stale connection as stale, with no job anywhere for it", async () => {
    const old = new Date(Date.now() - 100 * 3_600_000).toISOString();
    const recent = new Date(Date.now() - 3_600_000).toISOString();
    const c = await connection({
      inventory: { status: "available", lastCompleteAt: recent },
      costs: { status: "partial", lastCompleteAt: old, checkedAt: recent },
      metrics: { status: "error" },
    });
    const { count } = await db
      .from("sync_jobs")
      .select("id", { count: "exact", head: true })
      .eq("connection_id", c.connectionId);
    expect(count).toBe(0);

    const repo = new LiveRepository(viewer.client, orgId, viewer.id);
    const conns = await repo.listConnections(c.clientId);
    expect(conns).toHaveLength(1);
    const f = connectionFreshness(conns[0]!, new Date(), 48);
    expect(f.state).toBe("stale");
    expect(f.stale.map((x) => x.capability)).toEqual(["costs"]);
    expect(f.byCapability.inventory?.state).toBe("fresh");
    expect(f.byCapability.metrics?.state).toBe("never_collected");

    const items = buildActionItems({
      now: new Date(),
      findings: [],
      recommendations: [],
      budgets: [],
      connections: conns,
      syncStates: [],
      healthEvents: [],
      resources: new Map(),
      staleAfterHours: 48,
    });
    expect(items.map((i) => i.id)).toEqual([`freshness:${c.connectionId}`]);
  });

  it("a successful first synchronization does not report its own connection as stale", async () => {
    const c = await connection({});
    await db.from("cloud_connections").update({ status: "pending" }).eq("id", c.connectionId);
    setSubscription(randomUUID());
    const reader = new ScriptedReader();
    reader.graph = [vm("a")];
    const job = await db
      .from("sync_jobs")
      .insert({
        organization_id: orgId,
        client_id: c.clientId,
        connection_id: c.connectionId,
        kind: "full",
        trigger: "manual",
        status: "running",
        attempts: 1,
      })
      .select("*")
      .single();
    if (job.error) throw job.error;
    await runSyncJob(job.data, { db, provider: new AzureProvider(reader) });
    await db.from("sync_jobs").update({ status: "succeeded" }).eq("id", job.data.id);
    const { data } = await db
      .from("recommendations")
      .select("rule_id, status")
      .eq("client_id", c.clientId)
      .eq("rule_id", "operational.stale_connection");
    // Formerly raised as "never synchronized successfully" during the first successful run.
    expect(data).toEqual([]);
  });

  // CX-R1-06: the sync-time rule judges freshness when it evaluates, not when the run started.
  it("a threshold crossed during the run is reported by that run", async () => {
    const start = new Date();
    const c = await connection({
      // Not read in this run (Azure asked to wait), 47 hours old at the start of the run.
      costs: {
        status: "error",
        lastCompleteAt: new Date(start.getTime() - 47 * 3_600_000).toISOString(),
        waitUntil: new Date(start.getTime() + 3 * 3_600_000).toISOString(),
      },
    });
    setSubscription(randomUUID());
    const reader = new ScriptedReader();
    reader.graph = [vm("a")];
    const job = await db
      .from("sync_jobs")
      .insert({
        organization_id: orgId,
        client_id: c.clientId,
        connection_id: c.connectionId,
        kind: "full",
        trigger: "manual",
        status: "running",
        attempts: 1,
      })
      .select("*")
      .single();
    if (job.error) throw job.error;
    // The run starts at `start`; its recommendation stage evaluates two hours later.
    let calls = 0;
    const now = () => (calls++ === 0 ? start : new Date(start.getTime() + 2 * 3_600_000));
    await runSyncJob(job.data, { db, provider: new AzureProvider(reader), now });
    await db.from("sync_jobs").update({ status: "succeeded" }).eq("id", job.data.id);
    const { data } = await db
      .from("recommendations")
      .select("rule_id, evidence")
      .eq("client_id", c.clientId)
      .eq("rule_id", "operational.stale_connection");
    expect(data).toHaveLength(1);
    expect(data![0]!.evidence).toMatchObject({ staleCapabilities: [{ capability: "costs" }] });
  });
});

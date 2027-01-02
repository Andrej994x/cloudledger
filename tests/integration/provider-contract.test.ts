import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type {
  ActivityEvent,
  ProviderId,
  CloudProvider,
  CostQueryRow,
  InventoryRead,
  NormalizedResource,
  ReadResult,
} from "@/lib/cloud/contract";
import { runSyncJob } from "@/lib/sync/engine";
import { admin, createOrg, createTestUser } from "./helpers";

/**
 * G-04 (R10.1, R10.2): the synchronization engine depends only on the provider-neutral
 * contract. A test-only provider with non-ARM identifiers and three capabilities drives the
 * real engine against the database: its resources, costs and activity are stored, the
 * capabilities it does not offer are recorded as unsupported and never called, and an
 * adapter for another provider than the connection's is refused. The database still accepts
 * only Azure connections for real organizations (a new provider needs its adapter and a
 * migration), so the double reports the connection's provider id. It exists only in tests;
 * CloudLedger ships no fake provider integration (specification §10).
 */

const TODAY = new Date().toISOString().slice(0, 10);
const day = (n: number) =>
  new Date(Date.parse(`${TODAY}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

const resource = (id: string, type: string, category: NormalizedResource["category"]) => ({
  externalId: id,
  subscriptionExternalId: "acct-1",
  name: id.split("/").pop()!,
  providerType: type,
  category,
  region: "eu-central-1",
  resourceGroup: null,
  sku: null,
  kind: null,
  status: null,
  tags: { env: "prod" },
  properties: {},
  configHash: `h-${id}`,
  derived: false,
});

class TestOnlyProvider implements CloudProvider {
  constructor(readonly id: ProviderId = "azure") {}
  readonly capabilities = ["inventory", "costs", "activity"] as const;
  requestCount = 0;
  readonly called: string[] = [];

  private unsupported(name: string): never {
    this.called.push(name);
    throw new Error(`${name} must not be called for an unsupported capability`);
  }
  resourceKey(id: string) {
    return id.toLowerCase();
  }
  topLevelKey(key: string) {
    return key;
  }
  subscriptionOf(id: string) {
    return id.split(":")[0] ?? null;
  }
  containerOf() {
    return null;
  }
  async discoverSubscriptions() {
    this.requestCount++;
    return [
      {
        externalId: "acct-1",
        displayName: "Account 1",
        state: "Enabled",
        offerType: null,
        tenantId: null,
      },
    ];
  }
  async readInventory(): Promise<InventoryRead> {
    this.requestCount++;
    return {
      rows: [
        resource("acct-1:instance/web-1", "test.compute/instance", "compute"),
        resource("acct-1:bucket/logs", "test.storage/bucket", "storage"),
      ],
      relationships: [
        {
          sourceExternalId: "acct-1:instance/web-1",
          targetExternalId: "acct-1:bucket/logs",
          type: "connects_to",
          origin: "verified",
          evidence: "test",
        },
      ],
      complete: true,
    };
  }
  async listContainerResourceKeys() {
    return null;
  }
  async readDailyCosts(): Promise<CostQueryRow[]> {
    this.requestCount++;
    return [1, 2].map((n) => ({
      usageDate: day(n),
      resourceId: "acct-1:instance/web-1",
      serviceName: "Compute",
      chargeType: "usage",
      cost: 5 * n,
      currency: "USD",
    }));
  }
  async readActivity(): Promise<ReadResult<ActivityEvent>> {
    this.requestCount++;
    return {
      rows: [
        {
          eventDataId: randomUUID(),
          operationName: "test.compute/instance/restart",
          status: "Succeeded",
          caller: null,
          level: "Informational",
          category: "Administrative",
          correlationId: null,
          resourceId: "acct-1:instance/web-1",
          eventTimestamp: new Date().toISOString(),
        },
      ],
      complete: true,
    };
  }
  metricSpecs() {
    return [];
  }
  readResourceHealth = () => this.unsupported("readResourceHealth");
  readServiceHealth = () => this.unsupported("readServiceHealth");
  readSecurityAssessments = () => this.unsupported("readSecurityAssessments");
  readClosedSecurityAssessments = () => this.unsupported("readClosedSecurityAssessments");
  readRecommendations = () => this.unsupported("readRecommendations");
  readSecureScores = () => this.unsupported("readSecureScores");
  readMetrics = () => this.unsupported("readMetrics");
  recordReadScope = () => "batch" as const;
  readProviderRecords = () => this.unsupported("readProviderRecords");
  readMonitorAlerts = () => this.unsupported("readMonitorAlerts");
  readCostForecast = () => this.unsupported("readCostForecast");
}

describe("G-04: provider-neutral synchronization", () => {
  const db = admin();
  let orgId: string;
  let clientId: string;
  let connectionId: string;

  async function job() {
    const { data, error } = await db
      .from("sync_jobs")
      .insert({
        organization_id: orgId,
        client_id: clientId,
        connection_id: connectionId,
        kind: "full",
        trigger: "manual",
        status: "running",
        attempts: 1,
      })
      .select("*")
      .single();
    if (error) throw error;
    return data;
  }

  beforeAll(async () => {
    orgId = await createOrg(await createTestUser("provider-owner"), "Provider Contract Org");
    const client = await db
      .from("clients")
      .insert({ organization_id: orgId, name: "Provider client" })
      .select("id")
      .single();
    clientId = client.data!.id;
    const conn = await db
      .from("cloud_connections")
      .insert({
        organization_id: orgId,
        client_id: clientId,
        provider: "azure",
        display_name: "Test-only provider",
        auth_method: "service_principal",
        new_subscriptions: "include",
        external_tenant_id: null,
        application_id: randomUUID(),
        status: "pending",
      })
      .select("id")
      .single();
    if (conn.error) throw conn.error;
    connectionId = conn.data.id;
  }, 120_000);

  it("synchronizes through the contract alone and skips unsupported capabilities", async () => {
    const provider = new TestOnlyProvider();
    const j = await job();
    const outcome = await runSyncJob(j, { db, provider });
    await db.from("sync_jobs").update({ status: "succeeded" }).eq("id", j.id);
    expect(outcome.status, JSON.stringify(outcome)).toBe("succeeded");
    expect(provider.called).toEqual([]);

    const { data: resources } = await db
      .from("resources")
      .select("external_id, provider, category, region")
      .eq("connection_id", connectionId)
      .order("external_id");
    expect(resources).toEqual([
      {
        external_id: "acct-1:bucket/logs",
        provider: "azure",
        category: "storage",
        region: "eu-central-1",
      },
      {
        external_id: "acct-1:instance/web-1",
        provider: "azure",
        category: "compute",
        region: "eu-central-1",
      },
    ]);
    const { count: relationships } = await db
      .from("resource_relationships")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", orgId);
    expect(relationships).toBe(1);
    const { data: costs } = await db
      .from("cost_records")
      .select("cost, currency")
      .eq("organization_id", orgId);
    expect(costs?.map((c) => Number(c.cost)).sort()).toEqual([10, 5].sort());
    expect(costs?.every((c) => c.currency === "USD")).toBe(true);

    const { data: conn } = await db
      .from("cloud_connections")
      .select("capabilities")
      .eq("id", connectionId)
      .single();
    const caps = conn!.capabilities as Record<string, { status: string }>;
    for (const c of ["inventory", "costs", "activity"])
      expect(caps[c]?.status, c).toBe("available");
    for (const c of [
      "metrics",
      "advisor",
      "secure_score",
      "defender",
      "resource_health",
      "service_health",
    ])
      expect(caps[c]?.status, c).toBe("unsupported");
  });

  it("refuses an adapter for a different provider than the connection's", async () => {
    const other = new TestOnlyProvider("aws");
    const j = await job();
    const outcome = await runSyncJob(j, { db, provider: other });
    await db.from("sync_jobs").update({ status: "failed" }).eq("id", j.id);
    expect(outcome.status).toBe("failed");
    expect(outcome.errorSummary).toMatch(/does not match the connection's provider/);
    expect(other.requestCount).toBe(0);
  });

  it("keeps refusing connections for providers that have no adapter yet", async () => {
    const { error } = await db.from("cloud_connections").insert({
      organization_id: orgId,
      client_id: clientId,
      provider: "aws",
      display_name: "Not supported yet",
      auth_method: "service_principal",
      new_subscriptions: "include",
      application_id: randomUUID(),
      status: "pending",
    });
    expect(error?.code).toBe("22023");
  });
});

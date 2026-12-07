import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { ArmResource } from "@/lib/cloud/normalization/azure";
import {
  RG_QUERIES,
  type ActivityEvent,
  type AzureReader,
  type CostQueryRow,
  type MetricSeries,
  type ReadResult,
} from "@/lib/cloud/providers/azure/client";
import {
  AzureApiError,
  IncompleteResultError,
  type IncompleteReason,
} from "@/lib/cloud/providers/azure/transport";
import { addDays, toISODate } from "@/lib/domain/dates";
import { runSyncJob } from "@/lib/sync/engine";
import { admin, createOrg, createTestUser, type Db } from "./helpers";

/**
 * B2-W1 regression tests (F-12 incl. health/Defender/Advisor addenda, F-02, F-150, F-186,
 * F-188, F-256, O-06): an incomplete or uncertain provider result never deletes resources,
 * resolves findings, retires recommendations, prunes costs or stamps fresh health, and every
 * incomplete capability is reported as such. The real engine runs against the local
 * database; Azure is a scripted reader.
 */

const TENANT = "abcdef01-2345-4678-9abc-def012345678";
let SUB = "10000000-0000-4000-8000-000000000001";
const TODAY = toISODate(new Date());
const rg = (name: string) => `/subscriptions/${SUB}/resourceGroups/${name}`;
const vm = (name: string, group = "rg-app"): ArmResource => ({
  id: `${rg(group)}/providers/Microsoft.Compute/virtualMachines/${name}`,
  name,
  type: "Microsoft.Compute/virtualMachines",
  location: "westeurope",
  resourceGroup: group,
  subscriptionId: SUB,
  tags: {},
  properties: { provisioningState: "Succeeded" },
});
const sqlServer = (): ArmResource => ({
  id: `${rg("rg-data")}/providers/Microsoft.Sql/servers/sql1`,
  name: "sql1",
  type: "Microsoft.Sql/servers",
  location: "westeurope",
  resourceGroup: "rg-data",
  subscriptionId: SUB,
  tags: {},
  properties: {},
});
const sqlDb = (): ArmResource => ({
  ...sqlServer(),
  id: `${sqlServer().id}/databases/db1`,
  name: "sql1/db1",
  type: "Microsoft.Sql/servers/databases",
});
const availability = (d: ArmResource, state = "Available") => ({
  id: `${d.id}/providers/Microsoft.ResourceHealth/availabilityStatuses/current`,
  properties: { availabilityState: state },
});
const assessment = (d: ArmResource, n: string) => ({
  id: `${d.id}/providers/Microsoft.Security/assessments/${n}`,
  properties: {
    displayName: `Defender ${n}`,
    metadata: { severity: "High" },
    resourceDetails: { Id: d.id },
  },
});
const advice = (d: ArmResource, n: string) => ({
  id: `${d.id}/providers/Microsoft.Advisor/recommendations/${n}`,
  properties: {
    category: "HighAvailability",
    impact: "Medium",
    shortDescription: { problem: `Advisor ${n}`, solution: "Do it" },
    resourceMetadata: { resourceId: d.id },
  },
});

class ScriptedReader implements AzureReader {
  requestCount = 0;
  /** What Resource Graph returns for the inventory query. */
  graph: ArmResource[] = [];
  graphReason: IncompleteReason | null = null;
  /** What ARM lists per resource group (null = group not found; Error = thrown). */
  arm = new Map<string, ArmResource[] | null | Error>();
  health: unknown[] | null = null;
  healthReason: IncompleteReason | null = null;
  defender: unknown[] | Error = [];
  defenderReason: IncompleteReason | null = null;
  advisor: unknown[] = [];
  advisorReason: IncompleteReason | null = null;
  costs: CostQueryRow[] | Error = [];
  activity: ReadResult<ActivityEvent> = { rows: [], complete: true };
  activityWindows: string[] = [];
  metricError: string | null = null;
  metricCalls = new Set<string>();

  async listSubscriptions() {
    this.requestCount++;
    return [
      {
        subscriptionId: SUB,
        displayName: "Sub",
        state: "Enabled",
        offerType: null,
        tenantId: TENANT,
      },
    ];
  }

  async resourceGraph<T>(query: string): Promise<ReadResult<T>> {
    this.requestCount++;
    const pick = (rows: unknown[], reason: IncompleteReason | null): ReadResult<T> =>
      reason
        ? { rows: rows as T[], complete: false, reason }
        : { rows: rows as T[], complete: true };
    if (query === RG_QUERIES.resources) return pick(this.graph, this.graphReason);
    if (query === RG_QUERIES.health)
      return pick(
        this.health ??
          this.graph
            .filter((d) => d.type === "Microsoft.Compute/virtualMachines")
            .map((d) => availability(d)),
        this.healthReason,
      );
    if (query === RG_QUERIES.defender) {
      if (this.defender instanceof Error) throw this.defender;
      return pick(this.defender, this.defenderReason);
    }
    return pick(this.advisor, this.advisorReason);
  }

  async resourceGroupResourceIds(_sub: string, group: string) {
    this.requestCount++;
    const listed = this.arm.has(group.toLowerCase())
      ? this.arm.get(group.toLowerCase())!
      : this.graph.filter((d) => d.resourceGroup?.toLowerCase() === group.toLowerCase());
    if (listed instanceof Error) throw listed;
    if (listed === null) return null;
    // ARM lists top-level resources only.
    return new Set(
      listed.filter((d) => d.type.split("/").length === 2).map((d) => d.id.toLowerCase()),
    );
  }

  async dailyCosts() {
    this.requestCount++;
    if (this.costs instanceof Error) throw this.costs;
    return this.costs;
  }

  async activityLog(_sub: string, from: string) {
    this.requestCount++;
    this.activityWindows.push(from);
    return this.activity;
  }

  async metrics(id: string, names: readonly string[], opts: { interval: string }) {
    this.requestCount++;
    this.metricCalls.add(id.toLowerCase());
    const out = new Map<string, MetricSeries>();
    for (const [i, n] of names.entries())
      out.set(
        n,
        this.metricError && i === 0
          ? { points: [], errorCode: this.metricError }
          : {
              points:
                opts.interval === "P1D"
                  ? [{ timeStamp: `${addDays(TODAY, -1)}T00:00:00Z`, value: 1 }]
                  : [],
              errorCode: null,
            },
      );
    return out;
  }
}

describe("B2-W1: provider read completeness", () => {
  const db = admin();
  let orgId: string;

  beforeAll(async () => {
    orgId = await createOrg(await createTestUser("completeness-owner"), "Completeness Org");
  });

  async function connection() {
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
        display_name: "Completeness",
        auth_method: "service_principal",
        external_tenant_id: TENANT,
        application_id: randomUUID(),
        status: "pending",
      })
      .select("id")
      .single();
    if (conn.error) throw conn.error;
    const clientId = client.data!.id;
    const connectionId = conn.data.id;
    // Distinct Azure ids per test: findings are unique per organization (see tracker N-01).
    SUB = randomUUID();
    const reader = new ScriptedReader();
    const sync = async (kind = "full") => {
      const job = await db
        .from("sync_jobs")
        .insert({
          organization_id: orgId,
          client_id: clientId,
          connection_id: connectionId,
          kind,
          trigger: "manual",
          status: "running",
          attempts: 1,
        })
        .select("*")
        .single();
      if (job.error) throw job.error;
      const outcome = await runSyncJob(job.data, { db, reader });
      await db.from("sync_jobs").update({ status: "succeeded" }).eq("id", job.data.id);
      return outcome;
    };
    const resource = async (d: ArmResource) =>
      (
        await db
          .from("resources")
          .select("*")
          .eq("connection_id", connectionId)
          .ilike("external_id", d.id)
          .single()
      ).data!;
    const capabilities = async () =>
      (await db.from("cloud_connections").select("capabilities").eq("id", connectionId).single())
        .data!.capabilities as Record<string, { status: string; lastCompleteAt?: string }>;
    return { db: db as Db, clientId, connectionId, reader, sync, resource, capabilities };
  }

  describe("inventory deletion (F-12)", () => {
    it("keeps a resource missing from a truncated snapshot", async () => {
      const c = await connection();
      c.reader.graph = [vm("a"), vm("b")];
      await c.sync();
      c.reader.graph = [vm("a")];
      c.reader.graphReason = "result_truncated";
      const outcome = await c.sync();
      expect(outcome.capabilityResults.inventory?.status).toBe("partial");
      expect(outcome.status).toBe("partial");
      expect((await c.resource(vm("b"))).deleted_at).toBeNull();
      expect((await c.capabilities()).inventory?.status).toBe("partial");
    });

    it("keeps a resource ARM still lists (partial RBAC visibility or index lag)", async () => {
      const c = await connection();
      c.reader.graph = [vm("a"), vm("b")];
      await c.sync();
      c.reader.graph = [vm("a")];
      c.reader.arm.set("rg-app", [vm("a"), vm("b")]);
      const outcome = await c.sync();
      expect(outcome.capabilityResults.inventory?.status).toBe("succeeded");
      const b = await c.resource(vm("b"));
      expect(b.deleted_at).toBeNull();
      expect(b.missing_since).not.toBeNull();
      // It reappears: the marker is cleared and no change event is written.
      c.reader.graph = [vm("a"), vm("b")];
      c.reader.arm.delete("rg-app");
      await c.sync();
      expect((await c.resource(vm("b"))).missing_since).toBeNull();
      const { data: changes } = await c.db
        .from("resource_changes")
        .select("change_type")
        .eq("resource_id", b.id);
      expect(changes).toEqual([]);
    });

    it("keeps resources when ARM cannot be asked (403), and reports it", async () => {
      const c = await connection();
      c.reader.graph = [vm("a"), vm("b")];
      await c.sync();
      c.reader.graph = [vm("a")];
      c.reader.arm.set("rg-app", new AzureApiError(403, "AuthorizationFailed"));
      const outcome = await c.sync();
      expect(outcome.capabilityResults.inventory).toMatchObject({ status: "partial" });
      expect(outcome.capabilityResults.inventory?.message).toMatch(/could not confirm/);
      expect((await c.resource(vm("b"))).deleted_at).toBeNull();
    });

    it("deletes once ARM confirms, with exactly one change event", async () => {
      const c = await connection();
      c.reader.graph = [vm("a"), vm("b"), vm("c", "rg-old")];
      await c.sync();
      c.reader.graph = [vm("a")];
      c.reader.arm.set("rg-old", null); // resource group not found
      const outcome = await c.sync();
      expect(outcome.status).toBe("succeeded");
      for (const d of [vm("b"), vm("c", "rg-old")]) {
        const r = await c.resource(d);
        expect(r.deleted_at).not.toBeNull();
        const { data } = await c.db
          .from("resource_changes")
          .select("change_type")
          .eq("resource_id", r.id);
        expect(data).toEqual([{ change_type: "deleted" }]);
      }
    });

    it("deletes a child resource after two complete observations while its parent exists", async () => {
      const c = await connection();
      c.reader.graph = [sqlServer(), sqlDb()];
      await c.sync();
      c.reader.graph = [sqlServer()];
      await c.sync();
      const first = await c.resource(sqlDb());
      expect(first.deleted_at).toBeNull();
      expect(first.missing_since).not.toBeNull();
      await c.sync();
      expect((await c.resource(sqlDb())).deleted_at).not.toBeNull();
    });

    it("deletes a child resource immediately when its parent is gone from ARM", async () => {
      const c = await connection();
      c.reader.graph = [vm("keep", "rg-data"), sqlServer(), sqlDb()];
      await c.sync();
      c.reader.graph = [vm("keep", "rg-data")];
      await c.sync();
      expect((await c.resource(sqlServer())).deleted_at).not.toBeNull();
      expect((await c.resource(sqlDb())).deleted_at).not.toBeNull();
    });
  });

  describe("Defender, Advisor and Resource Health (F-188, F-12 addenda)", () => {
    it("reports Defender as its own failed capability and keeps its findings", async () => {
      const c = await connection();
      c.reader.graph = [vm("a")];
      c.reader.defender = [assessment(vm("a"), "x1")];
      await c.sync();
      c.reader.defender = new AzureApiError(403, "AuthorizationFailed");
      const outcome = await c.sync();
      expect(outcome.capabilityResults.security?.status).toBe("succeeded");
      expect(outcome.capabilityResults.defender?.status).toBe("failed");
      expect((await c.capabilities()).defender?.status).toBe("missing_permission");
      expect(outcome.status).toBe("partial");
      const { data } = await c.db
        .from("security_findings")
        .select("status")
        .eq("client_id", c.clientId)
        .eq("source", "defender");
      expect(data).toEqual([{ status: "open" }]);
    });

    it("never resolves Defender findings from an incomplete result", async () => {
      const c = await connection();
      c.reader.graph = [vm("a")];
      c.reader.defender = [assessment(vm("a"), "x1"), assessment(vm("a"), "x2")];
      await c.sync();
      c.reader.defender = [assessment(vm("a"), "x1")];
      c.reader.defenderReason = "repeated_token";
      const outcome = await c.sync();
      expect(outcome.capabilityResults.defender?.status).toBe("partial");
      const { data } = await c.db
        .from("security_findings")
        .select("status")
        .eq("client_id", c.clientId)
        .eq("source", "defender");
      expect(data!.map((f) => f.status)).toEqual(["open", "open"]);
      // A complete result resolves the one Defender no longer reports.
      c.reader.defenderReason = null;
      await c.sync();
      const { data: after } = await c.db
        .from("security_findings")
        .select("status")
        .eq("client_id", c.clientId)
        .eq("source", "defender");
      expect(after!.map((f) => f.status).sort()).toEqual(["open", "resolved"]);
    });

    it("never retires Advisor recommendations from an incomplete result", async () => {
      const c = await connection();
      c.reader.graph = [vm("a")];
      c.reader.advisor = [advice(vm("a"), "r1"), advice(vm("a"), "r2")];
      await c.sync();
      c.reader.advisor = [advice(vm("a"), "r1")];
      c.reader.advisorReason = "page_limit";
      const outcome = await c.sync();
      expect(outcome.capabilityResults.advisor?.status).toBe("partial");
      const { data } = await c.db
        .from("recommendations")
        .select("status")
        .eq("client_id", c.clientId)
        .contains("sources", ["advisor"]);
      expect(data!.every((r) => r.status === "open")).toBe(true);
      expect(data).toHaveLength(2);
    });

    it("stamps health only from a signal and never resolves events by absence", async () => {
      const c = await connection();
      const storage: ArmResource = {
        ...vm("st"),
        id: `${rg("rg-app")}/providers/Microsoft.Storage/storageAccounts/st1`,
        name: "st1",
        type: "Microsoft.Storage/storageAccounts",
      };
      c.reader.graph = [vm("a"), storage];
      c.reader.health = [availability(vm("a"), "Unavailable")];
      await c.sync();
      const before = await c.resource(vm("a"));
      expect(before.health_state).toBe("unhealthy");
      expect((await c.resource(storage)).health_state).toBe("unknown");
      // No signal this time: state, timestamp and the open event stay as they were.
      c.reader.health = [];
      const outcome = await c.sync();
      expect(outcome.capabilityResults.resource_health?.status).toBe("partial");
      const after = await c.resource(vm("a"));
      expect(after.health_state).toBe("unhealthy");
      expect(after.health_checked_at).toBe(before.health_checked_at);
      const { data: events } = await c.db
        .from("health_events")
        .select("resolved_at")
        .eq("resource_id", before.id);
      expect(events).toHaveLength(1);
      expect(events![0]!.resolved_at).toBeNull();
    });
  });

  describe("metrics (F-186, O-06)", () => {
    it("rotates past the per-run limit and reports coverage", async () => {
      const c = await connection();
      c.reader.graph = Array.from({ length: 205 }, (_, i) => vm(`vm-${i}`));
      const first = await c.sync();
      expect(first.capabilityResults.metrics?.status).toBe("partial");
      expect(first.capabilityResults.metrics?.message).toMatch(/200 of 205/);
      expect(c.reader.metricCalls.size).toBe(200);
      c.reader.metricCalls.clear();
      await c.sync();
      // The five resources left out first are collected first in the next run.
      const { count } = await c.db
        .from("resources")
        .select("id", { count: "exact", head: true })
        .eq("connection_id", c.connectionId)
        .is("metrics_collected_at", null);
      expect(count).toBe(0);
    });

    it("reports a per-metric error returned with HTTP 200", async () => {
      const c = await connection();
      c.reader.graph = [vm("a")];
      c.reader.metricError = "InvalidSamplingType";
      const outcome = await c.sync();
      expect(outcome.capabilityResults.metrics?.status).toBe("partial");
      expect(outcome.capabilityResults.metrics?.message).toMatch(/error for some metrics/);
    });
  });

  describe("activity (F-150)", () => {
    it("reports a capped read and catches up from the last complete read", async () => {
      const c = await connection();
      c.reader.graph = [vm("a")];
      await c.sync();
      const firstComplete = (await c.capabilities()).activity?.lastCompleteAt;
      expect(firstComplete).toBeTruthy();
      c.reader.activity = { rows: [], complete: false, reason: "page_limit" };
      const outcome = await c.sync();
      expect(outcome.capabilityResults.activity?.status).toBe("partial");
      expect((await c.capabilities()).activity?.lastCompleteAt).toBe(firstComplete);
      c.reader.activity = { rows: [], complete: true };
      c.reader.activityWindows = [];
      await c.sync();
      expect(Date.parse(c.reader.activityWindows[0]!)).toBe(Date.parse(firstComplete!) - 3_600_000);
    });
  });

  describe("costs (F-02)", () => {
    it("keeps existing cost history when the result is malformed or incomplete", async () => {
      const c = await connection();
      c.reader.graph = [vm("a")];
      c.reader.costs = [
        {
          usageDate: addDays(TODAY, -2),
          resourceId: vm("a").id,
          serviceName: "Virtual Machines",
          meterCategory: null,
          resourceGroup: "rg-app",
          region: "westeurope",
          chargeType: "usage",
          cost: 5,
          currency: "EUR",
        },
      ];
      await c.sync();
      for (const reason of ["malformed", "page_limit", "repeated_token"] as const) {
        c.reader.costs = new IncompleteResultError(reason, "Cost Management");
        const outcome = await c.sync();
        expect(outcome.capabilityResults.costs?.status).toBe("failed");
      }
      const { data } = await c.db.from("cost_records").select("cost").eq("client_id", c.clientId);
      expect(data!.map((r) => Number(r.cost))).toEqual([5]);
    });
  });
});

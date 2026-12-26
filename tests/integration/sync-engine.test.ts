import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { ArmResource } from "@/lib/cloud/normalization/azure";
import {
  RG_QUERIES,
  type ActivityEvent,
  type AzureReader,
  type AzureSubscription,
  type CostQueryRow,
  type MetricSeries,
} from "@/lib/cloud/providers/azure/client";
import { AzureApiError } from "@/lib/cloud/providers/azure/transport";
import type { ForecastRow } from "@/lib/cloud/contract";
import { demoEstate } from "@/lib/demo/estate";
import { addDays, toISODate } from "@/lib/domain/dates";
import { AzureProvider } from "@/lib/cloud/providers/azure/provider";
import { runSyncJob } from "@/lib/sync/engine";
import { processNextJob } from "@/lib/sync/worker";
import { admin, createOrg, createTestUser, leaseClient, type Db } from "./helpers";

/**
 * Runs the real synchronization engine against the local database with a fake Azure reader
 * fed from the deterministic demo estate (real ARM document shapes, no network).
 */

const spec = demoEstate()[0]!;
const TODAY = toISODate(new Date());

function estateDocs(): ArmResource[] {
  return spec.subscriptions.flatMap((s) =>
    s.groups.flatMap((g) =>
      g.specs.filter((r) => r.deletedDaysAgo === undefined).map((r) => structuredClone(r.arm)),
    ),
  );
}

class FakeReader implements AzureReader {
  requestCount = 0;
  async armList<T>(): Promise<{ rows: T[]; complete: true }> {
    this.requestCount++;
    return { rows: [], complete: true };
  }
  /** Rows returned by the forecast, or an error it throws. */
  forecast: ForecastRow[] | AzureApiError = [];
  async costForecast() {
    this.requestCount++;
    if (this.forecast instanceof Error) throw this.forecast;
    return this.forecast;
  }
  async armGet<T>(): Promise<T> {
    this.requestCount++;
    return { properties: {} } as T;
  }
  docs = estateDocs();
  costs: CostQueryRow[] = [];
  failAdvisor: AzureApiError | null = null;
  failCosts: AzureApiError | null = null;
  /** null: every VM of the estate reports "Available" (Resource Health covers VMs). */
  health: Record<string, unknown>[] | null = null;

  vmAvailability(): Record<string, unknown>[] {
    return this.docs
      .filter((d) => d.type.toLowerCase() === "microsoft.compute/virtualmachines")
      .map((d) => ({
        id: `${d.id}/providers/Microsoft.ResourceHealth/availabilityStatuses/current`,
        properties: { availabilityState: "Available" },
      }));
  }

  async listSubscriptions(): Promise<AzureSubscription[]> {
    this.requestCount++;
    return spec.subscriptions.map((s) => ({
      subscriptionId: s.externalId.toLowerCase(),
      displayName: s.name,
      state: "Enabled",
      offerType: null,
      tenantId: spec.tenantId,
    }));
  }

  async resourceGraph<T>(query: string, subs: readonly string[]) {
    this.requestCount++;
    const inSubs = (id: string) =>
      subs.some((s) => id.toLowerCase().startsWith(`/subscriptions/${s.toLowerCase()}/`));
    let rows: unknown[] = [];
    if (query === RG_QUERIES.resources) rows = this.docs.filter((d) => inSubs(d.id));
    else if (query === RG_QUERIES.health)
      rows = this.health ?? this.vmAvailability().filter((r) => inSubs(String(r.id)));
    else if (query === RG_QUERIES.defender)
      rows = [
        {
          id: `${this.docs[0]!.id}/providers/Microsoft.Security/assessments/aaaa`,
          properties: {
            displayName: "Enable MFA for accounts with owner permissions",
            metadata: { severity: "High", description: "MFA protects privileged accounts." },
            resourceDetails: { Id: this.docs[0]!.id },
            links: { azurePortal: "portal.azure.com/#blade/x" },
          },
        },
      ];
    else if (query === RG_QUERIES.advisor) {
      if (this.failAdvisor) throw this.failAdvisor;
      rows = [
        {
          id: `${this.docs[0]!.id}/providers/Microsoft.Advisor/recommendations/bbbb`,
          properties: {
            category: "Cost",
            impact: "High",
            impactedField: "Microsoft.Compute/virtualMachines",
            shortDescription: {
              problem: "Right-size underused virtual machines",
              solution: "Resize",
            },
            resourceMetadata: { resourceId: this.docs[0]!.id },
            extendedProperties: { savingsAmount: "42.5", savingsCurrency: "EUR" },
          },
        },
      ];
    }
    return { rows: rows as T[], complete: true };
  }

  async dailyCosts(subscriptionId: string, from: string, to: string): Promise<CostQueryRow[]> {
    this.requestCount++;
    if (this.failCosts) throw this.failCosts;
    return this.costs.filter(
      (c) =>
        c.usageDate >= from &&
        c.usageDate <= to &&
        (c.resourceId ?? "")
          .toLowerCase()
          .startsWith(`/subscriptions/${subscriptionId.toLowerCase()}/`),
    );
  }

  async resourceGroupResourceIds(_sub: string, rg: string) {
    this.requestCount++;
    // ARM's view: the documents currently in the estate.
    return new Set(
      this.docs
        .filter((d) => (d.resourceGroup ?? "").toLowerCase() === rg.toLowerCase())
        .map((d) => d.id.toLowerCase()),
    );
  }

  async activityLog(): Promise<{ rows: ActivityEvent[]; complete: boolean }> {
    this.requestCount++;
    return {
      complete: true,
      rows: [
        {
          eventDataId: "evt-1",
          operationName: "Microsoft.Compute/virtualMachines/write",
          status: "Succeeded",
          caller: "engineer@example.test",
          level: "Informational",
          category: "Administrative",
          correlationId: "corr-1",
          resourceId: this.docs[0]!.id,
          eventTimestamp: new Date().toISOString(),
        },
      ],
    };
  }

  async metrics(_id: string, names: readonly string[], opts: { from: string; interval: string }) {
    this.requestCount++;
    const out = new Map<string, MetricSeries>();
    for (const n of names)
      out.set(n, {
        errorCode: null,
        points:
          opts.interval === "P1D"
            ? [{ timeStamp: `${addDays(TODAY, -1)}T00:00:00Z`, value: 3 }]
            : [],
      });
    return out;
  }
}

async function makeJob(
  db: Db,
  orgId: string,
  clientId: string,
  connectionId: string,
  status = "running",
  kind: "full" | "costs" = "full",
) {
  const { data, error } = await db
    .from("sync_jobs")
    .insert({
      organization_id: orgId,
      client_id: clientId,
      connection_id: connectionId,
      kind,
      trigger: "manual",
      status,
      attempts: status === "running" ? 1 : 0,
    })
    .select("*")
    .single();
  if (error) throw error;
  return data;
}

async function finishJob(db: Db, id: string) {
  await db
    .from("sync_jobs")
    .update({ status: "succeeded", finished_at: new Date().toISOString() })
    .eq("id", id);
}

describe("sync engine", () => {
  const db = admin();
  let orgId: string;
  let otherOrgId: string;
  let clientId: string;
  let connectionId: string;
  let ownerId: string;
  const reader = new FakeReader();

  async function sync() {
    const job = await makeJob(db, orgId, clientId, connectionId);
    const outcome = await runSyncJob(job, { db, provider: new AzureProvider(reader) });
    await finishJob(db, job.id);
    return { job, outcome };
  }

  beforeAll(async () => {
    const owner = await createTestUser("sync-owner");
    ownerId = owner.id;
    orgId = await createOrg(owner, "Sync Engine Org");
    otherOrgId = await createOrg(await createTestUser("sync-other"), "Unrelated Org");
    const client = await db
      .from("clients")
      .insert({ organization_id: orgId, name: spec.name })
      .select("id")
      .single();
    clientId = client.data!.id;
    const conn = await db
      .from("cloud_connections")
      .insert({
        organization_id: orgId,
        client_id: clientId,
        provider: "azure",
        display_name: "Sync test",
        auth_method: "service_principal",
        new_subscriptions: "include",
        external_tenant_id: spec.tenantId,
        application_id: randomUUID(),
        status: "pending",
      })
      .select("id")
      .single();
    if (conn.error) throw conn.error;
    connectionId = conn.data.id;
    const firstVm = reader.docs[0]!.id;
    reader.costs = [0, 1, 2].map((d) => ({
      usageDate: addDays(TODAY, -2 - d),
      resourceId: firstVm,
      serviceName: "Virtual Machines",
      chargeType: "usage",
      cost: 10 + d,
      currency: "EUR",
    }));
  });

  it("shows the connect-time capability check until the first sync (G-02)", async () => {
    const check = Object.fromEntries(
      ["inventory", "costs", "metrics"].map((k) => [
        k,
        {
          status: "missing_permission",
          checkedAt: new Date().toISOString(),
          source: "connection_check",
        },
      ]),
    );
    const { error } = await db.rpc("record_connection_check", {
      p_connection_id: connectionId,
      p_actor: ownerId,
      p_capabilities: check,
    });
    expect(error).toBeNull();
    const { data } = await db
      .from("cloud_connections")
      .select("capabilities")
      .eq("id", connectionId)
      .single();
    expect(data!.capabilities).toEqual(check);
  });

  it("performs an initial full sync of every capability", async () => {
    const { outcome } = await sync();
    expect(outcome.status, JSON.stringify(outcome.capabilityResults)).toBe("succeeded");
    expect(Object.values(outcome.capabilityResults).every((r) => r.status === "succeeded")).toBe(
      true,
    );

    const { count: resources } = await db
      .from("resources")
      .select("id", { count: "exact", head: true })
      .eq("connection_id", connectionId)
      .is("deleted_at", null);
    expect(resources).toBeGreaterThan(5);
    expect(outcome.stats.resources).toBe(resources);

    // The first sync never reports existing resources as "created".
    const { count: created } = await db
      .from("resource_changes")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", orgId)
      .eq("change_type", "created");
    expect(created).toBe(0);

    const { data: conn } = await db
      .from("cloud_connections")
      .select("*")
      .eq("id", connectionId)
      .single();
    expect(conn!.status).toBe("active");
    expect(conn!.last_successful_sync_at).not.toBeNull();
    expect((conn!.capabilities as Record<string, { status: string }>).inventory!.status).toBe(
      "available",
    );
    // G-02: the synchronization replaces every connect-time result.
    for (const [k, v] of Object.entries(conn!.capabilities as Record<string, { source?: string }>))
      expect(v.source, k).toBeUndefined();

    const { data: costs } = await db
      .from("cost_records")
      .select("cost, currency")
      .eq("organization_id", orgId);
    expect(costs).toHaveLength(3);
    expect(costs!.every((c) => c.currency === "EUR")).toBe(true);

    const { data: defender } = await db
      .from("security_findings")
      .select("source, portal_url")
      .eq("organization_id", orgId)
      .eq("source", "defender");
    expect(defender).toHaveLength(1);
    expect(defender![0]!.portal_url).toMatch(/^https:\/\/portal\.azure\.com\//);

    const { data: advisor } = await db
      .from("recommendations")
      .select("savings:advisor_savings_amount::text, savings_currency, sources")
      .eq("organization_id", orgId)
      .contains("sources", ["advisor"]);
    expect(advisor!.length).toBeGreaterThanOrEqual(1);
    expect(advisor![0]).toMatchObject({ savings: "42.5", savings_currency: "EUR" });

    const { count: activity } = await db
      .from("provider_activity_events")
      .select("id", { count: "exact", head: true })
      .eq("connection_id", connectionId);
    expect(activity).toBe(1);
  });

  it("detects created, changed and deleted resources on the next sync", async () => {
    const removed = reader.docs.pop()!;
    reader.docs[1]!.tags = { ...(reader.docs[1]!.tags ?? {}), costcenter: "cc-42" };
    const added: ArmResource = {
      ...structuredClone(reader.docs[2]!),
      id: reader.docs[2]!.id.replace(/[^/]+$/, "brand-new-thing"),
      name: "brand-new-thing",
    };
    reader.docs.push(added);

    const { outcome } = await sync();
    expect(outcome.status, JSON.stringify(outcome.capabilityResults)).toBe("succeeded");
    const { data: changes } = await db
      .from("resource_changes")
      .select("change_type, resource_name")
      .eq("organization_id", orgId);
    const types = (changes ?? []).map((c) => `${c.change_type}:${c.resource_name}`);
    expect(types).toContain(`created:brand-new-thing`);
    expect(types).toContain(`deleted:${removed.name}`);
    expect(types.some((t) => t.startsWith("tags_changed:"))).toBe(true);

    const { data: gone } = await db
      .from("resources")
      .select("deleted_at")
      .eq("connection_id", connectionId)
      .ilike("external_id", removed.id)
      .single();
    expect(gone!.deleted_at).not.toBeNull();
  });

  it("replaces restated costs in the refreshed window instead of duplicating them", async () => {
    reader.costs = reader.costs.slice(1).map((c) => ({ ...c, cost: c.cost + 1 }));
    await sync();
    const { data: costs } = await db
      .from("cost_records")
      .select("usage_date, cost")
      .eq("organization_id", orgId)
      .order("usage_date");
    expect(costs).toHaveLength(2);
    expect(costs!.map((c) => Number(c.cost))).toEqual([13, 12]);
  });

  it("degrades gracefully when a capability lacks permission", async () => {
    reader.failAdvisor = new AzureApiError(403, "AuthorizationFailed");
    reader.failCosts = new AzureApiError(403, "AuthorizationFailed");
    const { outcome } = await sync();
    reader.failAdvisor = null;
    reader.failCosts = null;

    expect(outcome.status).toBe("partial");
    expect(outcome.capabilityResults.inventory!.status).toBe("succeeded");
    expect(outcome.capabilityResults.costs!.status).toBe("failed");
    const { data: conn } = await db
      .from("cloud_connections")
      .select("status, capabilities")
      .eq("id", connectionId)
      .single();
    expect(conn!.status).toBe("degraded");
    const caps = conn!.capabilities as Record<string, { status: string }>;
    expect(caps.costs!.status).toBe("missing_permission");
    expect(caps.advisor!.status).toBe("missing_permission");

    // Missing cost data is not written as zero and existing records are kept.
    const { count } = await db
      .from("cost_records")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", orgId);
    expect(count).toBe(2);
    // Advisor recommendations are not retired just because Advisor was unreachable.
    const { data: advisor } = await db
      .from("recommendations")
      .select("status")
      .eq("organization_id", orgId)
      .contains("sources", ["advisor"]);
    expect(advisor!.every((r) => r.status === "open")).toBe(true);
  });

  it("skips an excluded subscription and keeps its existing data", async () => {
    const excluded = spec.subscriptions[1]!.externalId.toLowerCase();
    const { data: sub } = await db
      .from("cloud_subscriptions")
      .update({ is_selected: false })
      .eq("connection_id", connectionId)
      .ilike("external_id", excluded)
      .select("id")
      .single();
    const liveIn = async () => {
      const { count } = await db
        .from("resources")
        .select("id", { count: "exact", head: true })
        .eq("subscription_id", sub!.id)
        .is("deleted_at", null);
      return count;
    };
    const before = await liveIn();
    expect(before).toBeGreaterThan(0);

    const queried: string[][] = [];
    const original = reader.resourceGraph.bind(reader);
    reader.resourceGraph = (query, subs) => {
      queried.push([...subs]);
      return original(query, subs);
    };
    try {
      const { outcome } = await sync();
      expect(outcome.status, JSON.stringify(outcome.capabilityResults)).toBe("succeeded");
      expect(outcome.stats.subscriptions).toBe(spec.subscriptions.length - 1);
    } finally {
      reader.resourceGraph = original;
      await db.from("cloud_subscriptions").update({ is_selected: true }).eq("id", sub!.id);
    }
    expect(queried.length).toBeGreaterThan(0);
    expect(queried.flat().map((s) => s.toLowerCase())).not.toContain(excluded);
    // Not queried means not reconciled: nothing is reported as deleted.
    expect(await liveIn()).toBe(before);
  });

  it("a costs-only run whose capability failed is failed and does not count as a successful sync (S-2, S-3)", async () => {
    // The previous test left Advisor and Costs without permission; a full sync restores both.
    const full = await sync();
    expect(full.outcome.status).toBe("succeeded");
    const { data: before } = await db
      .from("cloud_connections")
      .select("status, status_message, last_successful_sync_at, capabilities")
      .eq("id", connectionId)
      .single();
    expect(before!.status).toBe("active");
    expect(before!.status_message).toBeNull();
    // An earlier incomplete capability the costs retry does not read (CBD-29 Step A: metrics).
    const metrics = { status: "partial", message: "One metric was rejected", checkedAt: TODAY };
    await db
      .from("cloud_connections")
      .update({
        status: "degraded",
        capabilities: { ...(before!.capabilities as object), metrics },
      })
      .eq("id", connectionId);

    // A costs run reads actual cost and the Microsoft forecast (C3); both fail here. The full
    // run above already read today's (empty) forecast, so that read is aged to a past day for
    // the forecast to be read again (IV-04: an empty successful read counts as the day's read).
    await db
      .from("cloud_subscriptions")
      .update({ forecast_read_at: "2000-01-01T00:00:00Z" })
      .eq("connection_id", connectionId);
    reader.failCosts = new AzureApiError(429, "TooManyRequests");
    reader.forecast = new AzureApiError(429, "TooManyRequests");
    const job = await makeJob(db, orgId, clientId, connectionId, "running", "costs");
    const outcome = await runSyncJob(job, { db, provider: new AzureProvider(reader) });
    await finishJob(db, job.id);
    reader.failCosts = null;
    reader.forecast = [];

    expect(Object.keys(outcome.capabilityResults)).toEqual(["costs", "cost_forecast"]);
    expect(outcome.capabilityResults.costs!.status).toBe("failed");
    expect(outcome.capabilityResults.cost_forecast!.status).toBe("failed");
    expect(outcome.status).toBe("failed");
    const { data: after } = await db
      .from("cloud_connections")
      .select("status, status_message, last_successful_sync_at, last_sync_at")
      .eq("id", connectionId)
      .single();
    // Nothing was read: the last successful synchronization is unchanged.
    expect(after!.last_successful_sync_at).toBe(before!.last_successful_sync_at);
    expect(after!.last_sync_at).not.toBe(before!.last_successful_sync_at);
    // The connection names every persisted problem, not only this job's.
    expect(after!.status).toBe("degraded");
    expect(after!.status_message).toBe(
      "2 capabilities unavailable: costs, cost_forecast; 1 capability incomplete: metrics",
    );

    // A run that reads something is partial and counts as successful.
    reader.failAdvisor = new AzureApiError(403, "AuthorizationFailed");
    const partial = await sync();
    reader.failAdvisor = null;
    expect(partial.outcome.status).toBe("partial");
    const { data: last } = await db
      .from("cloud_connections")
      .select("status, status_message, last_successful_sync_at")
      .eq("id", connectionId)
      .single();
    expect(last!.last_successful_sync_at).not.toBe(before!.last_successful_sync_at);
    expect(last!.status).toBe("degraded");
    expect(last!.status_message).toBe("1 capability unavailable: advisor");
    // The next complete run clears the state.
    expect((await sync()).outcome.status).toBe("succeeded");
  });

  it("never writes into another organization", async () => {
    for (const table of [
      "resources",
      "cost_records",
      "security_findings",
      "recommendations",
      "resource_changes",
    ] as const) {
      const { count } = await db
        .from(table)
        .select("id", { count: "exact", head: true })
        .eq("organization_id", otherOrgId);
      expect(count, table).toBe(0);
    }
  });

  it("refuses a job whose ids do not match the connection's organization", async () => {
    const job = await makeJob(db, orgId, clientId, connectionId);
    const outcome = await runSyncJob(
      { ...job, organization_id: otherOrgId },
      { db, provider: new AzureProvider(reader) },
    );
    await finishJob(db, job.id);
    expect(outcome.status).toBe("failed");
    expect(outcome.errorSummary).toMatch(/Connection not found/);
  });

  it("worker claims a queued job, runs it and records the result", async () => {
    const job = await makeJob(db, orgId, clientId, connectionId, "queued");
    // Other queued jobs left by parallel suites (for example follow-up retries whose wait has
    // passed) could be claimed first; loop until ours ran, bounded by the queue's length.
    const { count: queued } = await db
      .from("sync_jobs")
      .select("id", { count: "exact", head: true })
      .eq("status", "queued");
    for (let i = 0; i < (queued ?? 0) + 10; i++) {
      const res = await processNextJob({
        db,
        leaseClient,
        workerId: "test-worker",
        readerFactory: async () => reader,
      });
      if (!res || res.jobId === job.id) break;
    }
    const { data } = await db.from("sync_jobs").select("*").eq("id", job.id).single();
    expect(data!.status, `${data!.error_summary} ${JSON.stringify(data!.capability_results)}`).toBe(
      "succeeded",
    );
    expect(data!.progress).toBe(100);
    expect(data!.locked_by).toBeNull();
    expect((data!.stats as Record<string, number>).resources).toBeGreaterThan(5);
    expect(data!.claim_generation).toBe(1);
  });
});

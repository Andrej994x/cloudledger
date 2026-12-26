import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { AzureReader, AzureSubscription } from "@/lib/cloud/providers/azure/client";
import { processNextJob } from "@/lib/sync/worker";
import { admin, createOrg, createTestUser, leaseClient } from "./helpers";

/**
 * Remediation B1-W1 regression tests (F-501/F-290 fencing, F-253 heartbeat, F-202 revocation).
 * They run the real worker against the local database; a fake Azure reader lets each test
 * change the job or the connection while the worker is in the middle of a run.
 */

const TENANT = "11111111-2222-4333-8444-555555555555";
const SUB = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const VM = `/subscriptions/${SUB}/resourceGroups/rg/providers/Microsoft.Compute/virtualMachines/vm1`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class ScriptedReader implements AzureReader {
  requestCount = 0;
  async armList<T>(): Promise<{ rows: T[]; complete: true }> {
    this.requestCount++;
    return { rows: [], complete: true };
  }
  async costForecast() {
    this.requestCount++;
    return [];
  }
  async armGet<T>(): Promise<T> {
    this.requestCount++;
    return { properties: {} } as T;
  }
  constructor(private readonly onListSubscriptions: () => Promise<void>) {}
  async listSubscriptions(): Promise<AzureSubscription[]> {
    this.requestCount++;
    await this.onListSubscriptions();
    return [
      {
        subscriptionId: SUB,
        displayName: "Fence sub",
        state: "Enabled",
        offerType: null,
        tenantId: TENANT,
      },
    ];
  }
  async resourceGraph<T>() {
    this.requestCount++;
    const rows = [
      {
        id: VM,
        name: "vm1",
        type: "Microsoft.Compute/virtualMachines",
        location: "westeurope",
        resourceGroup: "rg",
        subscriptionId: SUB,
        tags: {},
        properties: {},
      },
    ];
    return { rows: rows as T[], complete: true };
  }
  async dailyCosts() {
    this.requestCount++;
    return [];
  }
  async activityLog() {
    this.requestCount++;
    return { rows: [], complete: true };
  }
  async resourceGroupResourceIds() {
    this.requestCount++;
    return new Set<string>();
  }
  async metrics() {
    this.requestCount++;
    return new Map();
  }
}

describe("sync job fencing", () => {
  const db = admin();
  let orgId: string;
  let clientId: string;

  beforeAll(async () => {
    orgId = await createOrg(await createTestUser("fence-owner"), "Fencing Org");
    const client = await db
      .from("clients")
      .insert({ organization_id: orgId, name: "Fencing client" })
      .select("id")
      .single();
    if (client.error) throw client.error;
    clientId = client.data.id;
  });

  async function connectionWithQueuedJob() {
    // Jobs left queued by an earlier (failed) run of this file would be claimed first.
    await db
      .from("sync_jobs")
      .update({ status: "cancelled" })
      .eq("status", "queued")
      .eq("run_after", "2000-01-01T00:00:00+00:00");
    const conn = await db
      .from("cloud_connections")
      .insert({
        organization_id: orgId,
        client_id: clientId,
        provider: "azure",
        display_name: `Fence ${randomUUID().slice(0, 6)}`,
        auth_method: "service_principal",
        new_subscriptions: "include",
        external_tenant_id: TENANT,
        application_id: randomUUID(),
        status: "active",
      })
      .select("id")
      .single();
    if (conn.error) throw conn.error;
    // Highest priority and an old run_after so this job is claimed before any other.
    const job = await db
      .from("sync_jobs")
      .insert({
        organization_id: orgId,
        client_id: clientId,
        connection_id: conn.data.id,
        kind: "full",
        trigger: "manual",
        status: "queued",
        priority: 0,
        run_after: "2000-01-01T00:00:00Z",
      })
      .select("*")
      .single();
    if (job.error) throw job.error;
    return { connectionId: conn.data.id, jobId: job.data.id };
  }

  const resourceCount = async (connectionId: string) =>
    (
      await db
        .from("resources")
        .select("id", { count: "exact", head: true })
        .eq("connection_id", connectionId)
    ).count;

  it("F-253: sends heartbeats while a job runs", async () => {
    const { jobId } = await connectionWithQueuedJob();
    let heartbeatDuringRun: string | null = null;
    const reader = new ScriptedReader(async () => {
      await db.from("sync_jobs").update({ heartbeat_at: "2000-01-01T00:00:00Z" }).eq("id", jobId);
      await sleep(600);
      const { data } = await db.from("sync_jobs").select("heartbeat_at").eq("id", jobId).single();
      heartbeatDuringRun = data!.heartbeat_at;
    });
    const res = await processNextJob({
      db,
      leaseClient,
      workerId: "fence-worker",
      heartbeatMs: 50,
      readerFactory: async () => reader,
    });
    expect(res?.jobId).toBe(jobId);
    expect(res?.recorded).toBe(true);
    expect(new Date(heartbeatDuringRun!).getFullYear()).toBeGreaterThan(2000);
  });

  it("F-501: a recovered and re-claimed job is not written by its former worker, even with the same worker id", async () => {
    const { connectionId, jobId } = await connectionWithQueuedJob();
    const reader = new ScriptedReader(async () => {
      // Recovery + re-claim by a worker that happens to reuse the same worker id.
      const { data } = await db
        .from("sync_jobs")
        .select("claim_generation")
        .eq("id", jobId)
        .single();
      await db
        .from("sync_jobs")
        .update({ claim_generation: data!.claim_generation + 1, stage: "re-claimed" })
        .eq("id", jobId);
    });
    const res = await processNextJob({
      db,
      leaseClient,
      workerId: "fence-worker",
      readerFactory: async () => reader,
    });
    expect(res?.jobId).toBe(jobId);
    expect(res?.recorded).toBe(false);

    const { data: job } = await db.from("sync_jobs").select("*").eq("id", jobId).single();
    expect(job!.status).toBe("running");
    expect(job!.stage).toBe("re-claimed");
    expect(job!.finished_at).toBeNull();
    expect(job!.claim_generation).toBe(2);
    expect(await resourceCount(connectionId)).toBe(0);
    const { count: subs } = await db
      .from("cloud_subscriptions")
      .select("id", { count: "exact", head: true })
      .eq("connection_id", connectionId);
    expect(subs).toBe(0);
    const { data: conn } = await db
      .from("cloud_connections")
      .select("status, last_sync_at")
      .eq("id", connectionId)
      .single();
    expect(conn).toMatchObject({ status: "active", last_sync_at: null });
    await db.from("sync_jobs").update({ status: "cancelled" }).eq("id", jobId);
  });

  it("F-501: the heartbeat detects a lost lease and stops the run without recording", async () => {
    const { connectionId, jobId } = await connectionWithQueuedJob();
    const reader = new ScriptedReader(async () => {
      await db.from("sync_jobs").update({ status: "queued", locked_by: null }).eq("id", jobId);
      await sleep(300);
    });
    const res = await processNextJob({
      db,
      leaseClient,
      workerId: "fence-worker",
      heartbeatMs: 50,
      readerFactory: async () => reader,
    });
    expect(res?.recorded).toBe(false);
    // The fence tripped during subscription discovery: no later Azure stage ran.
    expect(reader.requestCount).toBe(1);
    expect(res?.jobId).toBe(jobId);
    const { data: job } = await db.from("sync_jobs").select("status").eq("id", jobId).single();
    expect(job!.status).toBe("queued");
    expect(await resourceCount(connectionId)).toBe(0);
    // Keep the re-queued job from being claimed by the next test.
    await db.from("sync_jobs").update({ status: "cancelled" }).eq("id", jobId);
  });

  it("F-202: revoking the credential during a run keeps the connection disabled and stops the sync", async () => {
    const { connectionId, jobId } = await connectionWithQueuedJob();
    const reader = new ScriptedReader(async () => {
      await db
        .from("cloud_connections")
        .update({ status: "disabled", status_message: "Credential revoked" })
        .eq("id", connectionId);
    });
    const res = await processNextJob({
      db,
      leaseClient,
      workerId: "fence-worker",
      readerFactory: async () => reader,
    });
    expect(res?.jobId).toBe(jobId);
    expect(res?.recorded).toBe(true);
    expect(res?.outcome.status).toBe("failed");

    const { data: conn } = await db
      .from("cloud_connections")
      .select("status, status_message, last_sync_at")
      .eq("id", connectionId)
      .single();
    expect(conn).toMatchObject({
      status: "disabled",
      status_message: "Credential revoked",
      last_sync_at: null,
    });
    const { data: job } = await db.from("sync_jobs").select("*").eq("id", jobId).single();
    expect(job!.status).toBe("failed");
    expect(job!.error_summary).toMatch(/disabled/);
    expect(await resourceCount(connectionId)).toBe(0);
  });

  it("does not start a job whose connection is already disabled", async () => {
    const { connectionId, jobId } = await connectionWithQueuedJob();
    await db.from("cloud_connections").update({ status: "disabled" }).eq("id", connectionId);
    let readerCreated = false;
    const res = await processNextJob({
      db,
      leaseClient,
      workerId: "fence-worker",
      readerFactory: async () => {
        readerCreated = true;
        return new ScriptedReader(async () => {});
      },
    });
    expect(res?.jobId).toBe(jobId);
    expect(readerCreated).toBe(false);
    const { data: conn } = await db
      .from("cloud_connections")
      .select("status")
      .eq("id", connectionId)
      .single();
    expect(conn!.status).toBe("disabled");
    const { data: job } = await db.from("sync_jobs").select("status").eq("id", jobId).single();
    expect(job!.status).toBe("failed");
  });
});

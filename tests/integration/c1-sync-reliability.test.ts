import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { ArmResource } from "@/lib/cloud/normalization/azure";
import type { MetricSeries } from "@/lib/cloud/providers/azure/client";
import { AzureProvider } from "@/lib/cloud/providers/azure/provider";
import { AzureApiError, AzureThrottledError } from "@/lib/cloud/providers/azure/transport";
import { metricWindows, runSyncJob } from "@/lib/sync/engine";
import { LiveRepository } from "@/lib/data/live-repository";
import { processNextJob } from "@/lib/sync/worker";
import type { Json } from "@/types/database";
import {
  admin,
  anon,
  createOrg,
  createTestUser,
  leaseClient,
  rawDb,
  storeFixtureCredential,
} from "./helpers";
import {
  advice,
  currentSubscription,
  rg,
  ScriptedReader,
  setSubscription,
  sqlDb,
  sqlServer,
  TENANT,
  vm,
} from "./scripted-reader";

/**
 * C1 regression tests through the real engine and worker against the local database; Azure is
 * a scripted reader (synthetic, modelled on "Metrics - List", "Activity Logs - List" and the
 * ARM throttling documentation, never a recorded Azure response):
 * CB-10 complete aligned metric buckets, CB-71 collection outcome, CB-11 per-resource
 * diagnostics and per-metric fallback, CB-12 bounded follow-up of transient failures, CB-14
 * "no signal" is not "healthy", CB-15 correlation ids, CB-46 no-data guard, and one running
 * job per connection.
 */

type Answer = (
  id: string,
  names: readonly string[],
  opts: { from: string; to: string; interval: string },
) => Map<string, MetricSeries> | Error;

class MetricScript extends ScriptedReader {
  queries: { id: string; names: string[]; from: string; to: string; interval: string }[] = [];
  answer: Answer = (_id, names) => new Map(names.map((n) => [n, { points: [], errorCode: null }]));
  override async metrics(
    id: string,
    names: readonly string[],
    opts: { from: string; to: string; interval: string },
  ) {
    this.requestCount++;
    this.metricCalls.add(id.toLowerCase());
    this.queries.push({
      id,
      names: [...names],
      from: opts.from,
      to: opts.to,
      interval: opts.interval,
    });
    const a = this.answer(id, names, opts);
    if (a instanceof Error) throw a;
    return a;
  }
}

const HOUR = 3_600_000;
const DAY = 86_400_000;

/** Every bucket from `from` to `to` INCLUSIVE: the last one is still in progress. */
function buckets(opts: { from: string; to: string; interval: string }) {
  const size = opts.interval === "P1D" ? DAY : HOUR;
  const out: { timeStamp: string; value: number }[] = [];
  for (let t = Date.parse(opts.from); t <= Date.parse(opts.to); t += size)
    out.push({ timeStamp: new Date(t).toISOString(), value: 2 });
  return out;
}

const full: Answer = (_id, names, opts) =>
  new Map(names.map((n) => [n, { points: buckets(opts), errorCode: null }]));

const storage = (name: string): ArmResource => ({
  id: `${rg("rg-data")}/providers/Microsoft.Storage/storageAccounts/${name}`,
  name,
  type: "Microsoft.Storage/storageAccounts",
  location: "westeurope",
  resourceGroup: "rg-data",
  subscriptionId: currentSubscription(),
  tags: {},
  properties: {},
});

describe("C1: Azure synchronization reliability", () => {
  const db = admin();
  const sql = rawDb();
  // Cost Management waits are shared per tenant (Microsoft's QPU scope) and every connection of
  // this suite uses the same test tenant: a wait recorded by one test must not reach the next.
  afterEach(async () => {
    await sql`delete from private.provider_quota_waits`;
  });
  let orgId: string;
  const now = new Date();

  beforeAll(async () => {
    orgId = await createOrg(await createTestUser("c1-sync"), "C1 Sync Org");
  });
  afterAll(async () => {
    await sql.end();
  });

  async function connection(status: "pending" | "active" = "pending") {
    const client = await db
      .from("clients")
      .insert({ organization_id: orgId, name: `Client ${randomUUID().slice(0, 6)}` })
      .select("id")
      .single();
    const clientId = client.data!.id;
    const conn = await db
      .from("cloud_connections")
      .insert({
        organization_id: orgId,
        client_id: clientId,
        provider: "azure",
        display_name: `C1 ${randomUUID().slice(0, 6)}`,
        auth_method: "service_principal",
        new_subscriptions: "include",
        external_tenant_id: TENANT,
        application_id: randomUUID(),
        status,
      })
      .select("id")
      .single();
    if (conn.error) throw conn.error;
    const connectionId = conn.data.id;
    setSubscription(randomUUID());
    const reader = new MetricScript();
    // What the engine would pass to the worker's console log.
    const logs: string[] = [];
    const sync = async (kind = "full", extra: Record<string, unknown> = {}) => {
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
          started_at: new Date().toISOString(),
          ...extra,
        })
        .select("*")
        .single();
      if (job.error) throw job.error;
      const outcome = await runSyncJob(job.data, {
        db,
        provider: new AzureProvider(reader),
        now: () => now,
        onLog: (_level, message) => logs.push(message),
      });
      // As the worker records it: result and any retry obligation in one update.
      await db
        .from("sync_jobs")
        .update({
          status: outcome.status,
          capability_results: outcome.capabilityResults as Json as NonNullable<Json>,
          ...(outcome.followUp
            ? {
                follow_up_capabilities: outcome.followUp.capabilities,
                follow_up_state: "pending",
              }
            : {}),
        })
        .eq("id", job.data.id);
      return { outcome, jobId: job.data.id };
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
    const events = async (jobId: string) =>
      (
        await db
          .from("sync_job_events")
          .select("level, message, data")
          .eq("job_id", jobId)
          .order("id")
      ).data!;
    const capabilities = async () =>
      (await db.from("cloud_connections").select("capabilities").eq("id", connectionId).single())
        .data!.capabilities as Record<
        string,
        { status: string; message?: string; waitUntil?: string; lastCompleteAt?: string }
      >;
    return { clientId, connectionId, reader, logs, sync, resource, events, capabilities };
  }

  describe("metrics (CB-10, CB-71, CB-11)", () => {
    it("requests complete UTC buckets and stores only those, never the bucket in progress", async () => {
      const c = await connection();
      c.reader.graph = [vm("vm-a")];
      c.reader.answer = full;
      const { outcome } = await c.sync();
      const [daily, hourly] = metricWindows(now, 14);
      for (const q of c.reader.queries) {
        const w = q.interval === "P1D" ? daily! : hourly!;
        expect([q.from, q.to]).toEqual([w.from, w.to]);
      }
      expect(outcome.capabilityResults.metrics?.status).toBe("succeeded");
      const r = await c.resource(vm("vm-a"));
      const rows = (
        await db
          .from("metric_records")
          .select("metric, granularity, bucket_start")
          .eq("resource_id", r.id)
          .eq("metric", "cpu_percent")
      ).data!;
      const p1d = rows.filter((x) => x.granularity === "P1D");
      const pt1h = rows.filter((x) => x.granularity === "PT1H");
      expect(p1d).toHaveLength(14);
      expect(pt1h).toHaveLength(48);
      for (const x of p1d)
        expect(Date.parse(x.bucket_start) + DAY).toBeLessThanOrEqual(daily!.toMs);
      for (const x of pt1h)
        expect(Date.parse(x.bucket_start) + HOUR).toBeLessThanOrEqual(hourly!.toMs);
      expect(r.metrics_status).toBe("collected");
      expect(r.metrics_collected_at).not.toBeNull();
      expect(r.metrics_attempted_at).not.toBeNull();
    });

    it("a repeated sync of the same window is idempotent", async () => {
      const c = await connection();
      c.reader.graph = [vm("vm-a")];
      c.reader.answer = full;
      await c.sync();
      await c.sync();
      const r = await c.resource(vm("vm-a"));
      const { count } = await db
        .from("metric_records")
        .select("id", { count: "exact", head: true })
        .eq("resource_id", r.id)
        .eq("metric", "cpu_percent");
      expect(count).toBe(14 + 48);
    });

    it("keeps F-510: misaligned and repeated buckets are rejected and reported", async () => {
      const c = await connection();
      c.reader.graph = [vm("vm-a")];
      c.reader.answer = (_id, names, opts) =>
        new Map(
          names.map((n) => {
            const pts = buckets(opts);
            return [
              n,
              {
                points: [
                  ...pts,
                  pts[0]!,
                  {
                    timeStamp: new Date(Date.parse(pts[1]!.timeStamp) + 60_000).toISOString(),
                    value: 9,
                  },
                ],
                errorCode: null,
              },
            ];
          }),
        );
      const { outcome } = await c.sync();
      expect(outcome.capabilityResults.metrics?.status).toBe("partial");
      expect(outcome.capabilityResults.metrics?.message).toMatch(
        /did not start on a UTC day or hour and were ignored/,
      );
      expect(outcome.capabilityResults.metrics?.message).toMatch(/repeated metric point/);
      const r = await c.resource(vm("vm-a"));
      const { count } = await db
        .from("metric_records")
        .select("id", { count: "exact", head: true })
        .eq("resource_id", r.id)
        .eq("metric", "cpu_percent");
      expect(count).toBe(14 + 48);
    });

    it("an empty answer is 'no data', never collected and never zero (CB-71)", async () => {
      const c = await connection();
      c.reader.graph = [vm("vm-quiet")];
      const { outcome } = await c.sync();
      expect(outcome.capabilityResults.metrics).toMatchObject({ status: "succeeded", count: 0 });
      const r = await c.resource(vm("vm-quiet"));
      expect(r.metrics_status).toBe("no_data");
      expect(r.metrics_collected_at).toBeNull();
      expect(r.metrics_attempted_at).not.toBeNull();
      const { count } = await db
        .from("metric_records")
        .select("id", { count: "exact", head: true })
        .eq("resource_id", r.id);
      expect(count).toBe(0);
    });

    it("a rejected metric does not lose the others, and is named with its resource (CB-11)", async () => {
      const c = await connection();
      c.reader.graph = [sqlServer(), sqlDb()];
      c.reader.answer = (id, names, opts) =>
        names.length > 1 || names[0] === "dtu_consumption_percent"
          ? new AzureApiError(400, "BadRequest")
          : full(id, names, opts);
      const { outcome, jobId } = await c.sync();
      expect(outcome.capabilityResults.metrics?.status).toBe("partial");
      expect(outcome.capabilityResults.metrics?.message).toMatch(
        /some metrics could not be used for 1 resource\(s\): sql1\/db1: dtu_percent \(rejected as not valid\)/i,
      );
      const r = await c.resource(sqlDb());
      expect(r.metrics_status).toBe("partial");
      expect(r.metrics_collected_at).not.toBeNull();
      const stored = (
        await db.from("metric_records").select("metric").eq("resource_id", r.id)
      ).data!.map((x) => x.metric);
      expect(new Set(stored)).toEqual(new Set(["cpu_percent", "storage_percent"]));
      // The rejected name is not asked again for the second window.
      expect(
        c.reader.queries.filter(
          (q) => q.names.length === 1 && q.names[0] === "dtu_consumption_percent",
        ),
      ).toHaveLength(1);
      const ev = (await c.events(jobId)).find((e) => e.message.startsWith("metrics: sql1/db1"));
      expect(ev?.data).toMatchObject({
        capability: "metrics",
        resource_id: r.id,
        resource_name: "sql1/db1",
        outcome: "partial",
        metric_errors: [{ metric: "dtu_percent", code: "InvalidRequest" }],
      });
    });

    it("a failed resource is named with its error class (CB-11)", async () => {
      const c = await connection();
      c.reader.graph = [vm("vm-quiet"), vm("vm-denied")];
      c.reader.answer = (id, names) =>
        id.toLowerCase().endsWith("vm-denied")
          ? new AzureApiError(403, "AuthorizationFailed")
          : new Map(names.map((n) => [n, { points: [], errorCode: null }]));
      const { outcome, jobId } = await c.sync();
      expect(outcome.capabilityResults.metrics?.message).toMatch(
        /metrics could not be read for 1 resource\(s\): vm-denied \(missing permission\)/i,
      );
      const denied = await c.resource(vm("vm-denied"));
      expect(denied.metrics_status).toBe("failed");
      expect(denied.metrics_collected_at).toBeNull();
      const ev = (await c.events(jobId)).find((e) => e.message.startsWith("metrics: vm-denied"));
      expect(ev?.data).toMatchObject({
        resource_id: denied.id,
        outcome: "failed",
        error_class: "missing permission",
      });
      expect(JSON.stringify(ev)).not.toMatch(/token|secret|Bearer/i);
    });

    // CB-46, CX-R3-02, CX-R4-03 concerned CloudLedger's "without monitoring data" rule, retired
    // by the V1 product contract (CBD-28, OD-C03-04): metric outcomes create no recommendation.
    it("metric outcomes create no recommendation (V1: CloudLedger rules retired)", async () => {
      const c = await connection();
      c.reader.graph = [vm("vm-a"), vm("vm-denied")];
      c.reader.answer = (id, names) =>
        id.toLowerCase().endsWith("vm-denied")
          ? new AzureApiError(403, "AuthorizationFailed")
          : new Map(names.map((n) => [n, { points: [], errorCode: null }]));
      await c.sync();
      const { count } = await db
        .from("recommendations")
        .select("id", { count: "exact", head: true })
        .eq("client_id", c.clientId);
      expect(count).toBe(0);
    });
  });

  describe("transient failures (CB-12)", () => {
    it("a throttled resource is deferred, reported for follow-up and still moves in the rotation (CX-C1-02)", async () => {
      const c = await connection();
      c.reader.graph = [vm("vm-throttled"), vm("vm-ok")];
      c.reader.answer = (id, names, opts) =>
        id.toLowerCase().endsWith("vm-throttled")
          ? new AzureThrottledError(429, 600_000)
          : full(id, names, opts);
      const { outcome } = await c.sync();
      expect(outcome.capabilityResults.metrics?.status).toBe("partial");
      expect(outcome.capabilityResults.metrics?.message).toMatch(
        /vm-throttled \(temporary error or throttling\)/,
      );
      expect(outcome.followUp).toEqual({ capabilities: ["metrics"], retryAfterMs: 600_000 });
      const r = await c.resource(vm("vm-throttled"));
      expect(r.metrics_status).toBe("deferred");
      expect(r.metrics_attempted_at).not.toBeNull();
      // Azure's wait is recorded as a time on the capability (CX-C1-05).
      const waitUntil = (await c.capabilities()).metrics!.waitUntil!;
      expect(Date.parse(waitUntil) - Date.now()).toBeGreaterThan(590_000);
    });

    it("a throttled cost read fails the capability with a plain message and asks for follow-up", async () => {
      const c = await connection();
      c.reader.graph = [vm("vm-a")];
      c.reader.costs = new AzureThrottledError(429, 400_000);
      const { outcome } = await c.sync();
      expect(outcome.capabilityResults.costs?.status).toBe("failed");
      expect(outcome.capabilityResults.costs?.message).toMatch(/limiting requests \(throttling\)/);
      expect(outcome.followUp?.capabilities).toContain("costs");
      expect(outcome.followUp?.retryAfterMs).toBe(400_000);
    });

    it("the worker queues one bounded, delayed follow-up and shows when it runs", async () => {
      const c = await connection("active");
      await storeFixtureCredential(orgId, c.connectionId);
      c.reader.graph = [vm("vm-a")];
      c.reader.costs = new AzureThrottledError(429, 400_000);
      const job = await db
        .from("sync_jobs")
        .insert({
          organization_id: orgId,
          client_id: c.clientId,
          connection_id: c.connectionId,
          kind: "full",
          trigger: "manual",
          status: "queued",
          priority: 0,
          run_after: "2000-01-01T00:00:00Z",
        })
        .select("id")
        .single();
      const started = Date.now();
      const res = await processNextJob({
        db,
        leaseClient,
        workerId: "c1-worker",
        readerFactory: async () => c.reader,
      });
      expect(res?.jobId).toBe(job.data!.id);
      expect(res?.outcome.status).toBe("partial");
      const followUps = (
        await db
          .from("sync_jobs")
          .select("id, kind, trigger, status, run_after, follow_up_of, follow_up_depth")
          .eq("connection_id", c.connectionId)
          .eq("follow_up_of", job.data!.id)
      ).data!;
      try {
        expect(followUps).toHaveLength(1);
        const f = followUps[0]!;
        expect(f).toMatchObject({
          kind: "costs",
          trigger: "retry",
          status: "queued",
          follow_up_depth: 1,
        });
        // 15 minutes for the first follow-up (longer than the 400 s Azure asked for).
        expect(Date.parse(f.run_after) - started).toBeGreaterThanOrEqual(900_000 - 5_000);
        expect(Date.parse(f.run_after) - started).toBeLessThan(900_000 + 60_000);
        // The intent was recorded with the result and marked as acted on (CX-C1-04).
        const parent = (
          await db
            .from("sync_jobs")
            .select("follow_up_capabilities, follow_up_wait_seconds, follow_up_state")
            .eq("id", job.data!.id)
            .single()
        ).data!;
        expect(parent).toEqual({
          // C3: the forecast is not requested during the Cost Management wait.
          follow_up_capabilities: ["costs", "cost_forecast"],
          follow_up_wait_seconds: 400,
          follow_up_state: "scheduled",
        });
        // Asking again queues nothing more: the intent was acted on once.
        const again = await db.rpc("schedule_sync_follow_up", { p_job_id: job.data!.id });
        expect(again.data).toBe(0);
        // The chain is bounded: a third follow-up's failure queues no fourth.
        await db
          .from("sync_jobs")
          .update({
            status: "partial",
            finished_at: new Date().toISOString(),
            follow_up_depth: 3,
            follow_up_capabilities: ["costs"],
            follow_up_state: "pending",
          })
          .eq("id", f.id);
        const deep = await db.rpc("schedule_sync_follow_up", { p_job_id: f.id });
        expect(deep.data).toBe(0);
        const deepRow = (
          await db
            .from("sync_jobs")
            .select("follow_up_state, follow_up_note")
            .eq("id", f.id)
            .single()
        ).data!;
        expect(deepRow).toEqual({
          follow_up_state: "not_scheduled",
          follow_up_note: "depth_limit",
        });
      } finally {
        await db
          .from("sync_jobs")
          .update({ status: "cancelled" })
          .eq("connection_id", c.connectionId)
          .eq("status", "queued");
      }
    });

    it("schedule_sync_follow_up is not callable by signed-in users", async () => {
      const user = await createTestUser("c1-follow-up-caller");
      const { error } = await user.client.rpc("schedule_sync_follow_up", {
        p_job_id: randomUUID(),
      });
      expect(error).not.toBeNull();
      const pending = await user.client.rpc("schedule_pending_sync_follow_ups", { p_limit: 1 });
      expect(pending.error).not.toBeNull();
    });

    it("a follow-up superseded by a later successful read makes no Azure request", async () => {
      const c = await connection();
      c.reader.graph = [vm("vm-a")];
      await c.sync();
      const parent = (
        await db
          .from("sync_jobs")
          .select("id")
          .eq("connection_id", c.connectionId)
          .limit(1)
          .single()
      ).data!;
      c.reader.requestCount = 0;
      const { outcome } = await c.sync("costs", {
        trigger: "retry",
        follow_up_of: parent.id,
        follow_up_depth: 1,
        created_at: new Date(now.getTime() - HOUR).toISOString(),
      });
      expect(outcome.status).toBe("succeeded");
      expect(outcome.errorSummary).toMatch(/Nothing to retry/);
      expect(c.reader.requestCount).toBe(0);
    });
  });

  /** A finished job of `c` with a follow-up intent, as the worker records it (CX-C1-04). */
  async function finishedWithIntent(
    c: { clientId: string; connectionId: string },
    intent: { capabilities: string[]; waitSeconds?: number; depth?: number; finishedAt?: Date },
  ) {
    const row = await db
      .from("sync_jobs")
      .insert({
        organization_id: orgId,
        client_id: c.clientId,
        connection_id: c.connectionId,
        kind: "full",
        trigger: "manual",
        status: "partial",
        finished_at: (intent.finishedAt ?? new Date()).toISOString(),
        follow_up_depth: intent.depth ?? 0,
        follow_up_capabilities: intent.capabilities,
        follow_up_wait_seconds: intent.waitSeconds ?? null,
        follow_up_state: "pending",
      })
      .select("id, finished_at")
      .single();
    if (row.error) throw row.error;
    return row.data;
  }
  const jobRow = async (id: string) =>
    (await db.from("sync_jobs").select("follow_up_state, follow_up_note").eq("id", id).single())
      .data!;
  const followUpsOf = async (id: string) =>
    (
      await db
        .from("sync_jobs")
        .select("id, kind, status, run_after, follow_up_depth")
        .eq("follow_up_of", id)
    ).data!;
  const cancelQueued = (connectionId: string) =>
    db
      .from("sync_jobs")
      .update({ status: "cancelled" })
      .eq("connection_id", connectionId)
      .in("status", ["queued", "running"]);
  async function eligibleConnection() {
    const c = await connection("active");
    await storeFixtureCredential(orgId, c.connectionId);
    return c;
  }

  describe("independent review remediation (CX-C1-01 to CX-C1-06)", () => {
    it("provider error text never reaches events, messages or the worker log (CX-C1-01)", async () => {
      const c = await connection();
      c.reader.graph = [vm("vm-a")];
      const canary = "TEST_ONLY_CANARY Bearer eyJhbGciOi.secret";
      c.reader.answer = (id, names, opts) =>
        new Map(
          names.map((n, i) => [
            n,
            i === 0
              ? { points: [], errorCode: canary as MetricSeries["errorCode"] }
              : { points: buckets(opts), errorCode: null },
          ]),
        );
      const { outcome, jobId } = await c.sync();
      const everything = JSON.stringify([
        outcome,
        await c.events(jobId),
        await c.capabilities(),
        c.logs,
      ]);
      expect(everything).not.toContain("TEST_ONLY_CANARY");
      expect(everything).not.toContain("eyJhbGciOi");
      const ev = (await c.events(jobId)).find((e) => e.message.startsWith("metrics: vm-a"));
      expect(ev?.data).toMatchObject({
        metric_errors: expect.arrayContaining([expect.objectContaining({ code: "ProviderError" })]),
      });
      // Per-resource diagnostics stay in the job's events, out of the worker's console log.
      expect(c.logs.some((m) => m.startsWith("metrics: vm-a"))).toBe(false);
    });

    it("resources that stay unavailable cannot hold back the others (CX-C1-02)", async () => {
      const c = await connection();
      const names = Array.from({ length: 205 }, (_, i) => `vm-${String(i).padStart(3, "0")}`);
      c.reader.graph = names.map((n) => vm(n));
      // A temporary failure without a provider wait, every time, for every resource.
      c.reader.answer = () => new AzureApiError(503, null);
      await c.sync();
      const first = new Set(c.reader.queries.map((q) => q.id.toLowerCase()));
      expect(first.size).toBe(200);
      c.reader.queries = [];
      await c.sync();
      const second = new Set(c.reader.queries.map((q) => q.id.toLowerCase()));
      expect(second.size).toBe(200);
      // The five resources left out of the first run are read in the second.
      for (const r of c.reader.graph)
        if (!first.has(r.id.toLowerCase())) expect(second.has(r.id.toLowerCase())).toBe(true);
      const { count } = await db
        .from("resources")
        .select("id", { count: "exact", head: true })
        .eq("connection_id", c.connectionId)
        .is("metrics_attempted_at", null);
      expect(count).toBe(0);
      const { count: deferred } = await db
        .from("resources")
        .select("id", { count: "exact", head: true })
        .eq("connection_id", c.connectionId)
        .eq("metrics_status", "deferred");
      expect(deferred).toBe(205);
    });

    it("points Azure returned that could not be used are 'rejected', never 'no data' (CX-C1-03)", async () => {
      const c = await connection();
      c.reader.graph = [vm("vm-misaligned"), vm("vm-outside")];
      c.reader.answer = (id, names, opts) => {
        const size = opts.interval === "P1D" ? DAY : HOUR;
        const at = id.toLowerCase().endsWith("vm-misaligned")
          ? Date.parse(opts.from) + 60_000 // not on a bucket boundary
          : Date.parse(opts.from) - size; // a whole bucket before the window
        return new Map(
          names.map((n) => [
            n,
            { points: [{ timeStamp: new Date(at).toISOString(), value: 1 }], errorCode: null },
          ]),
        );
      };
      const { outcome } = await c.sync();
      expect(outcome.capabilityResults.metrics?.status).toBe("partial");
      expect(outcome.capabilityResults.metrics?.message).toMatch(/points not usable/);
      for (const name of ["vm-misaligned", "vm-outside"]) {
        const r = await c.resource(vm(name));
        expect(r.metrics_status).toBe("rejected");
        expect(r.metrics_collected_at).toBeNull();
      }
      const { count } = await db
        .from("recommendations")
        .select("id", { count: "exact", head: true })
        .eq("client_id", c.clientId)
        .eq("rule_id", "operational.no_monitoring_data");
      expect(count).toBe(0);
    });

    it("a follow-up a worker recorded but could not queue is queued by maintenance (CX-C1-04)", async () => {
      const c = await eligibleConnection();
      const job = await finishedWithIntent(c, { capabilities: ["costs"] });
      try {
        expect(await followUpsOf(job.id)).toHaveLength(0);
        const res = await db.rpc("schedule_pending_sync_follow_ups", { p_limit: 1000 });
        expect(res.error).toBeNull();
        const queued = await followUpsOf(job.id);
        expect(queued).toMatchObject([{ kind: "costs", status: "queued", follow_up_depth: 1 }]);
        expect(await jobRow(job.id)).toEqual({
          follow_up_state: "scheduled",
          follow_up_note: null,
        });
        // Acting again changes nothing.
        await db.rpc("schedule_pending_sync_follow_ups", { p_limit: 1000 });
        expect(await followUpsOf(job.id)).toHaveLength(1);
      } finally {
        await cancelQueued(c.connectionId);
      }
    });

    it("an intent older than a day is not acted on (CX-C1-04)", async () => {
      const c = await eligibleConnection();
      const job = await finishedWithIntent(c, {
        capabilities: ["costs"],
        finishedAt: new Date(Date.now() - 25 * HOUR),
      });
      await db.rpc("schedule_sync_follow_up", { p_job_id: job.id });
      expect(await followUpsOf(job.id)).toHaveLength(0);
      expect(await jobRow(job.id)).toEqual({
        follow_up_state: "not_scheduled",
        follow_up_note: "expired",
      });
    });

    it("a follow-up never runs before the wait Azure asked for (CX-C1-05)", async () => {
      const c = await eligibleConnection();
      try {
        // Longer than the policy delay: the provider's wait wins.
        const long = await finishedWithIntent(c, { capabilities: ["costs"], waitSeconds: 7_200 });
        await db.rpc("schedule_sync_follow_up", { p_job_id: long.id });
        const [f] = await followUpsOf(long.id);
        expect(Date.parse(f!.run_after) - Date.parse(long.finished_at!)).toBe(7_200_000);
        // A later intent with a longer wait moves the queued automatic retry, never earlier.
        const later = await finishedWithIntent(c, { capabilities: ["costs"], waitSeconds: 10_800 });
        await db.rpc("schedule_sync_follow_up", { p_job_id: later.id });
        expect(await followUpsOf(later.id)).toHaveLength(0);
        const moved = (await db.from("sync_jobs").select("run_after").eq("id", f!.id).single())
          .data!;
        expect(Date.parse(moved.run_after) - Date.parse(later.finished_at!)).toBe(10_800_000);
        // A shorter wait leaves it where it is.
        const shorter = await finishedWithIntent(c, { capabilities: ["costs"], waitSeconds: 60 });
        await db.rpc("schedule_sync_follow_up", { p_job_id: shorter.id });
        const kept = (await db.from("sync_jobs").select("run_after").eq("id", f!.id).single())
          .data!;
        expect(kept.run_after).toBe(moved.run_after);
        // A wait longer than a day queues nothing: the next scheduled run handles it.
        await cancelQueued(c.connectionId);
        const tooLong = await finishedWithIntent(c, {
          capabilities: ["costs"],
          waitSeconds: 90_000,
        });
        await db.rpc("schedule_sync_follow_up", { p_job_id: tooLong.id });
        expect(await followUpsOf(tooLong.id)).toHaveLength(0);
        expect(await jobRow(tooLong.id)).toEqual({
          follow_up_state: "not_scheduled",
          follow_up_note: "wait_too_long",
        });
      } finally {
        await cancelQueued(c.connectionId);
      }
    });

    it("reports Azure's wait, not an earlier temporary failure without one (CX-C1-05)", async () => {
      const c = await connection();
      c.reader.graph = [vm("vm-x"), vm("vm-y"), vm("vm-ok")];
      // The first failing read is temporary without a wait; the second asks for 120 minutes.
      let failing = 0;
      c.reader.answer = (id, names, opts) =>
        id.toLowerCase().endsWith("vm-ok")
          ? full(id, names, opts)
          : failing++ === 0
            ? new AzureApiError(503, null)
            : new AzureThrottledError(429, 120 * 60_000);
      const { outcome } = await c.sync();
      expect(outcome.followUp).toEqual({ capabilities: ["metrics"], retryAfterMs: 120 * 60_000 });
    });

    it("a resource that keeps asking to wait cannot hold back the others (CX-V1T-01, CX-C1-02)", async () => {
      const c = await connection();
      const expire = async () => {
        const caps = await c.capabilities();
        await db
          .from("cloud_connections")
          .update({
            capabilities: {
              ...caps,
              metrics: { ...caps.metrics!, waitUntil: new Date(Date.now() - 1000).toISOString() },
            },
          })
          .eq("id", c.connectionId);
      };
      // Every read of vm-busy is answered with a wait, every time.
      c.reader.answer = (id, names, opts) =>
        id.toLowerCase().endsWith("vm-busy")
          ? new AzureThrottledError(429, 10 * 60_000)
          : full(id, names, opts);
      // vm-busy is read and deferred before the other resources exist.
      c.reader.graph = [vm("vm-busy")];
      await c.sync();
      expect((await c.resource(vm("vm-busy"))).metrics_status).toBe("deferred");
      c.reader.graph = [vm("vm-busy"), vm("vm-one"), vm("vm-two")];
      for (let run = 0; run < 2; run++) {
        await expire();
        await c.sync();
      }
      // The deferred resource does not jump the queue, so the others are read.
      expect((await c.resource(vm("vm-one"))).metrics_status).toBe("collected");
      expect((await c.resource(vm("vm-two"))).metrics_status).toBe("collected");
      expect((await c.resource(vm("vm-busy"))).metrics_status).toBe("deferred");
    });

    it("sends no further metric request in a run once Azure asks to wait (CX-V1-04)", async () => {
      const c = await connection();
      c.reader.graph = [vm("vm-a"), vm("vm-b"), vm("vm-c")];
      c.reader.answer = () => new AzureThrottledError(429, 10 * 60_000);
      const { outcome } = await c.sync();
      // One request, to the first resource; the others are not asked.
      expect(c.reader.queries).toHaveLength(1);
      expect(outcome.followUp).toEqual({ capabilities: ["metrics"], retryAfterMs: 10 * 60_000 });
      expect(outcome.capabilityResults.metrics?.message).toMatch(
        /Azure asked CloudLedger to wait, so 2 resource\(s\) were not read in this run/,
      );
      // The unread resources keep no attempt marker, so they come first in the next run.
      const { count } = await db
        .from("resources")
        .select("id", { count: "exact", head: true })
        .eq("connection_id", c.connectionId)
        .is("metrics_attempted_at", null);
      expect(count).toBe(2);
      // The wait is recorded on the capability, and the next run does not read before it.
      expect(Date.parse((await c.capabilities()).metrics!.waitUntil!)).toBeGreaterThan(Date.now());
      c.reader.queries = [];
      await c.sync();
      expect(c.reader.queries).toHaveLength(0);
    });

    it("no job reads a capability before Azure's wait is over, a manual one included (CX-C1-05)", async () => {
      const c = await connection();
      c.reader.graph = [vm("vm-a")];
      c.reader.costs = new AzureThrottledError(429, 400_000);
      await c.sync();
      const waitUntil = (await c.capabilities()).costs!.waitUntil!;
      expect(Date.parse(waitUntil)).toBeGreaterThan(Date.now() + 390_000);
      c.reader.costs = new Error("must not be read before the wait is over");
      const { outcome } = await c.sync();
      expect(outcome.capabilityResults.costs).toMatchObject({ status: "skipped" });
      expect(outcome.capabilityResults.costs?.message).toMatch(/asked CloudLedger to wait until/);
      expect(outcome.status).toBe("partial");
      expect(outcome.followUp?.capabilities).toContain("costs");
      expect(outcome.followUp!.retryAfterMs!).toBeGreaterThan(380_000);
      // The capability's last result and its wait are kept.
      expect((await c.capabilities()).costs!.waitUntil).toBe(waitUntil);
    });

    it("an Advisor failure gets no automatic retry, and none is claimed (CX-C1-06)", async () => {
      const c = await eligibleConnection();
      const job = await finishedWithIntent(c, { capabilities: ["advisor"] });
      expect(await db.rpc("schedule_sync_follow_up", { p_job_id: job.id })).toMatchObject({
        data: 0,
      });
      expect(await followUpsOf(job.id)).toHaveLength(0);
      expect(await jobRow(job.id)).toEqual({
        follow_up_state: "not_scheduled",
        follow_up_note: "no_narrow_kind",
      });
      const mixed = await finishedWithIntent(c, { capabilities: ["advisor", "costs"] });
      try {
        await db.rpc("schedule_sync_follow_up", { p_job_id: mixed.id });
        expect(await jobRow(mixed.id)).toEqual({
          follow_up_state: "scheduled",
          follow_up_note: "partly_no_narrow_kind",
        });
      } finally {
        await cancelQueued(c.connectionId);
      }
    });
  });

  /** Sets one capability of the connection, as a sync or a connection check would. */
  async function setCapability(connectionId: string, cap: string, value: Record<string, unknown>) {
    const row = (
      await db.from("cloud_connections").select("capabilities").eq("id", connectionId).single()
    ).data!;
    await db
      .from("cloud_connections")
      .update({
        capabilities: {
          ...(row.capabilities as Record<string, unknown>),
          [cap]: value,
        } as NonNullable<Json>,
      })
      .eq("id", connectionId);
  }
  /** Another job of the connection, as a scheduler, a user or another intent would queue it. */
  async function otherJob(
    c: { clientId: string; connectionId: string },
    kind: string,
    extra: Record<string, unknown> = {},
  ) {
    const row = await db
      .from("sync_jobs")
      .insert({
        organization_id: orgId,
        client_id: c.clientId,
        connection_id: c.connectionId,
        kind,
        trigger: "manual",
        status: "queued",
        ...extra,
      })
      .select("id")
      .single();
    if (row.error) throw row.error;
    return row.data.id;
  }
  /**
   * A job of the connection that already reached a final state, as the worker records it: its
   * per-capability results and, for temporary failures, its own obligation, in one row.
   */
  async function finalJob(
    c: { clientId: string; connectionId: string },
    kind: string,
    o: {
      results?: Record<string, "succeeded" | "partial" | "failed" | "skipped">;
      followUp?: string[];
      status?: "succeeded" | "partial" | "failed";
      startedAt?: string;
      /** Other columns, for example the follow-up chain of an automatic retry. */
      extra?: Record<string, unknown>;
    } = {},
  ) {
    const row = await db
      .from("sync_jobs")
      .insert({
        organization_id: orgId,
        client_id: c.clientId,
        connection_id: c.connectionId,
        kind,
        trigger: "scheduled",
        status: o.status ?? (o.followUp ? "partial" : "succeeded"),
        started_at: o.startedAt ?? new Date().toISOString(),
        capability_results: Object.fromEntries(
          Object.entries(o.results ?? {}).map(([k, v]) => [k, { status: v }]),
        ),
        ...(o.followUp ? { follow_up_capabilities: o.followUp, follow_up_state: "pending" } : {}),
        ...o.extra,
      })
      .select("id")
      .single();
    if (row.error) throw row.error;
    return row.data.id;
  }
  const intentRow = async (id: string) =>
    (
      await db
        .from("sync_jobs")
        .select("follow_up_state, follow_up_note, follow_up_rounds")
        .eq("id", id)
        .single()
    ).data!;
  const evaluate = (id: string) => db.rpc("schedule_sync_follow_up", { p_job_id: id });

  describe("re-verification remediation (CX-C1-R-01 to CX-C1-R-04)", () => {
    it("an intent waiting on another job is queued again when that job never reads the capability (CX-C1-R-01)", async () => {
      const c = await eligibleConnection();
      try {
        // A costs job was already queued when the intent was recorded: the intent waits for it.
        const other = await otherJob(c, "costs");
        const parent = await finishedWithIntent(c, { capabilities: ["costs"] });
        expect((await evaluate(parent.id)).data).toBe(0);
        expect(await intentRow(parent.id)).toEqual({
          follow_up_state: "scheduled",
          follow_up_note: null,
          follow_up_rounds: 0,
        });
        expect(await followUpsOf(parent.id)).toHaveLength(0);
        // It starts, then fails before reaching the costs stage (subscription discovery).
        await db
          .from("sync_jobs")
          .update({ status: "running", started_at: new Date().toISOString() })
          .eq("id", other);
        expect((await evaluate(parent.id)).data).toBe(0);
        expect((await intentRow(parent.id)).follow_up_state).toBe("scheduled");
        await db
          .from("sync_jobs")
          .update({ status: "failed", finished_at: new Date().toISOString() })
          .eq("id", other);
        // The capability was never read: a retry is queued for it.
        expect((await evaluate(parent.id)).data).toBe(1);
        const [retry] = (
          await db
            .from("sync_jobs")
            .select("kind, trigger, status, retry_capabilities")
            .eq("follow_up_of", parent.id)
        ).data!;
        expect(retry).toEqual({
          kind: "costs",
          trigger: "retry",
          status: "queued",
          retry_capabilities: ["costs"],
        });
        expect(await intentRow(parent.id)).toMatchObject({
          follow_up_state: "scheduled",
          follow_up_rounds: 1,
        });
      } finally {
        await cancelQueued(c.connectionId);
      }
    });

    it("a cancelled job does not count as a read, and a later read settles the intent (CX-C1-R-01)", async () => {
      const c = await eligibleConnection();
      try {
        const other = await otherJob(c, "full", { trigger: "scheduled" });
        const parent = await finishedWithIntent(c, { capabilities: ["costs", "metrics"] });
        await evaluate(parent.id);
        expect((await intentRow(parent.id)).follow_up_state).toBe("scheduled");
        // Cancelled (credential revoked, say): nothing was read, two retries are queued.
        await db
          .from("sync_jobs")
          .update({ status: "cancelled", finished_at: new Date().toISOString() })
          .eq("id", other);
        expect((await evaluate(parent.id)).data).toBe(2);
        // A synchronization reads both capabilities after the intent's job finished, and
        // finalizes: a complete and a definitive partial result.
        await cancelQueued(c.connectionId);
        await finalJob(c, "full", { results: { costs: "succeeded", metrics: "partial" } });
        expect((await evaluate(parent.id)).data).toBe(0);
        expect(await intentRow(parent.id)).toMatchObject({ follow_up_state: "covered" });
        // Settled: evaluating again does nothing.
        expect((await evaluate(parent.id)).data).toBe(0);
        expect(await followUpsOf(parent.id)).toHaveLength(2);
      } finally {
        await cancelQueued(c.connectionId);
      }
    });

    it("a connection check is not a read, and retries are bounded to three rounds (CX-C1-R-01)", async () => {
      const c = await eligibleConnection();
      try {
        const parent = await finishedWithIntent(c, { capabilities: ["costs"] });
        const later = new Date(Date.parse(parent.finished_at!) + 60_000).toISOString();
        await setCapability(c.connectionId, "costs", {
          status: "available",
          checkedAt: later,
          source: "connection_check",
        });
        for (let round = 1; round <= 3; round++) {
          expect((await evaluate(parent.id)).data).toBe(1);
          expect((await intentRow(parent.id)).follow_up_rounds).toBe(round);
          // Each retry fails before reading the capability.
          await db
            .from("sync_jobs")
            .update({ status: "failed", finished_at: new Date().toISOString() })
            .eq("follow_up_of", parent.id)
            .eq("status", "queued");
        }
        expect((await evaluate(parent.id)).data).toBe(0);
        expect(await intentRow(parent.id)).toEqual({
          follow_up_state: "not_scheduled",
          follow_up_note: "rounds_exhausted",
          follow_up_rounds: 3,
        });
      } finally {
        await cancelQueued(c.connectionId);
      }
    });

    it("a queued retry runs no earlier than the capability's recorded wait, and records what it is for (CX-C1-R-01, -R-04)", async () => {
      const c = await eligibleConnection();
      try {
        const wait = new Date(Date.now() + 3 * HOUR).toISOString();
        await setCapability(c.connectionId, "defender", { status: "error", waitUntil: wait });
        const first = await finishedWithIntent(c, { capabilities: ["defender"] });
        await evaluate(first.id);
        const [retry] = await followUpsOf(first.id);
        expect(Date.parse(retry!.run_after)).toBe(Date.parse(wait));
        // A second intent for the other capability of the same kind joins the queued retry.
        const second = await finishedWithIntent(c, { capabilities: ["secure_score"] });
        expect((await evaluate(second.id)).data).toBe(0);
        const row = (
          await db.from("sync_jobs").select("retry_capabilities").eq("id", retry!.id).single()
        ).data!;
        expect(row.retry_capabilities).toEqual(["defender", "secure_score"]);
        // A malformed wait in the capability is ignored, never an error.
        await setCapability(c.connectionId, "costs", { status: "error", waitUntil: "not a time" });
        const third = await finishedWithIntent(c, { capabilities: ["costs"] });
        const res = await evaluate(third.id);
        expect(res.error).toBeNull();
        expect(res.data).toBe(1);
      } finally {
        await cancelQueued(c.connectionId);
      }
    });

    it("maintenance re-checks open intents when due and settles them (CX-C1-R-01)", async () => {
      const c = await eligibleConnection();
      try {
        const other = await otherJob(c, "costs");
        const parent = await finishedWithIntent(c, { capabilities: ["costs"] });
        await db.rpc("schedule_pending_sync_follow_ups", { p_limit: 1000 });
        expect((await intentRow(parent.id)).follow_up_state).toBe("scheduled");
        await db
          .from("sync_jobs")
          .update({ status: "failed", finished_at: new Date().toISOString() })
          .eq("id", other);
        // Not due yet: nothing happens.
        await db.rpc("schedule_pending_sync_follow_ups", { p_limit: 1000 });
        expect(await followUpsOf(parent.id)).toHaveLength(0);
        // Due: the uncovered capability gets its retry.
        await db
          .from("sync_jobs")
          .update({ follow_up_check_after: new Date(Date.now() - 1000).toISOString() })
          .eq("id", parent.id);
        await db.rpc("schedule_pending_sync_follow_ups", { p_limit: 1000 });
        expect(await followUpsOf(parent.id)).toHaveLength(1);
      } finally {
        await cancelQueued(c.connectionId);
      }
    });

    it("the worker's console log never carries a resource or subscription name (CX-C1-R-03)", async () => {
      const c = await connection();
      const resName = "TEST_ONLY_resource_canary";
      const subName = "TEST_ONLY_subscription_canary";
      const sub = currentSubscription();
      c.reader.listSubscriptions = async () => [
        {
          subscriptionId: sub,
          displayName: subName,
          state: "Enabled",
          offerType: null,
          tenantId: TENANT,
        },
      ];
      c.reader.graph = [vm(resName), vm(`${resName}_2`)];
      // Partial metrics (one metric rejected, one resource throttled) and a failed cost read:
      // every summary that names resources or subscriptions in the job's messages.
      c.reader.answer = (id, names, opts) =>
        id.toLowerCase().endsWith("_2")
          ? new AzureThrottledError(429, 60_000)
          : new Map(
              names.map((n, i) => [
                n,
                i === 0
                  ? { points: [], errorCode: "InvalidRequest" as MetricSeries["errorCode"] }
                  : { points: buckets(opts), errorCode: null },
              ]),
            );
      c.reader.costs = new AzureApiError(403, null);
      const { outcome, jobId } = await c.sync();
      // The tenant's own diagnostics still name them, under the job's RLS.
      const stored = JSON.stringify([outcome, await c.events(jobId)]);
      expect(stored).toContain(resName);
      // The console never does, and carries only fixed words, capabilities and statuses.
      expect(c.logs.length).toBeGreaterThan(0);
      const consoleText = c.logs.join("\n");
      expect(consoleText).not.toContain("TEST_ONLY");
      expect(consoleText).not.toContain(sub);
      for (const line of c.logs)
        expect(line).toMatch(/^[a-z_]+: [a-z0-9 ():.,_-]+$|^finished: [a-z]+$/i);
    });
  });

  describe("obligations held by later jobs (CX-C1-R3-01)", () => {
    const retriesOf = async (id: string) =>
      (
        await db
          .from("sync_jobs")
          .select("id, kind, status, follow_up_depth, retry_capabilities")
          .eq("follow_up_of", id)
          .order("created_at")
      ).data!;
    const due = (id: string) =>
      db.from("sync_jobs").update({ follow_up_check_after: null }).eq("id", id);
    /** The last retry of another chain: depth 3, failing costs temporarily again. */
    async function exhaustedRetryOfAnotherChain(c: { clientId: string; connectionId: string }) {
      const root = await finishedWithIntent(c, {
        capabilities: ["costs"],
        depth: 2,
        finishedAt: new Date(Date.now() - 2 * HOUR),
      });
      await db.from("sync_jobs").update({ follow_up_state: "scheduled" }).eq("id", root.id);
      return finalJob(c, "costs", {
        results: { costs: "failed" },
        followUp: ["costs"],
        extra: {
          trigger: "retry",
          follow_up_of: root.id,
          follow_up_depth: 3,
          retry_capabilities: ["costs"],
        },
      });
    }

    for (const order of ["successor first", "parent first"] as const)
      it(`another chain's refused successor never settles an obligation that can still act (${order})`, async () => {
        const c = await eligibleConnection();
        try {
          const parent = await finishedWithIntent(c, { capabilities: ["costs"] });
          const successor = await exhaustedRetryOfAnotherChain(c);
          if (order === "parent first") {
            // Held by the successor while its obligation is open: the parent waits.
            expect((await evaluate(parent.id)).data).toBe(0);
            expect((await intentRow(parent.id)).follow_up_state).toBe("scheduled");
          }
          // The successor's own follow-up is refused: its chain is three deep.
          expect((await evaluate(successor)).data).toBe(0);
          expect(await intentRow(successor)).toEqual(
            expect.objectContaining({
              follow_up_state: "not_scheduled",
              follow_up_note: "depth_limit",
            }),
          );
          // The parent has its own bounds left and acts: one retry of its own chain.
          await due(parent.id);
          expect((await evaluate(parent.id)).data).toBe(1);
          expect(await retriesOf(parent.id)).toEqual([
            expect.objectContaining({
              kind: "costs",
              status: "queued",
              follow_up_depth: 1,
              retry_capabilities: ["costs"],
            }),
          ]);
          expect((await intentRow(parent.id)).follow_up_rounds).toBe(1);
        } finally {
          await cancelQueued(c.connectionId);
        }
      });

    it("an obligation ends with its own chain: depth and rounds bound the retries, never multiplied", async () => {
      const c = await eligibleConnection();
      try {
        const parent = await finishedWithIntent(c, { capabilities: ["costs"], depth: 2 });
        expect((await evaluate(parent.id)).data).toBe(1);
        const [retry] = await retriesOf(parent.id);
        expect(retry).toEqual(expect.objectContaining({ follow_up_depth: 3 }));
        // The retry runs and fails costs temporarily again; its own follow-up would be depth 4.
        await db
          .from("sync_jobs")
          .update({ status: "running", started_at: new Date().toISOString() })
          .eq("id", retry!.id);
        await db
          .from("sync_jobs")
          .update({
            status: "partial",
            capability_results: { costs: { status: "failed" } },
            follow_up_capabilities: ["costs"],
            follow_up_state: "pending",
          })
          .eq("id", retry!.id);
        // Parent first: held by its own retry's open obligation, it waits.
        await due(parent.id);
        expect((await evaluate(parent.id)).data).toBe(0);
        expect((await intentRow(parent.id)).follow_up_state).toBe("scheduled");
        expect((await evaluate(retry!.id)).data).toBe(0);
        expect((await intentRow(retry!.id)).follow_up_note).toBe("depth_limit");
        // Its own chain ended: the parent ends too and queues nothing more.
        await due(parent.id);
        expect((await evaluate(parent.id)).data).toBe(0);
        expect(await intentRow(parent.id)).toEqual(
          expect.objectContaining({
            follow_up_state: "not_scheduled",
            follow_up_note: "chain_ended",
            follow_up_rounds: 1,
          }),
        );
        expect(await retriesOf(parent.id)).toHaveLength(1);
        // Maintenance changes nothing afterwards.
        await db.rpc("schedule_pending_sync_follow_ups", { p_limit: 1000 });
        const active = await db
          .from("sync_jobs")
          .select("id")
          .eq("connection_id", c.connectionId)
          .in("status", ["queued", "running"]);
        expect(active.data).toEqual([]);
      } finally {
        await cancelQueued(c.connectionId);
      }
    });

    it("parallel evaluations and maintenance runs of one connection never deadlock or duplicate", async () => {
      const c = await eligibleConnection();
      try {
        const jobs = [];
        for (const caps of [
          ["costs"],
          ["metrics"],
          ["defender"],
          ["secure_score"],
          ["costs", "activity"],
        ])
          jobs.push((await finishedWithIntent(c, { capabilities: caps })).id);
        const results = await Promise.all([
          ...jobs.flatMap((id) => [evaluate(id), evaluate(id)]),
          db.rpc("schedule_pending_sync_follow_ups", { p_limit: 1000 }),
          db.rpc("schedule_pending_sync_follow_ups", { p_limit: 1000 }),
        ]);
        expect(results.map((r) => r.error)).toEqual(results.map(() => null));
        const active = await db
          .from("sync_jobs")
          .select("kind, retry_capabilities")
          .eq("connection_id", c.connectionId)
          .in("status", ["queued", "running"])
          .order("kind");
        expect(active.data).toEqual([
          { kind: "activity", retry_capabilities: ["activity"] },
          { kind: "costs", retry_capabilities: ["costs"] },
          { kind: "metrics", retry_capabilities: ["metrics"] },
          { kind: "security", retry_capabilities: ["defender", "secure_score"] },
        ]);
        const states = await db.from("sync_jobs").select("follow_up_state").in("id", jobs);
        expect(states.data!.every((r) => r.follow_up_state === "scheduled")).toBe(true);
      } finally {
        await cancelQueued(c.connectionId);
      }
    });

    it("one lock order: a transaction evaluating several jobs of a connection, as maintenance does, never deadlocks with another evaluation", async () => {
      const c = await eligibleConnection();
      try {
        const first = (await finishedWithIntent(c, { capabilities: ["costs"] })).id;
        const second = (await finishedWithIntent(c, { capabilities: ["metrics"] })).id;
        let concurrent: Promise<unknown> | undefined;
        await sql.begin(async (tx) => {
          await tx`select public.schedule_sync_follow_up(${first})`;
          // Another session evaluates the second job while this transaction holds the first.
          concurrent = sql`select public.schedule_sync_follow_up(${second})`.then(
            () => null,
            (e: { code?: string }) => e.code ?? "error",
          );
          await new Promise((r) => setTimeout(r, 500));
          // This transaction now evaluates the second job too. With the job locked before the
          // connection, each would wait for the other (SQLSTATE 40P01).
          await tx`select public.schedule_sync_follow_up(${second})`;
        });
        expect(await concurrent).toBeNull();
        expect((await intentRow(first)).follow_up_state).toBe("scheduled");
        expect((await intentRow(second)).follow_up_state).toBe("scheduled");
      } finally {
        await cancelQueued(c.connectionId);
      }
    });

    it("a chain that keeps failing queues at most three retries for one failure, whatever the order", async () => {
      const c = await eligibleConnection();
      try {
        const root = await finishedWithIntent(c, { capabilities: ["costs"] });
        const all = [root.id];
        // Each retry fails costs temporarily; maintenance evaluates everything after each step,
        // until nothing is queued and no obligation is open (an ended chain settles its
        // parents one maintenance run per level).
        for (let pass = 0; pass < 12; pass++) {
          for (const id of all) await due(id);
          await db.rpc("schedule_pending_sync_follow_ups", { p_limit: 1000 });
          const queued = await db
            .from("sync_jobs")
            .select("id")
            .eq("connection_id", c.connectionId)
            .eq("status", "queued");
          const open = await db
            .from("sync_jobs")
            .select("id")
            .in("id", all)
            .in("follow_up_state", ["pending", "scheduled"]);
          if (!queued.data!.length && !open.data!.length) break;
          for (const { id } of queued.data!) {
            await db
              .from("sync_jobs")
              .update({ status: "running", started_at: new Date().toISOString() })
              .eq("id", id);
            await db
              .from("sync_jobs")
              .update({
                status: "partial",
                capability_results: { costs: { status: "failed" } },
                follow_up_capabilities: ["costs"],
                follow_up_state: "pending",
              })
              .eq("id", id);
            all.push(id);
          }
        }
        const retries = await db
          .from("sync_jobs")
          .select("id, follow_up_depth, follow_up_state, follow_up_note")
          .eq("connection_id", c.connectionId)
          .eq("trigger", "retry");
        expect(retries.data!.map((r) => r.follow_up_depth).sort()).toEqual([1, 2, 3]);
        const states = await db
          .from("sync_jobs")
          .select("follow_up_depth, follow_up_state, follow_up_note")
          .in("id", all)
          .order("follow_up_depth");
        expect(states.data).toEqual([
          { follow_up_depth: 0, follow_up_state: "not_scheduled", follow_up_note: "chain_ended" },
          { follow_up_depth: 1, follow_up_state: "not_scheduled", follow_up_note: "chain_ended" },
          { follow_up_depth: 2, follow_up_state: "not_scheduled", follow_up_note: "chain_ended" },
          { follow_up_depth: 3, follow_up_state: "not_scheduled", follow_up_note: "depth_limit" },
        ]);
      } finally {
        await cancelQueued(c.connectionId);
      }
    });
  });

  describe("retry obligations and synchronization state (CX-C1-R2-01, -R2-03, -R2-04)", () => {
    const retriesOf = async (id: string) =>
      (
        await db
          .from("sync_jobs")
          .select("id, kind, status, retry_capabilities")
          .eq("follow_up_of", id)
          .order("created_at")
      ).data!;

    it("what a running job publishes never discharges an obligation; an interrupted job leaves it open (CX-C1-R2-01)", async () => {
      const c = await eligibleConnection();
      try {
        const parent = await finishedWithIntent(c, { capabilities: ["costs"] });
        // A later job runs and publishes a fresh costs status on the connection, then its worker
        // stops before the final update.
        const other = await otherJob(c, "full", {
          status: "running",
          started_at: new Date().toISOString(),
          attempts: 3,
          max_attempts: 3,
          heartbeat_at: new Date(Date.now() - 2 * HOUR).toISOString(),
          locked_at: new Date(Date.now() - 2 * HOUR).toISOString(),
        });
        await setCapability(c.connectionId, "costs", {
          status: "partial",
          checkedAt: new Date(Date.now() + 60_000).toISOString(),
        });
        expect((await evaluate(parent.id)).data).toBe(0);
        expect((await intentRow(parent.id)).follow_up_state).toBe("scheduled");
        // Stale-job recovery fails it (no attempts left); it recorded no result.
        await db.rpc("recover_stale_sync_jobs", { p_stale_seconds: 600 });
        const recovered = (
          await db.from("sync_jobs").select("status, capability_results").eq("id", other).single()
        ).data!;
        expect(recovered).toEqual({ status: "failed", capability_results: {} });
        // The obligation is still open and gets its retry.
        expect((await evaluate(parent.id)).data).toBe(1);
        expect(await retriesOf(parent.id)).toEqual([
          expect.objectContaining({
            kind: "costs",
            status: "queued",
            retry_capabilities: ["costs"],
          }),
        ]);
      } finally {
        await cancelQueued(c.connectionId);
      }
    });

    it("a later temporary failure holds the obligation; it settles only on a definitive read (CX-C1-R2-01, -R3-01)", async () => {
      const c = await eligibleConnection();
      try {
        const parent = await finishedWithIntent(c, { capabilities: ["costs", "metrics"] });
        // Finalized with costs failing temporarily again (its own obligation) and metrics read.
        const later = await finalJob(c, "full", {
          results: { costs: "failed", metrics: "succeeded" },
          followUp: ["costs"],
        });
        // The later job holds costs: the parent waits, it is not settled.
        expect((await evaluate(parent.id)).data).toBe(0);
        expect((await intentRow(parent.id)).follow_up_state).toBe("scheduled");
        // The later job acts on its own obligation.
        expect((await evaluate(later)).data).toBe(1);
        const [retry] = await retriesOf(later);
        expect(retry).toEqual(
          expect.objectContaining({ kind: "costs", retry_capabilities: ["costs"] }),
        );
        expect((await evaluate(parent.id)).data).toBe(0);
        expect((await intentRow(parent.id)).follow_up_state).toBe("scheduled");
        // The temporary failure does not make the queued retry superfluous either.
        expect((await db.rpc("sync_retry_superseded", { p_job_id: retry!.id })).data).toBe(false);
        // A definitive read settles both obligations; a permanent failure is definitive too.
        await cancelQueued(c.connectionId);
        await finalJob(c, "costs", { results: { costs: "failed" }, status: "partial" });
        for (const id of [parent.id, later]) {
          await db.from("sync_jobs").update({ follow_up_check_after: null }).eq("id", id);
          expect((await evaluate(id)).data).toBe(0);
          expect((await intentRow(id)).follow_up_state).toBe("covered");
        }
        // A skip without an obligation, or a result for another capability, discharges nothing.
        const second = await finishedWithIntent(c, { capabilities: ["metrics"] });
        await finalJob(c, "metrics", { results: { metrics: "skipped" } });
        await finalJob(c, "full", { results: { costs: "succeeded" } });
        expect((await evaluate(second.id)).data).toBe(1);
        expect((await intentRow(second.id)).follow_up_state).toBe("scheduled");
      } finally {
        await cancelQueued(c.connectionId);
      }
    });

    it("only jobs that started after the obligated job finished count, in database time (CX-C1-R2-01)", async () => {
      const c = await eligibleConnection();
      try {
        // A worker with a clock an hour fast reports its finish time; the database's is kept.
        const running = await otherJob(c, "full", {
          status: "running",
          started_at: new Date().toISOString(),
        });
        await db
          .from("sync_jobs")
          .update({
            status: "partial",
            finished_at: new Date(Date.now() + HOUR).toISOString(),
            follow_up_capabilities: ["costs"],
            follow_up_state: "pending",
          })
          .eq("id", running);
        const [stamp] = await sql`select finished_at, finish_seq, now() as db_now
                                   from public.sync_jobs where id = ${running}`;
        expect(Math.abs(stamp!.finished_at.getTime() - stamp!.db_now.getTime())).toBeLessThan(
          5_000,
        );
        expect(Number(stamp!.finish_seq)).toBeGreaterThan(0);
        // A read that started before it finished does not discharge it; one after does.
        await finalJob(c, "costs", {
          results: { costs: "succeeded" },
          startedAt: new Date(Date.now() - HOUR).toISOString(),
        });
        expect((await evaluate(running)).data).toBe(1);
        await cancelQueued(c.connectionId);
        await finalJob(c, "costs", { results: { costs: "succeeded" } });
        await db.from("sync_jobs").update({ follow_up_check_after: null }).eq("id", running);
        expect((await evaluate(running)).data).toBe(0);
        expect((await intentRow(running)).follow_up_state).toBe("covered");
      } finally {
        await cancelQueued(c.connectionId);
      }
    });

    it("racing evaluations and two obligations of one kind queue exactly one retry (CX-C1-R2-01)", async () => {
      const c = await eligibleConnection();
      try {
        const a = await finishedWithIntent(c, { capabilities: ["defender"] });
        const b = await finishedWithIntent(c, { capabilities: ["secure_score"] });
        const results = await Promise.all([
          evaluate(a.id),
          evaluate(a.id),
          evaluate(b.id),
          db.rpc("schedule_pending_sync_follow_ups", { p_limit: 1000 }),
          evaluate(b.id),
        ]);
        for (const r of results) expect(r.error).toBeNull();
        const queued = (
          await db
            .from("sync_jobs")
            .select("kind, retry_capabilities")
            .eq("connection_id", c.connectionId)
            .eq("status", "queued")
        ).data!;
        expect(queued).toEqual([
          { kind: "security", retry_capabilities: ["defender", "secure_score"] },
        ]);
        expect((await intentRow(a.id)).follow_up_rounds).toBe(1);
        expect((await intentRow(b.id)).follow_up_rounds).toBe(1);
      } finally {
        await cancelQueued(c.connectionId);
      }
    });

    it("a connection check never supersedes a retry; only a finalized read does (CX-C1-R2-04)", async () => {
      const c = await eligibleConnection();
      c.reader.graph = [vm("vm-a")];
      try {
        const parent = await finishedWithIntent(c, { capabilities: ["costs"] });
        await evaluate(parent.id);
        const [retry] = await retriesOf(parent.id);
        const superseded = async () =>
          (await db.rpc("sync_retry_superseded", { p_job_id: retry!.id })).data;
        // The connection check marks costs available, after the retry was queued.
        await setCapability(c.connectionId, "costs", {
          status: "available",
          checkedAt: new Date(Date.now() + 60_000).toISOString(),
          source: "connection_check",
        });
        expect(await superseded()).toBe(false);
        // A full synchronization that is still running does not count either, whatever its
        // row already holds.
        const running = await otherJob(c, "full", {
          status: "running",
          started_at: new Date().toISOString(),
          capability_results: { costs: { status: "succeeded" } },
        });
        expect(await superseded()).toBe(false);
        await db.from("sync_jobs").update({ status: "cancelled" }).eq("id", running);
        expect(await superseded()).toBe(false);
        // A finalized read does; the engine then makes no Azure request.
        await finalJob(c, "full", { results: { costs: "succeeded" } });
        expect(await superseded()).toBe(true);
        // The engine runs that retry (here as a copy queued at the same time) and makes no
        // Azure request.
        const queuedAt = (
          await db.from("sync_jobs").select("created_at").eq("id", retry!.id).single()
        ).data!.created_at;
        await cancelQueued(c.connectionId);
        c.reader.requestCount = 0;
        const { outcome } = await c.sync("costs", {
          trigger: "retry",
          follow_up_of: parent.id,
          follow_up_depth: 1,
          retry_capabilities: ["costs"],
          created_at: queuedAt,
        });
        expect(outcome.errorSummary).toMatch(/Nothing to retry/);
        expect(c.reader.requestCount).toBe(0);
        // Without that read the engine reads Azure, connection check or not.
        const lone = await finishedWithIntent(c, { capabilities: ["costs"] });
        c.reader.requestCount = 0;
        const again = await c.sync("costs", {
          trigger: "retry",
          follow_up_of: lone.id,
          follow_up_depth: 1,
          retry_capabilities: ["costs"],
        });
        expect(again.outcome.errorSummary ?? "").not.toMatch(/Nothing to retry/);
        expect(c.reader.requestCount).toBeGreaterThan(0);
        expect(
          (await db.rpc("sync_retry_superseded", { p_job_id: lone.id })).data,
          "only automatic retries can be superseded",
        ).toBe(false);
      } finally {
        await cancelQueued(c.connectionId);
      }
    });

    it("through the worker: an obligation is settled by the job that read the capability once it finalized (CX-C1-R2-01)", async () => {
      const c = await eligibleConnection();
      c.reader.graph = [vm("vm-a")];
      const run = async () => {
        await db
          .from("sync_jobs")
          .insert({
            organization_id: orgId,
            client_id: c.clientId,
            connection_id: c.connectionId,
            kind: "full",
            trigger: "manual",
            status: "queued",
            priority: 0,
            run_after: "2000-01-01T00:00:00Z",
          })
          .select("id")
          .single();
        return processNextJob({
          db,
          leaseClient,
          workerId: "c1-r2-worker",
          readerFactory: async () => c.reader,
        });
      };
      try {
        c.reader.costs = new AzureThrottledError(429, 60_000);
        const first = await run();
        expect(first?.outcome.status).toBe("partial");
        // Its retry is queued; once Azure's wait is over a manual full synchronization reads
        // costs completely first.
        await cancelQueued(c.connectionId);
        await setCapability(c.connectionId, "costs", { status: "partial" });
        c.reader.costs = [];
        const second = await run();
        expect(second?.recorded).toBe(true);
        const [row] = await sql`select started_at, finished_at, finish_seq, capability_results
                                 from public.sync_jobs where id = ${second!.jobId}`;
        expect(row!.capability_results.costs.status).toBe("succeeded");
        expect(row!.started_at).not.toBeNull();
        await db.from("sync_jobs").update({ follow_up_check_after: null }).eq("id", first!.jobId);
        expect((await evaluate(first!.jobId)).data).toBe(0);
        expect((await intentRow(first!.jobId)).follow_up_state).toBe("covered");
      } finally {
        await cancelQueued(c.connectionId);
      }
    });

    it("the connections page state is exact per connection, at any number of jobs, and scoped (CX-C1-R2-03)", async () => {
      const owner = await createTestUser("c1-sync-state");
      const org = await createOrg(owner, "C1 Sync State Org");
      const stranger = await createTestUser("c1-sync-state-other");
      await createOrg(stranger, "C1 Sync State Other Org");
      const client = (
        await db
          .from("clients")
          .insert({ organization_id: org, name: "Jobs" })
          .select("id")
          .single()
      ).data!;
      const conn = (
        await db
          .from("cloud_connections")
          .insert({
            organization_id: org,
            client_id: client.id,
            provider: "azure",
            display_name: "Jobs",
            auth_method: "service_principal",
            new_subscriptions: "include",
            application_id: randomUUID(),
            status: "active",
          })
          .select("id")
          .single()
      ).data!;
      try {
        // An old automatic retry still queued for costs, then 605 newer finished jobs, the
        // latest of which skipped costs during Azure's wait.
        const [old] = await sql`
          insert into public.sync_jobs (organization_id, client_id, connection_id, kind, trigger,
            status, created_at, retry_capabilities)
          values (${org}, ${client.id}, ${conn.id}, 'costs', 'retry', 'queued',
                  now() - interval '2 days', array['costs'])
          returning id`;
        await sql`
          insert into public.sync_jobs (organization_id, client_id, connection_id, kind, trigger,
            status, created_at, started_at, finished_at, capability_results)
          select ${org}, ${client.id}, ${conn.id}, 'full', 'scheduled', 'succeeded',
                 now() - interval '1 day' + g * interval '1 minute',
                 now() - interval '1 day' + g * interval '1 minute',
                 now() - interval '1 day' + g * interval '1 minute' + interval '10 seconds',
                 case when g = 605 then '{"costs": {"status": "skipped"}}'::jsonb
                      else jsonb_build_object('costs', jsonb_build_object('status', 'succeeded',
                                                                          'count', g)) end
            from generate_series(1, 605) g`;
        const repo = new LiveRepository(owner.client, org, owner.id);
        const before = await repo.getSyncStates(client.id);
        const s = before.connections.find((x) => x.connectionId === conn.id)!;
        expect(s.active.map((j) => j.id)).toEqual([old!.id]);
        expect(s.capabilities.costs?.retry?.jobId).toBe(old!.id);
        expect(s.capabilities.costs?.lastRead?.result).toEqual({ status: "succeeded", count: 604 });
        expect(s.capabilities.costs?.skipped?.result.status).toBe("skipped");
        expect(s.capabilities.metrics?.retry).toBeUndefined();
        // When the old retry finishes, the cursor moves and it is the last finished job.
        await sql`update public.sync_jobs set status = 'succeeded', started_at = now(),
                    capability_results = '{"costs": {"status": "succeeded", "count": 1}}'
                  where id = ${old!.id}`;
        const after = await repo.getSyncStates(client.id);
        expect(after.cursor).toBeGreaterThan(before.cursor);
        const t = after.connections.find((x) => x.connectionId === conn.id)!;
        expect(t.active).toEqual([]);
        expect(t.lastFinished?.id).toBe(old!.id);
        expect(t.capabilities.costs?.lastRead?.jobId).toBe(old!.id);
        expect(t.capabilities.costs?.skipped).toBeUndefined();
        // Another organization's member sees nothing of it, whatever they ask for.
        const foreign = await stranger.client.rpc("connection_sync_states", {
          p_org: org,
        });
        expect(foreign.error).toBeNull();
        expect(foreign.data).toEqual({ cursor: 0, connections: [] });
        const anonymous = await anon().rpc("connection_sync_states", { p_org: org });
        expect(anonymous.error).not.toBeNull();
      } finally {
        await db.from("organizations").delete().eq("id", org);
      }
    });
  });

  describe("job lifecycle", () => {
    it("never claims a second job of a connection while one runs", async () => {
      const c = await connection("active");
      const running = await db
        .from("sync_jobs")
        .insert({
          organization_id: orgId,
          client_id: c.clientId,
          connection_id: c.connectionId,
          kind: "full",
          trigger: "manual",
          status: "running",
        })
        .select("id")
        .single();
      const queued = await db
        .from("sync_jobs")
        .insert({
          organization_id: orgId,
          client_id: c.clientId,
          connection_id: c.connectionId,
          kind: "costs",
          trigger: "manual",
          status: "queued",
          priority: 0,
          run_after: "1999-01-01T00:00:00Z",
        })
        .select("id")
        .single();
      class Rollback extends Error {}
      const claim = async () => {
        let claimed: string | null = null;
        await sql
          .begin(async (tx) => {
            const rows = await tx`select id from public.claim_sync_job('c1-claim-test', 5)`;
            claimed = (rows[0]?.id as string | undefined) ?? null;
            throw new Rollback();
          })
          .catch((e: unknown) => {
            if (!(e instanceof Rollback)) throw e;
          });
        return claimed;
      };
      try {
        expect(await claim()).not.toBe(queued.data!.id);
        // The database refuses a second running job outright.
        const second = await db
          .from("sync_jobs")
          .update({ status: "running" })
          .eq("id", queued.data!.id);
        expect(second.error?.code).toBe("23505");
        await db.from("sync_jobs").update({ status: "succeeded" }).eq("id", running.data!.id);
        expect(await claim()).toBe(queued.data!.id);
      } finally {
        await db
          .from("sync_jobs")
          .update({ status: "cancelled" })
          .in("id", [running.data!.id, queued.data!.id])
          .in("status", ["queued", "running"]);
      }
    });

    it("of two claims racing for one connection's jobs, exactly one wins (C1-04)", async () => {
      const c = await connection("active");
      const insert = (kind: string) =>
        db
          .from("sync_jobs")
          .insert({
            organization_id: orgId,
            client_id: c.clientId,
            connection_id: c.connectionId,
            kind,
            trigger: "manual",
            status: "queued",
            priority: 0,
            run_after: "1999-01-01T00:00:00Z",
          })
          .select("id")
          .single();
      const a = (await insert("full")).data!.id;
      const b = (await insert("costs")).data!.id;
      const ours = new Set([a, b]);
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      let firstClaimed!: () => void;
      const claimedFirst = new Promise<void>((r) => (firstClaimed = r));
      try {
        // The first claim stays uncommitted while the second one runs.
        const first = sql.begin(async (tx) => {
          const rows = await tx`select id from public.claim_sync_job('c1-race-1', 5)`;
          firstClaimed();
          await gate;
          return rows.map((r) => r.id as string);
        });
        await claimedFirst;
        const second = sql.begin(async (tx) =>
          (await tx`select id from public.claim_sync_job('c1-race-2', 5)`).map(
            (r) => r.id as string,
          ),
        );
        // Give the second claim time to reach the index and wait on the first.
        await new Promise((r) => setTimeout(r, 500));
        release();
        const [won, lost] = await Promise.all([first, second]);
        expect(won).toHaveLength(1);
        expect(ours.has(won[0]!)).toBe(true);
        // The losing claim found nothing of this connection (it returned no job, or
        // another connection's job).
        expect(lost.filter((id) => ours.has(id))).toEqual([]);
        const running = (
          await db
            .from("sync_jobs")
            .select("id")
            .eq("connection_id", c.connectionId)
            .eq("status", "running")
        ).data!;
        expect(running.map((r) => r.id)).toEqual(won);
      } finally {
        release();
        await cancelQueued(c.connectionId);
      }
    });
  });

  describe("Advisor reconciliation (CB-16)", () => {
    it("records what Advisor returned and what was set aside", async () => {
      const c = await connection();
      c.reader.graph = [vm("vm-a")];
      const inactive = advice(vm("vm-a"), "postponed");
      c.reader.advisor = [
        advice(vm("vm-a"), "open"),
        { ...inactive, properties: { ...inactive.properties, recommendationStatus: "Postponed" } },
        advice(vm("vm-a"), "second"),
      ];
      const { outcome } = await c.sync();
      // V1 (OD-C03-18): an inactive Advisor state is recorded, not set aside.
      expect(outcome.stats).toMatchObject({
        advisor_rows: 3,
        advisor_records: 3,
        advisor_opened: 3,
        advisor_unverified_identity: 0,
      });
      const rows = (
        await db
          .from("recommendations")
          .select("title, provider_status, is_current")
          .eq("client_id", c.clientId)
          .contains("sources", ["advisor"])
      ).data!;
      // Two different problems on the same resource stay two recommendations.
      expect(new Set(rows.map((r) => r.title))).toEqual(
        new Set(["Advisor open", "Advisor postponed", "Advisor second"]),
      );
      expect(rows.find((r) => r.title === "Advisor postponed")).toMatchObject({
        provider_status: "Postponed",
        is_current: false,
      });
    });
  });

  describe("signals (CB-14, CB-15)", () => {
    it("an empty health answer is shown as 'no signal', not as healthy", async () => {
      const c = await connection();
      c.reader.graph = [storage("stquiet")];
      c.reader.health = [];
      const { outcome } = await c.sync();
      expect(outcome.capabilityResults.resource_health).toMatchObject({
        status: "succeeded",
        count: 0,
      });
      const caps = await c.capabilities();
      expect(caps.resource_health).toMatchObject({ status: "available" });
      expect(caps.resource_health!.message).toMatch(/no Resource Health status/);
      expect(caps.resource_health!.message).toMatch(/unknown, not as healthy/);
      expect(caps.service_health!.message).toMatch(/no active Service Health event/);
      expect((await c.resource(storage("stquiet"))).health_state).toBe("unknown");
    });

    it("stores each Activity Log event with its correlation id", async () => {
      const c = await connection();
      c.reader.graph = [vm("vm-a")];
      const correlationId = randomUUID();
      const event = (status: string) => ({
        eventDataId: randomUUID(),
        operationName: "Microsoft.Compute/virtualMachines/write",
        status,
        caller: null,
        level: "Informational",
        category: "Administrative",
        correlationId,
        resourceId: vm("vm-a").id,
        eventTimestamp: new Date(now.getTime() - HOUR).toISOString(),
      });
      c.reader.activity = { rows: [event("Started"), event("Succeeded")], complete: true };
      await c.sync();
      const rows = (
        await db
          .from("provider_activity_events")
          .select("status, correlation_id")
          .eq("connection_id", c.connectionId)
      ).data!;
      expect(rows).toHaveLength(2);
      expect(new Set(rows.map((r) => r.correlation_id))).toEqual(new Set([correlationId]));
    });
  });
});

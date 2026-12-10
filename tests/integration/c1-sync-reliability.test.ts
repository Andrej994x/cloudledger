import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArmResource } from "@/lib/cloud/normalization/azure";
import type { MetricSeries } from "@/lib/cloud/providers/azure/client";
import { AzureProvider } from "@/lib/cloud/providers/azure/provider";
import { AzureApiError, AzureThrottledError } from "@/lib/cloud/providers/azure/transport";
import { metricWindows, runSyncJob } from "@/lib/sync/engine";
import { processNextJob } from "@/lib/sync/worker";
import {
  admin,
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
          ...extra,
        })
        .select("*")
        .single();
      if (job.error) throw job.error;
      const outcome = await runSyncJob(job.data, {
        db,
        provider: new AzureProvider(reader),
        now: () => now,
      });
      await db.from("sync_jobs").update({ status: outcome.status }).eq("id", job.data.id);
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
        { status: string; message?: string; retryAt?: string }
      >;
    return { clientId, connectionId, reader, sync, resource, events, capabilities };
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
        /some metrics of 1 resource\(s\): sql1\/db1 \(dtu_percent: InvalidRequest\)/,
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

    it("a failed resource is named with its error class; only no-data resources count as unmonitored (CB-11, CB-46)", async () => {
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
      const recs = (
        await db
          .from("recommendations")
          .select("evidence")
          .eq("client_id", c.clientId)
          .eq("rule_id", "operational.no_monitoring_data")
      ).data!;
      expect(recs).toHaveLength(1);
      expect(recs[0]!.evidence).toMatchObject({ count: 1, resources: ["vm-quiet"] });
    });

    it("never-read and failed resources alone raise no 'without monitoring data' (CB-46)", async () => {
      const c = await connection();
      c.reader.graph = [vm("vm-denied")];
      c.reader.answer = () => new AzureApiError(403, "AuthorizationFailed");
      await c.sync();
      const { count } = await db
        .from("recommendations")
        .select("id", { count: "exact", head: true })
        .eq("client_id", c.clientId)
        .eq("rule_id", "operational.no_monitoring_data");
      expect(count).toBe(0);
    });
  });

  describe("transient failures (CB-12)", () => {
    it("a throttled resource is reported for follow-up and stays first in the rotation", async () => {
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
      expect(r.metrics_status).toBe("failed");
      expect(r.metrics_attempted_at).toBeNull();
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
        expect(Date.parse((await c.capabilities()).costs!.retryAt!)).toBe(Date.parse(f.run_after));
        // Asking again queues nothing more: one queued job per connection and kind.
        const again = await db.rpc("schedule_sync_follow_up", {
          p_job_id: job.data!.id,
          p_capabilities: ["costs"],
        });
        expect(again.data).toBe(0);
        // The chain is bounded: a third follow-up's failure queues no fourth.
        await db.from("sync_jobs").update({ status: "partial", follow_up_depth: 3 }).eq("id", f.id);
        const deep = await db.rpc("schedule_sync_follow_up", {
          p_job_id: f.id,
          p_capabilities: ["costs"],
        });
        expect(deep.data).toBe(0);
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
        p_capabilities: ["costs"],
      });
      expect(error).not.toBeNull();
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
            const rows = await tx`select id from public.claim_sync_job('c1-claim-test')`;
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
      expect(outcome.stats).toMatchObject({
        advisor_rows: 3,
        advisor_inactive: 1,
        advisor_outside_subscriptions: 0,
      });
      const titles = (
        await db
          .from("recommendations")
          .select("title")
          .eq("client_id", c.clientId)
          .contains("sources", ["advisor"])
      ).data!.map((r) => r.title);
      // Two different problems on the same resource stay two recommendations.
      expect(new Set(titles)).toEqual(new Set(["Advisor open", "Advisor second"]));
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

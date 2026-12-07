import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArmResource } from "@/lib/cloud/normalization/azure";
import type { CostQueryRow, MetricSeries } from "@/lib/cloud/providers/azure/client";
import { addDays } from "@/lib/domain/dates";
import { recommendationKey } from "@/lib/domain/recommendations";
import { AzureProvider } from "@/lib/cloud/providers/azure/provider";
import { runSyncJob } from "@/lib/sync/engine";
import { admin, createOrg, createTestUser, rawDb } from "./helpers";
import {
  currentSubscription,
  rg,
  ScriptedReader,
  setSubscription,
  TENANT,
  TODAY,
  vm,
} from "./scripted-reader";

/**
 * B3-W2 regression tests through the real worker (F-506, F-06, F-153, F-510): every currency
 * of a resource's cost reaches the recommendation, the stopped-VM estimate is its compute
 * charges, a CPU-based recommendation is not retired without CPU evidence for its resource,
 * and misaligned daily metric buckets are not stored as extra days.
 */

const disk = (name: string): ArmResource => ({
  id: `${rg("rg-app")}/providers/Microsoft.Compute/disks/${name}`,
  name,
  type: "Microsoft.Compute/disks",
  location: "westeurope",
  resourceGroup: "rg-app",
  subscriptionId: currentSubscription(),
  tags: {},
  properties: { diskState: "Unattached", diskSizeGB: 32, provisioningState: "Succeeded" },
});

const charge = (
  resourceId: string,
  daysAgo: number,
  cost: number,
  currency: string,
  serviceName = "Storage",
): CostQueryRow => ({
  usageDate: addDays(TODAY, -daysAgo),
  resourceId,
  serviceName,
  chargeType: "usage",
  cost,
  currency,
});

/** Daily points as `stamp(day)` returns them (aligned by default). */
class MetricReader extends ScriptedReader {
  stamp = (daysAgo: number) => `${addDays(TODAY, -daysAgo)}T00:00:00Z`;
  days = 1;
  override async metrics(id: string, names: readonly string[], opts: { interval: string }) {
    this.metricCalls.add(id.toLowerCase());
    const out = new Map<string, MetricSeries>();
    for (const n of names)
      out.set(n, {
        points:
          opts.interval === "P1D"
            ? Array.from({ length: this.days }, (_, i) => ({
                timeStamp: this.stamp(i + 1),
                value: 1,
              }))
            : [],
        errorCode: null,
      });
    return out;
  }
}

describe("B3-W2: recommendation evidence through the worker", () => {
  const db = admin();
  const sql = rawDb();
  let orgId: string;

  beforeAll(async () => {
    orgId = await createOrg(await createTestUser("rec-evidence"), "Recommendation Evidence Org");
  });
  afterAll(async () => {
    await sql.end();
  });

  async function connection() {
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
        display_name: "Evidence",
        auth_method: "service_principal",
        external_tenant_id: TENANT,
        application_id: randomUUID(),
        status: "pending",
      })
      .select("id")
      .single();
    if (conn.error) throw conn.error;
    setSubscription(randomUUID());
    const reader = new MetricReader();
    const sync = async () => {
      const job = await db
        .from("sync_jobs")
        .insert({
          organization_id: orgId,
          client_id: clientId,
          connection_id: conn.data.id,
          kind: "full",
          trigger: "manual",
          status: "running",
          attempts: 1,
        })
        .select("*")
        .single();
      if (job.error) throw job.error;
      const outcome = await runSyncJob(job.data, { db, provider: new AzureProvider(reader) });
      await db.from("sync_jobs").update({ status: "succeeded" }).eq("id", job.data.id);
      return outcome;
    };
    const resource = async (name: string) =>
      (
        await db
          .from("resources")
          .select("id, external_id")
          .eq("client_id", clientId)
          .eq("name", name)
          .single()
      ).data!;
    const recs = async () =>
      (
        await db
          .from("recommendations")
          .select(
            "id, rule_id, status, estimated_monthly_savings, savings_currency, evidence, limitations",
          )
          .eq("client_id", clientId)
      ).data!;
    return { clientId, reader, sync, resource, recs };
  }

  it("keeps every currency of a resource's cost and gives no single estimate (F-506)", async () => {
    const c = await connection();
    const d = disk("disk-mixed");
    c.reader.graph = [d];
    c.reader.costs = [charge(d.id, 2, 100, "EUR"), charge(d.id, 3, 200, "USD")];
    await c.sync();
    const rec = (await c.recs()).find((r) => r.rule_id === "cost.unattached_disk")!;
    expect(rec).toMatchObject({ estimated_monthly_savings: null, savings_currency: null });
    expect(rec.evidence).toMatchObject({ monthlyCost: { EUR: 100, USD: 200 } });
    expect(rec.limitations).toMatch(/several currencies \(EUR, USD\)/);
  });

  it("estimates a stopped VM from its own Virtual Machines charges (F-06)", async () => {
    const c = await connection();
    const stopped: ArmResource = {
      ...vm("vm-stopped"),
      properties: {
        provisioningState: "Succeeded",
        extended: { instanceView: { powerState: { code: "PowerState/stopped" } } },
      },
    };
    c.reader.graph = [stopped];
    c.reader.costs = [
      charge(stopped.id, 2, 70, "EUR", "Virtual Machines"),
      charge(stopped.id, 2, 30, "EUR", "Bandwidth"),
    ];
    await c.sync();
    const rec = (await c.recs()).find((r) => r.rule_id === "cost.stopped_not_deallocated")!;
    expect(Number(rec.estimated_monthly_savings)).toBe(70);
    expect(rec.savings_currency).toBe("EUR");
    expect(rec.evidence).toMatchObject({ computeMonthlyCost: { EUR: 70 } });
  });

  it("keeps a CPU-based recommendation open without CPU evidence for its VM (F-153)", async () => {
    const c = await connection();
    const idle = vm("vm-idle");
    c.reader.graph = [idle];
    await c.sync();
    const r = await c.resource("vm-idle");
    const inserted = await db
      .from("recommendations")
      .insert({
        organization_id: orgId,
        client_id: c.clientId,
        resource_id: r.id,
        rule_id: "cost.underutilized_vm",
        category: "cost",
        priority: "medium",
        title: "Underutilized virtual machine vm-idle",
        explanation: "x",
        recommended_action: "y",
        dedupe_key: recommendationKey("cost.rightsize_vm", r.external_id),
      })
      .select("id")
      .single();
    if (inserted.error) throw inserted.error;
    // The metrics stage succeeds, but this VM has one day of CPU: the condition cannot be
    // judged, so the item stays open (it used to be completed as "no longer applies").
    const first = await c.sync();
    expect(first.capabilityResults.metrics?.status).toBe("succeeded");
    const status = async () =>
      (await db.from("recommendations").select("status").eq("id", inserted.data.id).single()).data!
        .status;
    expect(await status()).toBe("open");

    // Fourteen days of busy CPU are evidence that it cleared: now it is completed.
    await sql`
      insert into public.metric_records (organization_id, client_id, resource_id, metric,
        aggregation, granularity, bucket_start, value)
      select ${orgId}, ${c.clientId}, ${r.id}, 'cpu_percent', 'average', 'P1D',
        date_trunc('day', now()) - d * interval '1 day', 60
        from generate_series(2, 14) d`;
    await c.sync();
    expect(await status()).toBe("completed");
  });

  it("does not store daily metric points that do not start on a UTC day (F-510)", async () => {
    const c = await connection();
    c.reader.graph = [vm("vm-shifted")];
    c.reader.days = 7;
    // Seven points within the same UTC day, hours apart.
    c.reader.stamp = (i) => `${addDays(TODAY, -1)}T0${i - 1}:00:00Z`;
    const outcome = await c.sync();
    expect(outcome.capabilityResults.metrics?.status).toBe("partial");
    expect(outcome.capabilityResults.metrics?.message).toMatch(
      /did not start on a UTC day or hour and were ignored/,
    );
    const r = await c.resource("vm-shifted");
    const stored = await db
      .from("metric_records")
      .select("bucket_start")
      .eq("resource_id", r.id)
      .eq("granularity", "P1D");
    // Only the 00:00 point of the seven is aligned (per metric).
    expect(new Set(stored.data!.map((x) => x.bucket_start)).size).toBe(1);
    expect((await c.recs()).some((x) => x.rule_id === "cost.underutilized_vm")).toBe(false);
  });
});

import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { MetricSeries } from "@/lib/cloud/providers/azure/client";
import { addDays } from "@/lib/domain/dates";
import { AzureProvider } from "@/lib/cloud/providers/azure/provider";
import { runSyncJob } from "@/lib/sync/engine";
import { admin, createOrg, createTestUser, rawDb } from "./helpers";
import { ScriptedReader, setSubscription, TENANT, TODAY, vm } from "./scripted-reader";

/**
 * B3-W2 regression test through the real worker (F-510): misaligned daily metric buckets are
 * not stored as extra days. (The CloudLedger recommendation rules F-506, F-06 and F-153 covered
 * here before were retired by the V1 product contract, CBD-28.)
 */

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
        new_subscriptions: "include",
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
    return { clientId, reader, sync, resource };
  }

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
  });
});

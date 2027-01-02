import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CostQueryRow } from "@/lib/cloud/providers/azure/client";
import { AzureApiError } from "@/lib/cloud/providers/azure/transport";
import { addDays } from "@/lib/domain/dates";
import { AzureProvider } from "@/lib/cloud/providers/azure/provider";
import { runSyncJob } from "@/lib/sync/engine";
import { admin, createOrg, createTestUser, failingFetch, leaseClient, rawDb } from "./helpers";
import {
  currentSubscription,
  ScriptedReader,
  setSubscription,
  TENANT,
  TODAY,
  vm,
} from "./scripted-reader";

/**
 * B2-W3 regression tests (F-01, F-02, F-03, F-156, F-503, F-504) for the cost stage: per
 * subscription failures are reported as partial and keep earlier data, a failed or partial
 * history is backfilled after recovery, windows never leave a gap, the window is replaced
 * atomically, HTTP 204 is unavailable (not zero) and the `mixed` split is stored as such.
 * The real engine runs against the local database; Azure is a scripted reader.
 */

const cost = (
  sub: string,
  daysAgo: number,
  amount: number,
  extra: Partial<CostQueryRow> = {},
): CostQueryRow => ({
  usageDate: addDays(TODAY, -daysAgo),
  resourceId: `/subscriptions/${sub}/resourceGroups/rg-app/providers/Microsoft.Compute/virtualMachines/a`,
  serviceName: "Virtual Machines",
  chargeType: "usage",
  cost: amount,
  currency: "EUR",
  ...extra,
});

describe("B2-W3: cost ingestion contract", () => {
  const db = admin();
  const sql = rawDb();
  let orgId: string;

  beforeAll(async () => {
    orgId = await createOrg(await createTestUser("cost-owner"), "Cost Contract Org");
  });
  afterAll(async () => {
    await sql.end();
  });

  async function connection(extraSubscriptions: string[] = []) {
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
        display_name: "Costs",
        auth_method: "service_principal",
        new_subscriptions: "include",
        external_tenant_id: TENANT,
        application_id: randomUUID(),
        status: "pending",
      })
      .select("id")
      .single();
    if (conn.error) throw conn.error;
    const clientId = client.data!.id;
    const connectionId = conn.data.id;
    setSubscription(randomUUID());
    const sub = currentSubscription();
    const reader = new ScriptedReader();
    reader.extraSubscriptions = extraSubscriptions;
    reader.graph = [vm("a")];
    const sync = async (kind = "full", fetchImpl?: typeof fetch) => {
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
      const jobDb = fetchImpl ? leaseClient(`${job.data.id}:0`, fetchImpl) : db;
      const outcome = await runSyncJob(job.data, {
        db: jobDb,
        provider: new AzureProvider(reader),
      });
      await db.from("sync_jobs").update({ status: "succeeded" }).eq("id", job.data.id);
      return outcome;
    };
    const subscription = async (external: string) =>
      (
        await db
          .from("cloud_subscriptions")
          .select("*")
          .eq("connection_id", connectionId)
          .eq("external_id", external)
          .single()
      ).data!;
    const rows = async (external?: string) => {
      let q = db
        .from("cost_records")
        .select(
          "usage_date, cost, charge_type, service_name, resource_group, region, resource_id, subscription_id",
        )
        .eq("client_id", clientId)
        .order("usage_date");
      if (external) q = q.eq("subscription_id", (await subscription(external)).id);
      return (await q).data!;
    };
    return { clientId, connectionId, sub, reader, sync, subscription, rows };
  }

  it("reports one failed subscription as partial and keeps its earlier data (F-503)", async () => {
    const other = randomUUID();
    const c = await connection([other]);
    c.reader.costsBySub.set(c.sub, [cost(c.sub, 2, 10)]);
    c.reader.costsBySub.set(other, [cost(other, 2, 7)]);
    expect((await c.sync()).capabilityResults.costs?.status).toBe("succeeded");
    const before = await c.subscription(other);

    c.reader.costsBySub.set(c.sub, [cost(c.sub, 2, 11), cost(c.sub, 1, 4)]);
    c.reader.costsBySub.set(other, new AzureApiError(403, "AuthorizationFailed"));
    const outcome = await c.sync();
    expect(outcome.status).toBe("partial");
    expect(outcome.capabilityResults.costs).toMatchObject({ status: "partial" });
    expect(outcome.capabilityResults.costs?.message).toMatch(/1 of 2 subscriptions \(Sub 2: /);
    // The readable subscription is refreshed; the failed one keeps its rows and coverage.
    expect((await c.rows(c.sub)).map((r) => Number(r.cost))).toEqual([11, 4]);
    expect((await c.rows(other)).map((r) => Number(r.cost))).toEqual([7]);
    expect((await c.subscription(other)).cost_complete_at).toBe(before.cost_complete_at);
    const { data: conn } = await db
      .from("cloud_connections")
      .select("capabilities, status")
      .eq("id", c.connectionId)
      .single();
    expect((conn!.capabilities as Record<string, { status: string }>).costs?.status).toBe(
      "partial",
    );
    expect(conn!.status).toBe("degraded");
  });

  it("fails the stage when every subscription fails, with the classified status", async () => {
    const c = await connection();
    c.reader.costs = new AzureApiError(403, "AuthorizationFailed");
    const outcome = await c.sync();
    expect(outcome.capabilityResults.costs?.status).toBe("failed");
    const { data } = await db
      .from("cloud_connections")
      .select("capabilities")
      .eq("id", c.connectionId)
      .single();
    expect((data!.capabilities as Record<string, { status: string }>).costs?.status).toBe(
      "missing_permission",
    );
  });

  it("backfills the full history after a failed first read (F-504)", async () => {
    const c = await connection();
    c.reader.costs = new AzureApiError(403, "AuthorizationFailed");
    await c.sync();
    expect(c.reader.costWindows.at(-1)).toEqual([c.sub, addDays(TODAY, -90), TODAY]);

    // Permission restored: the next run (inventory has succeeded before) still asks for the
    // full initial window, so a charge 20 days ago is ingested.
    c.reader.costs = [cost(c.sub, 20, 20), cost(c.sub, 1, 3)];
    await c.sync();
    expect(c.reader.costWindows.at(-1)).toEqual([c.sub, addDays(TODAY, -90), TODAY]);
    expect((await c.rows()).map((r) => Number(r.cost))).toEqual([20, 3]);
    const s = await c.subscription(c.sub);
    expect(s.cost_history_from).toBe(addDays(TODAY, -90));
    expect(s.cost_complete_at).not.toBeNull();

    // Once complete, the window is incremental but always covers the open month.
    await c.sync("costs");
    const [, from] = c.reader.costWindows.at(-1)!;
    const monthStart = `${TODAY.slice(0, 8)}01`;
    expect(from <= addDays(TODAY, -10)).toBe(true);
    expect(from <= monthStart).toBe(true);
    expect(from > addDays(TODAY, -90)).toBe(true);
  });

  it("reads again from the last complete read when runs were missed", async () => {
    const c = await connection();
    c.reader.costs = [cost(c.sub, 1, 1)];
    await c.sync();
    // Both dates are anchored to the test's TODAY, not the database clock: a run that crosses
    // midnight UTC otherwise compares against a TODAY one day older than now() (N-05).
    await sql`update public.cloud_subscriptions
                 set cost_complete_at = ${addDays(TODAY, -40)}::date::timestamptz,
                     cost_history_from = ${addDays(TODAY, -130)}::date
               where connection_id = ${c.connectionId}`;
    await c.sync("costs");
    const [, from] = c.reader.costWindows.at(-1)!;
    expect(from <= addDays(TODAY, -41)).toBe(true);
    // The coverage start is preserved, not reset to the shorter window.
    expect((await c.subscription(c.sub)).cost_history_from).toBe(addDays(TODAY, -130));
  });

  it("replaces a restated window atomically and keeps it when the commit fails (F-02)", async () => {
    const c = await connection();
    c.reader.costs = [cost(c.sub, 3, 5), cost(c.sub, 2, 6, { serviceName: "Storage" })];
    await c.sync();
    const coverage = (await c.subscription(c.sub)).cost_complete_at;

    // Azure restates: the Storage row is gone and the VM amount changed.
    c.reader.costs = [cost(c.sub, 3, 4.5)];
    const failing = failingFetch({ path: "/rpc/sync_commit_costs" });
    const outcome = await c.sync("costs", failing.impl);
    expect(failing.state.failed).toBe(1);
    expect(outcome.capabilityResults.costs?.status).toBe("failed");
    expect((await c.rows()).map((r) => Number(r.cost))).toEqual([5, 6]);
    expect((await c.subscription(c.sub)).cost_complete_at).toBe(coverage);

    await c.sync("costs");
    expect((await c.rows()).map((r) => Number(r.cost))).toEqual([4.5]);
  });

  it("reports HTTP 204 as unavailable cost data, never as zero (F-156)", async () => {
    const c = await connection();
    c.reader.costs = new AzureApiError(204, "NoContent");
    const outcome = await c.sync();
    expect(outcome.capabilityResults.costs?.status).toBe("failed");
    expect(outcome.capabilityResults.costs?.message).toMatch(/no data is available/);
    const { data } = await db
      .from("cloud_connections")
      .select("capabilities")
      .eq("id", c.connectionId)
      .single();
    expect((data!.capabilities as Record<string, { status: string }>).costs?.status).toBe(
      "unsupported",
    );
    expect(await c.rows()).toEqual([]);
  });

  it("stores exact attribution: resource group from the id, region from inventory, mixed split (F-01)", async () => {
    const c = await connection();
    c.reader.costs = [
      cost(c.sub, 2, 3),
      cost(c.sub, 2, 100, { resourceId: null, serviceName: "Reservations", chargeType: "mixed" }),
    ];
    await c.sync();
    const rows = await c.rows();
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          service_name: "Virtual Machines",
          resource_group: "rg-app",
          region: "westeurope",
          charge_type: "usage",
        }),
        expect.objectContaining({
          service_name: "Reservations",
          resource_group: null,
          region: null,
          resource_id: null,
          charge_type: "mixed",
        }),
      ]),
    );
    expect(rows.find((r) => r.service_name === "Virtual Machines")!.resource_id).not.toBeNull();
  });

  it("refuses cost rows outside the job's subscription, window or scope", async () => {
    const c = await connection();
    await c.sync("inventory");
    const d = await connection();
    await d.sync();
    const theirs = await d.subscription(d.sub);
    const job = await db
      .from("sync_jobs")
      .insert({
        organization_id: orgId,
        client_id: c.clientId,
        connection_id: c.connectionId,
        kind: "costs",
        trigger: "manual",
        status: "running",
      })
      .select("*")
      .single();
    const commit = (subscriptionId: string, from = addDays(TODAY, -5)) =>
      db.rpc("sync_commit_costs", {
        p_job_id: job.data!.id,
        p_subscription_id: subscriptionId,
        p_from: from,
        p_to: TODAY,
        p_history_from: from,
        p_now: new Date().toISOString(),
      });
    expect((await commit(theirs.id)).error?.code).toBe("42501");
    const mine = await c.subscription(c.sub);
    await db.rpc("sync_stage_rows", {
      p_job_id: job.data!.id,
      p_kind: "cost",
      p_rows: [
        {
          organization_id: orgId,
          client_id: c.clientId,
          subscription_id: mine.id,
          usage_date: addDays(TODAY, -30),
          service_name: "X",
          charge_type: "usage",
          cost: 1,
          currency: "EUR",
          dedupe_key: "x",
          source: "provider",
        },
      ],
    });
    expect((await commit(mine.id)).error?.code).toBe("42501");
    expect((await commit(mine.id, addDays(TODAY, 1))).error?.code).toBe("22023");
    expect(await d.rows()).toEqual([]);
  });
});

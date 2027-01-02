import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import type { CostQueryRow } from "@/lib/cloud/providers/azure/client";
import { AzureApiError } from "@/lib/cloud/providers/azure/transport";
import { addDays } from "@/lib/domain/dates";
import { processNextJob } from "@/lib/sync/worker";
import { admin, leaseClient, rawDb, storeFixtureCredential } from "./helpers";
import { ScriptedReader, setSubscription, TENANT, TODAY, vm } from "./scripted-reader";

/**
 * C1-B3: Microsoft's HTTP 400 `SubscriptionCostDisabled` through the real worker and engine on
 * the disposable database. The restriction is recorded as provider-reported (unsupported) with
 * Microsoft's code, prior cost data and its complete time are kept, no retry is scheduled, a
 * cost retry queued before the restriction runs once and ends, and a later synchronization
 * detects recovery. Azure is a scripted reader; nothing here contacts a provider.
 */
describe("C1-B3: SubscriptionCostDisabled lifecycle", () => {
  const db = admin();
  const sql = rawDb();
  const orgs: string[] = [];
  afterAll(async () => {
    await db
      .from("sync_jobs")
      .update({ status: "cancelled" })
      .in("organization_id", orgs)
      .in("status", ["queued", "running"]);
    await sql.end();
  });

  async function setup() {
    const [org] = await sql<{ id: string }[]>`
      insert into public.organizations (name) values (${`C1-B3 ${randomUUID().slice(0, 6)}`})
      returning id`;
    const orgId = org!.id;
    orgs.push(orgId);
    const client = await db
      .from("clients")
      .insert({ organization_id: orgId, name: "C1-B3 client" })
      .select("id")
      .single();
    if (client.error) throw client.error;
    const conn = await db
      .from("cloud_connections")
      .insert({
        organization_id: orgId,
        client_id: client.data.id,
        provider: "azure",
        display_name: "C1-B3 connection",
        auth_method: "service_principal",
        new_subscriptions: "include",
        external_tenant_id: TENANT,
        application_id: randomUUID(),
        status: "active",
      })
      .select("id")
      .single();
    if (conn.error) throw conn.error;
    await storeFixtureCredential(orgId, conn.data.id);
    const sub = randomUUID();
    setSubscription(sub);
    const reader = new ScriptedReader();
    reader.graph = [vm("vm-cost")];
    const cost = (amount: number): CostQueryRow => ({
      usageDate: addDays(TODAY, -2),
      resourceId: `/subscriptions/${sub}/resourceGroups/rg-app/providers/Microsoft.Compute/virtualMachines/vm-cost`,
      serviceName: "Virtual Machines",
      chargeType: "usage",
      cost: amount,
      currency: "EUR",
    });
    const ids = { orgId, clientId: client.data.id, connectionId: conn.data.id };
    const queue = async (kind: "full" | "costs", trigger: string, priority: number) => {
      const row = await db
        .from("sync_jobs")
        .insert({
          organization_id: orgId,
          client_id: ids.clientId,
          connection_id: ids.connectionId,
          kind,
          trigger,
          status: "queued",
          priority,
          run_after: "2000-01-01T00:00:00Z",
        })
        .select("id")
        .single();
      if (row.error) throw row.error;
      return row.data.id;
    };
    const run = () =>
      processNextJob({
        db,
        leaseClient,
        workerId: "c1-b3",
        scopeConnectionId: ids.connectionId,
        readerFactory: async () => reader,
      });
    const costsCap = async () =>
      (
        (
          await db
            .from("cloud_connections")
            .select("capabilities, status")
            .eq("id", ids.connectionId)
            .single()
        ).data!.capabilities as Record<
          string,
          { status: string; message?: string; lastCompleteAt?: string; checkedAt?: string }
        >
      ).costs!;
    const costRows = async () =>
      (await db.from("cost_records").select("cost, currency").eq("organization_id", ids.orgId))
        .data!;
    const jobs = async () =>
      (
        await db
          .from("sync_jobs")
          .select("id, kind, trigger, status, follow_up_state, follow_up_of")
          .eq("connection_id", ids.connectionId)
          .order("created_at")
      ).data!;
    return { ...ids, reader, cost, queue, run, costsCap, costRows, jobs };
  }

  it("keeps prior costs, schedules nothing, ends a queued retry and detects recovery", async () => {
    const c = await setup();

    // Baseline: a complete cost read stores one EUR row.
    c.reader.costs = [c.cost(12.25)];
    await c.queue("full", "initial", 2);
    expect((await c.run())?.outcome.status).toBe("succeeded");
    const baseline = await c.costsCap();
    expect(baseline.status).toBe("available");
    expect(await c.costRows()).toEqual([{ cost: 12.25, currency: "EUR" }]);

    // A cost retry queued earlier (for example after throttling) and a manual Full.
    const retryId = await c.queue("costs", "retry", 5);
    const fullId = await c.queue("full", "manual", 2);
    c.reader.costs = new AzureApiError(400, "SubscriptionCostDisabled");
    c.reader.costWindows = [];

    const full = await c.run();
    expect(full?.jobId).toBe(fullId);
    expect(full?.outcome.status).toBe("partial");
    expect(full?.outcome.followUp).toBeFalsy();
    // One cost request per window, never repeated for the restriction.
    const fullCostCalls = c.reader.costWindows.length;
    expect(fullCostCalls).toBeGreaterThan(0);
    const restricted = await c.costsCap();
    expect(restricted.status).toBe("unsupported");
    expect(restricted.message).toContain("HTTP 400, SubscriptionCostDisabled");
    expect(restricted.message).not.toMatch(/permission|role/i);
    expect(restricted.lastCompleteAt).toBe(baseline.lastCompleteAt);
    expect(await c.costRows()).toEqual([{ cost: 12.25, currency: "EUR" }]);

    // The earlier retry runs once, records the same restriction and queues nothing further.
    c.reader.costWindows = [];
    const retry = await c.run();
    expect(retry?.jobId).toBe(retryId);
    expect(retry?.outcome.followUp).toBeFalsy();
    expect(c.reader.costWindows.length).toBeLessThanOrEqual(fullCostCalls);
    expect(await c.run()).toBeNull();
    const afterRetry = await c.jobs();
    expect(afterRetry.filter((j) => j.status === "queued" || j.status === "running")).toEqual([]);
    expect(afterRetry.filter((j) => j.follow_up_of)).toEqual([]);
    expect(await c.costRows()).toEqual([{ cost: 12.25, currency: "EUR" }]);

    // Microsoft enables cost access: the next scheduled synchronization reads costs again.
    c.reader.costs = [c.cost(15.75)];
    await c.queue("full", "scheduled", 6);
    expect((await c.run())?.outcome.status).toBe("succeeded");
    const recovered = await c.costsCap();
    expect(recovered.status).toBe("available");
    expect(recovered.message).toBeUndefined();
    expect(Date.parse(recovered.lastCompleteAt!)).toBeGreaterThan(
      Date.parse(baseline.lastCompleteAt!),
    );
    expect(await c.costRows()).toEqual([{ cost: 15.75, currency: "EUR" }]);
  }, 120_000);

  it("a throttled cost read is never recorded as the restriction and still asks for a retry", async () => {
    const c = await setup();
    c.reader.costs = new AzureApiError(429, "SubscriptionCostDisabled");
    await c.queue("full", "manual", 2);
    const out = await c.run();
    expect(out?.outcome.followUp?.capabilities).toEqual(["costs"]);
    const cap = await c.costsCap();
    expect(cap.status).toBe("error");
    expect(cap.message).not.toContain("cost data is disabled");
  }, 120_000);
});

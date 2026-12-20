import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import type { CostQueryRow } from "@/lib/cloud/providers/azure/client";
import { AzureAuthError } from "@/lib/cloud/providers/azure/auth";
import { AzureApiError } from "@/lib/cloud/providers/azure/transport";
import { addDays } from "@/lib/domain/dates";
import { processNextJob } from "@/lib/sync/worker";
import { admin, leaseClient, rawDb, storeFixtureCredential } from "./helpers";
import { ScriptedReader, setSubscription, TENANT, TODAY, vm } from "./scripted-reader";

/**
 * MT-F1 and MT-F2 (C1-B3 multi-tenant acceptance findings) through the real worker and engine
 * on the disposable database. Azure is a scripted reader; nothing here contacts a provider.
 */
describe("MT-F1/MT-F2: cost follow-ups and rejected credentials", () => {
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
      insert into public.organizations (name) values (${`MT-R ${randomUUID().slice(0, 6)}`})
      returning id`;
    const orgId = org!.id;
    orgs.push(orgId);
    const client = await db
      .from("clients")
      .insert({ organization_id: orgId, name: "MT-R client" })
      .select("id")
      .single();
    if (client.error) throw client.error;
    const conn = await db
      .from("cloud_connections")
      .insert({
        organization_id: orgId,
        client_id: client.data.id,
        provider: "azure",
        display_name: "MT-R connection",
        auth_method: "service_principal",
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
        workerId: "mt-r",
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

  it("MT-F1: a throttled subscription's costs get a follow-up; the other's rows are stored", async () => {
    const c = await setup();
    const second = randomUUID();
    c.reader.extraSubscriptions = [second];
    c.reader.costs = [c.cost(12.25)];
    c.reader.costsBySub.set(second, new AzureApiError(429, "TooManyRequests", 30_000));
    await c.queue("full", "initial", 2);
    const r = await c.run();
    expect(r?.outcome.capabilityResults.costs?.status).toBe("partial");
    expect(r?.outcome.followUp?.capabilities).toEqual(["costs"]);
    expect(r?.outcome.followUp?.retryAfterMs).toBeGreaterThanOrEqual(30_000);
    expect(await c.costRows()).toEqual([{ cost: 12.25, currency: "EUR" }]);
    const follow = (await c.jobs()).filter((j) => j.trigger === "retry");
    expect(follow).toHaveLength(1);
    expect(follow[0]!.status).toBe("queued");
  });

  it("MT-F1: a non-transient failure of one subscription queues no follow-up", async () => {
    const c = await setup();
    const second = randomUUID();
    c.reader.extraSubscriptions = [second];
    c.reader.costs = [c.cost(12.25)];
    c.reader.costsBySub.set(second, new AzureApiError(403, "AuthorizationFailed"));
    await c.queue("full", "initial", 2);
    const r = await c.run();
    expect(r?.outcome.capabilityResults.costs?.status).toBe("partial");
    expect(r?.outcome.followUp ?? null).toBeNull();
  });

  async function rejectedSignIn(reason: AzureAuthError["reason"]) {
    const c = await setup();
    c.reader.listSubscriptions = async () => {
      throw new AzureAuthError("Microsoft Entra ID sign-in failed (test).", reason);
    };
    const id = await c.queue("full", "scheduled", 3);
    const r = await c.run();
    expect(r?.outcome.status).toBe("failed");
    const job = (await c.jobs()).find((j) => j.id === id)!;
    const [conn] = await sql<{ status: string }[]>`
      select status from public.cloud_connections where id = ${c.connectionId}`;
    return { c, job, conn: conn!, r };
  }

  it("MT-F2: a definitively rejected credential or tenant is not retried", async () => {
    for (const reason of ["invalid_credentials", "tenant_not_found"] as const) {
      const { job, conn, r } = await rejectedSignIn(reason);
      expect(r?.outcome.permanent).toBe(true);
      expect(job.status).toBe("failed");
      expect(conn.status).toBe("error");
    }
  });

  it("MT-F2: a transient sign-in failure is still retried", async () => {
    for (const reason of ["unreachable", "unknown"] as const) {
      const { job, r } = await rejectedSignIn(reason);
      expect(r?.outcome.permanent).toBeUndefined();
      expect(job.status).toBe("queued");
    }
  });

  it("MT-F2: once the credential works again, the next synchronization recovers", async () => {
    const { c } = await rejectedSignIn("invalid_credentials");
    c.reader.listSubscriptions = ScriptedReader.prototype.listSubscriptions.bind(c.reader);
    c.reader.costs = [c.cost(12.25)];
    await c.queue("full", "manual", 2);
    const r = await c.run();
    expect(r?.outcome.status).toBe("succeeded");
    const [conn] = await sql<{ status: string }[]>`
      select status from public.cloud_connections where id = ${c.connectionId}`;
    expect(conn!.status).toBe("active");
  });
});

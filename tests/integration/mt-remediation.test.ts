import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import type { CostQueryRow } from "@/lib/cloud/providers/azure/client";
import { AuthenticationError } from "@azure/identity";
import { AzureAuthError, classifyAuthError } from "@/lib/cloud/providers/azure/auth";
import { AzureReadClient } from "@/lib/cloud/providers/azure/client";
import { ArmTransport, AzureApiError } from "@/lib/cloud/providers/azure/transport";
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
    const run = (readerFactory: () => Promise<unknown> = async () => reader) =>
      processNextJob({
        db,
        leaseClient,
        workerId: "mt-r",
        scopeConnectionId: ids.connectionId,
        readerFactory: readerFactory as never,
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
          {
            status: string;
            message?: string;
            lastCompleteAt?: string;
            checkedAt?: string;
            waitUntil?: string;
          }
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
    // C3: the forecast shares Cost Management's quota and waits with actual cost.
    expect(r?.outcome.followUp?.capabilities).toEqual(["costs", "cost_forecast"]);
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

  // CX-B3-01: every subscription failed. The outcome must not depend on the read order, so
  // the errors are given by read position (first read, second read), not by subscription.
  async function allFailed(errors: [Error, Error]) {
    // Each order is an independent case: the previous order's 429 recorded a Cost Management
    // wait for the (shared synthetic) tenant, which would make this connection skip costs.
    await sql`delete from private.provider_quota_waits`;
    const c = await setup();
    c.reader.extraSubscriptions = [randomUUID()];
    let read = 0;
    c.reader.dailyCosts = async () => {
      throw errors[read++]!;
    };
    await c.queue("full", "initial", 2);
    const r = await c.run();
    expect(read).toBe(2);
    return { c, r, cap: await c.costsCap(), jobs: await c.jobs() };
  }
  const throttled = (ms: number) => new AzureApiError(429, "TooManyRequests", ms);
  const forbidden = () => new AzureApiError(403, "AuthorizationFailed");
  const costDisabled = () => new AzureApiError(400, "SubscriptionCostDisabled");

  it("CX-B3-01: a 429 with a 403 on the other subscription keeps the costs follow-up, in both orders", async () => {
    for (const pair of [
      [throttled(30_000), forbidden()],
      [forbidden(), throttled(30_000)],
    ] as [Error, Error][]) {
      const { r, cap, jobs } = await allFailed(pair);
      expect(r?.outcome.capabilityResults.costs?.status).toBe("failed");
      expect(r?.outcome.followUp?.capabilities).toEqual(["costs", "cost_forecast"]);
      expect(r?.outcome.followUp?.retryAfterMs).toBeGreaterThanOrEqual(30_000);
      expect(cap.status).toBe("error");
      expect(jobs.filter((j) => j.trigger === "retry")).toHaveLength(1);
    }
  });

  it("CX-B3-01: a 429 with SubscriptionCostDisabled keeps the follow-up, in both orders", async () => {
    for (const pair of [
      [throttled(30_000), costDisabled()],
      [costDisabled(), throttled(30_000)],
    ] as [Error, Error][]) {
      const { r } = await allFailed(pair);
      expect(r?.outcome.followUp?.capabilities).toEqual(["costs", "cost_forecast"]);
    }
  });

  it("CX-B3-01: two 429s keep the longest wait Azure asked for, in both orders", async () => {
    for (const pair of [
      [throttled(90_000), throttled(30_000)],
      [throttled(30_000), throttled(90_000)],
    ] as [Error, Error][]) {
      const { r, cap } = await allFailed(pair);
      expect(r?.outcome.followUp?.retryAfterMs).toBeGreaterThanOrEqual(90_000);
      expect(Date.parse(cap.waitUntil!) - Date.parse(cap.checkedAt!)).toBeGreaterThanOrEqual(
        90_000,
      );
    }
  });

  it("CX-B3-01: only permanent failures queue no follow-up, the same way in both orders", async () => {
    const seen = new Set<string>();
    for (const pair of [
      [forbidden(), costDisabled()],
      [costDisabled(), forbidden()],
    ] as [Error, Error][]) {
      const { r, cap, jobs } = await allFailed(pair);
      expect(r?.outcome.followUp ?? null).toBeNull();
      expect(jobs.filter((j) => j.trigger === "retry")).toHaveLength(0);
      seen.add(`${cap.status}|${cap.message}`);
    }
    expect(seen.size).toBe(1);
    expect([...seen][0]!.startsWith("missing_permission|")).toBe(true);
  });

  it("CX-B3-01: SubscriptionCostDisabled alone stays a provider-reported restriction", async () => {
    const { r, cap } = await allFailed([costDisabled(), costDisabled()]);
    expect(cap.status).toBe("unsupported");
    expect(r?.outcome.followUp ?? null).toBeNull();
  });

  // CX-B3-02: raw sign-in errors go through the production classifier, the real ARM transport
  // and provider, the engine and the worker's retry decision (as clientSecretTokenProvider
  // classifies them). The transport never sends a request: the token is refused first.
  async function rawSignIn(raw: unknown) {
    const c = await setup();
    const id = await c.queue("full", "scheduled", 3);
    const reader = new AzureReadClient(
      new ArmTransport(
        async () => {
          try {
            throw raw;
          } catch (e) {
            throw classifyAuthError(e);
          }
        },
        {
          maxRetries: 0,
          fetch: () => {
            throw new Error("no request may be sent");
          },
        },
      ),
    );
    const r = await c.run(async () => reader);
    const job = (await c.jobs()).find((j) => j.id === id)!;
    return { r, job };
  }
  const entraError = (status: number, error: string, code: number) =>
    new AuthenticationError(status, {
      error,
      error_description: `AADSTS${code}: test description`,
      error_codes: [code],
    });

  it("CX-B3-02: transient or unclassified raw sign-in errors are retried", async () => {
    for (const raw of [
      new Error("network error contacting tenant"),
      new Error("request to the tenant endpoint timed out"),
      entraError(503, "temporarily_unavailable", 50196),
      new AuthenticationError(500, { error: "server_error", error_description: "tenant busy" }),
      new Error("something odd about the tenant configuration"),
    ]) {
      const { r, job } = await rawSignIn(raw);
      expect(r?.outcome.status).toBe("failed");
      expect(r?.outcome.permanent).toBeUndefined();
      expect(job.status).toBe("queued");
    }
  });

  it("CX-B3-02: definitive raw rejections are not retried", async () => {
    for (const raw of [
      entraError(401, "invalid_client", 7000215),
      entraError(400, "invalid_request", 90002),
      new Error("AADSTS7000222: The provided client secret keys are expired."),
      new Error("AADSTS90002: Tenant 'x' not found."),
    ]) {
      const { r, job } = await rawSignIn(raw);
      expect(r?.outcome.permanent).toBe(true);
      expect(job.status).toBe("failed");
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

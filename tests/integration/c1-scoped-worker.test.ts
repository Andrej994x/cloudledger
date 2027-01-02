import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { AzureThrottledError, ListOnlyViolationError } from "@/lib/cloud/providers/azure/transport";
import { sealCredential } from "@/lib/encryption/vault";
import { resolveWorkerScope, runScopedMaintenance } from "@/lib/sync/scoped-worker";
import { runControlledSync } from "@/lib/sync/controlled-sync";
import {
  controlledReaderFactory,
  createAzureReaderFactory,
  processControlledFullSync,
  processNextJob,
  singleAttemptAzureReaderFactory,
  subscriptionListReaderFactory,
} from "@/lib/sync/worker";
import {
  admin,
  createOrg,
  createTestUser,
  leaseClient,
  rawDb,
  storeFixtureCredential,
  type TestUser,
} from "./helpers";
import { ScriptedReader, setSubscription, TENANT, vm } from "./scripted-reader";

/**
 * The development-only scoped worker (C1 manual acceptance, migrations 20261222000600-800):
 * with `--scope-connection` the worker claims, recovers and retries for one connection only,
 * runs none of the global housekeeping, sends no email, and refuses a missing, unknown or
 * synthetic scope, a connection that is not alone in its client and organization, and an
 * organization whose data may come from another connection. While a scoped job runs, no
 * connection can join its organization. Azure is a scripted reader; nothing here contacts a
 * provider.
 */
describe("C1: development-only scoped worker", () => {
  const db = admin();
  const sql = rawDb();
  // Cost Management waits are shared per tenant (Microsoft's QPU scope) and every connection of
  // this suite uses the same test tenant: a wait recorded by one test must not reach the next.
  afterEach(async () => {
    await sql`delete from private.provider_quota_waits`;
  });
  let ownerA: TestUser;
  let ownerB: TestUser;
  let orgA: string;
  let orgB: string;

  beforeAll(async () => {
    ownerA = await createTestUser("scoped-a");
    ownerB = await createTestUser("scoped-b");
    orgA = await createOrg(ownerA, "Scoped Worker Org A");
    orgB = await createOrg(ownerB, "Scoped Worker Org B");
  }, 120_000);
  afterAll(async () => {
    // Leaves no active job behind: other suites claim from the global queue.
    await db
      .from("sync_jobs")
      .update({ status: "cancelled" })
      .in("organization_id", [...orgs])
      .in("status", ["queued", "running"]);
    await sql.end();
  });
  const orgs = new Set<string>();

  async function connection(
    orgId: string,
    opts: {
      status?: "pending" | "active" | "degraded";
      credential?: boolean;
      synthetic?: boolean;
      newSubscriptions?: "ask" | "include";
    } = {},
  ) {
    orgs.add(orgId);
    const client = await db
      .from("clients")
      .insert({ organization_id: orgId, name: `Client ${randomUUID().slice(0, 6)}` })
      .select("id")
      .single();
    if (client.error) throw client.error;
    const conn = await db
      .from("cloud_connections")
      .insert({
        organization_id: orgId,
        client_id: client.data.id,
        provider: "azure",
        display_name: `Scoped ${randomUUID().slice(0, 6)}`,
        auth_method: opts.synthetic ? "synthetic" : "service_principal",
        new_subscriptions: opts.newSubscriptions ?? "include",
        is_synthetic: opts.synthetic ?? false,
        external_tenant_id: TENANT,
        application_id: randomUUID(),
        status: opts.status ?? "active",
      })
      .select("id")
      .single();
    if (conn.error) throw conn.error;
    if (opts.credential !== false && !opts.synthetic)
      await storeFixtureCredential(orgId, conn.data.id);
    return { orgId, clientId: client.data.id, connectionId: conn.data.id };
  }
  type Conn = Awaited<ReturnType<typeof connection>>;
  /**
   * A new organization, created directly: the user-facing creation is rate-limited per user,
   * and this file needs more organizations than that limit allows.
   */
  async function newOrg(name: string) {
    const [row] = await sql<{ id: string }[]>`
      insert into public.organizations (name) values (${name}) returning id`;
    return row!.id;
  }
  /** A connection alone in a new organization of its own, as scoped mode requires (SW-01). */
  async function soleConnection(opts: Parameters<typeof connection>[1] = {}) {
    return connection(await newOrg(`Scoped Sole ${randomUUID().slice(0, 6)}`), opts);
  }

  async function job(c: Conn, fields: Record<string, unknown> = {}) {
    const row = await db
      .from("sync_jobs")
      .insert({
        organization_id: c.orgId,
        client_id: c.clientId,
        connection_id: c.connectionId,
        kind: "full",
        trigger: "manual",
        status: "queued",
        priority: 5,
        run_after: "2000-01-01T00:00:00Z",
        ...fields,
      })
      .select("*")
      .single();
    if (row.error) throw row.error;
    return row.data;
  }
  const jobById = async (id: string) =>
    (await db.from("sync_jobs").select("*").eq("id", id).single()).data!;
  const finish = (connectionId: string) =>
    db
      .from("sync_jobs")
      .update({ status: "cancelled" })
      .eq("connection_id", connectionId)
      .in("status", ["queued", "running"]);

  it("claims only the scoped connection's jobs, even when another job comes first", async () => {
    const a = await soleConnection();
    const b = await connection(orgB);
    // B's job would be claimed first by the global queue: higher priority, older.
    const other = await job(b, { priority: 0, run_after: "1999-01-01T00:00:00Z" });
    const own = await job(a, { priority: 9 });

    const first = await db.rpc("claim_sync_job_scoped", {
      p_worker: "scoped-test",
      p_connection_id: a.connectionId,
      p_contract: 5,
    });
    expect(first.error).toBeNull();
    expect(first.data!.map((j) => j.id)).toEqual([own.id]);
    // One running job per connection; the other connection's job is never a fallback.
    const second = await db.rpc("claim_sync_job_scoped", {
      p_worker: "scoped-test",
      p_connection_id: a.connectionId,
      p_contract: 5,
    });
    expect(second.error).toBeNull();
    expect(second.data).toEqual([]);
    expect(await jobById(other.id)).toMatchObject({ status: "queued", attempts: 0 });
    await finish(a.connectionId);
    await finish(b.connectionId);
  });

  it("fails closed without a valid scope and changes nothing", async () => {
    // Synthetic connections exist only in demo organizations.
    const demoOrg = await createOrg(ownerA, "Scoped Worker Demo", true);
    const synthetic = await connection(demoOrg, { synthetic: true });
    const b = await connection(orgB);
    const other = await job(b, { priority: 0 });
    const scopes: [string | null, string][] = [
      [null, "22004"],
      [randomUUID(), "P0002"],
      [synthetic.connectionId, "22023"],
    ];
    for (const [scope, code] of scopes) {
      const p = scope as string;
      const calls = [
        db.rpc("claim_sync_job_scoped", {
          p_worker: "scoped-test",
          p_connection_id: p,
          p_contract: 5,
        }),
        db.rpc("recover_stale_sync_jobs_scoped", { p_connection_id: p }),
        db.rpc("schedule_pending_sync_follow_ups_scoped", { p_connection_id: p }),
        db.rpc("check_worker_scope", { p_connection_id: p }),
      ];
      for (const r of await Promise.all(calls)) {
        expect(r.error?.code).toBe(code);
        expect(r.data).toBeNull();
      }
      await expect(resolveWorkerScope(db, scope ?? randomUUID())).rejects.toThrow(
        /does not exist|synthetic/,
      );
    }
    expect(await jobById(other.id)).toMatchObject({ status: "queued", attempts: 0 });
    await finish(b.connectionId);
  });

  it("refuses a connection that shares its client or organization (CX-C1-SW-01)", async () => {
    // Two connections in one organization, in different clients ...
    const first = await connection(orgA);
    const second = await connection(orgA);
    // ... and two connections in one client of another organization.
    const shared = await soleConnection();
    const sameClient = await db
      .from("cloud_connections")
      .insert({
        organization_id: shared.orgId,
        client_id: shared.clientId,
        provider: "azure",
        display_name: `Scoped ${randomUUID().slice(0, 6)}`,
        auth_method: "service_principal",
        new_subscriptions: "include",
        external_tenant_id: TENANT,
        application_id: randomUUID(),
        status: "active",
      })
      .select("id")
      .single();
    if (sameClient.error) throw sameClient.error;
    const queued = await job(first);
    for (const id of [first.connectionId, second.connectionId, shared.connectionId]) {
      const calls = [
        db.rpc("claim_sync_job_scoped", {
          p_worker: "scoped-test",
          p_connection_id: id,
          p_contract: 5,
        }),
        db.rpc("recover_stale_sync_jobs_scoped", { p_connection_id: id }),
        db.rpc("schedule_pending_sync_follow_ups_scoped", { p_connection_id: id }),
        db.rpc("check_worker_scope", { p_connection_id: id }),
      ];
      for (const r of await Promise.all(calls)) {
        expect(r.error?.code).toBe("55000");
        expect(r.data).toBeNull();
      }
      await expect(resolveWorkerScope(db, id)).rejects.toThrow(
        /only connection of its provider in its client and organization/,
      );
    }
    expect(await jobById(queued.id)).toMatchObject({ status: "queued", attempts: 0 });
    // A connection alone in its organization is accepted.
    const alone = await soleConnection();
    const ok = await db.rpc("claim_sync_job_scoped", {
      p_worker: "scoped-test",
      p_connection_id: alone.connectionId,
      p_contract: 5,
    });
    expect(ok.error).toBeNull();
    await expect(resolveWorkerScope(db, alone.connectionId)).resolves.toMatchObject({
      connectionId: alone.connectionId,
    });
    await finish(first.connectionId);
  });

  it("accepts one Azure and one Microsoft Graph connection side by side, each with its own job", async () => {
    const azure = await soleConnection();
    const row = {
      organization_id: azure.orgId,
      client_id: azure.clientId,
      provider: "microsoft_graph" as const,
      display_name: "Scoped Graph",
      auth_method: "service_principal",
      external_tenant_id: TENANT,
      status: "active",
    };
    const graph = await db
      .from("cloud_connections")
      .insert({ ...row, application_id: randomUUID() })
      .select("id")
      .single();
    if (graph.error) throw graph.error;
    for (const [id, provider] of [
      [azure.connectionId, "azure"],
      [graph.data.id, "microsoft_graph"],
    ] as const)
      await expect(resolveWorkerScope(db, id)).resolves.toMatchObject({ provider });
    const azureJob = await job(azure);
    // The Graph scope never claims the Azure job, although it is the only one queued.
    const none = await db.rpc("claim_sync_job_scoped", {
      p_worker: "scoped-test",
      p_connection_id: graph.data.id,
      p_contract: 5,
    });
    expect(none.error).toBeNull();
    expect(none.data ?? []).toEqual([]);
    expect(await jobById(azureJob.id)).toMatchObject({ status: "queued", attempts: 0 });
    await finish(azure.connectionId);
  });

  it("accepts each directory of a client by itself and claims only that one's job", async () => {
    const azure = await soleConnection();
    const directories = await db
      .from("cloud_connections")
      .insert(
        ["Staff", "Customers"].map((name) => ({
          organization_id: azure.orgId,
          client_id: azure.clientId,
          provider: "microsoft_graph" as const,
          display_name: name,
          auth_method: "service_principal",
          external_tenant_id: randomUUID(),
          application_id: randomUUID(),
          status: "active",
        })),
      )
      .select("id");
    if (directories.error) throw directories.error;
    const [staff, customers] = directories.data.map((d) => d.id) as [string, string];
    const queued = async (connectionId: string) => {
      const { data, error } = await db
        .from("sync_jobs")
        .insert({
          organization_id: azure.orgId,
          client_id: azure.clientId,
          connection_id: connectionId,
          kind: "identity",
          trigger: "manual",
          status: "queued",
          run_after: "2000-01-01T00:00:00Z",
        })
        .select("id")
        .single();
      if (error) throw error;
      return data.id;
    };
    const staffJob = await queued(staff);
    const customersJob = await queued(customers);
    // The Azure connection stays the only one of its provider and keeps its own rule.
    for (const id of [azure.connectionId, staff, customers])
      await expect(resolveWorkerScope(db, id)).resolves.toMatchObject({ connectionId: id });
    const claimed = await db.rpc("claim_sync_job_scoped", {
      p_worker: "scoped-test",
      p_connection_id: customers,
      p_contract: 5,
    });
    expect(claimed.error).toBeNull();
    expect((claimed.data ?? []).map((j) => j.id)).toEqual([customersJob]);
    expect(await jobById(staffJob)).toMatchObject({ status: "queued", attempts: 0 });
    for (const id of [staff, customers]) await finish(id);
  });

  it("is reserved to the worker: client roles cannot call the scoped functions", async () => {
    const a = await soleConnection();
    const id = a.connectionId;
    const calls = [
      ownerA.client.rpc("claim_sync_job_scoped", {
        p_worker: "evil",
        p_connection_id: id,
        p_contract: 5,
      }),
      ownerA.client.rpc("recover_stale_sync_jobs_scoped", { p_connection_id: id }),
      ownerA.client.rpc("schedule_pending_sync_follow_ups_scoped", { p_connection_id: id }),
      ownerA.client.rpc("check_worker_scope", { p_connection_id: id }),
    ];
    for (const r of await Promise.all(calls)) {
      expect(r.error?.code).toBe("42501");
      expect(r.data).toBeNull();
    }
  });

  it("recovers only the scoped connection's stale jobs", async () => {
    const a = await soleConnection();
    const b = await connection(orgB);
    const old = new Date(Date.now() - 3_600_000).toISOString();
    const stale = { status: "running", attempts: 1, locked_at: old, heartbeat_at: old };
    const own = await job(a, stale);
    const other = await job(b, stale);
    const r = await db.rpc("recover_stale_sync_jobs_scoped", { p_connection_id: a.connectionId });
    expect(r.error).toBeNull();
    expect(r.data).toBe(1);
    expect((await jobById(own.id)).status).toBe("queued");
    expect((await jobById(other.id)).status).toBe("running");
    await finish(a.connectionId);
    await finish(b.connectionId);
  });

  it("revisits only the scoped connection's retry obligations", async () => {
    const a = await soleConnection();
    const b = await connection(orgB);
    const intent = {
      kind: "full",
      status: "partial",
      finished_at: new Date().toISOString(),
      follow_up_capabilities: ["costs"],
      follow_up_state: "pending",
    };
    const ownParent = await job(a, intent);
    const otherParent = await job(b, intent);
    const r = await db.rpc("schedule_pending_sync_follow_ups_scoped", {
      p_connection_id: a.connectionId,
    });
    expect(r.error).toBeNull();
    expect(r.data).toBe(1);
    const retries = async (parent: string) =>
      (await db.from("sync_jobs").select("kind, trigger, status").eq("follow_up_of", parent)).data!;
    expect(await retries(ownParent.id)).toEqual([
      { kind: "costs", trigger: "retry", status: "queued" },
    ]);
    expect((await jobById(ownParent.id)).follow_up_state).toBe("scheduled");
    expect(await retries(otherParent.id)).toEqual([]);
    expect((await jobById(otherParent.id)).follow_up_state).toBe("pending");
    await finish(a.connectionId);
    await finish(b.connectionId);
  });

  it("controlled full accepts only the exact job and preserves due retries and unrelated jobs", async () => {
    const a = await soleConnection();
    const b = await soleConnection();
    const other = await job(b, { priority: 0 });
    const retry = await job(a, {
      kind: "costs",
      trigger: "retry",
      retry_capabilities: ["costs"],
      priority: 5,
    });
    const target = await job(a, { priority: 2 });
    setSubscription(randomUUID());
    const reader = new ScriptedReader();
    reader.graph = [vm("vm-controlled")];
    reader.costs = new AzureThrottledError(429, 41000);
    let runs = 0;
    const opts = {
      db,
      sql,
      leaseClient,
      workerId: "controlled-test",
      scopeConnectionId: a.connectionId,
      expectedJobId: target.id,
      readerFactory: async () => {
        runs++;
        return reader;
      },
    };
    const verify = async () => {
      expect(await jobById(retry.id)).toEqual(retry);
      expect(await jobById(other.id)).toEqual(other);
    };
    try {
      await expect(processControlledFullSync({ ...opts, expectedJobId: other.id })).rejects.toThrow(
        /not first/,
      );
      await sql.begin(async (tx) => {
        await tx`select id from public.sync_jobs where id=${target.id} for update`;
        await expect(processControlledFullSync(opts)).rejects.toMatchObject({ code: "55P03" });
      });
      expect(runs).toBe(0);
      await verify();
      expect(await jobById(target.id)).toEqual(target);
      const result = await processControlledFullSync(opts);
      expect(result).toMatchObject({
        jobId: target.id,
        recorded: true,
        outcome: { status: "partial" },
      });
      expect(await jobById(target.id)).toMatchObject({
        status: "partial",
        attempts: 1,
        scoped: true,
        follow_up_state: "pending",
        // C3: the forecast shares the Cost Management wait and is retried with actual cost.
        follow_up_capabilities: ["costs", "cost_forecast"],
      });
      await expect(processControlledFullSync(opts)).rejects.toThrow(/not first/);
      await expect(processControlledFullSync({ ...opts, expectedJobId: retry.id })).rejects.toThrow(
        /untouched manual/,
      );
      await verify();
      expect(runs).toBe(1);
    } finally {
      await finish(a.connectionId);
      await finish(b.connectionId);
    }
  });
  it("controlled failure before collection cannot requeue or claim a different job", async () => {
    const a = await soleConnection();
    const retry = await job(a, {
      kind: "costs",
      trigger: "retry",
      priority: 5,
      retry_capabilities: ["costs"],
    });
    const target = await job(a, { priority: 2 });
    try {
      const result = await processControlledFullSync({
        sql,
        db,
        leaseClient,
        scopeConnectionId: a.connectionId,
        expectedJobId: target.id,
        workerId: "controlled-failure",
        readerFactory: async () => {
          throw new AzureThrottledError(429, 41000);
        },
      });
      expect(result.outcome.status).toBe("failed");
      expect(await jobById(target.id)).toMatchObject({ status: "failed", attempts: 1 });
      expect(await jobById(retry.id)).toEqual(retry);
    } finally {
      await finish(a.connectionId);
    }
  });
  // PL-02: the controlled Full Sync command (`pnpm sync:controlled`) runs exactly the
  // authorized job and proves every other queued or running job unchanged.
  it("the controlled Full Sync command runs only the authorized job and leaves the queue unchanged", async () => {
    const a = await soleConnection();
    const b = await soleConnection();
    const other = await job(b, { priority: 0 });
    // An existing retry of the same connection, not yet due: it must stay exactly as it is.
    const retry = await job(a, {
      kind: "costs",
      trigger: "retry",
      retry_capabilities: ["costs"],
      priority: 5,
      run_after: new Date(Date.now() + 3_600_000).toISOString(),
    });
    const target = await job(a, { priority: 2 });
    setSubscription(randomUUID());
    const reader = new ScriptedReader();
    reader.graph = [vm("vm-command")];
    // A temporary Cost Management failure: the job asks for a follow-up, which is not queued.
    reader.costs = new AzureThrottledError(429, 41000);
    let runs = 0;
    const base = {
      db,
      sql,
      leaseClient,
      workerId: "controlled-command",
      readerFactory: async () => {
        runs++;
        return reader;
      },
    };
    const args = (over: Partial<{ connectionId: string; jobId: string; preflight: boolean }>) => ({
      connectionId: a.connectionId,
      jobId: target.id,
      preflight: false,
      ...over,
    });
    try {
      // Refusals: another connection's job, a job that is not a manual Full Sync.
      await expect(runControlledSync({ ...base, args: args({ jobId: other.id }) })).rejects.toThrow(
        /another connection/,
      );
      await expect(runControlledSync({ ...base, args: args({ jobId: retry.id }) })).rejects.toThrow(
        /untouched manual Full Sync/,
      );
      // Preflight: reports, changes nothing.
      const pre = await runControlledSync({ ...base, args: args({ preflight: true }) });
      expect(pre.run).toBeUndefined();
      expect(pre.preflight.scopedJobs).toHaveLength(2);
      expect(runs).toBe(0);
      expect(await jobById(target.id)).toEqual(target);

      const report = await runControlledSync({ ...base, args: args({}) });
      expect(runs).toBe(1);
      expect(report.before.digest).toMatch(/^[0-9a-f]{64}$/);
      expect(report.run).toMatchObject({
        recorded: true,
        status: "partial",
        queueUnchanged: true,
        followUpJobs: 0,
        followUpState: "pending",
      });
      expect(report.run!.after.digest).toBe(report.before.digest);
      expect(await jobById(retry.id)).toEqual(retry);
      expect(await jobById(other.id)).toEqual(other);
      // The job cannot be run twice.
      await expect(runControlledSync({ ...base, args: args({}) })).rejects.toThrow(
        /queued, untouched manual Full Sync/,
      );
      expect(runs).toBe(1);
    } finally {
      await finish(a.connectionId);
      await finish(b.connectionId);
    }
  });
  /**
   * `--subscriptions-only`: the real reader with its list-only transport, a stored credential and
   * an invented Azure behind `fetch`. Everything that would leave the computer is in `sent`.
   */
  describe("the controlled read of the subscription list", () => {
    const LIST = "GET https://management.azure.com/subscriptions?api-version=2022-12-01";
    const azureRow = (id: string, over: Record<string, unknown> = {}) => ({
      subscriptionId: id,
      displayName: "Named by Azure",
      state: "Enabled",
      tenantId: TENANT.toUpperCase(),
      subscriptionPolicies: { quotaId: "Test_2026-01-01" },
      ...over,
    });

    async function listFixture(
      answer: (known: string) => Response,
      opts: Parameters<typeof soleConnection>[0] = {},
    ) {
      const c = await soleConnection({
        status: "degraded",
        newSubscriptions: "ask",
        credential: false,
        ...opts,
      });
      const sealed = sealCredential(c.connectionId, {
        type: "client_secret",
        clientSecret: "invented-value",
      });
      await sql`insert into private.cloud_credentials
          (connection_id, organization_id, key_version, iv, auth_tag, ciphertext)
        values (${c.connectionId}, ${c.orgId}, ${sealed.keyVersion}, ${sealed.iv},
                ${sealed.authTag}, ${sealed.ciphertext})`;
      await db
        .from("cloud_connections")
        .update({
          status_message: "Unavailable: costs",
          last_sync_at: "2026-12-01T10:00:00Z",
          last_successful_sync_at: "2026-12-01T10:00:00Z",
          capabilities: {
            inventory: { status: "available", lastCompleteAt: "2026-12-01T10:00:00Z" },
            costs: { status: "error", message: "limited" },
          },
        })
        .eq("id", c.connectionId);
      // Stored before the tenant of a subscription was kept: monitored, tenant not confirmed.
      const known = randomUUID();
      await sql`insert into public.cloud_subscriptions
          (organization_id, client_id, connection_id, provider, external_id, display_name,
           is_selected, choice)
        values (${c.orgId}, ${c.clientId}, ${c.connectionId}, 'azure', ${known}, 'Stored name',
                true, 'earlier')`;
      const sent: string[] = [];
      const readerFactory = createAzureReaderFactory({
        subscriptionListOnly: true,
        tokenProvider: () => async () => "invented-token",
        transport: {
          fetch: async (url, init) => {
            sent.push(`${init?.method} ${String(url)}`);
            return answer(known);
          },
        },
      });
      const costRetry = await job(c, {
        kind: "costs",
        trigger: "retry",
        retry_capabilities: ["costs"],
        priority: 5,
      });
      const target = await job(c, { kind: "validate", priority: 2 });
      const state = async () => ({
        connection: (
          await sql`select to_jsonb(x) - 'last_validated_at' - 'updated_at' as v
                      from public.cloud_connections x where id = ${c.connectionId}`
        )[0]!.v,
        subscriptions: await sql`select external_id, display_name, state, offer_type, tenant_id,
                                        is_selected, choice, last_sync_at
                                   from public.cloud_subscriptions
                                  where connection_id = ${c.connectionId} order by created_at`,
        resources: (
          await sql`select count(*)::int n from public.resources where organization_id = ${c.orgId}`
        )[0]!.n,
      });
      const run = (over: Record<string, unknown> = {}, list: Record<string, string> = {}) =>
        runControlledSync({
          db,
          sql,
          leaseClient,
          workerId: "controlled-list",
          readerFactory,
          args: {
            connectionId: c.connectionId,
            jobId: target.id,
            preflight: false,
            list: { organizationId: c.orgId, clientId: c.clientId, ...list },
            ...over,
          },
        });
      return { c, known, sent, costRetry, target, state, run };
    }
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

    it("sends one GET, stores the tenant, and changes neither the scope nor any other job", async () => {
      const found = randomUUID();
      const f = await listFixture((known) => json({ value: [azureRow(known), azureRow(found)] }));
      const b = await soleConnection();
      const other = await job(b, { priority: 0 });
      try {
        const before = await f.state();
        const pre = await f.run({ preflight: true });
        expect(pre.run).toBeUndefined();
        expect(await jobById(f.target.id)).toEqual(f.target);
        expect(f.sent).toEqual([]);

        const report = await f.run();
        expect(f.sent).toEqual([LIST]);
        expect(report.run).toMatchObject({
          recorded: true,
          status: "succeeded",
          queueUnchanged: true,
          followUpJobs: 0,
          followUpState: null,
          azureRequests: 1,
          note: null,
        });
        const after = await f.state();
        // The connection keeps its state, its data times and what is known about every source.
        expect(after.connection).toEqual(before.connection);
        expect(after.resources).toBe(0);
        expect(after.subscriptions).toMatchObject([
          {
            external_id: f.known,
            display_name: "Named by Azure",
            tenant_id: TENANT,
            is_selected: true,
            choice: "earlier",
            last_sync_at: null,
          },
          // A subscription found now waits for a choice; nothing is read from it.
          { external_id: found, tenant_id: TENANT, is_selected: false, choice: "waiting" },
        ]);
        expect(await jobById(f.target.id)).toMatchObject({
          kind: "validate",
          status: "succeeded",
          attempts: 1,
          capability_results: {},
          follow_up_state: null,
        });
        expect(await jobById(f.costRetry.id)).toEqual(f.costRetry);
        expect(await jobById(other.id)).toEqual(other);
        // Not twice, and never the next job in the queue instead.
        await expect(f.run()).rejects.toThrow(/untouched manual check of the subscription list/);
        expect(f.sent).toHaveLength(1);
        expect(await jobById(f.costRetry.id)).toEqual(f.costRetry);
      } finally {
        await finish(f.c.connectionId);
        await finish(b.connectionId);
      }
    });

    it("refuses anything but the approved organization, client, connection and job", async () => {
      const f = await listFixture((known) => json({ value: [azureRow(known)] }));
      const b = await soleConnection({ newSubscriptions: "ask" });
      const otherList = await job(b, { kind: "validate", priority: 0 });
      // A Full Sync of the same connection waits behind the check of the list.
      const full = await job(f.c, { kind: "full", priority: 4 });
      const all = [f.target, f.costRetry, otherList, full];
      const unchanged = async () => {
        for (const j of all) expect(await jobById(j.id)).toEqual(j);
        expect(f.sent).toEqual([]);
      };
      const direct = (over: Record<string, unknown>) =>
        processControlledFullSync({
          db,
          sql,
          leaseClient,
          workerId: "controlled-list",
          scopeConnectionId: f.c.connectionId,
          expectedJobId: f.target.id,
          list: { organizationId: f.c.orgId, clientId: f.c.clientId },
          readerFactory: async () => {
            throw new Error("no reader may be built");
          },
          ...over,
        });
      try {
        const before = await f.state();
        await expect(f.run({}, { organizationId: b.orgId })).rejects.toThrow(
          /another organization/,
        );
        await expect(f.run({}, { clientId: b.clientId })).rejects.toThrow(/another client/);
        await expect(f.run({ connectionId: b.connectionId })).rejects.toThrow(
          /another connection|another organization/,
        );
        await expect(f.run({ jobId: otherList.id })).rejects.toThrow(/another connection/);
        await expect(f.run({ jobId: randomUUID() })).rejects.toThrow(/does not exist/);
        for (const j of [full, f.costRetry])
          await expect(f.run({ jobId: j.id })).rejects.toThrow(
            /not a queued, untouched manual check of the subscription list/,
          );
        // The other way round: a Full Sync run does not take the check of the list.
        await expect(f.run({ list: undefined })).rejects.toThrow(/untouched manual Full Sync/);
        // The claim makes the same checks itself, whoever calls it.
        await expect(
          direct({ list: { organizationId: b.orgId, clientId: f.c.clientId } }),
        ).rejects.toThrow(/another organization/);
        await expect(
          direct({ list: { organizationId: f.c.orgId, clientId: b.clientId } }),
        ).rejects.toThrow(/another client/);
        await expect(direct({ expectedJobId: full.id })).rejects.toThrow(/not first in scope/);
        await expect(direct({ list: undefined })).rejects.toThrow(/untouched manual Full Sync/);
        await unchanged();
        expect(await f.state()).toEqual(before);

        // A job that comes first in the queue is not taken in its place.
        await db.from("sync_jobs").update({ priority: 1 }).eq("id", full.id);
        await expect(f.run()).rejects.toThrow(/not first in scope/);
        await db.from("sync_jobs").update({ priority: 4 }).eq("id", full.id);
        expect(await jobById(full.id)).toMatchObject({ status: "queued", attempts: 0 });
        expect(await jobById(f.target.id)).toEqual(f.target);
        expect(f.sent).toEqual([]);
      } finally {
        await finish(f.c.connectionId);
        await finish(b.connectionId);
      }
    });

    it("refuses a Microsoft Graph connection and one that monitors new subscriptions by itself", async () => {
      const f = await listFixture((known) => json({ value: [azureRow(known), azureRow(known)] }), {
        newSubscriptions: "include",
      });
      const graph = await db
        .from("cloud_connections")
        .insert({
          organization_id: f.c.orgId,
          client_id: f.c.clientId,
          provider: "microsoft_graph",
          display_name: "Listed Graph",
          auth_method: "service_principal",
          external_tenant_id: TENANT,
          application_id: randomUUID(),
          status: "active",
        })
        .select("id")
        .single();
      if (graph.error) throw graph.error;
      try {
        await expect(f.run()).rejects.toThrow(/monitors new subscriptions automatically/);
        const graphJob = await job(
          { ...f.c, connectionId: graph.data.id },
          { kind: "identity", trigger: "manual" },
        );
        await expect(f.run({ connectionId: graph.data.id, jobId: graphJob.id })).rejects.toThrow(
          /Only an Azure connection/,
        );
        expect(await jobById(graphJob.id)).toEqual(graphJob);
        expect(await jobById(f.target.id)).toEqual(f.target);
        expect(f.sent).toEqual([]);
      } finally {
        await finish(f.c.connectionId);
        await finish(graph.data.id);
      }
    });

    it("stops at a further page, stores nothing and leaves the connection as it was", async () => {
      const f = await listFixture((known) =>
        json({
          value: [azureRow(known)],
          nextLink: "https://management.azure.com/subscriptions?api-version=2022-12-01&page=2",
        }),
      );
      try {
        const before = await f.state();
        const report = await f.run();
        expect(f.sent).toEqual([LIST]);
        expect(report.run).toMatchObject({
          status: "failed",
          queueUnchanged: true,
          followUpJobs: 0,
          azureRequests: 1,
          note: "Azure subscription list result is incomplete: the page limit was reached with more results outstanding",
        });
        expect(await f.state()).toEqual(before);
        expect(await jobById(f.target.id)).toMatchObject({ status: "failed", attempts: 1 });
        expect(await jobById(f.costRetry.id)).toEqual(f.costRetry);
      } finally {
        await finish(f.c.connectionId);
      }
    });

    it.each([
      ["Azure limits", () => json({ error: { code: "TooManyRequests" } }, 429)],
      ["Azure cannot answer", () => json({}, 503)],
      [
        "gets no answer",
        () => {
          throw new TypeError("fetch failed");
        },
      ],
    ])("does not repeat a request that %s, and changes nothing", async (_name, answer) => {
      const f = await listFixture(answer);
      try {
        const before = await f.state();
        const report = await f.run();
        expect(f.sent).toEqual([LIST]);
        expect(report.run).toMatchObject({
          status: "failed",
          queueUnchanged: true,
          followUpJobs: 0,
          azureRequests: 1,
        });
        // A temporary problem is on record with the job; the connection worked before and keeps
        // its state, its message and its times.
        expect(await f.state()).toEqual(before);
        expect(await jobById(f.target.id)).toMatchObject({ status: "failed", attempts: 1 });
        expect(await jobById(f.costRetry.id)).toEqual(f.costRetry);
      } finally {
        await finish(f.c.connectionId);
      }
    });

    it("records a refusal on the connection, and a later list gives it its state back", async () => {
      let refuse = true;
      const f = await listFixture((known) =>
        refuse
          ? json({ error: { code: "AuthorizationFailed" } }, 403)
          : json({ value: [azureRow(known)] }),
      );
      const row = async () =>
        (
          await db
            .from("cloud_connections")
            .select("status, status_message, last_sync_at, last_successful_sync_at")
            .eq("id", f.c.connectionId)
            .single()
        ).data!;
      try {
        const before = await row();
        expect((await f.run()).run).toMatchObject({ status: "failed", azureRequests: 1 });
        // Not a synchronization: the time of the last one stays.
        expect(await row()).toMatchObject({ status: "error", last_sync_at: before.last_sync_at });

        refuse = false;
        const again = await job(f.c, { kind: "validate", priority: 2 });
        expect((await f.run({ jobId: again.id })).run).toMatchObject({ status: "succeeded" });
        expect(await row()).toEqual({
          ...before,
          status: "degraded",
          status_message: "1 capability unavailable: costs",
        });
        expect(f.sent).toEqual([LIST, LIST]);
        expect(await jobById(f.costRetry.id)).toEqual(f.costRetry);
      } finally {
        await finish(f.c.connectionId);
      }
    });

    it("its own reader blocks every other request before signing in", async () => {
      const f = await listFixture(() => json({ value: [] }));
      const row = await db
        .from("cloud_connections")
        .select("*")
        .eq("id", f.c.connectionId)
        .single();
      // The reader the command uses, without any replacement: nothing here can reach a network.
      const factory = controlledReaderFactory({
        organizationId: f.c.orgId,
        clientId: f.c.clientId,
      });
      expect(factory).toBe(subscriptionListReaderFactory);
      expect(controlledReaderFactory(undefined)).toBe(singleAttemptAzureReaderFactory);
      const reader = await factory(row.data!);
      await expect(reader.resourceGraph("resources", [f.known])).rejects.toBeInstanceOf(
        ListOnlyViolationError,
      );
      await expect(reader.dailyCosts(f.known, "2026-12-01", "2026-12-02")).rejects.toBeInstanceOf(
        ListOnlyViolationError,
      );
      expect(reader.requestCount).toBe(0);
      await finish(f.c.connectionId);
    });
  });

  it("runs and retries the scoped connection end to end, leaving everything else alone", async () => {
    const a = await soleConnection({ status: "pending" });
    // B would be synchronized by the global scheduler: eligible, never synchronized.
    const b = await connection(orgB);
    // C would be marked failed by the global scheduler: no stored credential.
    const c = await connection(orgB, { credential: false });
    const before = async (id: string) =>
      (
        await db
          .from("cloud_connections")
          .select("status, status_message, last_sync_at, capabilities")
          .eq("id", id)
          .single()
      ).data!;
    const bBefore = await before(b.connectionId);
    const cBefore = await before(c.connectionId);
    const otherJob = await job(b, { priority: 0, run_after: "1999-01-01T00:00:00Z" });

    setSubscription(randomUUID());
    const reader = new ScriptedReader();
    reader.graph = [vm("vm-scoped")];
    reader.costs = new AzureThrottledError(429, 60);
    const initial = await job(a, { trigger: "initial", priority: 2 });
    const opts = {
      db,
      leaseClient,
      workerId: "scoped-test",
      readerFactory: async () => reader,
      scopeConnectionId: a.connectionId,
    };

    const run = await processNextJob(opts);
    expect(run?.jobId).toBe(initial.id);
    expect(run?.outcome.status).toBe("partial");
    const retry = (await db.from("sync_jobs").select("*").eq("follow_up_of", initial.id).single())
      .data!;
    expect(retry).toMatchObject({ kind: "costs", trigger: "retry", status: "queued" });

    // Scoped maintenance: no scheduled syncs, no failure marking, no retention.
    await runScopedMaintenance(db, a.connectionId);
    // Nothing else is due for A, and B's job is never a fallback.
    expect(await processNextJob(opts)).toBeNull();

    // The retry becomes due and is the next job the scoped worker runs.
    await db.from("sync_jobs").update({ run_after: "2000-01-01T00:00:00Z" }).eq("id", retry.id);
    reader.costs = [];
    const second = await processNextJob(opts);
    expect(second?.jobId).toBe(retry.id);

    expect(await jobById(otherJob.id)).toMatchObject({ status: "queued", attempts: 0 });
    expect(await before(b.connectionId)).toEqual(bBefore);
    expect(await before(c.connectionId)).toEqual(cBefore);
    const scheduled = await db
      .from("sync_jobs")
      .select("id")
      .in("connection_id", [b.connectionId, c.connectionId])
      .eq("trigger", "scheduled");
    expect(scheduled.data).toEqual([]);
    await finish(a.connectionId);
    await finish(b.connectionId);
  }, 60_000);

  /** Inserts a connection into an organization through the direct database connection. */
  const insertConnection = (q: postgres.Sql | postgres.ReservedSql, c: Conn) =>
    q`insert into public.cloud_connections ${q({
      organization_id: c.orgId,
      client_id: c.clientId,
      provider: "azure",
      display_name: `Scoped ${randomUUID().slice(0, 6)}`,
      auth_method: "service_principal",
      new_subscriptions: "include",
      external_tenant_id: TENANT,
      application_id: randomUUID(),
      status: "active",
    })}`;

  it("keeps the organization closed to new connections while a scoped job runs (CX-C1-SW-R1-01)", async () => {
    const a = await soleConnection();
    await job(a);
    const claimed = await db.rpc("claim_sync_job_scoped", {
      p_worker: "scoped-test",
      p_connection_id: a.connectionId,
      p_contract: 5,
    });
    expect(claimed.error).toBeNull();
    expect(claimed.data).toMatchObject([{ connection_id: a.connectionId, scoped: true }]);
    await expect(insertConnection(sql, a)).rejects.toMatchObject({ code: "55000" });
    // Other organizations, and an organization whose running job is not scoped, are open.
    await connection(orgB);
    const d = await soleConnection();
    await job(d, { status: "running", attempts: 1 });
    await insertConnection(sql, d);
    // Once the scoped job has ended a connection can join; the scope is then refused.
    await finish(a.connectionId);
    await insertConnection(sql, a);
    const check = await db.rpc("check_worker_scope", { p_connection_id: a.connectionId });
    expect(check.error?.code).toBe("55000");
    await finish(d.connectionId);
  });

  it("serializes a scoped claim and a concurrent new connection (CX-C1-SW-R1-01)", async () => {
    const first = await sql.reserve();
    const second = await sql.reserve();
    try {
      // Claim first: the insert waits for the claim, then sees the running scoped job.
      const a = await soleConnection();
      await job(a);
      await first`begin`;
      await first`select id from public.claim_sync_job_scoped('scoped-test', ${a.connectionId}, 5)`;
      await second`set lock_timeout = '500ms'`;
      await expect(insertConnection(second, a)).rejects.toMatchObject({ code: "55P03" });
      await first`commit`;
      await expect(insertConnection(second, a)).rejects.toMatchObject({ code: "55000" });
      await finish(a.connectionId);

      // Insert first: the claim waits for the insert, then sees the other connection.
      const b = await soleConnection();
      const queued = await job(b);
      await second`begin`;
      await insertConnection(second, b);
      await first`set lock_timeout = '500ms'`;
      await expect(
        first`select id from public.claim_sync_job_scoped('scoped-test', ${b.connectionId}, 5)`,
      ).rejects.toMatchObject({ code: "55P03" });
      await second`commit`;
      await expect(
        first`select id from public.claim_sync_job_scoped('scoped-test', ${b.connectionId}, 5)`,
      ).rejects.toMatchObject({ code: "55000" });
      expect(await jobById(queued.id)).toMatchObject({ status: "queued", attempts: 0 });
      await finish(b.connectionId);
    } finally {
      await first`reset lock_timeout`.catch(() => {});
      await second`reset lock_timeout`.catch(() => {});
      first.release();
      second.release();
    }
  });

  it("refuses an organization whose data may come from an earlier connection (CX-C1-SW-R1-02)", async () => {
    const org = await newOrg(`Scoped History ${randomUUID().slice(0, 6)}`);
    const earlier = await connection(org);
    await sql`delete from public.cloud_connections where id = ${earlier.connectionId}`;
    const now = await connection(org);
    const queued = await job(now);
    for (const r of await Promise.all([
      db.rpc("check_worker_scope", { p_connection_id: now.connectionId }),
      db.rpc("claim_sync_job_scoped", {
        p_worker: "scoped-test",
        p_connection_id: now.connectionId,
        p_contract: 5,
      }),
    ])) {
      expect(r.error?.code).toBe("55000");
      expect(r.error?.message).toMatch(/cannot be attributed to the scoped connection alone/);
    }
    await expect(resolveWorkerScope(db, now.connectionId)).rejects.toThrow(
      /cannot be attributed to the scoped connection alone/,
    );
    expect(await jobById(queued.id)).toMatchObject({ status: "queued", attempts: 0 });
  });
});

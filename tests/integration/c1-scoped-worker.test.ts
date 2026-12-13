import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AzureThrottledError } from "@/lib/cloud/providers/azure/transport";
import type { EmailMessage, EmailTransport } from "@/lib/email";
import { deliverNotificationEmails } from "@/lib/email/delivery";
import { resolveWorkerScope, runScopedMaintenance } from "@/lib/sync/scoped-worker";
import { processNextJob } from "@/lib/sync/worker";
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
 * The development-only scoped worker (C1 manual acceptance, migration 20261222000600): with
 * `--scope-connection` the worker claims, recovers, retries and emails for one connection only,
 * runs none of the global housekeeping, and refuses a missing, unknown or synthetic scope.
 * Azure is a scripted reader; nothing here contacts a provider.
 */
describe("C1: development-only scoped worker", () => {
  const db = admin();
  const sql = rawDb();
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
    opts: { status?: "pending" | "active"; credential?: boolean; synthetic?: boolean } = {},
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
  /** A connection alone in a new organization of its own, as scoped mode requires (SW-01). */
  async function soleConnection(opts: Parameters<typeof connection>[1] = {}) {
    return connection(await createOrg(ownerA, `Scoped Sole ${randomUUID().slice(0, 6)}`), opts);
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
    });
    expect(first.error).toBeNull();
    expect(first.data!.map((j) => j.id)).toEqual([own.id]);
    // One running job per connection; the other connection's job is never a fallback.
    const second = await db.rpc("claim_sync_job_scoped", {
      p_worker: "scoped-test",
      p_connection_id: a.connectionId,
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
        db.rpc("claim_sync_job_scoped", { p_worker: "scoped-test", p_connection_id: p }),
        db.rpc("recover_stale_sync_jobs_scoped", { p_connection_id: p }),
        db.rpc("schedule_pending_sync_follow_ups_scoped", { p_connection_id: p }),
        db.rpc("claim_notification_emails_scoped", { p_connection_id: p }),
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
        db.rpc("claim_sync_job_scoped", { p_worker: "scoped-test", p_connection_id: id }),
        db.rpc("recover_stale_sync_jobs_scoped", { p_connection_id: id }),
        db.rpc("schedule_pending_sync_follow_ups_scoped", { p_connection_id: id }),
        db.rpc("claim_notification_emails_scoped", { p_connection_id: id }),
      ];
      for (const r of await Promise.all(calls)) {
        expect(r.error?.code).toBe("55000");
        expect(r.data).toBeNull();
      }
      await expect(resolveWorkerScope(db, id)).rejects.toThrow(
        /only connection in its client and organization/,
      );
    }
    expect(await jobById(queued.id)).toMatchObject({ status: "queued", attempts: 0 });
    // A connection alone in its organization is accepted.
    const alone = await soleConnection();
    const ok = await db.rpc("claim_sync_job_scoped", {
      p_worker: "scoped-test",
      p_connection_id: alone.connectionId,
    });
    expect(ok.error).toBeNull();
    await expect(resolveWorkerScope(db, alone.connectionId)).resolves.toMatchObject({
      connectionId: alone.connectionId,
    });
    await finish(first.connectionId);
  });

  it("is reserved to the worker: client roles cannot call the scoped functions", async () => {
    const a = await soleConnection();
    const id = a.connectionId;
    const calls = [
      ownerA.client.rpc("claim_sync_job_scoped", { p_worker: "evil", p_connection_id: id }),
      ownerA.client.rpc("recover_stale_sync_jobs_scoped", { p_connection_id: id }),
      ownerA.client.rpc("schedule_pending_sync_follow_ups_scoped", { p_connection_id: id }),
      ownerA.client.rpc("claim_notification_emails_scoped", { p_connection_id: id }),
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

  it("delivers only the scoped organization's emails, without the global outbox clean-up", async () => {
    const a = await soleConnection();
    for (const [u, org] of [
      [ownerA, a.orgId],
      [ownerB, orgB],
    ] as const) {
      const { error } = await u.client.from("notification_preferences").upsert({
        user_id: u.id,
        organization_id: org,
        category: "security_finding",
        in_app: true,
        email: true,
      });
      if (error) throw error;
    }
    const row = async (org: string, user: string, extra: Record<string, unknown> = {}) => {
      const [r] = await sql<{ id: string }[]>`
        insert into private.notification_email_outbox
          ${sql({
            organization_id: org,
            user_id: user,
            category: "security_finding",
            severity: "high",
            title: "Scoped test",
            body: "Scoped test",
            link_path: "/security",
            dedupe_key: `scoped:${randomUUID()}`,
            permission: "security.view",
            ...extra,
          })}
        returning id`;
      return r!.id;
    };
    const own = await row(a.orgId, ownerA.id);
    const otherDue = await row(orgB, ownerB.id);
    // The global claim would expire this one (unsent, older than 7 days) ...
    const otherOld = await row(orgB, ownerB.id, {
      created_at: new Date(Date.now() - 8 * 86_400_000),
    });
    // ... and delete this one (finished more than 30 days ago).
    const otherSent = await row(orgB, ownerB.id, {
      created_at: new Date(Date.now() - 41 * 86_400_000),
      sent_at: new Date(Date.now() - 40 * 86_400_000),
    });

    const sent: EmailMessage[] = [];
    const transport: EmailTransport = { name: "test", send: async (m) => void sent.push(m) };
    const r = await deliverNotificationEmails(db, transport, {
      appUrl: "http://localhost:3000",
      scopeConnectionId: a.connectionId,
    });
    expect(r.error).toBeUndefined();
    expect(sent.map((m) => m.to)).toEqual([ownerA.email]);

    const state = async (id: string) =>
      (
        await sql<{ sent: boolean; failed: boolean; claimed: boolean }[]>`
          select sent_at is not null as sent, failed_at is not null as failed,
                 claimed_until is not null as claimed
            from private.notification_email_outbox where id = ${id}`
      )[0];
    expect(await state(own)).toEqual({ sent: true, failed: false, claimed: false });
    for (const id of [otherDue, otherOld])
      expect(await state(id)).toEqual({ sent: false, failed: false, claimed: false });
    expect(await state(otherSent)).toEqual({ sent: true, failed: false, claimed: false });
    // Leave nothing deliverable behind for other tests.
    await sql`update private.notification_email_outbox set failed_at = now(), last_error = 'expired'
               where id in (${otherDue}, ${otherOld})`;
  });
});

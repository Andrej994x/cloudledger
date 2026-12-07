import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ArmResource } from "@/lib/cloud/normalization/azure";
import { runSyncJob } from "@/lib/sync/engine";
import {
  admin,
  anon,
  createOrg,
  createTestUser,
  leaseClient,
  rawDb,
  type Db,
  type TestUser,
} from "./helpers";
import { ScriptedReader, setSubscription, TENANT, vm } from "./scripted-reader";

/**
 * B2-W2 regression tests (F-505 and its multi-chunk addendum): the inventory snapshot, its
 * deletion decisions and its change events are committed in one transaction. A failure at
 * any write leaves the previous baseline, and the retry records every change exactly once.
 * The real engine runs against the local database through the worker's lease client; Azure
 * is a scripted reader. Failures are injected at the HTTP boundary (staging and commit calls)
 * and inside the database transaction (a trigger on `resource_changes`).
 */

const configured = (d: ArmResource, setting: string): ArmResource => ({
  ...d,
  properties: { provisioningState: "Succeeded", setting },
});

/** Fetch that fails matching requests: before sending them, or after (the response is lost). */
function failingFetch(rule: { path: string; nth?: number; after?: boolean }) {
  let seen = 0;
  const state = { failed: 0 };
  const impl: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes(rule.path) && ++seen === (rule.nth ?? 1)) {
      state.failed++;
      if (rule.after) await fetch(input, init);
      return new Response(JSON.stringify({ code: "XX000", message: "injected failure" }), {
        status: 500,
        headers: { "content-type": "application/json" },
      });
    }
    return fetch(input, init);
  };
  return { impl, state };
}

describe("B2-W2: transactional inventory snapshots (F-505)", () => {
  const db = admin();
  const sql = rawDb();
  let owner: TestUser;
  let orgId: string;

  beforeAll(async () => {
    owner = await createTestUser("snapshot-owner");
    orgId = await createOrg(owner, "Snapshot Org");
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
    const conn = await db
      .from("cloud_connections")
      .insert({
        organization_id: orgId,
        client_id: client.data!.id,
        provider: "azure",
        display_name: "Snapshots",
        auth_method: "service_principal",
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
    const reader = new ScriptedReader();

    const newJob = async () => {
      const job = await db
        .from("sync_jobs")
        .insert({
          organization_id: orgId,
          client_id: clientId,
          connection_id: connectionId,
          kind: "inventory",
          trigger: "manual",
          status: "running",
          attempts: 1,
        })
        .select("*")
        .single();
      if (job.error) throw job.error;
      return job.data;
    };
    /** Runs one inventory sync through the worker's lease client (optionally failing fetch). */
    const sync = async (fetchImpl?: typeof fetch) => {
      const job = await newJob();
      const jobDb = leaseClient(`${job.id}:${job.claim_generation}`, fetchImpl);
      const outcome = await runSyncJob(job, { db: jobDb, reader });
      await db.from("sync_jobs").update({ status: "succeeded" }).eq("id", job.id);
      return { job, outcome };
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
    const changes = async () =>
      (
        await db
          .from("resource_changes")
          .select("resource_id, resource_name, change_type, diff")
          .eq("client_id", clientId)
          .order("resource_name")
      ).data!;
    const staged = async () =>
      Number(
        (
          await sql`select count(*)::int as n from private.sync_snapshot_rows r
            join public.sync_jobs j on j.id = r.job_id where j.connection_id = ${connectionId}`
        )[0]!.n,
      );
    return { clientId, connectionId, reader, newJob, sync, resource, changes, staged };
  }

  it("keeps the previous baseline when the change-event insert fails inside the commit", async () => {
    const c = await connection();
    c.reader.graph = [configured(vm("a"), "old"), vm("b")];
    await c.sync();
    // Fail inside the database transaction, after the resource upsert and deletion update.
    const fn = `test_fail_changes_${randomUUID().replaceAll("-", "")}`;
    await sql.unsafe(`create function public.${fn}() returns trigger language plpgsql as $$
      begin
        if new.client_id = '${c.clientId}' then
          raise exception 'injected change-event failure';
        end if;
        return new;
      end $$`);
    await sql.unsafe(`create trigger ${fn} before insert on public.resource_changes
      for each row execute function public.${fn}()`);
    try {
      c.reader.graph = [configured(vm("a"), "new")];
      c.reader.arm.set("rg-app", [configured(vm("a"), "new")]);
      const { outcome } = await c.sync();
      expect(outcome.capabilityResults.inventory?.status).toBe("failed");
    } finally {
      await sql.unsafe(`drop trigger ${fn} on public.resource_changes`);
      await sql.unsafe(`drop function public.${fn}()`);
    }
    // Nothing of the failed snapshot is visible: old configuration, b not deleted, no events.
    expect((await c.resource(vm("a"))).properties).toMatchObject({ setting: "old" });
    expect((await c.resource(vm("b"))).deleted_at).toBeNull();
    expect(await c.changes()).toEqual([]);

    const { outcome } = await c.sync();
    expect(outcome.capabilityResults.inventory?.status).toBe("succeeded");
    expect((await c.resource(vm("a"))).properties).toMatchObject({ setting: "new" });
    expect((await c.resource(vm("b"))).deleted_at).not.toBeNull();
    expect((await c.changes()).map((x) => [x.resource_name, x.change_type])).toEqual([
      ["a", "config_changed"],
      ["b", "deleted"],
    ]);
    expect(await c.staged()).toBe(0);
  });

  it("keeps every resource unchanged when staging fails after the first chunk (addendum)", async () => {
    const c = await connection();
    const names = Array.from({ length: 201 }, (_, i) => `vm${String(i).padStart(3, "0")}`);
    c.reader.graph = names.map((n) => configured(vm(n), "old"));
    await c.sync();
    c.reader.graph = names.map((n) => configured(vm(n), "new"));
    // The second staged chunk (resources 201..) fails; the first chunk was already staged.
    const failing = failingFetch({ path: "/rpc/sync_stage_rows", nth: 2 });
    const { outcome } = await c.sync(failing.impl);
    expect(failing.state.failed).toBe(1);
    expect(outcome.capabilityResults.inventory?.status).toBe("failed");
    const { data: after } = await db
      .from("resources")
      .select("properties")
      .eq("connection_id", c.connectionId);
    expect(after).toHaveLength(201);
    expect(after!.every((r) => (r.properties as { setting: string }).setting === "old")).toBe(true);
    expect(await c.changes()).toEqual([]);

    await c.sync();
    const events = await c.changes();
    expect(events).toHaveLength(201);
    expect(events.every((e) => e.change_type === "config_changed")).toBe(true);
    expect(await c.staged()).toBe(0);
  });

  it("writes nothing when the commit request fails, and nothing twice when its response is lost", async () => {
    const c = await connection();
    c.reader.graph = [configured(vm("a"), "v1")];
    await c.sync();

    c.reader.graph = [configured(vm("a"), "v2")];
    const before = failingFetch({ path: "/rpc/sync_commit_inventory" });
    expect((await c.sync(before.impl)).outcome.capabilityResults.inventory?.status).toBe("failed");
    expect((await c.resource(vm("a"))).properties).toMatchObject({ setting: "v1" });
    expect(await c.changes()).toEqual([]);

    // The commit succeeds in the database but the worker never hears back: the stage is
    // reported as failed, and the replay finds the new baseline with its event already stored.
    const lost = failingFetch({ path: "/rpc/sync_commit_inventory", after: true });
    expect((await c.sync(lost.impl)).outcome.capabilityResults.inventory?.status).toBe("failed");
    await c.sync();
    expect((await c.resource(vm("a"))).properties).toMatchObject({ setting: "v2" });
    expect((await c.changes()).map((x) => x.change_type)).toEqual(["config_changed"]);
    expect(await c.staged()).toBe(0);
  });

  it("records create, delete and reappear exactly once each across failed attempts", async () => {
    const c = await connection();
    c.reader.graph = [vm("a")];
    await c.sync(); // first sync: baseline, no events
    const step = async (graph: ArmResource[]) => {
      c.reader.graph = graph;
      c.reader.arm.set("rg-app", graph);
      const fail = failingFetch({ path: "/rpc/sync_commit_inventory" });
      expect((await c.sync(fail.impl)).outcome.capabilityResults.inventory?.status).toBe("failed");
      expect((await c.sync()).outcome.capabilityResults.inventory?.status).toBe("succeeded");
    };
    await step([vm("a"), vm("b")]); // b created
    await step([vm("a")]); // b deleted
    await step([vm("a"), vm("b")]); // b reappears
    const events = (await c.changes()).filter((e) => e.resource_name === "b");
    expect(events.map((e) => e.change_type)).toEqual(["created", "deleted", "created"]);
    const b = await c.resource(vm("b"));
    expect(b.deleted_at).toBeNull();
    expect(new Set(events.map((e) => e.resource_id))).toEqual(new Set([b.id]));
  });

  it("never stores filtered secret properties in resources or change diffs", async () => {
    const c = await connection();
    const withSecret = (setting: string): ArmResource => ({
      ...vm("a"),
      properties: {
        setting,
        adminPassword: "TEST_ONLY_not_a_real_password",
        connectionString: "TEST_ONLY_Server=x;Password=y",
      },
    });
    c.reader.graph = [withSecret("old")];
    await c.sync();
    c.reader.graph = [withSecret("new")];
    await c.sync();
    const stored = JSON.stringify([(await c.resource(vm("a"))).properties, await c.changes()]);
    expect(stored).toContain("new");
    expect(stored).not.toContain("TEST_ONLY");
  });

  describe("fencing and scope", () => {
    it("rejects a commit after the lease moved on, and never commits another generation's rows", async () => {
      const c = await connection();
      c.reader.graph = [configured(vm("a"), "old")];
      await c.sync();
      const job = await c.newJob();
      const stale = leaseClient(`${job.id}:${job.claim_generation}`);
      expect((await stale.rpc("sync_stage_reset", { p_job_id: job.id })).error).toBeNull();
      const row = { ...(await c.resource(vm("a"))), properties: { setting: "stale" } };
      delete (row as { external_id_key?: unknown }).external_id_key;
      expect(
        (
          await stale.rpc("sync_stage_rows", {
            p_job_id: job.id,
            p_kind: "resource",
            p_rows: [row],
          })
        ).error,
      ).toBeNull();
      // The job is recovered and re-claimed: a new generation.
      await sql`update public.sync_jobs set claim_generation = claim_generation + 1
                 where id = ${job.id}`;
      const commit = (client: Db) =>
        client.rpc("sync_commit_inventory", {
          p_job_id: job.id,
          p_now: new Date().toISOString(),
          p_deleted: [],
          p_missing: [],
        });
      expect((await commit(stale)).error?.code).toBe("PT409");
      const current = leaseClient(`${job.id}:${job.claim_generation + 1}`);
      const { data, error } = await commit(current);
      expect(error).toBeNull();
      expect(data).toEqual([{ resources: 0, changes: 0, deleted: 0, missing: 0 }]);
      expect((await c.resource(vm("a"))).properties).toMatchObject({ setting: "old" });
      // A lease of another job, and a finished job, are refused as well.
      const other = await (await connection()).newJob();
      const foreign = leaseClient(`${other.id}:${other.claim_generation}`);
      expect((await foreign.rpc("sync_stage_reset", { p_job_id: job.id })).error?.code).toBe(
        "PT409",
      );
      await db.from("sync_jobs").update({ status: "succeeded" }).eq("id", other.id);
      expect((await db.rpc("sync_stage_reset", { p_job_id: other.id })).error?.code).toBe("PT409");
    });

    it("rejects staged rows outside the job's organization, client or connection", async () => {
      const c = await connection();
      const d = await connection();
      c.reader.graph = [configured(vm("a"), "old")];
      await c.sync();
      d.reader.graph = [configured(vm("z"), "theirs")];
      await d.sync();
      const theirs = await d.resource(vm("z"));
      const job = await c.newJob();
      const stage = (kind: "resource" | "change", rows: unknown[]) =>
        db.rpc("sync_stage_rows", { p_job_id: job.id, p_kind: kind, p_rows: rows as never });
      const commit = () =>
        db.rpc("sync_commit_inventory", {
          p_job_id: job.id,
          p_now: new Date().toISOString(),
          p_deleted: [theirs.id],
          p_missing: [theirs.id],
        });

      // Another connection's resource (same organization), staged under this job.
      const hijack = { ...theirs, properties: { setting: "hijacked" } };
      delete (hijack as { external_id_key?: unknown }).external_id_key;
      await stage("resource", [hijack]);
      expect((await commit()).error?.code).toBe("42501");
      await db.rpc("sync_stage_reset", { p_job_id: job.id });

      // A change event that points at another connection's resource.
      await stage("change", [
        {
          organization_id: orgId,
          client_id: c.clientId,
          resource_id: theirs.id,
          resource_name: "z",
          change_type: "deleted",
          summary: "z was deleted",
          diff: [],
          source: "sync",
          sync_job_id: job.id,
        },
      ]);
      expect((await commit()).error?.code).toBe("42501");
      await db.rpc("sync_stage_reset", { p_job_id: job.id });

      // Deletion and missing marks for ids of another connection are ignored.
      const { data } = await commit();
      expect(data).toEqual([{ resources: 0, changes: 0, deleted: 0, missing: 0 }]);
      const after = await d.resource(vm("z"));
      expect(after.deleted_at).toBeNull();
      expect(after.missing_since).toBeNull();
      expect(after.properties).toMatchObject({ setting: "theirs" });
    });

    it("is callable by the service role only", async () => {
      const c = await connection();
      const job = await c.newJob();
      for (const client of [anon(), owner.client]) {
        expect((await client.rpc("sync_stage_reset", { p_job_id: job.id })).error).not.toBeNull();
        expect(
          (
            await client.rpc("sync_stage_rows", {
              p_job_id: job.id,
              p_kind: "resource",
              p_rows: [],
            })
          ).error,
        ).not.toBeNull();
        expect(
          (
            await client.rpc("sync_commit_inventory", {
              p_job_id: job.id,
              p_now: new Date().toISOString(),
              p_deleted: [],
              p_missing: [],
            })
          ).error,
        ).not.toBeNull();
      }
      const [{ grants }] = await sql`
        select count(*)::int as grants from information_schema.role_table_grants
         where table_schema = 'private' and table_name = 'sync_snapshot_rows'
           and grantee in ('anon', 'authenticated', 'service_role')`;
      expect(grants).toBe(0);
    });
  });
});

import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { AzureThrottledError } from "@/lib/cloud/providers/azure/transport";
import {
  claimOrganizationJob,
  holdWorkerLock,
  listenForStop,
  organizationWorkerStatus,
  requestStop,
  resolveOrganizationScope,
  runOrganizationMaintenance,
} from "@/lib/sync/organization-worker";
import { processNextJob, WORKER_CONTRACT } from "@/lib/sync/worker";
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
 * The development worker of one organization (`pnpm worker:dev`): it takes, recovers and retries
 * jobs of the given organization only, for every client and connection of it, never of a
 * synthetic connection and never a scheduled one, while other organizations hold older and more
 * urgent work. Microsoft is a scripted reader; nothing here contacts a provider.
 */
describe("the development worker of one organization", () => {
  const db = admin();
  const sql = rawDb();
  const PAST = "2000-01-01T00:00:00Z";
  let owner: TestUser;
  let other: { orgId: string; clientId: string; connectionId: string };
  let otherJob: Record<string, unknown>;
  const orgs = new Set<string>();

  async function newOrg() {
    const [row] = await sql<{ id: string }[]>`
      insert into public.organizations (name) values (${`Dev Worker ${randomUUID().slice(0, 6)}`})
      returning id`;
    orgs.add(row!.id);
    return row!.id;
  }
  async function newClient(orgId: string) {
    const r = await db
      .from("clients")
      .insert({ organization_id: orgId, name: `Client ${randomUUID().slice(0, 6)}` })
      .select("id")
      .single();
    if (r.error) throw r.error;
    return r.data.id;
  }
  async function connection(
    orgId: string,
    opts: {
      clientId?: string;
      provider?: "azure" | "microsoft_graph";
      synthetic?: boolean;
      credential?: boolean;
      status?: "pending" | "active";
    } = {},
  ) {
    const clientId = opts.clientId ?? (await newClient(orgId));
    const r = await db
      .from("cloud_connections")
      .insert({
        organization_id: orgId,
        client_id: clientId,
        provider: opts.provider ?? "azure",
        display_name: `Dev ${randomUUID().slice(0, 6)}`,
        auth_method: opts.synthetic ? "synthetic" : "service_principal",
        new_subscriptions: "include",
        is_synthetic: opts.synthetic ?? false,
        external_tenant_id: TENANT,
        application_id: randomUUID(),
        status: opts.status ?? "active",
      })
      .select("id")
      .single();
    if (r.error) throw r.error;
    if (opts.credential !== false && !opts.synthetic)
      await storeFixtureCredential(orgId, r.data.id);
    return { orgId, clientId, connectionId: r.data.id };
  }
  async function job(
    c: { orgId: string; clientId: string; connectionId: string },
    fields: Record<string, unknown> = {},
  ) {
    const r = await db
      .from("sync_jobs")
      .insert({
        organization_id: c.orgId,
        client_id: c.clientId,
        connection_id: c.connectionId,
        kind: "full",
        trigger: "manual",
        status: "queued",
        priority: 2,
        run_after: PAST,
        ...fields,
      })
      .select("*")
      .single();
    if (r.error) throw r.error;
    return r.data;
  }
  const jobById = async (id: string) =>
    (await db.from("sync_jobs").select("*").eq("id", id).single()).data!;
  const claim = (orgId: string, worker = "dev-test") => claimOrganizationJob(sql, worker, orgId);
  const end = (id: string) =>
    db.from("sync_jobs").update({ status: "succeeded" }).eq("id", id).throwOnError();
  const work = (orgId: string, reader: ScriptedReader) =>
    processNextJob({
      db,
      leaseClient,
      workerId: "dev-test",
      readerFactory: async () => reader,
      claim: () => claim(orgId),
    });
  const single = () =>
    postgres(process.env.SUPABASE_DB_URL!, { max: 1, max_lifetime: null, onnotice: () => {} });

  beforeAll(async () => {
    owner = await createTestUser("dev-worker");
    // Older and more urgent than anything below: a worker without the limit would take it first.
    other = await connection(await newOrg());
    otherJob = await job(other, { priority: 0, run_after: "1990-01-01T00:00:00Z" });
  }, 120_000);
  afterEach(async () => {
    await sql`delete from private.provider_quota_waits`;
    // Whatever a test did, the other organization's job was never touched.
    expect(await jobById(otherJob.id as string)).toEqual(otherJob);
  });
  afterAll(async () => {
    await db
      .from("sync_jobs")
      .update({ status: "cancelled" })
      .in("organization_id", [...orgs])
      .in("status", ["queued", "running"]);
    await sql.end();
  });

  it("takes initial and manual jobs of every client and connection, also of ones added later", async () => {
    const org = await newOrg();
    const a = await connection(org);
    const graph = await connection(org, { clientId: a.clientId, provider: "microsoft_graph" });
    const jobs = [
      await job(a, { trigger: "initial", kind: "validate", run_after: "2000-01-01T00:00:01Z" }),
      await job(graph, {
        trigger: "initial",
        kind: "identity",
        run_after: "2000-01-01T00:00:02Z",
      }),
    ];
    const taken = [await claim(org), await claim(org)];
    expect(taken.map((j) => j?.id)).toEqual(jobs.map((j) => j.id));
    expect(await claim(org)).toBeNull();

    // Client B with a second Azure connection, added while jobs of client A run.
    const b = await connection(org);
    const later = await job(b);
    expect((await claim(org))?.id).toBe(later.id);
    // An organization with nothing due gets nothing, never another one's job.
    expect(await claim(await newOrg())).toBeNull();
  });

  it("claims exactly as the normal worker does", async () => {
    const org = await newOrg();
    const mine = await job(await connection(org));
    const claimed = (await claim(org, "same-worker"))!;
    // The normal worker's claim takes the oldest most urgent job of all: a third organization's.
    const third = await connection(await newOrg());
    const reference = await job(third, { priority: 0, run_after: "1980-01-01T00:00:00Z" });
    const normal = await db.rpc("claim_sync_job", {
      p_worker: "same-worker",
      p_contract: WORKER_CONTRACT,
    });
    const original = (normal.data ?? [])[0]!;
    expect(original.id).toBe(reference.id);

    const changes = (before: Record<string, unknown>, after: Record<string, unknown>) =>
      Object.fromEntries(
        Object.keys(after)
          .filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]))
          .map((k) => [k, /_at$/.test(k) ? "now" : after[k]]),
      );
    expect(changes(mine, claimed)).toEqual(changes(reference, original));
    expect(Object.keys(claimed).sort()).toEqual(Object.keys(original).sort());
    // Not marked as the one-connection mode: a connection can be added while the job runs.
    expect(claimed).toMatchObject({ scoped: false, status: "running", attempts: 1 });
  });

  it("leaves synthetic connections, scheduled jobs and jobs not yet due alone", async () => {
    const org = await newOrg();
    const real = await connection(org);
    // The database keeps synthetic connections out of a real organization, and the worker refuses
    // a demo organization; the claim itself leaves such a job alone as well.
    await expect(connection(org, { synthetic: true })).rejects.toThrow(/only allowed in demo/);
    const demo = await newOrg();
    await sql`update public.organizations set is_demo = true where id = ${demo}`;
    const synthetic = await job(await connection(demo, { synthetic: true }), { priority: 0 });
    expect(await claim(demo)).toBeNull();
    expect(await jobById(synthetic.id)).toEqual(synthetic);
    expect((await organizationWorkerStatus(sql, demo)).active).toMatchObject([{ eligible: false }]);

    const untouched = [
      await job(real, { trigger: "scheduled", priority: 0 }),
      await job(real, { kind: "costs", trigger: "retry", run_after: "2999-01-01T00:00:00Z" }),
    ];
    expect(await claim(org)).toBeNull();
    const due = await job(real, { kind: "validate" });
    expect((await claim(org))?.id).toBe(due.id);
    for (const j of untouched) expect(await jobById(j.id)).toEqual(j);
    const status = await organizationWorkerStatus(sql, org);
    expect(status.active.filter((j) => !j.eligible)).toMatchObject([{ trigger: "scheduled" }]);
  });

  it("runs the check of the subscriptions before the Full Sync, one at a time per connection", async () => {
    const org = await newOrg();
    const c = await connection(org);
    const full = await job(c, { trigger: "initial", run_after: "2000-01-01T00:03:00Z" });
    const validate = await job(c, {
      kind: "validate",
      trigger: "initial",
      run_after: "2000-01-01T00:00:00Z",
    });
    expect((await claim(org))?.id).toBe(validate.id);
    // The Full Sync waits as long as the check runs, however many workers ask.
    expect(await Promise.all([claim(org, "w1"), claim(org, "w2")])).toEqual([null, null]);
    // A busy connection does not hold up another one, even with less urgent work.
    const elsewhere = await job(await connection(org), { priority: 5 });
    expect((await claim(org))?.id).toBe(elsewhere.id);
    await end(validate.id);
    expect((await claim(org))?.id).toBe(full.id);
  });

  it("gives each job to one worker when many ask at the same time", async () => {
    const org = await newOrg();
    const jobs = [];
    for (let i = 0; i < 6; i++) {
      const c = await connection(org);
      jobs.push(await job(c, { kind: "validate" }), await job(c, { kind: "full" }));
    }
    const taken: { id: string; connection_id: string }[] = [];
    for (let round = 0; round < 40 && taken.length < jobs.length; round++) {
      const got = (
        await Promise.all(Array.from({ length: 8 }, (_, i) => claim(org, `w${i}`)))
      ).filter((j) => j !== null);
      // Never two of one connection side by side.
      expect(new Set(got.map((j) => j.connection_id)).size).toBe(got.length);
      taken.push(...got);
      for (const j of got) await end(j.id);
    }
    expect(taken.map((j) => j.id).sort()).toEqual(jobs.map((j) => j.id).sort());
    for (const j of jobs) expect(await jobById(j.id)).toMatchObject({ attempts: 1 });
  });

  it("asking twice for the same synchronization gives one job", async () => {
    const org = await createOrg(owner, `Dev Worker Twice ${randomUUID().slice(0, 6)}`);
    orgs.add(org);
    const c = await connection(org);
    const ask = () =>
      owner.client.rpc("request_sync", { p_connection_id: c.connectionId, p_kind: "full" });
    const [first, second] = [await ask(), await ask()];
    expect(first.error).toBeNull();
    expect(second.data).toBe(first.data);
    expect((await claim(org))?.id).toBe(first.data);
    // And while it runs.
    expect((await ask()).data).toBe(first.data);
    expect(await claim(org)).toBeNull();
  });

  it("runs a job end to end, retries what was temporary, and queues nothing elsewhere", async () => {
    const org = await newOrg();
    const c = await connection(org, { status: "pending" });
    const initial = await job(c, { trigger: "initial" });
    setSubscription(randomUUID());
    const reader = new ScriptedReader();
    reader.graph = [vm("vm-dev")];
    reader.costs = new AzureThrottledError(429, 60);

    expect(await work(org, reader)).toMatchObject({
      jobId: initial.id,
      recorded: true,
      outcome: { status: "partial" },
    });
    const retry = (await db.from("sync_jobs").select("*").eq("follow_up_of", initial.id).single())
      .data!;
    expect(retry).toMatchObject({ organization_id: org, kind: "costs", trigger: "retry" });
    expect(await work(org, reader)).toBeNull();

    await db.from("sync_jobs").update({ run_after: PAST }).eq("id", retry.id);
    reader.costs = [];
    expect((await work(org, reader))?.jobId).toBe(retry.id);
    const scheduled = await db.from("sync_jobs").select("id").eq("trigger", "scheduled");
    const before = scheduled.data!.length;
    await runOrganizationMaintenance(sql, org);
    expect((await db.from("sync_jobs").select("id").eq("trigger", "scheduled")).data).toHaveLength(
      before,
    );
  });

  it("recovers and retries only its own organization's jobs", async () => {
    const org = await newOrg();
    const mine = await connection(org);
    const foreign = await connection(await newOrg());
    const stale = {
      status: "running",
      attempts: 1,
      locked_by: "dead",
      locked_at: PAST,
      heartbeat_at: PAST,
    };
    const staleMine = await job(mine, stale);
    const staleForeign = await job(foreign, stale);
    const owed = {
      kind: "costs",
      status: "partial",
      finished_at: new Date().toISOString(),
      follow_up_capabilities: ["costs"],
      follow_up_state: "pending",
    };
    const owedMine = await job(await connection(org), owed);
    const owedForeign = await job(foreign, owed);

    const lines: string[] = [];
    await runOrganizationMaintenance(sql, org, (m) => lines.push(m));
    expect(lines).toEqual(["recovered 1 stopped job(s)", "queued 1 pending retry job(s)"]);
    expect(await jobById(staleMine.id)).toMatchObject({ status: "queued", locked_by: null });
    expect(await jobById(staleForeign.id)).toEqual(staleForeign);
    expect(await jobById(owedMine.id)).toMatchObject({ follow_up_state: "scheduled" });
    expect(await jobById(owedForeign.id)).toEqual(owedForeign);
    const followUps = await db
      .from("sync_jobs")
      .select("organization_id")
      .in("follow_up_of", [owedMine.id, owedForeign.id]);
    expect(followUps.data).toEqual([{ organization_id: org }]);
  });

  it("refuses an organization that is missing, malformed, unknown or a demo, or another database version", async () => {
    const org = await newOrg();
    await expect(resolveOrganizationScope(db, sql, org)).resolves.toMatchObject({
      organizationId: org,
    });
    for (const [id, message] of [
      ["", /missing or malformed/],
      ["not-an-id", /missing or malformed/],
      [randomUUID(), /does not exist/],
    ] as const)
      await expect(resolveOrganizationScope(db, sql, id)).rejects.toThrow(message);
    const demo = await newOrg();
    await sql`update public.organizations set is_demo = true where id = ${demo}`;
    await expect(resolveOrganizationScope(db, sql, demo)).rejects.toThrow(/demo data/);

    // The version check asks for a claim without a scope: with the right version it is refused for
    // the scope, with another one for the version.
    const ask = (contract: number) =>
      sql`select 1 from public.claim_sync_job_scoped('x', null::uuid, ${contract})`.then(
        () => "claimed",
        (e: { code: string }) => e.code,
      );
    expect(await ask(WORKER_CONTRACT)).toBe("22004");
    // The one before it would record a read with limits as a complete one. The one before the relations
    // does not read them and may finish its work on the new database.
    expect(await ask(WORKER_CONTRACT - 1)).toBe("22023");
    expect(await ask(WORKER_CONTRACT - 2)).toBe("22004");
    expect(await ask(WORKER_CONTRACT - 3)).toBe("22023");
  });

  it("allows one worker per organization, shows it, and tells only that one to stop", async () => {
    const [org, second] = [await newOrg(), await newOrg()];
    const [a, b] = [single(), single()];
    try {
      expect((await organizationWorkerStatus(sql, org)).runningSince).toBeNull();
      expect(await holdWorkerLock(a, org)).toBe(true);
      expect(await holdWorkerLock(a, org)).toBe(true);
      expect(await holdWorkerLock(b, org)).toBe(false);
      expect(await holdWorkerLock(b, second)).toBe(true);
      expect((await organizationWorkerStatus(sql, org)).runningSince).toBeInstanceOf(Date);
      await expect(holdWorkerLock(sql, org)).rejects.toThrow(/its own connection/);

      const stopped: string[] = [];
      await listenForStop(a, org, () => stopped.push("first"));
      await listenForStop(b, second, () => stopped.push("second"));
      await requestStop(sql, org);
      await expect.poll(() => stopped).toEqual(["first"]);
    } finally {
      await a.end();
      await b.end();
    }
    // The lock ends with its process.
    await expect
      .poll(async () => (await organizationWorkerStatus(sql, org)).runningSince)
      .toBeNull();
  });

  describe("the command itself", () => {
    const command = (args: string[]) => [
      "node_modules/tsx/dist/cli.mjs",
      "--conditions=react-server",
      "scripts/dev-worker.ts",
      ...args,
    ];
    // The connections below have no stored credential, so every job ends before any sign-in.
    const env = {
      ...process.env,
      NODE_ENV: "development",
      EMAIL_TRANSPORT: "none",
      HTTPS_PROXY: "http://127.0.0.1:9",
      HTTP_PROXY: "http://127.0.0.1:9",
      NO_PROXY: "127.0.0.1,localhost",
    } as NodeJS.ProcessEnv;
    const run = (args: string[]) => {
      const r = spawnSync(process.execPath, command(args), {
        encoding: "utf8",
        timeout: 60_000,
        env,
      });
      return { status: r.status, output: `${r.stdout}\n${r.stderr}` };
    };

    it("works on its own through new clients until it is told to stop", async () => {
      const org = await newOrg();
      const first = await job(await connection(org, { credential: false }), {
        trigger: "initial",
      });
      const child = spawn(process.execPath, command(["start", "--organization", org]), { env });
      let output = "";
      child.stdout.on("data", (d) => (output += d));
      child.stderr.on("data", (d) => (output += d));
      const closed = new Promise<number | null>((r) => child.on("close", r));
      try {
        const done = (id: string) =>
          expect
            .poll(async () => (await jobById(id)).status, { timeout: 40_000, interval: 300 })
            .toBe("failed");
        await done(first.id);
        // A client and connection added while it runs need nothing else.
        const later = await job(await connection(org, { credential: false }));
        await done(later.id);
        expect(await jobById(later.id)).toMatchObject({
          error_summary: "No credential is stored for this connection",
          scoped: false,
        });

        const status = run(["status", "--organization", org]);
        expect(status.output).toMatch(/RUNNING since/);
        expect(status.status).toBe(0);
        const again = run(["start", "--organization", org]);
        expect(again.output).toMatch(/already running/);
        expect(again.status).toBe(2);
        const stop = run(["stop", "--organization", org]);
        expect(stop.output).toMatch(/STOPPED/);
        expect(stop.status).toBe(0);
        expect(await closed).toBe(0);
        expect(output).toMatch(/stopped \(2 job\(s\) processed\)/);
        expect(output).not.toContain(process.env.SUPABASE_SECRET_KEY!);
      } finally {
        child.kill();
      }
      expect(run(["status", "--organization", org]).output).toMatch(/NOT RUNNING/);
    }, 180_000);

    it("refuses an unknown organization", () => {
      const r = run(["start", "--organization", randomUUID()]);
      expect(r.output).toMatch(/refused: The organization does not exist/);
      expect(r.status).toBe(2);
    }, 90_000);
  });
});

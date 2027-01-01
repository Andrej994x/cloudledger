import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { IDENTITY_CAPABILITIES } from "@/lib/domain/directory";
import { WORKER_CONTRACT } from "@/lib/sync/worker";
import { application, group, MockGraph, ref, REQUIRED, user } from "../graph/mock-graph";
import { graphStack, type GraphConn } from "./graph-stack";
import {
  addMember,
  createOrg,
  createTestUser,
  rawDb,
  seedEstate,
  signInAal1,
  verifyTotp,
} from "./helpers";
import { appliedMigrations, changedTables, snapshotTables, type Snapshot } from "./upgrade-helpers";

/**
 * The three migrations of the Identity expansion on a database that already holds a directory read
 * by the earlier worker, its jobs with numbers, notices and queued jobs. Run only through
 * `node scripts/test-stack.mjs upgrade 20261230000200 pnpm exec vitest run --project integration
 * tests/integration/upgrade-graph-expansion.test.ts`; other integration runs skip this file.
 * Synthetic data only.
 */
const PHASE = process.env.UPGRADE_PHASE;
const VERSIONS = ["20261231000100", "20261231000200", "20261231000300"];
const STATE = join(tmpdir(), "cloudledger-upgrade-graph-expansion-state.json");
const TENANT = "e3000000-0000-4000-8000-000000000001";
const APP = "e3a00000-0000-4000-8000-000000000001";
const id = (n: number) => `e3b00000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const LISTS = [
  "directory_users",
  "directory_groups",
  "directory_applications",
  "directory_service_principals",
];

interface State {
  org: string;
  viewer: { email: string; totp: { factorId: string; secret: string } };
  directory: GraphConn;
  readJob: string;
  queued: unknown;
  credentials: unknown;
  snapshot: Snapshot;
}
const sql = rawDb();
const graph = new MockGraph();
const billing = application(id(20), id(120), "Billing", { owners: [ref("user", id(1))] });
const tenant = graph.tenant(TENANT, {
  apps: { [APP]: { secret: "TEST_ONLY", permissions: [...REQUIRED] } },
  users: [user(id(1), "Mila Adams", "one.example")],
  groups: [group(id(10), "Operators", { members: [ref("user", id(1))] })],
  applications: [billing],
  servicePrincipals: [],
});
const { db, client, connect, read, work } = graphStack(sql, graph);
afterAll(() => sql.end());
const plain = (v: unknown) => JSON.parse(JSON.stringify(v)) as unknown;
const queuedJobs = () =>
  sql`select to_jsonb(j) j from public.sync_jobs j where status = 'queued' order by id`.then(plain);
const credentials = () =>
  sql`select to_jsonb(c) c from private.cloud_credentials c order by connection_id`.then(plain);

describe.runIf(PHASE === "seed")("identity expansion upgrade: seed", () => {
  it("holds a directory of the earlier worker, its job and its notices", async () => {
    const applied = await appliedMigrations(sql);
    for (const v of VERSIONS) expect(applied).not.toContain(v);
    const owner = await createTestUser("expansion-upgrade-owner");
    const viewer = await createTestUser("expansion-upgrade-viewer");
    const org = await createOrg(owner, "Expansion upgrade");
    await addMember(org, viewer, "viewer");
    const azure = await seedEstate(org, "Azure client");
    const directory = await connect(org, await client(org, "Directory client"), TENANT, APP);
    const at = new Date(Date.now() - 3_600_000).toISOString();
    const caps = Object.fromEntries(
      LISTS.map((l) => [l, { status: "available", checkedAt: at, lastCompleteAt: at }]),
    );
    await sql`update public.cloud_connections set status = 'active', capabilities = ${sql.json(caps)},
                permission_check = ${sql.json({ checkedAt: at, unclear: ["A permission of Payroll API (not published)"], missing: [] })}
               where id = ${directory.id}`;
    // One application had another name and one more existed when the earlier worker read them.
    for (const [type, objectId, name] of [
      ["user", id(1), "Mila Adams"],
      ["group", id(10), "Operators"],
      ["application", id(20), "Billing, old name"],
      ["application", id(21), "Gone before the upgrade"],
    ] as const)
      await sql`insert into public.directory_objects (organization_id, client_id, connection_id, tenant_id,
                  object_type, object_id, display_name, first_seen_at, last_seen_at)
                values (${org}, ${directory.clientId}, ${directory.id}, ${TENANT}, ${type}, ${objectId}, ${name}, ${at}, ${at})`;
    const { data, error } = await db
      .from("sync_jobs")
      .insert({
        organization_id: org,
        client_id: directory.clientId,
        connection_id: directory.id,
        kind: "identity",
        trigger: "manual",
        status: "succeeded",
        finished_at: at,
        capability_results: Object.fromEntries(
          LISTS.map((l, n) => [l, { status: "available", count: n + 1 }]),
        ),
        stats: { requests_directory_users: 3, ms_directory_users: 250, durationMs: 900 },
      })
      .select("id")
      .single();
    if (error) throw error;
    for (const [category, link] of [
      ["app_credential_expiry", "/identity"],
      ["sync_failed", "/connections"],
    ] as const)
      await sql`insert into public.notifications (organization_id, client_id, user_id, category, title, body, severity, link_path, dedupe_key)
                values (${org}, ${directory.clientId}, ${owner.id}, ${category}, ${"Upgrade " + category}, 'Text', 'medium', ${link}, ${category})`;
    // Jobs that wait and must stay exactly as they are.
    for (const j of [
      { client_id: azure.clientId, connection_id: azure.connectionId, kind: "costs" },
      { client_id: directory.clientId, connection_id: directory.id, kind: "identity" },
    ]) {
      const res = await db.from("sync_jobs").insert({
        organization_id: org,
        trigger: "retry",
        status: "queued",
        run_after: new Date(Date.now() + 86_400_000).toISOString(),
        ...j,
      });
      if (res.error) throw res.error;
    }
    const state: State = {
      org,
      viewer: { email: viewer.email, totp: viewer.totp! },
      directory,
      readJob: data.id,
      queued: await queuedJobs(),
      credentials: await credentials(),
      snapshot: await snapshotTables(sql),
    };
    writeFileSync(STATE, JSON.stringify(state));
  }, 60_000);

  it("the new worker does not start on the earlier database", async () => {
    await expect(sql`select public.claim_sync_job('upgrade', ${WORKER_CONTRACT})`).rejects.toThrow(
      /version|contract/i,
    );
  });
});

describe.runIf(PHASE === "verify")("identity expansion upgrade: verify", () => {
  const s = PHASE === "verify" ? (JSON.parse(readFileSync(STATE, "utf8")) as State) : null!;
  const c = s?.directory;
  const changes = () =>
    sql<{ area: string; action: string; object_id: string }[]>`
      select area, action, object_id from public.directory_changes where connection_id = ${c.id}
       order by area, action`;
  const numbers = () =>
    sql`select capability, returned, requests, duration_ms from public.directory_read_results
         where job_id = ${s.readJob} order by capability`;

  it("moves the numbers of earlier jobs and changes no other row, credential or queued job", async () => {
    expect(await appliedMigrations(sql)).toEqual(expect.arrayContaining(VERSIONS));
    const after = await snapshotTables(sql, s.snapshot.columns);
    expect(changedTables(s.snapshot, after).sort()).toEqual(["cloud_connections", "sync_jobs"]);
    expect(after.digests.sync_jobs!.rows).toBe(s.snapshot.digests.sync_jobs!.rows);
    expect(await credentials()).toEqual(s.credentials);
    expect(await queuedJobs()).toEqual(s.queued);
    expect(plain(await numbers())).toEqual([
      { capability: "directory_applications", returned: 3, requests: null, duration_ms: null },
      { capability: "directory_groups", returned: 2, requests: null, duration_ms: null },
      {
        capability: "directory_service_principals",
        returned: 4,
        requests: null,
        duration_ms: null,
      },
      { capability: "directory_users", returned: 1, requests: 3, duration_ms: 250 },
    ]);
    const [job] = await sql`select status, stats, capability_results -> 'directory_users' u
                              from public.sync_jobs where id = ${s.readJob}`;
    expect(plain(job)).toEqual({
      status: "succeeded",
      stats: { durationMs: 900 },
      u: { status: "available" },
    });
    const [conn] = await sql`select status, permission_check -> 'unclear' u, capabilities
                               from public.cloud_connections where id = ${c.id}`;
    expect(conn).toMatchObject({ status: "active", u: ["A permission of another API"] });
    expect(Object.keys(conn!.capabilities as object).sort()).toEqual([...LISTS].sort());
  });

  it("the numbers are for those who may see the directory, the job for everybody", async () => {
    const seen = async (who: State["viewer"]) => {
      const member = await signInAal1(who);
      await verifyTotp(member, who.totp);
      const jobs = await member.from("sync_jobs").select("id").eq("id", s.readJob);
      const results = await member.from("directory_read_results").select("capability");
      return [jobs.data?.length, results.data?.length];
    };
    expect(await seen(s.viewer)).toEqual([1, 0]);
  });

  it("earlier notices carry the permission they need", async () => {
    const rows = await sql`select category, permission from public.notifications
                            where organization_id = ${s.org} order by category`;
    expect(plain(rows)).toEqual([
      { category: "app_credential_expiry", permission: "identity.view" },
      { category: "sync_failed", permission: "connections.view" },
    ]);
  });

  it("the earlier worker still gets a job", async () => {
    const rollback = new Error("rollback");
    await expect(
      sql.begin(async (tx) => {
        await tx`update public.sync_jobs set run_after = now() - interval '1 minute'
                  where connection_id = ${c.id} and status = 'queued'`;
        const rows = await tx`select kind from public.claim_sync_job('earlier', 5)`;
        expect(rows).toHaveLength(1);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it("the first synchronization fills the new lists without reconnecting and records no change", async () => {
    // The job that waited since before the upgrade is the one that does it.
    const [waiting] = await sql<{ id: string }[]>`
      update public.sync_jobs set run_after = '2000-01-01', priority = 0
       where connection_id = ${c.id} and status = 'queued' returning id`;
    const res = await work(waiting!.id);
    expect(res.outcome.status).toBe("succeeded");
    expect(Object.keys(res.outcome.capabilityResults).sort()).toEqual(
      [...IDENTITY_CAPABILITIES].sort(),
    );
    // The name changed and one application is gone, but no earlier read of this kind can prove when.
    expect(await changes()).toEqual([]);
    const [name] = await sql`select display_name from public.directory_objects
                              where connection_id = ${c.id} and object_id = ${id(20)}`;
    expect(name!.display_name).toBe("Billing");
    const relations = await sql<{ relation: string; n: number }[]>`
      select relation, count(*)::int n from public.directory_links where connection_id = ${c.id}
       group by 1 order by 1`;
    expect(plain(relations)).toEqual([
      { relation: "application_owner", n: 1 },
      { relation: "group_member", n: 1 },
    ]);
    const [notices] = await sql`select count(*)::int n from public.notifications
                                 where organization_id = ${s.org} and category = 'identity_alert'`;
    expect(notices!.n).toBe(0);
    expect(await credentials()).toEqual(s.credentials);
  });

  it("the next one records what is new since then, once", async () => {
    billing.displayName = "Billing, new name";
    tenant.applications.push(application(id(22), id(122), "Added later"));
    await read(c);
    await read(c);
    expect(plain(await changes())).toEqual([
      { area: "object", action: "added", object_id: id(22) },
      { area: "object", action: "changed", object_id: id(20) },
    ]);
    // The application that was gone before the history began is marked, and is no change of it.
    const [gone] =
      await sql`select not_returned_since is not null marked, last_seen_at < missing_since earlier
                               from public.directory_objects
                              where connection_id = ${c.id} and object_id = ${id(21)}`;
    expect(plain(gone)).toEqual({ marked: true, earlier: true });
  });
});

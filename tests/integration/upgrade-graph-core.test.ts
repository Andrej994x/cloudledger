import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { generateDemoDataset } from "@/lib/demo/generate";
import { buildDemoSeedRows, demoSeedPayload } from "@/lib/demo/seed";
import type { Json } from "@/types/database";
import { admin, createOrg, createTestUser, rawDb, seedEstate } from "./helpers";
import {
  appliedMigrations,
  changedTables,
  snapshotTables,
  withoutGraphRows,
  type Snapshot,
} from "./upgrade-helpers";

/**
 * The Microsoft Graph Core migration on a database that already holds data and queued jobs.
 * Run only through `node scripts/test-stack.mjs upgrade 20261224000100 pnpm exec vitest run
 * --project integration tests/integration/upgrade-graph-core.test.ts` (seed, upgrade, verify);
 * other integration runs skip this file. Synthetic data only.
 */
const PHASE = process.env.UPGRADE_PHASE;
const BEFORE = "20261224000100";
const GRAPH = "20261225000100";
const STATE = join(tmpdir(), "cloudledger-upgrade-graph-state.json");

interface State {
  org: string;
  demoOrg: string;
  connectionId: string;
  disabledId: string;
  jobs: string[];
  jobRows: unknown;
  snapshot: Snapshot;
}
const sql = rawDb();
const db = admin();
afterAll(() => sql.end());

/** Every column the jobs had before the upgrade, so any change to a queued job shows. */
async function jobRows(ids: string[]) {
  return sql`select to_jsonb(j) - 'scoped' as job from public.sync_jobs j
              where id = any(${ids}::uuid[]) order by id`;
}

describe.runIf(PHASE === "seed")("Graph Core upgrade: seed before the migration", () => {
  it("holds a demo workspace, an Azure customer and untouched queued jobs", async () => {
    const applied = await appliedMigrations(sql);
    expect(applied).toContain(BEFORE);
    expect(applied).not.toContain(GRAPH);

    const demoOwner = await createTestUser("graph-upgrade-demo");
    const demoOrg = await createOrg(demoOwner, "Graph upgrade demo", true);
    const { data: environments } = await db
      .from("environments")
      .select("id, name")
      .eq("organization_id", demoOrg);
    const seeded = await db.rpc("seed_demo_workspace", {
      p_org: demoOrg,
      p_owner: demoOwner.id,
      p_seed: withoutGraphRows(
        demoSeedPayload(
          buildDemoSeedRows(generateDemoDataset(new Date()), {
            organizationId: demoOrg,
            ownerId: demoOwner.id,
            environments: environments ?? [],
          }),
        ) as unknown as Record<string, unknown>,
      ) as unknown as Json,
    });
    expect(seeded.error).toBeNull();

    const owner = await createTestUser("graph-upgrade-owner");
    const org = await createOrg(owner, "Graph upgrade customer");
    const estate = await seedEstate(org, "Graph upgrade client");
    // A connection disconnected before the upgrade: when is not known and must not be invented.
    const disabled = await seedEstate(org, "Graph upgrade disconnected");
    const off = await db
      .from("cloud_connections")
      .update({ status: "disabled" })
      .eq("id", disabled.connectionId);
    expect(off.error).toBeNull();
    // Jobs as a paused installation holds them: a scheduled full sync, a cost retry and a
    // manual inventory read, one of them already attempted.
    const jobs: string[] = [];
    for (const j of [
      { kind: "full", trigger: "scheduled", attempts: 0 },
      { kind: "costs", trigger: "retry", attempts: 0, retry_capabilities: ["costs"] },
      { kind: "inventory", trigger: "manual", attempts: 1 },
    ]) {
      const { data, error } = await db
        .from("sync_jobs")
        .insert({
          organization_id: org,
          client_id: estate.clientId,
          connection_id: estate.connectionId,
          status: "queued",
          ...j,
        })
        .select("id")
        .single();
      expect(error).toBeNull();
      jobs.push(data!.id);
    }
    // The migration itself, while one of the jobs runs: refused as a whole.
    const migration = readFileSync(
      join("supabase", "migrations", `${GRAPH}_microsoft_graph_core.sql`),
      "utf8",
    );
    await sql`update public.sync_jobs set status = 'running' where id = ${jobs[0]!}`;
    const one = await sql.reserve();
    await expect(one.unsafe(migration)).rejects.toThrow(/a synchronization job is running/);
    await one.unsafe("rollback");
    one.release();
    const [added] = await sql`select to_regclass('public.directory_objects') as t`;
    expect(added).toEqual({ t: null });
    await sql`update public.sync_jobs set status = 'queued' where id = ${jobs[0]!}`;

    const state: State = {
      org,
      demoOrg,
      connectionId: estate.connectionId,
      disabledId: disabled.connectionId,
      jobs,
      jobRows: await jobRows(jobs),
      snapshot: await snapshotTables(sql),
    };
    expect(state.snapshot.digests.resources!.rows).toBeGreaterThan(0);
    writeFileSync(STATE, JSON.stringify(state));
  }, 120_000);
});

describe.runIf(PHASE === "verify")("Graph Core upgrade: verify after the migration", () => {
  const state = () => JSON.parse(readFileSync(STATE, "utf8")) as State;

  it("changes no existing row of any table", async () => {
    expect(await appliedMigrations(sql)).toContain(GRAPH);
    const s = state();
    expect(changedTables(s.snapshot, await snapshotTables(sql, s.snapshot.columns))).toEqual([]);
  });

  it("leaves the queued jobs exactly as they were", async () => {
    const s = state();
    expect(JSON.parse(JSON.stringify(await jobRows(s.jobs)))).toEqual(s.jobRows);
  });

  it("adds empty directory tables and invents nothing about earlier connections", async () => {
    const s = state();
    for (const t of ["directory_objects", "directory_credentials"]) {
      const [r] = await sql.unsafe<{ n: number }[]>(`select count(*)::int as n from public."${t}"`);
      expect([t, r!.n]).toEqual([t, 0]);
    }
    const rows = await sql<
      { disconnected_at: Date | null; permission_check: unknown; shared_application: boolean }[]
    >`
      select disconnected_at, permission_check, shared_application from public.cloud_connections
       where organization_id = ${s.org}`;
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.disconnected_at === null && r.permission_check === null)).toBe(true);
    expect(rows.every((r) => r.shared_application === false)).toBe(true);
    const [days] = await sql<{ d: number }[]>`select private.credential_alert_days(${s.org}) as d`;
    expect(days!.d).toBe(30);
  });

  it("refuses the earlier worker and gives the queued job to the new one", async () => {
    const s = state();
    const old = await db.rpc("claim_sync_job_scoped", {
      p_worker: "old",
      p_connection_id: s.connectionId,
      p_contract: 3,
    });
    expect(old.error?.code).toBe("22023");
    const older = await db.rpc("claim_sync_job", { p_worker: "old", p_contract: 3 });
    expect(older.error?.code).toBe("22023");
    expect(JSON.parse(JSON.stringify(await jobRows(s.jobs)))).toEqual(s.jobRows);
    const claimed = await db.rpc("claim_sync_job", { p_worker: "new", p_contract: 4 });
    expect(claimed.error).toBeNull();
    expect(s.jobs).toContain((claimed.data as { id: string }[])[0]!.id);
  });
});

import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AzureProvider } from "@/lib/cloud/providers/azure/provider";
import { generateDemoDataset } from "@/lib/demo/generate";
import { buildDemoSeedRows, demoSeedPayload } from "@/lib/demo/seed";
import { runSyncJob } from "@/lib/sync/engine";
import type { Json } from "@/types/database";
import { admin, createOrg, createTestUser, rawDb } from "./helpers";
import { ScriptedReader, setSubscription, TENANT, vm } from "./scripted-reader";

/**
 * C1 → C2–C6 upgrade with data preservation (C2–C6 §4). Run only through
 * `node scripts/test-stack.mjs upgrade 20261223000200 pnpm exec vitest run --project integration
 * tests/integration/upgrade-c1-c2c6.test.ts`: the disposable database is recreated at the last
 * C1 migration, seeded here (UPGRADE_PHASE=seed), upgraded with the C2–C6 migration, and checked
 * here again (UPGRADE_PHASE=verify). Other integration runs skip this file.
 */
const PHASE = process.env.UPGRADE_PHASE;
const C1_LAST = "20261223000200";
const C2C6 = "20261224000100";
const STATE = join(tmpdir(), "cloudledger-upgrade-state.json");
const C2_C6_CAPS = [
  "change_history",
  "locks",
  "rbac",
  "cost_forecast",
  "defender_plans",
  "policy",
  "monitor_alerts",
  "backup_items",
  "backup_jobs",
  "patch_assessment",
  "impacted_resources",
  "maintenance",
];
const NEW_TABLES = [
  "provider_records",
  "cost_forecasts",
  "monitor_alerts",
  "monitor_alert_history",
];

interface Snapshot {
  columns: Record<string, string[]>;
  digests: Record<string, { rows: number; md5: string | null }>;
}
interface State {
  demoOrg: string;
  org: string;
  clientId: string;
  connectionId: string;
  queuedJob: string;
  subscription: string;
  snapshot: Snapshot;
}

const sql = rawDb();
const db = admin();

async function migrations() {
  return (
    await sql<{ version: string }[]>`select version from supabase_migrations.schema_migrations`
  ).map((r) => r.version);
}

/** Row count and digest of every public table over the given (C1) columns. */
async function snapshot(columns?: Record<string, string[]>): Promise<Snapshot> {
  const cols =
    columns ??
    Object.fromEntries(
      (
        await sql<{ table_name: string; cols: string[] }[]>`
          select c.table_name, array_agg(c.column_name::text order by c.ordinal_position) as cols
            from information_schema.columns c
            join information_schema.tables t
              on t.table_schema = c.table_schema and t.table_name = c.table_name
           where c.table_schema = 'public' and t.table_type = 'BASE TABLE'
           group by c.table_name`
      ).map((r) => [r.table_name, r.cols]),
    );
  const digests: Snapshot["digests"] = {};
  for (const [table, list] of Object.entries(cols)) {
    const select = list.map((c) => `"${c}"`).join(", ");
    const [r] = await sql.unsafe<{ rows: number; md5: string | null }[]>(
      `select count(*)::int as rows, md5(string_agg(j, '|' order by j)) as md5
         from (select row(${select})::text as j from public."${table}") x`,
    );
    digests[table] = r!;
  }
  return { columns: cols, digests };
}

describe.runIf(PHASE === "seed")("upgrade: seed at the last C1 migration", () => {
  it("creates C1 data: a full demo workspace and a customer connection with a queued job", async () => {
    const applied = await migrations();
    expect(applied).toContain(C1_LAST);
    expect(applied).not.toContain(C2C6);

    // A demo workspace written by the C1 seed function (rows of the C2–C6 tables in the
    // payload are ignored by it; C2–C6 capability states are removed to keep it C1-shaped).
    const demoOwner = await createTestUser("upgrade-demo");
    const demoOrg = await createOrg(demoOwner, "Upgrade demo", true);
    const { data: environments } = await db
      .from("environments")
      .select("id, name")
      .eq("organization_id", demoOrg);
    const payload = demoSeedPayload(
      buildDemoSeedRows(generateDemoDataset(new Date()), {
        organizationId: demoOrg,
        ownerId: demoOwner.id,
        environments: environments ?? [],
      }),
    ) as unknown as Record<string, unknown>;
    for (const c of payload.cloud_connections as { capabilities: Record<string, unknown> }[])
      for (const cap of C2_C6_CAPS) delete c.capabilities[cap];
    // C2–C6 notification categories did not exist in C1.
    for (const key of ["notification_preferences", "notifications"])
      payload[key] = (payload[key] as { category?: string }[]).filter(
        (r) => r.category !== "monitor_alert",
      );
    const seeded = await db.rpc("seed_demo_workspace", {
      p_org: demoOrg,
      p_owner: demoOwner.id,
      p_seed: payload as unknown as Json,
    });
    expect(seeded.error).toBeNull();

    // A customer organization with one Azure connection, a C1 capability state and a job
    // queued by C1 (protected: it must stay queued through the upgrade).
    const owner = await createTestUser("upgrade-owner");
    const org = await createOrg(owner, "Upgrade customer");
    const client = await db
      .from("clients")
      .insert({ organization_id: org, name: "Upgrade client" })
      .select("id")
      .single();
    const subscription = "20000000-0000-4000-8000-000000000002";
    const connection = await db
      .from("cloud_connections")
      .insert({
        organization_id: org,
        client_id: client.data!.id,
        provider: "azure",
        display_name: "Upgrade connection",
        auth_method: "service_principal",
        external_tenant_id: TENANT,
        application_id: "30000000-0000-4000-8000-000000000003",
        status: "active",
        capabilities: {
          inventory: { status: "available", source: "sync", checkedAt: new Date().toISOString() },
        },
      })
      .select("id")
      .single();
    expect(connection.error).toBeNull();
    const job = await db
      .from("sync_jobs")
      .insert({
        organization_id: org,
        client_id: client.data!.id,
        connection_id: connection.data!.id,
        kind: "full",
        trigger: "scheduled",
        status: "queued",
      })
      .select("id")
      .single();
    expect(job.error).toBeNull();

    const snap = await snapshot();
    expect(snap.digests.resources!.rows).toBeGreaterThan(0);
    expect(snap.digests.cost_records!.rows).toBeGreaterThan(0);
    const state: State = {
      demoOrg,
      org,
      clientId: client.data!.id,
      connectionId: connection.data!.id,
      queuedJob: job.data!.id,
      subscription,
      snapshot: snap,
    };
    writeFileSync(STATE, JSON.stringify(state));
    await sql.end();
  }, 120_000);
});

describe.runIf(PHASE === "verify")("upgrade: verify after the C2–C6 migration", () => {
  const state = () => JSON.parse(readFileSync(STATE, "utf8")) as State;

  it("applies only additively: every C1 row of every table is unchanged", async () => {
    expect(await migrations()).toContain(C2C6);
    const s = state();
    const after = await snapshot(s.snapshot.columns);
    const changed = Object.keys(s.snapshot.digests).filter(
      (t) =>
        after.digests[t]!.rows !== s.snapshot.digests[t]!.rows ||
        after.digests[t]!.md5 !== s.snapshot.digests[t]!.md5,
    );
    expect(changed).toEqual([]);
  });

  it("adds the C2–C6 tables empty, the capabilities, and keeps the queued C1 job", async () => {
    const s = state();
    for (const t of NEW_TABLES) {
      const [r] = await sql.unsafe<{ n: number }[]>(`select count(*)::int as n from public."${t}"`);
      expect([t, r!.n]).toEqual([t, 0]);
    }
    const caps = await sql<{ c: string[] }[]>`select private.all_capabilities() as c`;
    expect(caps[0]!.c).toEqual(expect.arrayContaining(C2_C6_CAPS));
    expect(caps[0]!.c).toHaveLength(21);
    const [job] = await sql<{ status: string }[]>`
      select status from public.sync_jobs where id = ${s.queuedJob}`;
    expect(job!.status).toBe("queued");
  });

  it("the upgraded connection's next Full Sync reads the new capabilities; other data stays", async () => {
    const s = state();
    setSubscription(s.subscription);
    const reader = new ScriptedReader();
    reader.graph = [vm("vm-upgrade")];
    // The job C1 queued is the one that runs (claimed as a worker would).
    const claimed = await db
      .from("sync_jobs")
      .update({ status: "running", attempts: 1, started_at: new Date().toISOString() })
      .eq("id", s.queuedJob)
      .select("*")
      .single();
    expect(claimed.error).toBeNull();
    const demo = async (t: string) =>
      (
        await sql.unsafe<{ md5: string | null }[]>(
          `select md5(string_agg(row(x.*)::text, '|' order by row(x.*)::text)) as md5
             from public."${t}" x where organization_id = $1`,
          [s.demoOrg],
        )
      )[0]!.md5;
    const demoTables = ["resources", "cost_records", "security_findings", "recommendations"];
    const before = await Promise.all(demoTables.map(demo));
    const outcome = await runSyncJob(claimed.data!, { db, provider: new AzureProvider(reader) });
    for (const cap of C2_C6_CAPS)
      expect([cap, outcome.capabilityResults[cap]?.status]).toEqual([cap, "succeeded"]);
    const { data: conn } = await db
      .from("cloud_connections")
      .select("capabilities")
      .eq("id", s.connectionId)
      .single();
    const capsAfter = conn!.capabilities as Record<string, { status: string }>;
    for (const cap of C2_C6_CAPS) expect([cap, capsAfter[cap]?.status]).toEqual([cap, "available"]);
    // The demo workspace (another organization) is untouched by the sync.
    expect(await Promise.all(demoTables.map(demo))).toEqual(before);
    expect(before.every((x) => x !== null)).toBe(true);
    await sql.end();
  }, 120_000);
});

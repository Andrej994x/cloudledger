import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { announceExpiringCredentials, runRetention } from "@/lib/sync/retention";
import { runMaintenance } from "@/lib/sync/worker";
import {
  addMember,
  admin,
  createOrg,
  createTestUser,
  rawDb,
  seedEstate,
  signInAal1,
  storeFixtureCredential,
  verifyTotp,
} from "./helpers";
import { appliedMigrations, changedTables, snapshotTables, type Snapshot } from "./upgrade-helpers";

/**
 * Audit log access (C-03) and retention per organization (C-06) on a database that already holds
 * entries, directories, credentials and queued jobs. Run only through `node scripts/test-stack.mjs
 * upgrade 20261226000100 pnpm exec vitest run --project integration
 * tests/integration/upgrade-graph-audit.test.ts`; other integration runs skip this file. Synthetic
 * data only.
 */
const PHASE = process.env.UPGRADE_PHASE;
const VERSIONS = ["20261230000100", "20261230000200"];
const STATE = join(tmpdir(), "cloudledger-upgrade-graph-audit-state.json");

interface State {
  email: string;
  totp: { factorId: string; secret: string };
  org: string;
  other: string;
  clientId: string;
  directoryId: string;
  jobs: unknown;
  credentials: unknown;
  snapshot: Snapshot;
}
const sql = rawDb();
const db = admin();
afterAll(() => sql.end());
const plain = (v: unknown) => JSON.parse(JSON.stringify(v)) as unknown;
const jobs = () => sql`select to_jsonb(j) as j from public.sync_jobs j order by id`.then(plain);
const credentials = () =>
  sql`select to_jsonb(c) as c from private.cloud_credentials c order by connection_id`.then(plain);
const oldMetrics = (org: string) =>
  sql<{ n: number }[]>`select count(*)::int n from public.metric_records
                        where organization_id = ${org} and bucket_start < now() - interval '400 days'`;

describe.runIf(PHASE === "seed")("graph audit upgrade: seed", () => {
  it("holds entries of two clients, a directory, old data and queued jobs", async () => {
    const applied = await appliedMigrations(sql);
    for (const v of VERSIONS) expect(applied).not.toContain(v);
    const owner = await createTestUser("audit-upgrade-owner");
    const limited = await createTestUser("audit-upgrade-limited");
    const org = await createOrg(owner, "Audit upgrade customer");
    const other = await createOrg(owner, "Audit upgrade, another customer");
    const [mine, second, third] = [
      await seedEstate(org, "Client one"),
      await seedEstate(org, "Client two"),
      await seedEstate(other, "Client three"),
    ];
    await addMember(org, limited, "admin", "restricted", [mine.clientId]);
    const directory = await db
      .from("cloud_connections")
      .insert({
        organization_id: org,
        client_id: mine.clientId,
        provider: "microsoft_graph",
        display_name: "Organization directory",
        auth_method: "service_principal",
        external_tenant_id: randomUUID(),
        application_id: randomUUID(),
        status: "active",
        credential_expires_at: new Date(Date.now() + 3 * 86_400_000).toISOString(),
      })
      .select("id, external_tenant_id")
      .single();
    if (directory.error) throw directory.error;
    const directoryId = directory.data.id;
    await storeFixtureCredential(org, directoryId);
    await sql`insert into public.directory_objects (organization_id, client_id, connection_id, tenant_id,
                object_type, object_id, display_name, first_seen_at, last_seen_at, not_returned_since)
              select ${org}, ${mine.clientId}, ${directoryId}, ${directory.data.external_tenant_id}, 'application',
                     'object-' || n, 'App ' || n, now(), now(), case when n = 1 then now() - interval '31 days' end
                from generate_series(1, 3) n`;
    for (const [o, e] of [
      [org, mine],
      [other, third],
    ] as const)
      await sql`insert into public.metric_records (organization_id, client_id, resource_id, metric,
                  aggregation, granularity, bucket_start, value)
                select ${o}, ${e.clientId}, ${e.resourceId}, 'cpu_percent', 'average', 'P1D',
                       now() - interval '500 days' - make_interval(mins => n), 1 from generate_series(1, 5) n`;
    for (const c of [mine.clientId, second.clientId, null])
      await sql`insert into public.audit_logs (organization_id, actor_label, action, target_type, client_id, metadata)
                values (${org}, 'Synthetic actor', 'upgrade.entry', 'connection', ${c}, '{}')`;
    for (const j of [
      { connection_id: mine.connectionId, kind: "costs", trigger: "retry" },
      { connection_id: directoryId, kind: "identity", trigger: "scheduled" },
    ]) {
      const { error } = await db.from("sync_jobs").insert({
        organization_id: org,
        client_id: mine.clientId,
        status: "queued",
        run_after: new Date(Date.now() + 86_400_000).toISOString(),
        ...j,
      });
      if (error) throw error;
    }
    const seen = await signInAal1({ email: limited.email });
    await verifyTotp(seen, limited.totp!);
    const before = await seen.from("audit_logs").select("client_id").eq("action", "upgrade.entry");
    // The defect, as it is on the database before the migration.
    expect(before.data).toHaveLength(3);
    const state: State = {
      email: limited.email,
      totp: limited.totp!,
      org,
      other,
      clientId: mine.clientId,
      directoryId,
      jobs: await jobs(),
      credentials: await credentials(),
      snapshot: await snapshotTables(sql),
    };
    writeFileSync(STATE, JSON.stringify(state));
  }, 60_000);

  it("the new worker works on the earlier database", async () => {
    const s = JSON.parse(readFileSync(STATE, "utf8")) as State;
    const log = vi.fn();
    await announceExpiringCredentials(db, log);
    await runRetention(db, log);
    expect(log.mock.calls.flat().filter((m) => /failed/.test(m))).toEqual([]);
    expect((await oldMetrics(s.other))[0]!.n).toBe(0);
    // Old data once more, for the migrated database, and a new measurement.
    await sql`insert into public.metric_records (organization_id, client_id, resource_id, metric,
                aggregation, granularity, bucket_start, value)
              select r.organization_id, r.client_id, r.id, 'cpu_percent', 'average', 'P1D',
                     now() - interval '500 days', 1 from public.resources r
               where r.organization_id in (${s.org}, ${s.other})`;
    writeFileSync(STATE, JSON.stringify({ ...s, snapshot: await snapshotTables(sql) }));
  }, 60_000);
});

describe.runIf(PHASE === "verify")("graph audit upgrade: verify", () => {
  const s = PHASE === "verify" ? (JSON.parse(readFileSync(STATE, "utf8")) as State) : null!;

  it("changes no row, credential or job", async () => {
    expect(await appliedMigrations(sql)).toEqual(expect.arrayContaining(VERSIONS));
    expect(changedTables(s.snapshot, await snapshotTables(sql, s.snapshot.columns))).toEqual([]);
    expect(await credentials()).toEqual(s.credentials);
    expect(await jobs()).toEqual(s.jobs);
  });

  it("the limited member now reads the entries of the own client only", async () => {
    const member = await signInAal1({ email: s.email });
    await verifyTotp(member, s.totp);
    const { data } = await member
      .from("audit_logs")
      .select("client_id")
      .eq("action", "upgrade.entry");
    expect(data).toEqual([{ client_id: s.clientId }]);
  });

  it("the earlier worker's functions still work, for all organizations at once", async () => {
    const rollback = new Error("rollback");
    await expect(
      sql.begin(async (tx) => {
        await tx`select public.apply_retention()`;
        await tx`select public.notify_expiring_credentials()`;
        const [left] = await tx<{ n: number }[]>`
          select count(*)::int n from public.metric_records where bucket_start < now() - interval '400 days'`;
        expect(left!.n).toBe(0);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it("the worker deletes what is due per organization and leaves the jobs alone", async () => {
    const log = vi.fn();
    await runMaintenance(db, log);
    expect(log.mock.calls.flat().filter((m) => /failed/.test(m))).toEqual([]);
    for (const org of [s.org, s.other]) expect((await oldMetrics(org))[0]!.n).toBe(0);
    const left = await sql<{ object_id: string }[]>`
      select object_id from public.directory_objects where connection_id = ${s.directoryId} order by 1`;
    expect(left.map((r) => r.object_id)).toEqual(["object-2", "object-3"]);
    const queued = (await sql`select id, status from public.sync_jobs order by id`) as unknown as {
      id: string;
      status: string;
    }[];
    for (const { j } of s.jobs as { j: { id: string; status: string } }[])
      expect(queued.find((q) => q.id === j.id)?.status).toBe(j.status);
    expect(await credentials()).toEqual(s.credentials);
  });
});

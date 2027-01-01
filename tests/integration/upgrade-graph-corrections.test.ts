import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { WORKER_CONTRACT } from "@/lib/sync/worker";
import { group, MockGraph, ref, REQUIRED, user } from "../graph/mock-graph";
import { graphStack, type GraphConn } from "./graph-stack";
import { createOrg, createTestUser, rawDb } from "./helpers";
import { appliedMigrations, changedTables, snapshotTables, type Snapshot } from "./upgrade-helpers";

/**
 * The corrections after the first real reads, on a database whose worker recorded group members with
 * limits as a complete read (D1). Run only through `node scripts/test-stack.mjs upgrade 20261231000300
 * pnpm exec vitest run --project integration tests/integration/upgrade-graph-corrections.test.ts`;
 * other integration runs skip this file. Synthetic data only.
 */
const PHASE = process.env.UPGRADE_PHASE;
const VERSION = "20270101000100";
const STATE = join(tmpdir(), "cloudledger-upgrade-graph-corrections-state.json");
const APP = "e4a00000-0000-4000-8000-000000000001";
const tenantId = (n: number) => `e4000000-0000-4000-8000-00000000000${n}`;
const id = (n: number) => `e4b00000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const CAP = "directory_group_members";

interface State {
  org: string;
  limited: GraphConn;
  whole: GraphConn;
  later: GraphConn;
  failed: GraphConn;
  at: string;
  before: Record<string, Record<string, unknown>>;
  queued: unknown;
  credentials: unknown;
  snapshot: Snapshot;
}
const sql = rawDb();
const graph = new MockGraph();
for (const n of [1, 2, 3, 4])
  graph.tenant(tenantId(n), {
    apps: { [APP]: { secret: "TEST_ONLY", permissions: [...REQUIRED] } },
    users: [user(id(1), "Mila Adams", "one.example")],
    groups: [group(id(10), "Operators", { members: [ref("user", id(1))] })],
    applications: [],
    servicePrincipals: [],
  });
const { db, client, connect, read, caps, queue } = graphStack(sql, graph);
afterAll(() => sql.end());
const plain = (v: unknown) => JSON.parse(JSON.stringify(v)) as unknown;
const queuedJobs = () =>
  sql`select to_jsonb(j) j from public.sync_jobs j where status = 'queued' order by id`.then(plain);
const credentials = () =>
  sql`select to_jsonb(c) c from private.cloud_credentials c order by connection_id`.then(plain);

describe.runIf(PHASE === "seed")("graph corrections upgrade: seed", () => {
  it("holds directories as the worker before the corrections left them", async () => {
    expect(await appliedMigrations(sql)).not.toContain(VERSION);
    const owner = await createTestUser("corrections-upgrade-owner");
    const org = await createOrg(owner, "Corrections upgrade");
    const at = new Date(Date.now() - 3_600_000).toISOString();
    const earlier = new Date(Date.now() - 90_000_000).toISOString();
    const directory = async (
      n: number,
      state: object,
      reads: [object: string, state: string, reason: string | null, completeAt: string | null][],
    ) => {
      const c = await connect(org, await client(org, `Client ${n}`), tenantId(n), APP);
      const others = Object.fromEntries(
        ["directory_users", "directory_groups", "directory_application_owners"].map((l) => [
          l,
          { status: "available", checkedAt: at, lastCompleteAt: at },
        ]),
      );
      await sql`update public.cloud_connections set status = 'active',
                  capabilities = ${sql.json({ ...others, [CAP]: state } as never)} where id = ${c.id}`;
      for (const [objectId, readState, reason, completeAt] of reads) {
        await sql`insert into public.directory_objects (organization_id, client_id, connection_id, tenant_id,
                    object_type, object_id, display_name, first_seen_at, last_seen_at)
                  values (${org}, ${c.clientId}, ${c.id}, ${c.tenant}, 'group', ${objectId}, 'Group', ${earlier}, ${at})`;
        await sql`insert into public.directory_link_reads (organization_id, client_id, connection_id, relation,
                    object_type, object_id, state, reason, links, read_at, listed_at, complete_at, checked_at)
                  values (${org}, ${c.clientId}, ${c.id}, 'group_member', 'group', ${objectId}, ${readState},
                    ${reason}, 0, ${readState === "not_read" ? null : at},
                    ${reason === "service_principals_not_listed" || !reason ? at : null}, ${completeAt}, ${at})`;
      }
      return c;
    };
    const done = { status: "available", checkedAt: at, lastCompleteAt: at };
    // Every group had a limit, and the connection said "Read completely" (seen in two directories).
    const limited = await directory(1, done, [
      [id(10), "partial", "visibility_unknown", null],
      [id(11), "partial", "service_principals_not_listed", null],
      [id(12), "not_read", "too_many", null],
    ]);
    const whole = await directory(2, done, [[id(10), "complete", null, at]]);
    // The date is of a read that was complete; the later one failed for a group that has a limit now.
    const later = await directory(
      3,
      { status: "partial", checkedAt: at, lastCompleteAt: earlier, message: "No answer" },
      [[id(10), "partial", "service_principals_not_listed", earlier]],
    );
    // A failure after a read with limits: the failure stays, the date becomes that of a read with limits.
    const failed = await directory(
      4,
      { status: "error", checkedAt: at, lastCompleteAt: earlier, message: "HTTP 503" },
      [[id(10), "partial", "service_principals_not_listed", null]],
    );
    await queue(limited, { run_after: new Date(Date.now() + 86_400_000).toISOString() });
    const before = Object.fromEntries(
      await Promise.all(
        [limited, whole, later, failed].map(
          async (c) => [c.id, await caps(c)] as [string, Record<string, unknown>],
        ),
      ),
    );
    const state: State = {
      org,
      limited,
      whole,
      later,
      failed,
      at,
      before,
      queued: await queuedJobs(),
      credentials: await credentials(),
      snapshot: await snapshotTables(sql),
    };
    writeFileSync(STATE, JSON.stringify(state));
  }, 60_000);

  it("the new worker does not start on the earlier database", async () => {
    await expect(sql`select public.claim_sync_job('upgrade', ${WORKER_CONTRACT})`).rejects.toThrow(
      /contract/i,
    );
  });
});

describe.runIf(PHASE === "verify")("graph corrections upgrade: verify", () => {
  const s = PHASE === "verify" ? (JSON.parse(readFileSync(STATE, "utf8")) as State) : null!;

  it("only the state of reads with limits changes; no object, job, notice or credential does", async () => {
    expect(await appliedMigrations(sql)).toContain(VERSION);
    const after = await snapshotTables(sql, s.snapshot.columns);
    expect(changedTables(s.snapshot, after)).toEqual(["cloud_connections"]);
    expect(await credentials()).toEqual(s.credentials);
    expect(await queuedJobs()).toEqual(s.queued);
    for (const c of [s.whole, s.later]) expect(await caps(c)).toEqual(s.before[c.id]);
  });

  it("a read with limits is not a complete one any more, without a new read", async () => {
    const state = await caps(s.limited);
    expect(state).toEqual({
      ...s.before[s.limited.id],
      [CAP]: {
        status: "partial",
        checkedAt: s.at,
        limitedAt: s.at,
      },
    });
    const failed = s.before[s.failed.id]![CAP] as Record<string, unknown>;
    expect((await caps(s.failed))[CAP]).toEqual({
      status: "error",
      checkedAt: s.at,
      message: "HTTP 503",
      limitedAt: failed.lastCompleteAt,
    });
  });

  it("the worker that called such a read complete gets no job", async () => {
    await expect(
      sql`select public.claim_sync_job('earlier', ${WORKER_CONTRACT - 1})`,
    ).rejects.toThrow(/contract/i);
  });

  it("the next synchronization says it by itself and records no change", async () => {
    await db.from("sync_jobs").update({ status: "cancelled" }).eq("connection_id", s.limited.id);
    expect((await read(s.limited)).outcome.status).toBe("succeeded");
    const { [CAP]: state } = await caps(s.limited);
    expect(state).toMatchObject({ status: "partial" });
    expect(state!.limitedAt).toBe(state!.checkedAt);
    expect(state!.lastCompleteAt).toBeUndefined();
    const [n] = await sql<{ n: number }[]>`
      select count(*)::int n from public.directory_changes where organization_id = ${s.org} and area <> 'object'`;
    expect(n!.n).toBe(0);
  });
});

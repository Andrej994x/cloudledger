import { createHash, randomBytes, randomUUID } from "node:crypto";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Json } from "@/types/database";
import {
  addMember,
  admin,
  createOrg,
  createTestUser,
  rawDb,
  seedEstate,
  type TestUser,
} from "./helpers";

/**
 * Remediation B1-W4 regression tests: owner-count serialization (F-10), validated settings
 * with per-tenant maintenance isolation (F-22) and rate-limited invitation failures (F-21).
 */

const db = admin();
let sql: postgres.Sql;

beforeAll(() => {
  sql = rawDb();
});
afterAll(async () => {
  await sql?.end();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function ownersOf(orgId: string) {
  const { data, error } = await db
    .from("organization_members")
    .select("user_id")
    .eq("organization_id", orgId)
    .eq("role", "owner");
  if (error) throw error;
  return (data ?? []).map((r) => r.user_id);
}

describe("F-10: an organization never loses its last owner to a race", () => {
  async function twoOwners(label: string) {
    const a = await createTestUser(`${label}-a`);
    const b = await createTestUser(`${label}-b`);
    const org = await createOrg(a, `Race ${label}`);
    await addMember(org, b, "owner");
    return { a, b, org };
  }

  /**
   * Runs `first` in a transaction that stays open, then starts `second` on another
   * connection. Returns whether `second` was still blocked while `first` held its
   * transaction, and the outcome of `second` once `first` committed.
   */
  async function interleave(
    first: (tx: postgres.TransactionSql) => Promise<unknown>,
    second: string,
  ) {
    let release!: () => void;
    const hold = new Promise<void>((r) => (release = r));
    let ready!: () => void;
    const firstDone = new Promise<void>((r) => (ready = r));
    const t1 = sql.begin(async (tx) => {
      await first(tx);
      ready();
      await hold;
    });
    await firstDone;
    const t2 = sql.unsafe(second).then(
      () => ({ ok: true as const }),
      (e: { code?: string }) => ({ ok: false as const, code: e.code }),
    );
    const early = await Promise.race([t2, sleep(750).then(() => "blocked" as const)]);
    release();
    await t1;
    return { early, result: await t2 };
  }

  it("concurrent removal of both owners: the second waits, then is refused", async () => {
    const { a, b, org } = await twoOwners("del");
    const { early, result } = await interleave(
      (tx) => tx`delete from public.organization_members
                 where organization_id = ${org} and user_id = ${a.id}`,
      `delete from public.organization_members where organization_id = '${org}' and user_id = '${b.id}'`,
    );
    expect(early).toBe("blocked");
    expect(result).toEqual({ ok: false, code: "23514" });
    expect(await ownersOf(org)).toEqual([b.id]);
  });

  it("concurrent demotion and removal: the organization keeps an owner", async () => {
    const { a, b, org } = await twoOwners("demote");
    const { early, result } = await interleave(
      (tx) => tx`update public.organization_members set role = 'admin'
                 where organization_id = ${org} and user_id = ${a.id}`,
      `delete from public.organization_members where organization_id = '${org}' and user_id = '${b.id}'`,
    );
    expect(early).toBe("blocked");
    expect(result).toEqual({ ok: false, code: "23514" });
    expect(await ownersOf(org)).toEqual([b.id]);
  });

  it("two owners leaving at the same time through the API leave exactly one owner", async () => {
    const { a, b, org } = await twoOwners("api");
    const leave = (u: TestUser) =>
      u.client
        .from("organization_members")
        .delete()
        .eq("organization_id", org)
        .eq("user_id", u.id)
        .select("user_id");
    const results = await Promise.all([leave(a), leave(b)]);
    const succeeded = results.filter((r) => !r.error && r.data?.length === 1);
    expect(succeeded).toHaveLength(1);
    expect(results.find((r) => r.error)?.error?.code).toBe("23514");
    expect(await ownersOf(org)).toHaveLength(1);
  });

  it("removing one of two owners without contention still works", async () => {
    const { a, b, org } = await twoOwners("plain");
    const res = await a.client
      .from("organization_members")
      .delete()
      .eq("organization_id", org)
      .eq("user_id", b.id)
      .select("user_id");
    expect(res.error).toBeNull();
    expect(await ownersOf(org)).toEqual([a.id]);
  });
});

describe("F-22: organization settings are validated and maintenance is isolated per tenant", () => {
  const valid = {
    sync_interval_hours: 24,
    stale_after_hours: 48,
    retention_days: { metrics: 30, changes: 180, sync_events: 30, notifications: 90 },
  };
  let owner: TestUser;
  let org: string;

  beforeAll(async () => {
    owner = await createTestUser("settings-owner");
    org = await createOrg(owner, "Settings Org");
  });

  it.each([
    ["a numeric string", { ...valid, sync_interval_hours: "24" }],
    ["a negative interval", { ...valid, sync_interval_hours: -1 }],
    ["an oversized interval", { ...valid, sync_interval_hours: 1_000_000_000 }],
    ["a fractional interval", { ...valid, sync_interval_hours: 1.5 }],
    ["staleness not above the interval", { ...valid, stale_after_hours: 24 }],
    ["a text retention", { ...valid, retention_days: { ...valid.retention_days, metrics: "x" } }],
    [
      "a retention below its minimum",
      { ...valid, retention_days: { ...valid.retention_days, changes: 1 } },
    ],
    [
      "a retention above its maximum",
      { ...valid, retention_days: { ...valid.retention_days, metrics: 100_000 } },
    ],
    ["retention that is not an object", { ...valid, retention_days: 30 }],
    [
      "a missing retention period",
      { ...valid, retention_days: { metrics: 30, changes: 180, sync_events: 30 } },
    ],
    ["a missing key", { sync_interval_hours: 24, stale_after_hours: 48 }],
    ["an unknown key", { ...valid, extra: 1 }],
    ["an array", [1, 2, 3]],
  ])("rejects %s", async (_name, settings) => {
    const res = await owner.client
      .from("organizations")
      .update({ settings: settings as NonNullable<Json> })
      .eq("id", org)
      .select("id");
    expect(res.error?.code).toBe("23514");
  });

  it("accepts valid settings within the documented bounds", async () => {
    const next = {
      sync_interval_hours: 168,
      stale_after_hours: 336,
      retention_days: { metrics: 400, changes: 30, sync_events: 7, notifications: 365 },
    };
    const res = await owner.client
      .from("organizations")
      .update({ settings: next })
      .eq("id", org)
      .select("settings")
      .single();
    expect(res.error).toBeNull();
    expect(res.data!.settings).toEqual(next);
  });

  it("a tenant with unreadable settings cannot block retention or scheduling for others", async () => {
    const goodOwner = await createTestUser("maint-good");
    const badOwner = await createTestUser("maint-bad");
    const goodOrg = await createOrg(goodOwner, "Maintenance Good");
    const badOrg = await createOrg(badOwner, "Maintenance Bad");
    const good = await seedEstate(goodOrg, "Good");
    const bad = await seedEstate(badOrg, "Bad");
    const rollback = new Error("rollback");

    // Everything below runs in one transaction that is rolled back. Dropping the constraint
    // inside it reproduces a pre-existing malformed row (e.g. written before this fix).
    await expect(
      sql.begin(async (tx) => {
        await tx`alter table public.organizations drop constraint organizations_settings_valid`;
        await tx`update public.organizations
                 set settings = ${tx.json({
                   sync_interval_hours: "every day",
                   retention_days: { metrics: "forever" },
                 })}
                 where id = ${badOrg}`;
        for (const [o, f] of [
          [goodOrg, good],
          [badOrg, bad],
        ] as const) {
          await tx`insert into public.metric_records
                     (organization_id, client_id, resource_id, metric, aggregation, granularity, bucket_start, value)
                   values (${o}, ${f.clientId}, ${f.resourceId}, 'cpu_percent', 'average', 'P1D',
                           now() - interval '120 days', 1)`;
        }

        const [{ r }] = await tx`select public.apply_retention() as r`;
        expect(r.failed_organizations).toContain(badOrg);
        expect(r.failed_organizations).not.toContain(goodOrg);
        const left = await tx`select organization_id from public.metric_records
                              where organization_id in (${goodOrg}, ${badOrg})
                                and bucket_start < now() - interval '100 days'`;
        // The good tenant's expired row is gone; nothing was deleted on a guessed period.
        expect(left.map((x) => x.organization_id)).toEqual([badOrg]);

        await tx`select public.enqueue_scheduled_syncs()`;
        const queued = await tx`select connection_id from public.sync_jobs
                                where connection_id in (${good.connectionId}, ${bad.connectionId})
                                  and status in ('queued', 'running') and kind = 'full'`;
        expect(queued.map((x) => x.connection_id).sort()).toEqual(
          [good.connectionId, bad.connectionId].sort(),
        );
        throw rollback;
      }),
    ).rejects.toBe(rollback);

    // The rollback restored the constraint.
    const res = await badOwner.client
      .from("organizations")
      .update({ settings: { ...valid, sync_interval_hours: "x" } as NonNullable<Json> })
      .eq("id", badOrg)
      .select("id");
    expect(res.error?.code).toBe("23514");
  });
});

describe("F-21: failed invitation attempts count against the rate limit", () => {
  let owner: TestUser;
  let org: string;

  beforeAll(async () => {
    owner = await createTestUser("invite-rl-owner");
    org = await createOrg(owner, "Invite Rate Limit");
  });

  async function invite(email: string) {
    const token = randomBytes(32).toString("base64url");
    const { error } = await db.from("organization_invitations").insert({
      organization_id: org,
      email,
      role: "viewer",
      token_hash: createHash("sha256").update(token).digest("hex"),
      invited_by: owner.id,
      expires_at: new Date(Date.now() + 86_400_000).toISOString(),
    });
    if (error) throw error;
    return token;
  }

  const accept = async (u: TestUser, token: string) => {
    const { data, error } = await u.client.rpc("accept_invitation", { p_token: token }).single();
    if (error) throw error;
    return data;
  };

  it("invalid guesses are limited, and the limit then also blocks a valid token", async () => {
    const guesser = await createTestUser("invite-guesser");
    const outcomes: string[] = [];
    for (let i = 0; i < 25; i++) {
      outcomes.push((await accept(guesser, randomBytes(32).toString("base64url"))).outcome);
    }
    expect(outcomes.slice(0, 20)).toEqual(Array(20).fill("invalid"));
    expect(outcomes.slice(20)).toEqual(Array(5).fill("rate_limited"));

    const [{ hits }] = await sql`select sum(hits)::int as hits from private.rate_limits
                                 where key = ${`accept_invite:${guesser.id}`}`;
    expect(hits).toBeGreaterThanOrEqual(25);

    const token = await invite(guesser.email);
    expect(await accept(guesser, token)).toEqual({
      outcome: "rate_limited",
      organization_id: null,
    });
    expect(await ownersOrMembers(guesser.id)).toEqual([]);
  });

  it("another account is unaffected; identity and replay checks still hold", async () => {
    const invitee = await createTestUser("invite-ok");
    const stranger = await createTestUser("invite-stranger");
    const token = await invite(invitee.email);
    expect(await accept(stranger, token)).toEqual({
      outcome: "wrong_account",
      organization_id: null,
    });
    expect(await accept(invitee, token)).toEqual({ outcome: "accepted", organization_id: org });
    // A second acceptance by the same invitee is reported as such, without a duplicate.
    expect(await accept(invitee, token)).toEqual({
      outcome: "already_accepted",
      organization_id: org,
    });
    expect(await accept(stranger, token)).toEqual({ outcome: "used", organization_id: null });
    expect(await ownersOrMembers(invitee.id)).toEqual([org]);
    expect(await ownersOrMembers(stranger.id)).toEqual([]);
  });

  it("still requires a session", async () => {
    const { createClient } = await import("@supabase/supabase-js");
    const anon = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
      { auth: { persistSession: false, autoRefreshToken: false } },
    );
    const res = await anon.rpc("accept_invitation", { p_token: randomUUID() });
    expect(res.error).not.toBeNull();
  });

  async function ownersOrMembers(userId: string) {
    const { data, error } = await db
      .from("organization_members")
      .select("organization_id")
      .eq("user_id", userId)
      .eq("organization_id", org);
    if (error) throw error;
    return (data ?? []).map((r) => r.organization_id);
  }
});

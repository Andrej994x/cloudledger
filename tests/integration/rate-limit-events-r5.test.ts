import { randomBytes } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { addMember, createOrg, createTestUser, rawDb, type TestUser } from "./helpers";

/**
 * R5 (A07-001, A07-002, A07-NV-3, A07-NV-6, A07-M3, A07-M9) against the real stack. Invitation
 * refusals are kept as security events (they used to roll back with the refused insert), the
 * limits stay exact under concurrency, callers RLS refuses learn nothing about the quota, and
 * account holders see only their own rate-limit events, without detail.
 */

const db = rawDb();
afterAll(() => db.end());

const invite = (user: TestUser, org: string) =>
  user.client
    .from("organization_invitations")
    .insert({
      organization_id: org,
      email: `invitee-${randomBytes(6).toString("hex")}@example.test`,
      role: "viewer",
      token_hash: randomBytes(32).toString("hex"),
      invited_by: user.id,
      expires_at: new Date(Date.now() + 86_400_000).toISOString(),
    })
    .select("id");

const events = async (userId: string) =>
  db<{ kind: string; detail: Record<string, unknown> }[]>`
    select kind, detail from private.security_events
     where user_id = ${userId} and kind = 'rate_limited' order by occurred_at`;

const invitationsIn = async (org: string) =>
  (
    await db<{ n: number }[]>`
      select count(*)::int as n from public.organization_invitations where organization_id = ${org}`
  )[0]!.n;

describe("invitation refusals are retained (A07-001)", () => {
  it("the 31st invitation of an inviter is refused, stores nothing and records one event", async () => {
    const owner = await createTestUser("r5-inviter");
    const org = await createOrg(owner, "R5 Inviter Org");
    for (let i = 0; i < 30; i++) {
      const res = await invite(owner, org);
      expect(res.error, `invitation ${i + 1}`).toBeNull();
      expect(res.data).toHaveLength(1);
    }
    for (let i = 0; i < 3; i++) {
      const refused = await invite(owner, org);
      expect(refused.error).toBeNull();
      expect(refused.data).toEqual([]);
    }
    expect(await invitationsIn(org)).toBe(30);
    const recorded = await events(owner.id);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]!.detail).toEqual({
      action: "invite_create",
      limit: 30,
      window_seconds: 3600,
    });
  });

  it("the organization limit (100 per hour) holds across inviters and is recorded for the refused one", async () => {
    const owner = await createTestUser("r5-org-owner");
    const org = await createOrg(owner, "R5 Busy Org");
    const admins: TestUser[] = [owner];
    for (let i = 0; i < 4; i++) {
      const a = await createTestUser(`r5-co-owner-${i}`);
      await addMember(org, a, "owner"); // only owners hold members.manage
      admins.push(a);
    }
    // 4 inviters × 25 = 100 accepted invitations.
    for (const a of admins.slice(0, 4))
      for (let i = 0; i < 25; i++) {
        const res = await invite(a, org);
        expect(res.error, `inviter ${admins.indexOf(a)} #${i + 1}`).toBeNull();
        expect(res.data).toHaveLength(1);
      }
    const last = admins[4]!;
    expect((await invite(last, org)).data).toEqual([]);
    expect(await invitationsIn(org)).toBe(100);
    expect((await events(last.id)).map((e) => e.detail.action)).toEqual(["invite_org"]);
    // The refused attempt was not charged to the inviter: they are still far from their own limit.
    const [{ hits }] = await db<{ hits: number }[]>`
      select coalesce(sum(hits), 0)::int as hits from private.rate_limits
       where key = ${"invite_create:" + last.id}`;
    expect(hits).toBe(0);
  }, 120_000);

  it("is exact under concurrent requests from one inviter", async () => {
    const owner = await createTestUser("r5-burst");
    const org = await createOrg(owner, "R5 Burst Org");
    const results = await Promise.all(Array.from({ length: 45 }, () => invite(owner, org)));
    expect(results.filter((r) => r.error)).toEqual([]);
    expect(results.filter((r) => r.data?.length === 1)).toHaveLength(30);
    expect(await invitationsIn(org)).toBe(30);
    expect(await events(owner.id)).toHaveLength(1);
  }, 60_000);

  it("a caller RLS refuses gets an error, touches no counter and learns nothing about the quota", async () => {
    const owner = await createTestUser("r5-full-owner");
    const org = await createOrg(owner, "R5 Full Org");
    for (let i = 0; i < 30; i++) await invite(owner, org);
    const outsider = await createTestUser("r5-outsider");
    const viewer = await createTestUser("r5-viewer");
    await addMember(org, viewer, "viewer");
    for (const u of [outsider, viewer]) {
      const res = await invite(u, org);
      expect(res.error?.code, u === outsider ? "outsider" : "viewer").toBe("42501");
      expect(await events(u.id)).toEqual([]);
    }
    const [{ hits }] = await db<{ hits: number }[]>`
      select coalesce(sum(hits), 0)::int as hits from private.rate_limits
       where key in (${"invite_create:" + outsider.id}, ${"invite_create:" + viewer.id})`;
    expect(hits).toBe(0);
  });
});

describe("security activity shows one's own rate-limit events (A07-002, A07-NV-6)", () => {
  it("lists the caller's rate_limited event, without detail, and never another user's", async () => {
    const a = await createTestUser("r5-activity-a");
    const b = await createTestUser("r5-activity-b");
    for (let i = 0; i < 4; i++)
      await a.client.rpc("check_rate_limit", {
        p_action: "rfive.activity_test",
        p_limit: 2,
        p_window_seconds: 3600,
      });
    const mine = await a.client.rpc("my_security_activity", { p_limit: 100 });
    expect(mine.error).toBeNull();
    const limited = (mine.data ?? []).filter((e) => e.action === "rate_limited");
    expect(limited).toHaveLength(1);
    expect(Object.keys(limited[0]!).sort()).toEqual(["action", "ip", "occurred_at"]);
    expect(limited[0]!.ip).toBeNull();

    const theirs = await b.client.rpc("my_security_activity", { p_limit: 100 });
    expect((theirs.data ?? []).filter((e) => e.action === "rate_limited")).toEqual([]);
  });

  it("events hold no email address, IP or token", async () => {
    const rows = await db<{ detail: string }[]>`
      select detail::text as detail from private.security_events where kind = 'rate_limited'`;
    for (const { detail } of rows) {
      expect(detail).not.toMatch(/@/);
      expect(detail).not.toMatch(/\b\d{1,3}(\.\d{1,3}){3}\b/);
      expect(detail).not.toMatch(/token|secret|password/i);
    }
  });
});

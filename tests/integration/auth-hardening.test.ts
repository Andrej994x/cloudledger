import { createHash, randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { afterAll, describe, expect, it } from "vitest";
import type { Database } from "@/types/database";
import { captcha, TEST_CAPTCHA_TOKEN } from "../support/captcha";
import { totpCode } from "../support/totp";
import {
  anon,
  createOrg,
  createTestUser,
  rawDb,
  signInAal1,
  TEST_PASSWORD,
  type Db,
} from "./helpers";

/**
 * Phase 6 authentication hardening against the real local Supabase Auth, Data API and Postgres
 * (supabase/config.toml, migration 20261213000100_auth_hardening.sql):
 *
 * - CAPTCHA is enforced by Supabase Auth on the server: direct API calls without a token are
 *   refused on every protected endpoint.
 * - Per-account throttling of passwords and authenticator codes (Auth hooks, stored in
 *   Postgres) — temporary, enumeration-safe, and exact under concurrent attempts from many
 *   independent clients (the enforcement a multi-instance deployment relies on).
 * - Database rate limits hold under concurrency; the invitation limit holds for direct inserts.
 * - Signing out one session ends its data access and its refresh token at once.
 */

const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const KEY = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;
const sql = rawDb();
afterAll(async () => {
  await sql.end();
});

/** Raw Supabase Auth call, as an attacker's script would make it (no supabase-js). */
async function authApi(path: string, body: Record<string, unknown>) {
  const res = await fetch(`${URL_}/auth/v1${path}`, {
    method: "POST",
    headers: { apikey: KEY, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.text() };
}

const withToken = (body: Record<string, unknown>) => ({
  ...body,
  gotrue_meta_security: { captcha_token: TEST_CAPTCHA_TOKEN },
});

const passwordGrant = (email: string, password: string, token = true) =>
  authApi(
    "/token?grant_type=password",
    token ? withToken({ email, password }) : { email, password },
  );

/** Moves an account's throttling events out of the 15-minute window (simulated time). */
async function age(userId: string, kind: string) {
  await sql`update private.security_events set occurred_at = now() - interval '16 minutes'
             where user_id = ${userId} and kind = ${kind}`;
}

async function events(userId: string, kind: string): Promise<number> {
  const [row] = await sql<{ n: number }[]>`
    select count(*)::int as n from private.security_events where user_id = ${userId} and kind = ${kind}`;
  return row!.n;
}

function asToken(accessToken: string): Db {
  return createClient<Database>(URL_, KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
  });
}

// The network-isolated fixture runs Auth without CAPTCHA (it cannot reach Cloudflare there;
// docs/ISOLATED_TESTING.md). These checks run on the normal disposable stack and in CI.
describe.skipIf(process.env.CLOUDLEDGER_ISOLATED === "1")(
  "CAPTCHA is enforced by Supabase Auth on the server",
  () => {
    const email = () => `captcha-${randomUUID().slice(0, 8)}@cloudledger.test`;

    it.each([
      ["sign-up", "/signup", () => ({ email: email(), password: TEST_PASSWORD })],
      [
        "password sign-in",
        "/token?grant_type=password",
        () => ({ email: email(), password: TEST_PASSWORD }),
      ],
      ["password reset", "/recover", () => ({ email: email() })],
      ["verification resend", "/resend", () => ({ type: "signup", email: email() })],
      ["email one-time code / magic link", "/otp", () => ({ email: email() })],
    ])("refuses %s without a token (direct API call)", async (_name, path, body) => {
      const res = await authApi(path, body());
      expect(res.status).toBe(400);
      expect(JSON.parse(res.body)).toMatchObject({ error_code: "captcha_failed" });
    });

    it("accepts the same requests with a token Cloudflare verified", async () => {
      // Local and CI stacks use Cloudflare's always-pass test secret.
      expect((await authApi("/recover", withToken({ email: email() }))).status).toBe(200);
      const user = await createTestUser("captcha-ok", { mfa: false });
      expect((await passwordGrant(user.email, TEST_PASSWORD)).status).toBe(200);
    });

    it("never asks for a token to refresh a session or exchange a PKCE code", async () => {
      const user = await createTestUser("captcha-refresh", { mfa: false });
      const { data } = await user.client.auth.getSession();
      const res = await authApi("/token?grant_type=refresh_token", {
        refresh_token: data.session!.refresh_token,
      });
      expect(res.status).toBe(200);
    });

    it("does not protect calls that need a signed-in session anyway", async () => {
      const user = await createTestUser("captcha-session", { mfa: false });
      // Changing the display name goes to /user with the session; no CAPTCHA involved.
      const { error } = await user.client.auth.updateUser({ data: { full_name: "Renamed" } });
      expect(error).toBeNull();
    });
  },
);

describe("per-account password throttling (Password Verification Attempt hook)", () => {
  it("pauses password sign-in after ten wrong passwords, then lifts the pause", async () => {
    const user = await createTestUser("pw-throttle", { mfa: false });
    for (let i = 0; i < 10; i++) {
      const wrong = await passwordGrant(user.email, "TEST_ONLY_Wrong-pass1");
      expect(wrong.status).toBe(400);
    }
    expect(await events(user.id, "password_failed")).toBe(10);
    // Paused: the correct password is refused too, so guessing cannot continue.
    const paused = await passwordGrant(user.email, TEST_PASSWORD);
    expect(paused.status).toBe(400);
    expect(JSON.parse(paused.body)).toMatchObject({ error_code: "invalid_credentials" });
    expect(await events(user.id, "password_throttled")).toBe(1);
    // The pause is not permanent: once the failures leave the 15-minute window it ends.
    await age(user.id, "password_failed");
    expect((await passwordGrant(user.email, TEST_PASSWORD)).status).toBe(200);
  });

  it("answers a paused account exactly like an unknown address or a wrong password", async () => {
    const user = await createTestUser("pw-enum", { mfa: false });
    const wrongPassword = await passwordGrant(user.email, "TEST_ONLY_Wrong-pass1");
    for (let i = 0; i < 9; i++) await passwordGrant(user.email, "TEST_ONLY_Wrong-pass1");
    const paused = await passwordGrant(user.email, TEST_PASSWORD);
    const unknown = await passwordGrant(`nobody-${randomUUID()}@cloudledger.test`, TEST_PASSWORD);
    expect(paused).toEqual(unknown);
    expect(wrongPassword).toEqual(unknown);
  });

  it("counts exactly under concurrent guesses from many independent clients", async () => {
    // Fifteen guesses at once, each through its own client (as from different machines):
    // the per-account lock in Postgres serializes them, so exactly ten are counted.
    const user = await createTestUser("pw-concurrent", { mfa: false });
    const results = await Promise.all(
      Array.from({ length: 15 }, () =>
        createClient<Database>(URL_, KEY, {
          auth: { persistSession: false, autoRefreshToken: false },
        }).auth.signInWithPassword({
          email: user.email,
          password: "TEST_ONLY_Wrong-pass1",
          options: captcha,
        }),
      ),
    );
    expect(results.every((r) => r.error?.code === "invalid_credentials")).toBe(true);
    expect(await events(user.id, "password_failed")).toBe(10);
    expect((await passwordGrant(user.email, TEST_PASSWORD)).status).toBe(400);
  });

  it("a successful sign-in resets the count", async () => {
    const user = await createTestUser("pw-reset", { mfa: false });
    for (let i = 0; i < 9; i++) await passwordGrant(user.email, "TEST_ONLY_Wrong-pass1");
    expect((await passwordGrant(user.email, TEST_PASSWORD)).status).toBe(200);
    for (let i = 0; i < 9; i++) await passwordGrant(user.email, "TEST_ONLY_Wrong-pass1");
    expect((await passwordGrant(user.email, TEST_PASSWORD)).status).toBe(200);
  });

  it("is visible to the account holder in their security activity", async () => {
    const user = await createTestUser("pw-activity", { mfa: false });
    for (let i = 0; i < 11; i++) await passwordGrant(user.email, "TEST_ONLY_Wrong-pass1");
    const { data, error } = await user.client.rpc("my_security_activity", { p_limit: 100 });
    expect(error).toBeNull();
    const actions = (data ?? []).map((a) => a.action);
    expect(actions.filter((a) => a === "password_failed")).toHaveLength(10);
    expect(actions).toContain("password_throttled");
  });
});

describe("per-account authenticator code throttling (MFA Verification Attempt hook)", () => {
  it("pauses code entry after five wrong codes without signing the user out", async () => {
    const user = await createTestUser("mfa-throttle");
    const aal1 = await signInAal1(user);
    const factorId = user.totp!.factorId;
    for (let i = 0; i < 5; i++) {
      const { error } = await aal1.auth.mfa.challengeAndVerify({ factorId, code: "000000" });
      expect(error?.code).toBe("mfa_verification_failed");
    }
    expect(await events(user.id, "mfa_failed")).toBe(5);
    // Paused: even the right code is refused with 429.
    const paused = await aal1.auth.mfa.challengeAndVerify({
      factorId,
      code: totpCode(user.totp!.secret),
    });
    expect(paused.error?.status).toBe(429);
    expect(await events(user.id, "mfa_throttled")).toBe(1);
    // The session survives (a "reject" decision would sign the user out everywhere).
    expect((await aal1.auth.getUser()).error).toBeNull();
    expect((await user.client.auth.getUser()).error).toBeNull();
    // Temporary: after the window, the code works and the session reaches aal2.
    await age(user.id, "mfa_failed");
    const ok = await aal1.auth.mfa.challengeAndVerify({
      factorId,
      code: totpCode(user.totp!.secret),
    });
    expect(ok.error).toBeNull();
    const { data } = await aal1.auth.mfa.getAuthenticatorAssuranceLevel();
    expect(data?.currentLevel).toBe("aal2");
  });

  it("counts exactly under concurrent wrong codes from several sessions", async () => {
    // Challenges are created one by one (Supabase Auth itself deadlocks on concurrent
    // challenges for one factor — a 500, unrelated to the hook); the verifications, which the
    // hook guards, all arrive at once from independent sessions.
    const user = await createTestUser("mfa-concurrent");
    const factorId = user.totp!.factorId;
    const sessions = await Promise.all(Array.from({ length: 8 }, () => signInAal1(user)));
    const challenges: { client: Db; challengeId: string }[] = [];
    for (const client of sessions) {
      const { data, error } = await client.auth.mfa.challenge({ factorId });
      expect(error).toBeNull();
      challenges.push({ client, challengeId: data!.id });
    }
    const results = await Promise.all(
      challenges.map(({ client, challengeId }) =>
        client.auth.mfa.verify({ factorId, challengeId, code: "000000" }),
      ),
    );
    expect(results.filter((r) => r.error?.code === "mfa_verification_failed")).toHaveLength(5);
    expect(results.filter((r) => r.error?.status === 429)).toHaveLength(3);
    expect(await events(user.id, "mfa_failed")).toBe(5);
  });
});

describe("database rate limits under concurrency", () => {
  it("check_rate_limit grants exactly the limit to forty parallel requests", async () => {
    const user = await createTestUser("rl-parallel", { mfa: false });
    const results = await Promise.all(
      Array.from({ length: 40 }, () =>
        user.client.rpc("check_rate_limit", {
          p_action: "phase_six.parallel_probe",
          p_limit: 30,
          p_window_seconds: 3600,
        }),
      ),
    );
    expect(results.every((r) => r.error === null)).toBe(true);
    expect(results.filter((r) => r.data === true)).toHaveLength(30);
    const [row] = await sql<{ n: number }[]>`
      select count(*)::int as n from private.security_events
       where user_id = ${user.id} and kind = 'rate_limited'
         and detail ->> 'action' = 'phase_six.parallel_probe'`;
    expect(row!.n).toBe(1);
  });

  it("limits invitations created directly through the Data API (no endpoint involved)", async () => {
    const owner = await createTestUser("rl-invite");
    const org = await createOrg(owner, "Invitation Limit Org");
    const insert = (i: number) =>
      owner.client
        .from("organization_invitations")
        .insert({
          organization_id: org,
          email: `invitee-${i}-${randomUUID().slice(0, 6)}@cloudledger.test`,
          role: "viewer",
          token_hash: createHash("sha256").update(`TEST_ONLY_${randomUUID()}`).digest("hex"),
          invited_by: owner.id,
        })
        .select("id");
    const results = await Promise.all(Array.from({ length: 34 }, (_, i) => insert(i)));
    // R5 (A07-001): a refusal stores no row (so its security event is kept) instead of raising.
    expect(results.every((r) => r.error === null)).toBe(true);
    expect(results.filter((r) => r.data?.length === 1)).toHaveLength(30);
    expect(results.filter((r) => r.data?.length === 0)).toHaveLength(4);
  });
});

describe("signing out one session", () => {
  it("ends the other session's data access and refresh at once", async () => {
    const user = await createTestUser("revoke-one");
    const org = await createOrg(user, "Revoke One Org");
    const other = await signInAal1(user);
    await other.auth.mfa.challengeAndVerify({
      factorId: user.totp!.factorId,
      code: totpCode(user.totp!.secret),
    });
    const { data: otherSession } = await other.auth.getSession();
    const otherToken = otherSession.session!.access_token;
    const otherId = JSON.parse(Buffer.from(otherToken.split(".")[1]!, "base64url").toString())
      .session_id as string;
    expect(
      (await asToken(otherToken).from("organizations").select("id").eq("id", org)).data,
    ).toHaveLength(1);

    const { data, error } = await user.client.rpc("revoke_my_session", { p_session_id: otherId });
    expect(error).toBeNull();
    expect(data).toBe(true);

    const after = await asToken(otherToken).from("organizations").select("id").eq("id", org);
    expect(after.error?.code).toBe("session_ended");
    const refresh = await anon().auth.refreshSession({
      refresh_token: otherSession.session!.refresh_token,
    });
    expect(refresh.error).not.toBeNull();
    // The revoking session keeps working.
    expect((await user.client.from("organizations").select("id").eq("id", org)).data).toHaveLength(
      1,
    );
  });

  it("cannot reach another user's session", async () => {
    const victim = await createTestUser("revoke-victim", { mfa: false });
    const attacker = await createTestUser("revoke-attacker", { mfa: false });
    const { data: s } = await victim.client.auth.getSession();
    const victimSession = JSON.parse(
      Buffer.from(s.session!.access_token.split(".")[1]!, "base64url").toString(),
    ).session_id as string;
    const { data } = await attacker.client.rpc("revoke_my_session", {
      p_session_id: victimSession,
    });
    expect(data).toBe(false);
    expect((await victim.client.auth.getUser()).error).toBeNull();
    const [row] = await sql<{ n: number }[]>`
      select count(*)::int as n from auth.sessions where id = ${victimSession}`;
    expect(row!.n).toBe(1);
  });

  it("is refused to anonymous callers", async () => {
    const { error } = await anon().rpc("revoke_my_session", { p_session_id: randomUUID() });
    expect(error).not.toBeNull();
  });
});

describe("security events stay private", () => {
  it("are not reachable through the Data API", async () => {
    const user = await createTestUser("events-private", { mfa: false });
    // The private schema is not exposed; the table is not granted to clients either.
    const res = await fetch(`${URL_}/rest/v1/security_events?select=*`, {
      headers: {
        apikey: KEY,
        Authorization: `Bearer ${(await user.client.auth.getSession()).data.session!.access_token}`,
        "Accept-Profile": "private",
      },
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    const body = await res.text();
    expect(body).not.toContain(user.id);
  });
});

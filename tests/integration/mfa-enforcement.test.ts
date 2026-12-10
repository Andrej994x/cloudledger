import { createClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";
import type { Database } from "@/types/database";
import { totpCode } from "../support/totp";
import {
  addMember,
  admin,
  createOrg,
  createTestUser,
  enrollTotp,
  rawDb,
  seedEstate,
  signInAal1,
  TEST_PASSWORD,
  type Db,
  type EstateFixture,
  type TestUser,
  verifyTotp,
} from "./helpers";

/**
 * Phase 4: two-step verification (TOTP) and session security against the real local Supabase
 * Auth, Data API, Storage and Postgres (migration 20261212000100_mfa_session_security).
 *
 * - Every role of an organization with real data sees nothing with a password-only (aal1)
 *   session and its normal, unchanged permissions after verifying an authenticator (aal2).
 * - Demo workspaces, registration and onboarding work without MFA.
 * - Signed-out sessions and sessions downgraded by removing an authenticator lose data access
 *   at once, not when their access token expires.
 * - Supabase Auth's own rules: a second factor, a password change or an email change need aal2.
 *
 * Step-up timing (a code older than 10 minutes) cannot be simulated with real time here; it is
 * covered with signed claims in supabase/tests/database/023_mfa_enforcement.test.sql.
 */

const MAILPIT = process.env.MAILPIT_URL ?? "http://127.0.0.1:54324";
const ROLES = [
  "owner",
  "admin",
  "cloud_engineer",
  "finance",
  "security_analyst",
  "viewer",
] as const;

function asToken(token: string): Db {
  return createClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: `Bearer ${token}` } },
    },
  );
}

async function token(client: Db) {
  const { data } = await client.auth.getSession();
  return data.session!.access_token;
}

function claimsOf(jwt: string) {
  return JSON.parse(Buffer.from(jwt.split(".")[1]!, "base64url").toString()) as {
    aal: string;
    amr: { method: string; timestamp: number }[];
    session_id: string;
  };
}

async function mailSubjects(to: string, expected: string): Promise<string[]> {
  let subjects: string[] = [];
  for (let i = 0; i < 20; i++) {
    const res = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`);
    const body = (await res.json()) as { messages: { Subject: string }[] };
    subjects = body.messages.map((m) => m.Subject);
    if (subjects.includes(expected)) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  return subjects;
}

describe("every role needs aal2 for an organization with real data", () => {
  let owner: TestUser;
  let orgId: string;
  let estate: EstateFixture;
  const members = new Map<(typeof ROLES)[number], TestUser>();

  beforeAll(async () => {
    owner = await createTestUser("mfa-owner");
    orgId = await createOrg(owner, "MFA Real Org");
    estate = await seedEstate(orgId, "MFA Client");
    members.set("owner", owner);
    for (const role of ROLES.filter((r) => r !== "owner")) {
      const user = await createTestUser(`mfa-${role}`);
      await addMember(orgId, user, role);
      members.set(role, user);
    }
  });

  for (const role of ROLES) {
    it(`${role}: nothing at aal1, the role's own access at aal2`, async () => {
      const user = members.get(role)!;
      const aal1 = await signInAal1(user);
      expect(claimsOf(await token(aal1)).aal).toBe("aal1");
      for (const table of ["organizations", "clients", "cloud_connections", "resources"] as const) {
        const { data, error } = await aal1.from(table).select("id");
        expect(error).toBeNull();
        expect(data, `${role} reads ${table} at aal1`).toEqual([]);
      }
      expect((await aal1.rpc("current_permissions", { p_org: orgId })).data).toEqual([]);
      const status = (await aal1.rpc("mfa_status").maybeSingle()).data;
      expect(status).toMatchObject({ aal: "aal1", mfa_required: true, has_verified_factor: true });

      // The same user after verifying the authenticator (the fixture's aal2 session).
      expect(claimsOf(await token(user.client)).aal).toBe("aal2");
      const orgs = await user.client.from("organizations").select("id").eq("id", orgId);
      expect(orgs.data).toHaveLength(1);
      const clients = await user.client.from("clients").select("id").eq("id", estate.clientId);
      expect(clients.data).toHaveLength(1);
      const perms = (await user.client.rpc("current_permissions", { p_org: orgId })).data ?? [];
      expect(perms.length).toBeGreaterThan(0);
    });
  }

  it("aal1 cannot write either (RBAC unchanged at aal2)", async () => {
    const aal1 = await signInAal1(owner);
    const renamed = await aal1
      .from("organizations")
      .update({ name: "Renamed at aal1" })
      .eq("id", orgId)
      .select("id");
    expect(renamed.data).toEqual([]);
    const viewer = members.get("viewer")!;
    const byViewer = await viewer.client
      .from("organizations")
      .update({ name: "Renamed by viewer" })
      .eq("id", orgId)
      .select("id");
    expect(byViewer.data).toEqual([]);
  });

  it("profile pictures cannot be read or deleted at aal1 (Storage policies)", async () => {
    const aal1 = await signInAal1(owner);
    const path = `${owner.id}/avatar-aal1test0.png`;
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    // Stored by the server (R4: users have no upload permission at any level).
    expect(
      (await admin().storage.from("avatars").upload(path, png, { contentType: "image/png" })).error,
    ).toBeNull();
    expect((await aal1.storage.from("avatars").download(path)).data).toBeNull();
    await aal1.storage.from("avatars").remove([path]);
    expect((await owner.client.storage.from("avatars").download(path)).data).not.toBeNull();
    expect((await owner.client.storage.from("avatars").remove([path])).error).toBeNull();
  });

  it("account-level data (sessions, activity, deletion check) needs aal2", async () => {
    const aal1 = await signInAal1(owner);
    for (const fn of ["my_sessions", "my_security_activity", "account_deletion_check"] as const) {
      const { error } = await aal1.rpc(fn);
      expect(error?.message, fn).toBe("mfa_required");
    }
    expect((await owner.client.rpc("my_sessions")).error).toBeNull();
  });
});

describe("demo workspaces, registration and onboarding without MFA", () => {
  it("a new user without an authenticator uses a demo workspace and creates an organization", async () => {
    const user = await createTestUser("mfa-onboarding", { mfa: false });
    expect((await user.client.rpc("mfa_status").maybeSingle()).data).toMatchObject({
      aal: "aal1",
      mfa_required: false,
    });
    const demoOrg = await createOrg(user, "MFA Demo", true);
    const demo = await user.client.from("organizations").select("id").eq("id", demoOrg);
    expect(demo.data).toHaveLength(1);
    expect((await user.client.rpc("mfa_status").maybeSingle()).data?.mfa_required).toBe(false);

    const realOrg = await createOrg(user, "MFA Onboarded Org");
    expect((await user.client.rpc("mfa_status").maybeSingle()).data?.mfa_required).toBe(true);
    const hidden = await user.client.from("organizations").select("id").eq("id", realOrg);
    expect(hidden.data).toEqual([]);
    // The demo stays available while the user sets up the authenticator.
    const still = await user.client.from("organizations").select("id").eq("id", demoOrg);
    expect(still.data).toHaveLength(1);

    await enrollTotp(user.client);
    const visible = await user.client.from("organizations").select("id").eq("id", realOrg);
    expect(visible.data).toHaveLength(1);
  });
});

describe("Supabase Auth rules at aal1 for an account with an authenticator", () => {
  let user: TestUser;
  let aal1: Db;
  beforeAll(async () => {
    user = await createTestUser("mfa-auth-rules");
    aal1 = await signInAal1(user);
  });

  it("cannot add or remove authenticators", async () => {
    const add = await aal1.auth.mfa.enroll({ factorType: "totp", friendlyName: "Attacker" });
    expect(add.error?.code).toBe("insufficient_aal");
    const remove = await aal1.auth.mfa.unenroll({ factorId: user.totp!.factorId });
    expect(remove.error?.code).toBe("insufficient_aal");
  });

  it("cannot change the password or the email address", async () => {
    const pw = await aal1.auth.updateUser({ password: `${TEST_PASSWORD}2` });
    expect(pw.error?.code).toBe("insufficient_aal");
    const email = await aal1.auth.updateUser({ email: `changed-${user.email}` });
    expect(email.error?.code).toBe("insufficient_aal");
  });

  it("rejects a wrong code", async () => {
    const wrong = String((Number(totpCode(user.totp!.secret)) + 1) % 1_000_000).padStart(6, "0");
    const res = await aal1.auth.mfa.challengeAndVerify({
      factorId: user.totp!.factorId,
      code: wrong,
    });
    expect(res.error?.code).toBe("mfa_verification_failed");
    expect(claimsOf(await token(aal1)).aal).toBe("aal1");
  });
});

describe("authenticator app compatibility and clock drift", () => {
  // Regression for Phase 4 manual testing: Microsoft Authenticator's codes were refused because
  // the development machine's clock (and with it Supabase Auth in Docker) ran 95 s fast. These
  // tests pin what real authenticator apps rely on and the tolerance Supabase Auth applies;
  // CloudLedger does not widen it. `pnpm check:clock` detects the drift itself.
  it("enrolls with a standard otpauth URI that authenticator apps accept", async () => {
    const user = await createTestUser("mfa-compat", { mfa: false });
    const { data, error } = await user.client.auth.mfa.enroll({
      factorType: "totp",
      friendlyName: "Authenticator app",
      issuer: "CloudLedger",
    });
    expect(error).toBeNull();
    const uri = new URL(data!.totp.uri);
    expect(uri.protocol).toBe("otpauth:");
    expect(uri.host).toBe("totp");
    expect(decodeURIComponent(uri.pathname)).toBe(`/CloudLedger:${user.email}`);
    expect(uri.searchParams.get("issuer")).toBe("CloudLedger");
    // Microsoft and Google Authenticator support only SHA-1, 6 digits, 30-second steps.
    expect(uri.searchParams.get("algorithm")).toBe("SHA1");
    expect(uri.searchParams.get("digits")).toBe("6");
    expect(uri.searchParams.get("period")).toBe("30");
    // The setup key shown for manual entry is the secret inside the QR code.
    expect(uri.searchParams.get("secret")).toBe(data!.totp.secret);
    expect(data!.totp.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(data!.totp.qr_code).toMatch(/^data:image\/svg\+xml/);
  });

  it("accepts a code one 30-second step off, refuses a phone ~95 s away from the server", async () => {
    const user = await createTestUser("mfa-drift", { mfa: false });
    const { data } = await user.client.auth.mfa.enroll({
      factorType: "totp",
      issuer: "CloudLedger",
    });
    const factorId = data!.id;
    const secret = data!.totp.secret;
    const at = (offsetSeconds: number) => totpCode(secret, Date.now() + offsetSeconds * 1000);
    for (const offset of [-95, 95, -65, 65]) {
      const r = await user.client.auth.mfa.challengeAndVerify({ factorId, code: at(offset) });
      expect(r.error?.code, `offset ${offset} s`).toBe("mfa_verification_failed");
    }
    // Still unverified after the failures; a code from a phone 25 s behind works.
    const ok = await user.client.auth.mfa.challengeAndVerify({ factorId, code: at(-25) });
    expect(ok.error).toBeNull();
    const { data: aal } = await user.client.auth.mfa.getAuthenticatorAssuranceLevel();
    expect(aal?.currentLevel).toBe("aal2");
  });
});

describe("enrollment → sign out → sign in → challenge lifecycle", () => {
  // Regression for Phase 4 manual testing: after a successful enrollment, the next sign-in's
  // codes were refused. The flow below is what /mfa does on enrollment and on every later
  // sign-in; the cause was the development machine's clock (56 s behind after a manual time
  // change), which a phone on network time cannot match.
  it("a new session challenges the same verified factor and accepts its current code", async () => {
    const user = await createTestUser("mfa-lifecycle", { mfa: false });
    const { data: enrolled } = await user.client.auth.mfa.enroll({
      factorType: "totp",
      friendlyName: "Authenticator app",
      issuer: "CloudLedger",
    });
    const secret = enrolled!.totp.secret;
    const factorId = enrolled!.id;
    expect(
      (await user.client.auth.mfa.challengeAndVerify({ factorId, code: totpCode(secret) })).error,
    ).toBeNull();
    expect((await user.client.auth.signOut()).error).toBeNull();

    // Next sign-in: a fresh browser session at aal1 that must step up to aal2.
    const next = await signInAal1(user);
    const { data: level } = await next.auth.mfa.getAuthenticatorAssuranceLevel();
    expect(level).toMatchObject({ currentLevel: "aal1", nextLevel: "aal2" });
    const { data: factors } = await next.auth.mfa.listFactors();
    // The form offers exactly the registered factor, never a leftover unverified one.
    expect(factors!.totp.map((f) => [f.id, f.status])).toEqual([[factorId, "verified"]]);

    // A phone on network time while the server clock is a minute or more behind: refused.
    // Supabase Auth accepts the current 30-second step and one step either side, so 60 s is
    // the smallest offset that is two steps away wherever in the step the code is entered
    // (the 56 s of the manual-testing incident is two steps away only most of the time).
    for (const offset of [60, 75]) {
      const r = await next.auth.mfa.challengeAndVerify({
        factorId,
        code: totpCode(secret, Date.now() + offset * 1000),
      });
      expect(r.error?.code, `phone ${offset} s ahead`).toBe("mfa_verification_failed");
    }
    // Clocks in step: the same authenticator's current code works and reaches aal2.
    const ok = await next.auth.mfa.challengeAndVerify({ factorId, code: totpCode(secret) });
    expect(ok.error).toBeNull();
    const { data: after } = await next.auth.mfa.getAuthenticatorAssuranceLevel();
    expect(after?.currentLevel).toBe("aal2");
  });

  it("codes from an abandoned setup never work for the authenticator set up afterwards", async () => {
    // Every unfinished setup creates a new secret. An authenticator-app entry scanned during an
    // earlier, unfinished attempt keeps producing codes that are refused.
    const user = await createTestUser("mfa-stale-entry", { mfa: false });
    const { data: abandoned } = await user.client.auth.mfa.enroll({
      factorType: "totp",
      issuer: "CloudLedger",
    });
    await user.client.auth.mfa.unenroll({ factorId: abandoned!.id });
    const { data: current } = await user.client.auth.mfa.enroll({
      factorType: "totp",
      issuer: "CloudLedger",
    });
    expect(current!.totp.secret).not.toBe(abandoned!.totp.secret);
    const stale = await user.client.auth.mfa.challengeAndVerify({
      factorId: current!.id,
      code: totpCode(abandoned!.totp.secret),
    });
    expect(stale.error?.code).toBe("mfa_verification_failed");
    const fresh = await user.client.auth.mfa.challengeAndVerify({
      factorId: current!.id,
      code: totpCode(current!.totp.secret),
    });
    expect(fresh.error).toBeNull();
  });
});

describe("step-up with a real Supabase Auth token", () => {
  /** Ages the session's authenticator verification, then takes a token that carries it. */
  async function ageVerification(user: TestUser, seconds: number) {
    const sid = claimsOf(await token(user.client)).session_id;
    const sql = rawDb();
    try {
      await sql`update auth.mfa_amr_claims
                   set created_at = now() - make_interval(secs => ${seconds}),
                       updated_at = now() - make_interval(secs => ${seconds})
                 where session_id = ${sid} and authentication_method = 'totp'`;
    } finally {
      await sql.end();
    }
    await user.client.auth.refreshSession();
  }

  it("a verification older than 10 minutes must be repeated before a sensitive change", async () => {
    const owner = await createTestUser("mfa-stepup-owner");
    const orgId = await createOrg(owner, "Step-up Org");
    const estate = await seedEstate(orgId, "Step-up Client");
    const viewer = await createTestUser("mfa-stepup-viewer");
    await addMember(orgId, viewer, "viewer");

    await ageVerification(owner, 1200);
    const claims = claimsOf(await token(owner.client));
    expect(claims.aal).toBe("aal2");
    expect(claims.amr.find((e) => e.method === "totp")!.timestamp).toBeLessThan(
      Date.now() / 1000 - 1100,
    );
    // Reading is still fine at aal2 ...
    const read = await owner.client.from("clients").select("id").eq("id", estate.clientId);
    expect(read.data).toHaveLength(1);
    // ... but changes that need step-up are refused until a new code is entered.
    const role = await owner.client
      .from("organization_members")
      .update({ role: "finance" })
      .eq("organization_id", orgId)
      .eq("user_id", viewer.id)
      .select("user_id");
    expect(role.error?.message).toBe("mfa_step_up_required");
    const revoke = await owner.client.rpc("revoke_connection_access", {
      p_connection_id: estate.connectionId,
    });
    expect(revoke.error?.message).toBe("mfa_step_up_required");

    await verifyTotp(owner.client, owner.totp!);
    const again = await owner.client
      .from("organization_members")
      .update({ role: "finance" })
      .eq("organization_id", orgId)
      .eq("user_id", viewer.id)
      .select("user_id");
    expect(again.error).toBeNull();
    expect(again.data).toHaveLength(1);
  });
});

describe("sessions", () => {
  it("lists the caller's own sessions and marks the current one", async () => {
    const user = await createTestUser("mfa-sessions");
    await signInAal1(user);
    const { data, error } = await user.client.rpc("my_sessions");
    expect(error).toBeNull();
    expect(data).toHaveLength(2);
    const current = data!.filter((s) => s.is_current);
    expect(current).toHaveLength(1);
    expect(current[0]!.id).toBe(claimsOf(await token(user.client)).session_id);
    expect(current[0]!.aal).toBe("aal2");
  });

  it("signing out other sessions ends their data access at once", async () => {
    const user = await createTestUser("mfa-revoke");
    const org = await createOrg(user, "Revoke Org");
    const other = await signInAal1(user);
    await other.auth.mfa.challengeAndVerify({
      factorId: user.totp!.factorId,
      code: totpCode(user.totp!.secret),
    });
    const otherToken = await token(other);
    const before = await asToken(otherToken).from("organizations").select("id").eq("id", org);
    expect(before.data).toHaveLength(1);

    expect((await user.client.auth.signOut({ scope: "others" })).error).toBeNull();
    const after = await asToken(otherToken).from("organizations").select("id").eq("id", org);
    expect(after.error?.code).toBe("session_ended");
    // The session that signed the others out keeps working.
    const mine = await user.client.from("organizations").select("id").eq("id", org);
    expect(mine.data).toHaveLength(1);
    expect((await user.client.rpc("my_sessions")).data).toHaveLength(1);
  });

  it("removing the authenticator ends aal2 access of its sessions at once", async () => {
    const user = await createTestUser("mfa-remove");
    const org = await createOrg(user, "Remove Factor Org");
    const aal2Token = await token(user.client);
    const { error } = await user.client.auth.mfa.unenroll({ factorId: user.totp!.factorId });
    expect(error).toBeNull();
    // The old aal2 token is refused although it has not expired.
    const stale = await asToken(aal2Token).from("organizations").select("id").eq("id", org);
    expect(stale.error?.code).toBe("session_ended");
    // The refreshed token is aal1: no organization data until a new authenticator is set up.
    await user.client.auth.refreshSession();
    expect(claimsOf(await token(user.client)).aal).toBe("aal1");
    const hidden = await user.client.from("organizations").select("id").eq("id", org);
    expect(hidden.data).toEqual([]);
    await enrollTotp(user.client, "New phone");
    const back = await user.client.from("organizations").select("id").eq("id", org);
    expect(back.data).toHaveLength(1);
  });
});

describe("notifications and audit", () => {
  it("emails the account holder when an authenticator is added or removed", async () => {
    const user = await createTestUser("mfa-mail");
    expect(
      await mailSubjects(user.email, "An authenticator was added to your CloudLedger account"),
    ).toContain("An authenticator was added to your CloudLedger account");
    const backup = await user.client.auth.mfa.enroll({
      factorType: "totp",
      friendlyName: "Backup",
    });
    expect(backup.error).toBeNull();
    await user.client.auth.mfa.unenroll({ factorId: backup.data!.id });
    expect(
      await mailSubjects(user.email, "An authenticator was removed from your CloudLedger account"),
    ).toContain("An authenticator was removed from your CloudLedger account");
  });

  it("shows the caller's own Supabase Auth audit events, never another user's", async () => {
    const user = await createTestUser("mfa-activity");
    await createTestUser("mfa-activity-other");
    const { data, error } = await user.client.rpc("my_security_activity", { p_limit: 100 });
    expect(error).toBeNull();
    const actions = new Set((data ?? []).map((a) => a.action));
    expect(actions).toContain("login");
    expect(actions).toContain("verification_attempted");
    expect(actions).not.toContain("token_refreshed");
    // Exactly the caller's rows (Supabase Auth's audit log, read as the database owner).
    const sql = rawDb();
    try {
      const [{ n }] = await sql<{ n: number }[]>`
        select count(*)::int as n from auth.audit_log_entries
         where payload ->> 'actor_id' = ${user.id}
           and payload ->> 'action' in ('login', 'factor_in_progress', 'verification_attempted')`;
      expect(
        data!.filter((a) =>
          ["login", "factor_in_progress", "verification_attempted"].includes(a.action),
        ),
      ).toHaveLength(n);
    } finally {
      await sql.end();
    }
  });
});

import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { utf8Length } from "@/lib/validation/password";
import { passwordSchema } from "@/lib/validation/auth";
import { admin, anon, createTestUser, rawDb, TEST_PASSWORD, type Db } from "./helpers";
import { captcha } from "../support/captcha";

/**
 * R1 (Authentication & Identity) against the real local Supabase Auth and Postgres:
 *
 * - A01-003 / OD-04: every server-side password path applies the same 16–72 UTF-8 byte rule
 *   as the client schema, for 1- to 4-byte characters, combining marks and whitespace.
 * - A01-002 / OD-05: a repeated signup never answers 422 `user_already_exists`; the remaining
 *   provider signals are pinned so docs/AUTH_FLOWS.md stays accurate.
 * - A02-003 / OD-09: account deletion accepts a recent password or emailed-code sign-in and
 *   refuses a session without one. Supabase Auth records email codes as `otp`.
 * - A03-001: an emailed-link session may set a new password without the current one; an
 *   ordinary password session may not, which is why /reset-password admits only the former.
 */

const P = "Aa1";
/** [label, password]; the client schema decides the expected outcome. */
const PASSWORDS: [string, string][] = [
  ["15 ASCII bytes", P + "x".repeat(12)],
  ["16 ASCII bytes", P + "x".repeat(13)],
  ["15 bytes of 2-byte letters", P + "é".repeat(6)],
  ["17 bytes of 2-byte letters", P + "é".repeat(7)],
  ["15 bytes of 3-byte characters", P + "字".repeat(4)],
  ["18 bytes of 3-byte characters", P + "字".repeat(5)],
  ["15 bytes of 4-byte characters", P + "😀".repeat(3)],
  ["19 bytes of 4-byte characters", P + "😀".repeat(4)],
  ["16 bytes with combining marks", P + "é".repeat(4) + "x"],
  ["15 bytes ending in a space", P + "x".repeat(11) + " "],
  ["16 bytes ending in spaces", P + "x".repeat(11) + "  "],
  ["72 bytes", P + "x".repeat(69)],
  ["73 bytes", P + "x".repeat(70)],
  ["72 bytes of 3-byte characters", P + "字".repeat(23)],
  ["73 bytes of 3-byte characters", P + "字".repeat(23) + "x"],
];

const email = (label: string) => `${label}-${randomUUID().slice(0, 8)}@cloudledger.test`;

function expectOutcome(label: string, password: string, error: { code?: string } | null) {
  const allowed = passwordSchema.safeParse(password).success;
  const bytes = utf8Length(password);
  if (allowed) expect(error, `${label} (${bytes} bytes) accepted`).toBeNull();
  else {
    expect(error, `${label} (${bytes} bytes) refused`).not.toBeNull();
    expect(["weak_password", "validation_failed"], label).toContain(error!.code);
  }
}

describe("the password byte rule is the same on every server path (A01-003, OD-04)", () => {
  it("matches the client schema at the 16- and 72-byte boundaries", () => {
    for (const [label, password] of PASSWORDS) {
      const bytes = utf8Length(password);
      expect(passwordSchema.safeParse(password).success, label).toBe(bytes >= 16 && bytes <= 72);
    }
  });

  it("signup", async () => {
    for (const [label, password] of PASSWORDS) {
      const { error } = await anon().auth.signUp({
        email: email("pw-signup"),
        password,
        options: captcha,
      });
      expectOutcome(`signup: ${label}`, password, error);
    }
  });

  it("administrative create", async () => {
    for (const [label, password] of PASSWORDS) {
      const { data, error } = await admin().auth.admin.createUser({
        email: email("pw-admin"),
        password,
        email_confirm: true,
      });
      expectOutcome(`admin create: ${label}`, password, error);
      if (data.user) await admin().auth.admin.deleteUser(data.user.id);
    }
  });

  it("password change with the current password", async () => {
    const user = await createTestUser("pw-change", { mfa: false });
    let current = TEST_PASSWORD;
    for (const [label, password] of PASSWORDS) {
      const { error } = await user.client.auth.updateUser({
        password,
        current_password: current,
      });
      expectOutcome(`change: ${label}`, password, error);
      if (!error) current = password;
    }
  });

  it("recovery session", async () => {
    const user = await createTestUser("pw-recovery", { mfa: false });
    const { data: link } = await admin().auth.admin.generateLink({
      type: "recovery",
      email: user.email,
    });
    const client = anon();
    const { error: verifyError } = await client.auth.verifyOtp({
      type: "recovery",
      token_hash: link.properties!.hashed_token,
    });
    expect(verifyError).toBeNull();
    for (const [label, password] of PASSWORDS) {
      const { error } = await client.auth.updateUser({ password });
      expectOutcome(`recovery: ${label}`, password, error);
    }
  });
});

/** Moves the last confirmation email of an unconfirmed address outside the 60 s interval. */
async function ageConfirmationEmail(address: string) {
  const sql = rawDb();
  try {
    await sql`update auth.users set confirmation_sent_at = now() - interval '2 minutes'
               where email = ${address}`;
  } finally {
    await sql.end();
  }
}

describe("repeated signups (A01-002, OD-05)", () => {
  async function signUp(address: string) {
    return anon().auth.signUp({
      email: address,
      password: `${TEST_PASSWORD}-signup`,
      options: captcha,
    });
  }

  it("never answers 422 user_already_exists, for confirmed, unconfirmed or unknown addresses", async () => {
    const confirmed = await createTestUser("enum-confirmed", { mfa: false });
    const unconfirmed = email("enum-unconfirmed");
    expect((await signUp(unconfirmed)).error).toBeNull();
    await ageConfirmationEmail(unconfirmed);
    for (const address of [
      confirmed.email,
      confirmed.email.toUpperCase(),
      unconfirmed,
      email("enum-unknown"),
    ]) {
      const { data, error } = await signUp(address);
      expect(error, address).toBeNull();
      expect(data.user, address).not.toBeNull();
      expect(data.session, address).toBeNull();
    }
  });

  it("answers a repeat for an unconfirmed address within 60 s with 429 (documented provider limitation)", async () => {
    // Supabase Auth resends the confirmation email to an unconfirmed address and applies the
    // per-address email interval ([auth.email] max_frequency = 60s) to it; a new address has
    // no interval yet. docs/AUTH_FLOWS.md records this remaining signal.
    const unconfirmed = email("enum-interval");
    expect((await signUp(unconfirmed)).error).toBeNull();
    const { error } = await signUp(unconfirmed);
    expect(error?.status).toBe(429);
    expect((await signUp(email("enum-interval-new"))).error).toBeNull();
  });

  it("still differs in the identities it returns (documented provider limitation)", async () => {
    // Supabase Auth answers a confirmed address with a placeholder user that has no
    // identities, a new address with one: docs/AUTH_FLOWS.md records this remaining signal.
    const confirmed = await createTestUser("enum-shape", { mfa: false });
    const known = await signUp(confirmed.email);
    const fresh = await signUp(email("enum-shape-new"));
    expect(known.data.user!.id).not.toBe(confirmed.id);
    expect(known.data.user!.identities).toEqual([]);
    expect(fresh.data.user!.identities).toHaveLength(1);
  });
});

async function emailCodeSession(address: string): Promise<Db> {
  const { data: link, error } = await admin().auth.admin.generateLink({
    type: "magiclink",
    email: address,
  });
  if (error) throw error;
  const client = anon();
  const { error: verifyError } = await client.auth.verifyOtp({
    email: address,
    token: link.properties!.email_otp,
    type: "email",
  });
  if (verifyError) throw verifyError;
  return client;
}

async function amrMethods(client: Db) {
  const { data } = await client.auth.getClaims();
  return (data!.claims.amr as { method: string }[]).map((e) => e.method);
}

describe("confirmation for sensitive actions (A02-003, OD-09)", () => {
  it("records an emailed-code sign-in as otp and a password sign-in as password", async () => {
    const user = await createTestUser("amr-methods", { mfa: false });
    expect(await amrMethods(user.client)).toEqual(["password"]);
    expect(await amrMethods(await emailCodeSession(user.email))).toEqual(["otp"]);
  });

  it("deletes an account after an emailed-code sign-in", async () => {
    const user = await createTestUser("delete-otp", { mfa: false });
    const client = await emailCodeSession(user.email);
    const { error } = await client.rpc("delete_own_account", { p_confirm_email: user.email });
    expect(error).toBeNull();
    const sql = rawDb();
    try {
      const rows = await sql`select 1 from auth.users where id = ${user.id}`;
      expect(rows).toHaveLength(0);
    } finally {
      await sql.end();
    }
  });

  it("refuses a deletion when the sign-in is not recent", async () => {
    const user = await createTestUser("delete-old", { mfa: false });
    const sql = rawDb();
    try {
      // Age the session's sign-in record, as if the user signed in an hour ago.
      await sql`
        update auth.mfa_amr_claims set created_at = now() - interval '1 hour',
                                       updated_at = now() - interval '1 hour'
         where session_id in (select id from auth.sessions where user_id = ${user.id})`;
    } finally {
      await sql.end();
    }
    await user.client.auth.refreshSession();
    const { error } = await user.client.rpc("delete_own_account", {
      p_confirm_email: user.email,
    });
    expect(error?.message).toMatch(/reauthentication_required/);
  });

  it("sends the sign-in code only to existing accounts", async () => {
    const { error } = await anon().auth.signInWithOtp({
      email: email("otp-unknown"),
      options: { shouldCreateUser: false, ...captcha },
    });
    expect(error?.code).toBe("otp_disabled");
  });
});

describe("password reset sessions (A03-001)", () => {
  it("an emailed-link session may set a new password without the current one", async () => {
    const user = await createTestUser("reset-otp", { mfa: false });
    const client = await emailCodeSession(user.email);
    const { error } = await client.auth.updateUser({ password: `${TEST_PASSWORD}-otp-reset` });
    expect(error).toBeNull();
  });

  it("an ordinary password session may not", async () => {
    const user = await createTestUser("reset-plain", { mfa: false });
    const { error } = await user.client.auth.updateUser({ password: `${TEST_PASSWORD}-plain` });
    expect(error?.code).toBe("current_password_required");
  });
});

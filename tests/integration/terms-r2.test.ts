import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { afterAll, describe, expect, it } from "vitest";
import { TERMS_VERSION } from "@/lib/legal";
import type { Database } from "@/types/database";
import { admin, anon, createOrg, createTestUser, rawDb, TEST_PASSWORD, type Db } from "./helpers";
import { captcha } from "../support/captcha";

/**
 * R2 (OD-03; A01-001, A02-002) against the real local Supabase Auth and Postgres: the current
 * Terms must be recorded durably and accurately before any organization data is reachable or
 * an organization can be joined, for every entry path (email sign-up, Google, existing users).
 */

const db = rawDb();
afterAll(() => db.end());

const address = (label: string) => `${label}-${randomUUID().slice(0, 8)}@cloudledger.test`;

async function acceptance(userId: string) {
  const rows = await db<{ version: string; method: string }[]>`
    select version, method from private.terms_acceptances where user_id = ${userId}`;
  return rows[0] ?? null;
}

/** Direct Auth sign-up (no form) with the given metadata, confirmed, then signed in. */
async function signUpDirect(data: Record<string, unknown>) {
  const email = address("terms-signup");
  const { data: signed, error } = await anon().auth.signUp({
    email,
    password: TEST_PASSWORD,
    options: { ...captcha, data },
  });
  expect(error).toBeNull();
  const id = signed.user!.id;
  await admin().auth.admin.updateUserById(id, { email_confirm: true });
  const client = createClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
  const { error: signInError } = await client.auth.signInWithPassword({
    email,
    password: TEST_PASSWORD,
    options: captcha,
  });
  expect(signInError).toBeNull();
  return { id, client };
}

async function status(client: Db) {
  const { data, error } = await client.rpc("terms_status").maybeSingle();
  expect(error).toBeNull();
  return data!;
}

describe("email sign-up records only the current version (A01-001)", () => {
  it("records the current version asserted by the sign-up request", async () => {
    const { id, client } = await signUpDirect({ full_name: "Terms", terms_version: TERMS_VERSION });
    expect(await acceptance(id)).toEqual({ version: TERMS_VERSION, method: "signup_metadata" });
    expect(await status(client)).toEqual({ current_version: TERMS_VERSION, accepted: true });
  });

  const cases: [string, Record<string, unknown>][] = [
    ["missing", { full_name: "Terms" }],
    ["malformed", { terms_version: "yes please" }],
    ["obsolete", { terms_version: "2025-01-01" }],
    ["future", { terms_version: "2099-12-31" }],
    ["not a string", { terms_version: { version: TERMS_VERSION } }],
    ["padded", { terms_version: ` ${TERMS_VERSION}` }],
  ];
  for (const [label, data] of cases) {
    it(`records nothing when the version is ${label}, and the gate holds`, async () => {
      const { id, client } = await signUpDirect(data);
      expect(await acceptance(id)).toBeNull();
      expect((await status(client)).accepted).toBe(false);
      const { error } = await client.rpc("create_organization", {
        p_name: "Before Terms",
        p_type: "msp",
        p_is_demo: false,
      });
      expect(error?.message).toBe("terms_not_accepted");
      const demo = await client.rpc("create_organization", {
        p_name: "Before Terms",
        p_type: "msp",
        p_is_demo: true,
      });
      expect(demo.error?.message).toBe("terms_not_accepted");
    });
  }
});

describe("the acceptance RPC (A02-002)", () => {
  it("records the current version only, for the caller, as `terms_screen`", async () => {
    const { id, client } = await signUpDirect({});
    for (const v of ["2025-01-01", "2099-12-31", "latest", ""]) {
      const { error } = await client.rpc("accept_terms", { p_version: v });
      expect(error?.code, v).toBe("22023");
    }
    expect(await acceptance(id)).toBeNull();
    const { error } = await client.rpc("accept_terms", { p_version: TERMS_VERSION });
    expect(error).toBeNull();
    expect(await acceptance(id)).toEqual({ version: TERMS_VERSION, method: "terms_screen" });
  });

  it("no longer takes a client-chosen method (the old Google path)", async () => {
    const { id, client } = await signUpDirect({});
    const { error } = await client.rpc(
      "accept_terms" as never,
      {
        p_version: TERMS_VERSION,
        p_method: "google",
      } as never,
    );
    expect(error).not.toBeNull();
    expect(await acceptance(id)).toBeNull();
  });

  it("is refused without a session", async () => {
    const { error } = await anon().rpc("accept_terms", { p_version: TERMS_VERSION });
    expect(error).not.toBeNull();
  });

  it("does not record a returning user again", async () => {
    const { id, client } = await signUpDirect({ terms_version: TERMS_VERSION });
    await db`update private.terms_acceptances set accepted_at = '2026-12-09T10:00:00Z' where user_id = ${id}`;
    await client.rpc("accept_terms", { p_version: TERMS_VERSION });
    const [row] = await db<{ method: string; accepted_at: Date }[]>`
      select method, accepted_at from private.terms_acceptances where user_id = ${id}`;
    expect(row!.method).toBe("signup_metadata");
    expect(row!.accepted_at.toISOString()).toBe("2026-12-09T10:00:00.000Z");
  });
});

describe("existing users without a current acceptance (OD-03)", () => {
  it("lose organization data until they accept the current version again", async () => {
    const owner = await createTestUser("terms-legacy");
    const orgId = await createOrg(owner, "Terms Legacy Org");
    const visible = async () =>
      (await owner.client.from("organizations").select("id").eq("id", orgId)).data?.length;
    expect(await visible()).toBe(1);

    // As if the Terms changed after this user accepted (an earlier version is on record).
    await db`update private.terms_acceptances set version = '2025-01-01', method = 'signup_checkbox'
              where user_id = ${owner.id}`;
    expect(await visible()).toBe(0);
    expect((await status(owner.client)).accepted).toBe(false);
    const members = await owner.client.from("organization_members").select("user_id");
    expect(members.data).toEqual([]);

    const { error } = await owner.client.rpc("accept_terms", { p_version: TERMS_VERSION });
    expect(error).toBeNull();
    expect(await visible()).toBe(1);
    expect(await acceptance(owner.id)).toEqual({ version: TERMS_VERSION, method: "terms_screen" });
  });

  it("cannot join an organization through an invitation before accepting", async () => {
    const owner = await createTestUser("terms-inviter");
    const orgId = await createOrg(owner, "Terms Invite Org");
    const invitee = await createTestUser("terms-invitee", { terms: false, mfa: false });
    const token = randomBytes(32).toString("base64url");
    const { error: insertError } = await admin()
      .from("organization_invitations")
      .insert({
        organization_id: orgId,
        email: invitee.email,
        role: "viewer",
        token_hash: createHash("sha256").update(token).digest("hex"),
        invited_by: owner.id,
        expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      });
    if (insertError) throw insertError;

    const refused = await invitee.client.rpc("accept_invitation", { p_token: token }).single();
    expect(refused.error?.message).toBe("terms_not_accepted");
    const none = await db`select 1 from public.organization_members
                           where user_id = ${invitee.id} and organization_id = ${orgId}`;
    expect(none.length).toBe(0);

    expect(
      (await invitee.client.rpc("accept_terms", { p_version: TERMS_VERSION })).error,
    ).toBeNull();
    const joined = await invitee.client.rpc("accept_invitation", { p_token: token }).single();
    expect(joined.error).toBeNull();
    const one = await db`select 1 from public.organization_members
                          where user_id = ${invitee.id} and organization_id = ${orgId}`;
    expect(one.length).toBe(1);
  });
});

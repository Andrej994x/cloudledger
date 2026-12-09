import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import type { Database } from "@/types/database";
import { admin, createTestUser, rawDb, TEST_PASSWORD, type TestUser } from "./helpers";
import { captcha } from "../support/captcha";

/**
 * Account security review (Phase 3), against the real local Auth, Data API, Storage and Postgres:
 *
 * - An access token stays signed until it expires, but once its session has ended (account
 *   deleted, or signed out) the Data API and the avatar Storage policies refuse it
 *   (`supabase/migrations/20261211000200_session_checks.sql`).
 * - Disconnecting Google keeps the account email (Supabase Auth's documented unlink rules), and
 *   the only identity can never be removed.
 * - Supabase Auth's security notifications reach the account holder after password, email and
 *   sign-in method changes (`[auth.email.notification.*]` in supabase/config.toml).
 *
 * Google itself cannot run here: a Google identity is simulated by inserting its
 * `auth.identities` row, which is what Supabase Auth stores after a real link.
 */

const MAILPIT = process.env.MAILPIT_URL ?? "http://127.0.0.1:54324";

function asToken(token: string) {
  return createClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: `Bearer ${token}` } },
    },
  );
}

async function accessToken(user: TestUser) {
  const { data } = await user.client.auth.getSession();
  return data.session!.access_token;
}

/** Subjects of the messages Mailpit holds for `to`, waiting up to 10 s for `expected`. */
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

/** Simulates a linked Google identity for `user` (the row Supabase Auth writes on linking). */
async function addGoogleIdentity(user: TestUser) {
  const sub = `google-${randomUUID()}`;
  const sql = rawDb();
  try {
    await sql`
      insert into auth.identities (provider_id, user_id, identity_data, provider, created_at, updated_at)
      values (${sub}, ${user.id}, ${sql.json({ sub, email: `${sub}@gmail.test`, email_verified: true })},
              'google', now(), now())`;
  } finally {
    await sql.end();
  }
}

async function accountEmails(userId: string) {
  const sql = rawDb();
  try {
    const [row] = await sql`
      select u.email as auth_email, p.email as profile_email
        from auth.users u left join public.profiles p on p.id = u.id
       where u.id = ${userId}`;
    return row;
  } finally {
    await sql.end();
  }
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe("tokens of ended sessions", () => {
  it("are refused by the Data API and Storage once the account is deleted", async () => {
    const user = await createTestUser("ended-deleted");
    const token = await accessToken(user);
    const old = asToken(token);
    expect((await old.from("profiles").select("id")).data).toHaveLength(1);

    // The real deletion path: a fresh sign-in, the typed email, delete_own_account.
    const { error } = await user.client.rpc("delete_own_account", { p_confirm_email: user.email });
    expect(error).toBeNull();

    const rest = await old.from("profiles").select("id");
    expect(rest.status).toBe(401);
    expect(rest.error?.code).toBe("session_ended");
    const rpc = await old.rpc("account_auth_methods");
    expect(rpc.error?.code).toBe("session_ended");
    const upload = await old.storage
      .from("avatars")
      .upload(`${user.id}/avatar-${randomUUID().replaceAll("-", "")}.png`, PNG, {
        contentType: "image/png",
      });
    expect(upload.error).not.toBeNull();
  });

  it("are refused after signing out everywhere, while other sessions keep working", async () => {
    const user = await createTestUser("ended-signout");
    const other = await createTestUser("ended-bystander");
    const old = asToken(await accessToken(user));
    await user.client.auth.signOut({ scope: "global" });

    const rest = await old.from("profiles").select("id");
    expect(rest.status).toBe(401);
    expect(rest.error?.code).toBe("session_ended");

    const fine = await other.client.from("profiles").select("id");
    expect(fine.error).toBeNull();
    expect(fine.data).toHaveLength(1);
    const service = await admin().from("profiles").select("id").eq("id", other.id);
    expect(service.data).toHaveLength(1);
  });
});

describe("disconnecting Google", () => {
  it("keeps the account email and the password sign-in", async () => {
    const user = await createTestUser("unlink-keeps");
    await addGoogleIdentity(user);
    await user.client.auth.refreshSession();
    const { data } = await user.client.auth.getUserIdentities();
    const google = data!.identities.find((i) => i.provider === "google")!;

    expect((await user.client.auth.unlinkIdentity(google)).error).toBeNull();
    expect(await accountEmails(user.id)).toEqual({
      auth_email: user.email,
      profile_email: user.email,
    });
    const again = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
      { auth: { persistSession: false } },
    );
    const signIn = await again.auth.signInWithPassword({
      email: user.email,
      password: TEST_PASSWORD,
      options: captcha,
    });
    expect(signIn.error).toBeNull();
  });

  it("keeps a changed email address too", async () => {
    const user = await createTestUser("unlink-changed");
    const newEmail = `unlink-new-${randomUUID().slice(0, 8)}@cloudledger.test`;
    expect((await user.client.auth.updateUser({ email: newEmail })).error).toBeNull();
    const sql = rawDb();
    try {
      // Both confirmation links (double_confirm_changes), as the user would open them.
      const [tokens] = await sql`
        select email_change_token_current as current, email_change_token_new as next
          from auth.users where id = ${user.id}`;
      for (const token_hash of [tokens!.current, tokens!.next])
        expect(
          (await user.client.auth.verifyOtp({ type: "email_change", token_hash })).error,
        ).toBeNull();
    } finally {
      await sql.end();
    }
    expect((await accountEmails(user.id))!.auth_email).toBe(newEmail);

    await addGoogleIdentity(user);
    await user.client.auth.refreshSession();
    const { data } = await user.client.auth.getUserIdentities();
    const google = data!.identities.find((i) => i.provider === "google")!;
    expect((await user.client.auth.unlinkIdentity(google)).error).toBeNull();
    expect(await accountEmails(user.id)).toEqual({ auth_email: newEmail, profile_email: newEmail });
  });

  it("never removes a Google identity that is the only one, even with a password", async () => {
    const user = await createTestUser("unlink-only");
    await addGoogleIdentity(user);
    const sql = rawDb();
    try {
      await sql`delete from auth.identities where user_id = ${user.id} and provider = 'email'`;
    } finally {
      await sql.end();
    }
    await user.client.auth.refreshSession();
    const { data } = await user.client.auth.getUserIdentities();
    expect(data!.identities.map((i) => i.provider)).toEqual(["google"]);
    const { error } = await user.client.auth.unlinkIdentity(data!.identities[0]!);
    expect(error?.code).toBe("single_identity_not_deletable");
  });
});

describe("security notifications", () => {
  it("tell the account holder when the password changes", async () => {
    const user = await createTestUser("notify-password");
    const { error } = await user.client.auth.updateUser({
      password: `${TEST_PASSWORD}-new`,
      current_password: TEST_PASSWORD,
    });
    expect(error).toBeNull();
    expect(await mailSubjects(user.email, "Your CloudLedger password was changed")).toContain(
      "Your CloudLedger password was changed",
    );
  });

  it("tell the account holder when a first password is set", async () => {
    // A Google-only account has no password; Supabase Auth then needs no current password and,
    // for a session under 24 hours old, no emailed code. The notification is the safeguard.
    const user = await createTestUser("notify-first");
    const sql = rawDb();
    try {
      await sql`update auth.users set encrypted_password = '' where id = ${user.id}`;
    } finally {
      await sql.end();
    }
    expect(
      (await user.client.auth.updateUser({ password: `${TEST_PASSWORD}-first` })).error,
    ).toBeNull();
    expect(await mailSubjects(user.email, "Your CloudLedger password was changed")).toContain(
      "Your CloudLedger password was changed",
    );
  });

  it("tell the account holder when a sign-in method is removed", async () => {
    const user = await createTestUser("notify-unlink");
    await addGoogleIdentity(user);
    await user.client.auth.refreshSession();
    const { data } = await user.client.auth.getUserIdentities();
    const google = data!.identities.find((i) => i.provider === "google")!;
    expect((await user.client.auth.unlinkIdentity(google)).error).toBeNull();
    const subject = "A sign-in method was removed from your CloudLedger account";
    expect(await mailSubjects(user.email, subject)).toContain(subject);
  });

  it("tell the old address when the email address changes", async () => {
    const user = await createTestUser("notify-email");
    const newEmail = `notify-new-${randomUUID().slice(0, 8)}@cloudledger.test`;
    expect((await user.client.auth.updateUser({ email: newEmail })).error).toBeNull();
    const sql = rawDb();
    try {
      const [tokens] = await sql`
        select email_change_token_current as current, email_change_token_new as next
          from auth.users where id = ${user.id}`;
      for (const token_hash of [tokens!.current, tokens!.next])
        await user.client.auth.verifyOtp({ type: "email_change", token_hash });
    } finally {
      await sql.end();
    }
    const subject = "Your CloudLedger email address was changed";
    expect(await mailSubjects(user.email, subject)).toContain(subject);
  });
});

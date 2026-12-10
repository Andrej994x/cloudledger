import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { afterAll, describe, expect, it } from "vitest";
import type { Database } from "@/types/database";
import { admin, createTestUser, rawDb, signInAal1, type TestUser } from "./helpers";

/**
 * R3a termination × interface matrix (A06-NV-1, A06-NV-3, A06-NV-4; OD-07, OD-13): after each
 * way a session can end, a token issued to it before the end is refused by tables, RPCs and
 * Storage, and its refresh token either fails or yields a token that is refused as well.
 * Positive controls: a bystander's session keeps working, and a new sign-in works again.
 */

const db = rawDb();
afterAll(() => db.end());

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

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

async function tokens(user: TestUser) {
  const { data } = await user.client.auth.getSession();
  return { access: data.session!.access_token, refresh: data.session!.refresh_token };
}

/** Every interface refuses the token. */
async function expectRefused(user: TestUser, token: string, label: string) {
  const old = asToken(token);
  const rest = await old.from("profiles").select("id");
  expect(rest.error?.code, `${label}: table`).toBe("session_ended");
  const rpc = await old.rpc("current_session");
  expect(rpc.error?.code, `${label}: rpc`).toBe("session_ended");
  // Storage: a picture in the user's own folder (stored by the server since R4) is not readable.
  const path = `${user.id}/avatar-${randomUUID().replaceAll("-", "")}.png`;
  await admin().storage.from("avatars").upload(path, PNG, { contentType: "image/png" });
  const read = await old.storage.from("avatars").download(path);
  expect(read.data, `${label}: storage`).toBeNull();
  await admin().storage.from("avatars").remove([path]);
}

/** The refresh token fails, or the refreshed token is refused as well. */
async function expectRefreshUseless(user: TestUser, refresh: string, label: string) {
  const fresh = createClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
  const { data, error } = await fresh.auth.refreshSession({ refresh_token: refresh });
  if (error) return "refused";
  await expectRefused(user, data.session!.access_token, `${label} (refreshed)`);
  return "refreshed but refused";
}

type Termination = {
  name: string;
  end: (user: TestUser) => Promise<void>;
  /** Supabase Auth revokes the refresh token (otherwise only the database refuses data). */
  revokesRefresh: boolean;
  canSignInAgain: boolean;
};

const TERMINATIONS: Termination[] = [
  {
    name: "own sign-out",
    end: async (u) => void (await u.client.auth.signOut({ scope: "local" })),
    revokesRefresh: true,
    canSignInAgain: true,
  },
  {
    name: "sign out everywhere, from another session",
    end: async (u) => void (await (await signInAal1(u)).auth.signOut({ scope: "global" })),
    revokesRefresh: true,
    canSignInAgain: true,
  },
  {
    name: "sign out other sessions, from another session",
    end: async (u) => void (await (await signInAal1(u)).auth.signOut({ scope: "others" })),
    revokesRefresh: true,
    canSignInAgain: true,
  },
  {
    name: "account deleted",
    end: async (u) => void (await admin().auth.admin.deleteUser(u.id)),
    revokesRefresh: true,
    canSignInAgain: false,
  },
  {
    name: "email address changed (OD-13)",
    end: async (u) =>
      void (await admin().auth.admin.updateUserById(u.id, {
        email: `changed-${randomUUID().slice(0, 8)}@cloudledger.test`,
      })),
    revokesRefresh: false,
    canSignInAgain: false, // the address changed; covered by the dedicated test below
  },
  {
    name: "older than the maximum session age (OD-07)",
    end: async (u) => {
      await db`update auth.sessions set created_at = now() - interval '169 hours'
                where user_id = ${u.id}`;
    },
    revokesRefresh: false,
    canSignInAgain: true,
  },
];

describe("a session that has ended is refused on every interface", () => {
  for (const t of TERMINATIONS) {
    it(t.name, async () => {
      const user = await createTestUser(`term-${t.name.slice(0, 12).replace(/\W+/g, "-")}`, {
        mfa: false,
      });
      const bystander = await createTestUser("term-bystander", { mfa: false });
      const { access, refresh } = await tokens(user);
      expect((await asToken(access).from("profiles").select("id")).data).toHaveLength(1);

      await t.end(user);

      await expectRefused(user, access, t.name);
      const outcome = await expectRefreshUseless(user, refresh, t.name);
      if (t.revokesRefresh) expect(outcome, t.name).toBe("refused");

      // Positive controls.
      expect((await bystander.client.from("profiles").select("id")).data).toHaveLength(1);
      if (t.canSignInAgain) {
        const again = await signInAal1(user);
        expect((await again.from("profiles").select("id")).data).toHaveLength(1);
      }
    });
  }

  it("removing the authenticator stops the session's aal2 tokens at once (downgrade)", async () => {
    const user = await createTestUser("term-downgrade");
    const { access } = await tokens(user);
    const { error } = await user.client.auth.mfa.unenroll({ factorId: user.totp!.factorId });
    expect(error).toBeNull();
    await expectRefused(user, access, "downgrade");
  });

  it("after an email change only sessions created afterwards receive data (OD-13)", async () => {
    const user = await createTestUser("term-email", { mfa: false });
    const before = (await tokens(user)).access;
    const email = `changed-${randomUUID().slice(0, 8)}@cloudledger.test`;
    await admin().auth.admin.updateUserById(user.id, { email });
    await expectRefused(user, before, "email change");
    const after = await signInAal1({ email });
    expect((await after.from("profiles").select("id")).data).toHaveLength(1);
  });
});

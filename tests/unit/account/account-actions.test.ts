import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Account Server Functions: the order of checks before an irreversible deletion and the
 * guard that keeps a way to sign in when Google is disconnected. Supabase is scripted; the
 * database rules themselves are covered by supabase/tests/database/021_account_settings.
 */

const USER = "00000000-0000-4000-8000-0000000000a1";
const now = () => Math.floor(Date.now() / 1000);

const getUser = vi.fn();
const getClaims = vi.fn();
const unlinkIdentity = vi.fn();
const signOut = vi.fn();
const rpc = vi.fn();
const mfaStatus = vi.fn();
const maybeSingle = vi.fn();
const list = vi.fn();
const remove = vi.fn();
const cookieDelete = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser, getClaims, unlinkIdentity, signOut },
    rpc: (name: string, args?: unknown) => {
      if (name === "account_auth_methods") return { maybeSingle };
      if (name === "mfa_status") return { maybeSingle: mfaStatus };
      return rpc(name, args);
    },
    storage: { from: () => ({ list, remove }) },
  }),
}));
vi.mock("@/server/workspace", () => ({ ACTIVE_ORG_COOKIE: "cl_org" }));
vi.mock("next/headers", () => ({ cookies: async () => ({ delete: cookieDelete }) }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`redirect ${url}`);
  },
}));

const { deleteAccount, unlinkGoogle } = await import("@/server/account");

const google = { identity_id: "g1", provider: "google", id: "g", user_id: USER };
const email = {
  identity_id: "e1",
  provider: "email",
  id: "e",
  user_id: USER,
  identity_data: { email: "Me@Example.com" },
};

beforeEach(() => {
  getUser.mockReset().mockResolvedValue({
    data: { user: { id: USER, email: "me@example.com", identities: [email, google] } },
  });
  getClaims.mockReset().mockResolvedValue({
    data: { claims: { sub: USER, amr: [{ method: "password", timestamp: now() - 30 }] } },
  });
  unlinkIdentity.mockReset().mockResolvedValue({ data: {}, error: null });
  signOut.mockReset().mockResolvedValue({ error: null });
  maybeSingle
    .mockReset()
    .mockResolvedValue({ data: { has_password: true, email_confirmed: true }, error: null });
  rpc.mockReset().mockImplementation(async (name: string) => ({
    data: name === "account_deletion_check" ? [] : null,
    error: null,
  }));
  // An account without two-step verification unless a test says otherwise.
  mfaStatus.mockReset().mockResolvedValue({
    data: { aal: "aal1", mfa_required: false, has_verified_factor: false, real_memberships: 0 },
    error: null,
  });
  list.mockReset().mockResolvedValue({ data: [], error: null });
  remove.mockReset().mockResolvedValue({ data: [], error: null });
  cookieDelete.mockReset();
});

describe("unlinkGoogle", () => {
  it("unlinks when a password keeps the account reachable", async () => {
    expect(await unlinkGoogle()).toEqual({});
    expect(unlinkIdentity).toHaveBeenCalledExactlyOnceWith(google);
  });

  it("refuses without a usable password", async () => {
    maybeSingle.mockResolvedValue({
      data: { has_password: false, email_confirmed: true },
      error: null,
    });
    expect((await unlinkGoogle()).error).toMatch(/Set a password first/);
    maybeSingle.mockResolvedValue({
      data: { has_password: true, email_confirmed: false },
      error: null,
    });
    expect((await unlinkGoogle()).error).toMatch(/Set a password first/);
    expect(unlinkIdentity).not.toHaveBeenCalled();
  });

  it("refuses to remove the only identity", async () => {
    getUser.mockResolvedValue({
      data: { user: { id: USER, email: "me@example.com", identities: [google] } },
    });
    expect((await unlinkGoogle()).error).toMatch(/only identity/);
    expect(unlinkIdentity).not.toHaveBeenCalled();
  });

  it("refuses when the email sign-in is for another address than the account", async () => {
    // Supabase Auth would then replace the account email with another identity's email.
    for (const identity_data of [{ email: "old@example.com" }, {}]) {
      getUser.mockResolvedValue({
        data: {
          user: {
            id: USER,
            email: "me@example.com",
            identities: [{ ...email, identity_data }, google],
          },
        },
      });
      expect((await unlinkGoogle()).error).toMatch(/does not match your account email/);
    }
    expect(unlinkIdentity).not.toHaveBeenCalled();
  });

  it("maps Supabase Auth refusals", async () => {
    unlinkIdentity.mockResolvedValue({ error: { code: "single_identity_not_deletable" } });
    expect((await unlinkGoogle()).error).toMatch(/only identity/);
  });

  it("requires a session", async () => {
    getUser.mockResolvedValue({ data: { user: null } });
    await expect(unlinkGoogle()).rejects.toThrow(/redirect \/login/);
  });

  it("requires a verified (aal2) session when two-step verification applies", async () => {
    mfaStatus.mockResolvedValue({
      data: { aal: "aal1", mfa_required: true, has_verified_factor: true, real_memberships: 1 },
      error: null,
    });
    expect((await unlinkGoogle()).error).toMatch(/authenticator/);
    expect(unlinkIdentity).not.toHaveBeenCalled();
  });
});

describe("deleteAccount", () => {
  it("removes pictures, deletes the account, clears cookies and leaves", async () => {
    list.mockResolvedValue({ data: [{ name: "avatar-0123456789.png" }], error: null });
    await expect(deleteAccount(" Me@Example.com ")).rejects.toThrow(
      "redirect /login?notice=account_deleted",
    );
    expect(remove).toHaveBeenCalledWith([`${USER}/avatar-0123456789.png`]);
    expect(rpc).toHaveBeenLastCalledWith("delete_own_account", {
      p_confirm_email: " Me@Example.com ",
    });
    expect(signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(cookieDelete).toHaveBeenCalledWith("cl_org");
  });

  it("needs the typed email before anything else", async () => {
    expect(await deleteAccount("other@example.com")).toMatchObject({ code: "confirm" });
    expect(await deleteAccount(42)).toMatchObject({ code: "confirm" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("needs a sign-in within 10 minutes", async () => {
    getClaims.mockResolvedValue({
      data: { claims: { sub: USER, amr: [{ method: "oauth", timestamp: now() - 3600 }] } },
    });
    expect(await deleteAccount("me@example.com")).toMatchObject({ code: "reauth" });
    expect(list).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalledWith("delete_own_account", expect.anything());
  });

  it("stops before touching anything when the user is a last owner", async () => {
    rpc.mockImplementation(async () => ({
      data: [{ name: "Acme", other_members: 2, blocking: true }],
      error: null,
    }));
    const res = await deleteAccount("me@example.com");
    expect(res).toMatchObject({ code: "last_owner" });
    expect(res.error).toMatch(/Acme/);
    expect(list).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it("keeps the session when the database refuses", async () => {
    rpc.mockImplementation(async (name: string) =>
      name === "account_deletion_check"
        ? { data: [], error: null }
        : { data: null, error: { message: "reauthentication_required" } },
    );
    expect(await deleteAccount("me@example.com")).toMatchObject({ code: "reauth" });
    expect(signOut).not.toHaveBeenCalled();
  });

  it("does not delete when the pictures cannot be removed", async () => {
    list.mockResolvedValue({ data: [{ name: "avatar-0123456789.png" }], error: null });
    remove.mockResolvedValue({ data: null, error: { message: "denied" } });
    expect(await deleteAccount("me@example.com")).toMatchObject({ code: "failed" });
    expect(rpc).not.toHaveBeenCalledWith("delete_own_account", expect.anything());
  });

  it("rejects a token for another user than the session", async () => {
    getClaims.mockResolvedValue({ data: { claims: { sub: "someone-else", amr: [] } } });
    await expect(deleteAccount("me@example.com")).rejects.toThrow(/redirect \/login/);
  });

  describe("with two-step verification", () => {
    beforeEach(() => {
      mfaStatus.mockResolvedValue({
        data: { aal: "aal2", mfa_required: true, has_verified_factor: true, real_memberships: 1 },
        error: null,
      });
    });

    it("asks for a recent authenticator code before touching anything (a fresh password is not enough)", async () => {
      getClaims.mockResolvedValue({
        data: {
          claims: {
            sub: USER,
            aal: "aal2",
            amr: [
              { method: "password", timestamp: now() - 10 },
              { method: "totp", timestamp: now() - 3600 },
            ],
          },
        },
      });
      list.mockResolvedValue({ data: [{ name: "avatar-0123456789.png" }], error: null });
      expect(await deleteAccount("me@example.com")).toMatchObject({ stepUp: true });
      expect(list).not.toHaveBeenCalled();
      expect(remove).not.toHaveBeenCalled();
      expect(rpc).not.toHaveBeenCalledWith("delete_own_account", expect.anything());
    });

    it("deletes after a recent authenticator code", async () => {
      getClaims.mockResolvedValue({
        data: {
          claims: { sub: USER, aal: "aal2", amr: [{ method: "totp", timestamp: now() - 30 }] },
        },
      });
      await expect(deleteAccount("me@example.com")).rejects.toThrow(
        "redirect /login?notice=account_deleted",
      );
    });

    it("passes the database's step-up refusal on to the dialog", async () => {
      getClaims.mockResolvedValue({
        data: {
          claims: { sub: USER, aal: "aal2", amr: [{ method: "totp", timestamp: now() - 30 }] },
        },
      });
      rpc.mockImplementation(async (name: string) =>
        name === "account_deletion_check"
          ? { data: [], error: null }
          : { data: null, error: { code: "42501", message: "mfa_step_up_required" } },
      );
      expect(await deleteAccount("me@example.com")).toMatchObject({ stepUp: true });
      expect(signOut).not.toHaveBeenCalled();
    });
  });
});

import { describe, expect, it } from "vitest";
import { newAvatarPath } from "@/lib/account/avatar";
import { addMember, admin, anon, createOrg, createTestUser, TEST_PASSWORD } from "./helpers";
import { captcha } from "../support/captcha";

/**
 * Account & profile settings against the local Supabase stack (Auth, Storage, Postgres):
 * profile pictures are private to their owner, the password change requires the current
 * password, Supabase Auth keeps at least one identity, and self-service deletion needs a
 * recent sign-in and removes the user without touching anyone else's data.
 */

const PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const png = () => new Blob([PNG], { type: "image/png" });
const TEST_ONLY_NEW_PASSWORD = "TEST_ONLY_Cedar8bark!";

describe("profile pictures", () => {
  it("are stored in the owner's folder and readable only by the owner", async () => {
    const a = await createTestUser("avatar-a");
    const b = await createTestUser("avatar-b");
    const org = await createOrg(a, "Avatar Org");
    await addMember(org, b, "admin");
    const path = newAvatarPath(a.id, "image/png");

    const up = await a.client.storage.from("avatars").upload(path, png(), {
      contentType: "image/png",
      upsert: false,
    });
    expect(up.error).toBeNull();
    const signed = await a.client.storage.from("avatars").createSignedUrl(path, 60);
    expect(signed.error).toBeNull();
    expect((await fetch(signed.data!.signedUrl)).status).toBe(200);

    // Same organization, still private.
    expect((await b.client.storage.from("avatars").download(path)).data).toBeNull();
    expect((await b.client.storage.from("avatars").createSignedUrl(path, 60)).data).toBeNull();
    expect((await b.client.storage.from("avatars").list(a.id)).data ?? []).toHaveLength(0);
    // Not public: the public URL does not serve it.
    const publicUrl = anon().storage.from("avatars").getPublicUrl(path).data.publicUrl;
    expect((await fetch(publicUrl)).status).toBeGreaterThanOrEqual(400);
    expect((await anon().storage.from("avatars").download(path)).data).toBeNull();
    // Others cannot delete it.
    await b.client.storage.from("avatars").remove([path]);
    expect((await a.client.storage.from("avatars").download(path)).data).not.toBeNull();
  });

  it("cannot be written into another user's folder, overwritten, or be another type", async () => {
    const a = await createTestUser("avatar-c");
    const b = await createTestUser("avatar-d");
    const intoOther = await b.client.storage
      .from("avatars")
      .upload(newAvatarPath(a.id, "image/png"), png(), { contentType: "image/png" });
    expect(intoOther.error).not.toBeNull();

    const path = newAvatarPath(a.id, "image/png");
    expect(
      (await a.client.storage.from("avatars").upload(path, png(), { contentType: "image/png" }))
        .error,
    ).toBeNull();
    const overwrite = await a.client.storage
      .from("avatars")
      .upload(path, png(), { contentType: "image/png", upsert: true });
    expect(overwrite.error).not.toBeNull();

    const html = await a.client.storage
      .from("avatars")
      .upload(newAvatarPath(a.id, "image/png"), new Blob(["<script>"], { type: "text/html" }), {
        contentType: "text/html",
      });
    expect(html.error).not.toBeNull();

    const tooBig = await a.client.storage
      .from("avatars")
      .upload(newAvatarPath(a.id, "image/png"), new Blob([new Uint8Array(2 * 1024 * 1024 + 1)]), {
        contentType: "image/png",
      });
    expect(tooBig.error).not.toBeNull();
  });

  it("can only be referenced from the owner's own profile", async () => {
    const a = await createTestUser("avatar-e");
    const b = await createTestUser("avatar-f");
    const own = newAvatarPath(a.id, "image/webp");
    expect(
      (await a.client.from("profiles").update({ avatar_path: own }).eq("id", a.id)).error,
    ).toBeNull();
    const theirs = await b.client.from("profiles").update({ avatar_path: own }).eq("id", b.id);
    expect(theirs.error?.code).toBe("23514");
    const other = await b.client
      .from("profiles")
      .update({ avatar_path: null })
      .eq("id", a.id)
      .select("id");
    expect(other.data ?? []).toHaveLength(0);
  });
});

describe("password and sign-in methods", () => {
  it("requires the current password to change it", async () => {
    const u = await createTestUser("pw-change");
    const missing = await u.client.auth.updateUser({ password: TEST_ONLY_NEW_PASSWORD });
    expect(missing.error?.code).toBe("current_password_required");
    const wrong = await u.client.auth.updateUser({
      password: TEST_ONLY_NEW_PASSWORD,
      current_password: "TEST_ONLY_Wrong1pass",
    });
    // GoTrue v2.197 reports `current_password_invalid` (newer versions: `_mismatch`).
    expect(wrong.error?.code).toMatch(/^current_password_(invalid|mismatch)$/);
    const right = await u.client.auth.updateUser({
      password: TEST_ONLY_NEW_PASSWORD,
      current_password: TEST_PASSWORD,
    });
    expect(right.error).toBeNull();
    const signIn = await anon().auth.signInWithPassword({
      email: u.email,
      password: TEST_ONLY_NEW_PASSWORD,
      options: captcha,
    });
    expect(signIn.error).toBeNull();
  });

  it("reports the caller's own methods only", async () => {
    const u = await createTestUser("methods");
    const { data, error } = await u.client.rpc("account_auth_methods").maybeSingle();
    expect(error).toBeNull();
    expect(data).toEqual({ has_password: true, email_confirmed: true, providers: ["email"] });
    expect((await anon().rpc("account_auth_methods")).error).not.toBeNull();
  });

  it("never unlinks the only identity (manual linking is off, OD-06)", async () => {
    const u = await createTestUser("single-identity");
    const { data } = await u.client.auth.getUserIdentities();
    const email = data!.identities.find((i) => i.provider === "email")!;
    const res = await u.client.auth.unlinkIdentity(email);
    expect(res.error?.code).toBe("manual_linking_disabled");
  });

  it("starts a secure email change without changing the address yet", async () => {
    const u = await createTestUser("email-change");
    const next = `changed-${u.email}`;
    const res = await u.client.auth.updateUser({ email: next });
    expect(res.error).toBeNull();
    expect(res.data.user?.email).toBe(u.email);
    expect(res.data.user?.new_email).toBe(next);
    const { data: profile } = await u.client
      .from("profiles")
      .select("email")
      .eq("id", u.id)
      .single();
    expect(profile?.email).toBe(u.email);
  });
});

describe("account deletion", () => {
  it("deletes a recently signed-in user and the organization only they belonged to", async () => {
    const u = await createTestUser("delete-solo");
    const org = await createOrg(u, "Solo Delete Org");
    const path = newAvatarPath(u.id, "image/png");
    await u.client.storage.from("avatars").upload(path, png(), { contentType: "image/png" });

    // Pictures first (Storage API), then the account.
    const blocked = await u.client.rpc("delete_own_account", { p_confirm_email: u.email });
    expect(blocked.error?.message).toMatch(/avatars_remaining/);
    await u.client.storage.from("avatars").remove([path]);
    const wrong = await u.client.rpc("delete_own_account", { p_confirm_email: "x@example.com" });
    expect(wrong.error?.message).toMatch(/confirmation_mismatch/);

    const { data: session } = await u.client.auth.getSession();
    const refreshToken = session.session!.refresh_token;
    const res = await u.client.rpc("delete_own_account", { p_confirm_email: u.email });
    expect(res.error).toBeNull();

    const db = admin();
    expect((await db.auth.admin.getUserById(u.id)).data.user).toBeNull();
    expect((await db.from("organizations").select("id").eq("id", org)).data).toHaveLength(0);
    expect((await db.from("profiles").select("id").eq("id", u.id)).data).toHaveLength(0);
    // Sign-in and refresh no longer work.
    expect(
      (
        await anon().auth.signInWithPassword({
          email: u.email,
          password: TEST_PASSWORD,
          options: captcha,
        })
      ).error?.code,
    ).toBe("invalid_credentials");
    expect(
      (await anon().auth.refreshSession({ refresh_token: refreshToken })).error,
    ).not.toBeNull();
  });

  it("protects the last owner and keeps shared organizations for everyone else", async () => {
    const owner = await createTestUser("delete-owner");
    const member = await createTestUser("delete-member");
    const org = await createOrg(owner, "Shared Delete Org");
    await addMember(org, member, "viewer");

    const check = await owner.client.rpc("account_deletion_check");
    expect(check.data).toEqual([
      { organization_id: org, name: "Shared Delete Org", other_members: 1, blocking: true },
    ]);
    const refused = await owner.client.rpc("delete_own_account", { p_confirm_email: owner.email });
    expect(refused.error?.message).toMatch(/last_owner/);

    expect(
      (await member.client.rpc("delete_own_account", { p_confirm_email: member.email })).error,
    ).toBeNull();
    const db = admin();
    expect((await db.from("organizations").select("id").eq("id", org)).data).toHaveLength(1);
    expect(
      (await db.from("organization_members").select("user_id").eq("organization_id", org)).data,
    ).toEqual([{ user_id: owner.id }]);
    expect((await db.auth.admin.getUserById(owner.id)).data.user?.id).toBe(owner.id);
  });

  it("is not available without a session", async () => {
    const res = await anon().rpc("delete_own_account", { p_confirm_email: "a@example.com" });
    expect(res.error).not.toBeNull();
  });
});

import sharp from "sharp";
import { afterAll, describe, expect, it } from "vitest";
import { AVATAR_BUCKET, newAvatarPath } from "@/lib/account/avatar";
import { removeAllAvatars, sweepOrphanAvatars } from "@/lib/account/avatar-cleanup";
import { reencodeAvatar } from "@/server/avatar-image";
import { admin, createTestUser, rawDb } from "./helpers";

/**
 * R4 (A04-001, A04-002, A04-005, A04-NV-2, A04-NV-4 served headers, A08-M15) against the local
 * stack's real Storage. Users cannot write pictures, so they cannot mint signed upload URLs that
 * outlive their account; the server's own writes that lose a race with deletion become orphans
 * the sweep removes; account deletion empties folders of any size.
 */

const db = rawDb();
afterAll(() => db.end());

const objectsIn = async (userId: string) =>
  (
    await db<{ n: number }[]>`
      select count(*)::int as n from storage.objects
       where bucket_id = 'avatars' and (storage.foldername(name))[1] = ${userId}`
  )[0]!.n;

const picture = async () =>
  reencodeAvatar(
    new Uint8Array(
      await sharp({ create: { width: 300, height: 200, channels: 3, background: "#228844" } })
        .png()
        .toBuffer(),
    ),
  );

/** Sweeps only `userId`'s folder, so parallel suites' fresh uploads are never touched. */
const sweepFolder = (userId: string) => {
  const bucket = admin().storage.from(AVATAR_BUCKET);
  return sweepOrphanAvatars({
    orphans: async () => {
      const { data, error } = await admin().rpc("avatar_orphans", { p_grace_seconds: 0 });
      return {
        data: data?.map((r) => r.name).filter((n) => n.startsWith(`${userId}/`)) ?? null,
        error,
      };
    },
    remove: async (paths) => ({ error: (await bucket.remove(paths)).error }),
  });
};

describe("signed uploads after account deletion (A04-001)", () => {
  it("a user cannot mint a signed upload URL, so nothing can be uploaded after deletion", async () => {
    const u = await createTestUser("r4-signed");
    const path = newAvatarPath(u.id, "image/png");
    const signed = await u.client.storage.from(AVATAR_BUCKET).createSignedUploadUrl(path);
    expect(signed.error).not.toBeNull();
    expect(signed.data).toBeNull();

    const deleted = await u.client.rpc("delete_own_account", { p_confirm_email: u.email });
    expect(deleted.error).toBeNull();
    expect(await objectsIn(u.id)).toBe(0);
  });

  it("a server write that loses the race with deletion becomes an orphan the sweep removes", async () => {
    const u = await createTestUser("r4-race");
    expect(
      (await u.client.rpc("delete_own_account", { p_confirm_email: u.email })).error,
    ).toBeNull();
    // The server's upload completes after the account is gone (its profile update then fails).
    const path = newAvatarPath(u.id, "image/webp");
    const up = await admin()
      .storage.from(AVATAR_BUCKET)
      .upload(path, await picture(), { contentType: "image/webp" });
    expect(up.error).toBeNull();
    expect(await objectsIn(u.id)).toBe(1);

    const res = await sweepFolder(u.id);
    expect(res).toEqual({ removed: 1, failed: false });
    expect(await objectsIn(u.id)).toBe(0);
  });
});

describe("cleanup (A04-002, A04-NV-2, OD-10)", () => {
  it("account deletion removes a folder of more than 100 pictures, then succeeds", async () => {
    const u = await createTestUser("r4-many");
    const bucket = admin().storage.from(AVATAR_BUCKET);
    const image = await picture();
    for (let i = 0; i < 130; i += 10)
      await Promise.all(
        Array.from({ length: 10 }, () =>
          bucket.upload(newAvatarPath(u.id, "image/webp"), image, { contentType: "image/webp" }),
        ),
      );
    expect(await objectsIn(u.id)).toBe(130);

    const blocked = await u.client.rpc("delete_own_account", { p_confirm_email: u.email });
    expect(blocked.error?.message).toMatch(/avatars_remaining/);
    expect(await removeAllAvatars(u.client.storage.from(AVATAR_BUCKET), u.id)).toBe(true);
    expect(await objectsIn(u.id)).toBe(0);
    expect(
      (await u.client.rpc("delete_own_account", { p_confirm_email: u.email })).error,
    ).toBeNull();
  }, 120_000);

  it("a replaced picture is swept; the current one is kept", async () => {
    const u = await createTestUser("r4-replace");
    const bucket = admin().storage.from(AVATAR_BUCKET);
    const image = await picture();
    const old = newAvatarPath(u.id, "image/webp");
    const current = newAvatarPath(u.id, "image/webp");
    for (const p of [old, current])
      expect((await bucket.upload(p, image, { contentType: "image/webp" })).error).toBeNull();
    expect(
      (await u.client.from("profiles").update({ avatar_path: current }).eq("id", u.id)).error,
    ).toBeNull();

    expect(await sweepFolder(u.id)).toEqual({ removed: 1, failed: false });
    const left = await db<{ name: string }[]>`
      select name from storage.objects where bucket_id = 'avatars' and name like ${u.id + "/%"}`;
    expect(left.map((r) => r.name)).toEqual([current]);
  });
});

describe("served pictures (A04-NV-4 headers, OD-11)", () => {
  it("are re-encoded WebP and served as image/webp to their owner only", async () => {
    const u = await createTestUser("r4-served");
    const other = await createTestUser("r4-other");
    const path = newAvatarPath(u.id, "image/webp");
    await admin()
      .storage.from(AVATAR_BUCKET)
      .upload(path, await picture(), { contentType: "image/webp" });
    const signed = await u.client.storage.from(AVATAR_BUCKET).createSignedUrl(path, 60);
    const res = await fetch(signed.data!.signedUrl);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/webp");
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect((await sharp(bytes).metadata()).format).toBe("webp");

    expect(
      (await other.client.storage.from(AVATAR_BUCKET).createSignedUrl(path, 60)).data,
    ).toBeNull();
    await other.client.storage.from(AVATAR_BUCKET).remove([path]);
    expect(await objectsIn(u.id)).toBe(1);
  });
});

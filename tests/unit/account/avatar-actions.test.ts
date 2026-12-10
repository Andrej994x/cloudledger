import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as AvatarImageModule from "@/server/avatar-image";

/**
 * R4 (A04-001, A04-002, OD-10/OD-11): pictures are stored by the server only, for a live
 * session, after re-encoding; failures leave orphans for the sweep, never a wrong profile.
 */
const USER = "00000000-0000-4000-8000-0000000000a1";
const OLD = `${USER}/avatar-0123456789abcdef.webp`;

type Result = { data: unknown; error: unknown };
const ok = (data: unknown = null): Result => ({ data, error: null });

const profileRead = vi.fn<() => Promise<Result>>();
const profileUpdate = vi.fn<(values: unknown) => Promise<Result>>();
const rpc = vi.fn<(name: string, args?: unknown) => Promise<Result>>();
const userRemove = vi.fn<(paths: string[]) => Promise<Result>>();
const adminUpload = vi.fn<(path: string, body: unknown, opts: unknown) => Promise<Result>>();
const adminRemove = vi.fn<(paths: string[]) => Promise<Result>>();
const liveSession = vi.fn<() => Promise<unknown>>();
const reencode = vi.fn<(bytes: Uint8Array) => Promise<Buffer>>();
let signedIn = true;

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc,
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: profileRead }) }),
      update: (values: unknown) => ({ eq: () => ({ select: () => profileUpdate(values) }) }),
    }),
    storage: { from: () => ({ remove: userRemove }) },
  }),
  getAuthenticatedUser: async () => (signedIn ? { id: USER } : null),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    storage: { from: () => ({ upload: adminUpload, remove: adminRemove }) },
  }),
}));
vi.mock("@/server/live-session", () => ({ getLiveSession: liveSession }));
vi.mock("@/server/avatar-image", async (importOriginal) => {
  const actual = await importOriginal<typeof AvatarImageModule>();
  return { AvatarImageError: actual.AvatarImageError, reencodeAvatar: reencode };
});

const { uploadAvatar, removeAvatar } = await import("@/server/avatar-actions");
const { AvatarImageError } = await import("@/server/avatar-image");

const form = (bytes = 10) => {
  const f = new FormData();
  f.set("picture", new Blob([new Uint8Array(bytes)], { type: "image/png" }));
  return f;
};

beforeEach(() => {
  vi.clearAllMocks();
  signedIn = true;
  liveSession.mockResolvedValue({ sessionId: "s", aal: "aal2" });
  rpc.mockResolvedValue(ok(true));
  profileRead.mockResolvedValue(ok({ avatar_path: OLD }));
  profileUpdate.mockResolvedValue(ok([{ id: USER }]));
  reencode.mockResolvedValue(Buffer.from("webp"));
  adminUpload.mockResolvedValue(ok());
  adminRemove.mockResolvedValue(ok([]));
  userRemove.mockResolvedValue(ok([]));
});

describe("uploadAvatar", () => {
  it("stores the re-encoded WebP in the user's folder, then removes the old picture", async () => {
    const res = await uploadAvatar(form());
    expect(res.ok).toBe(true);
    const [path, body, opts] = adminUpload.mock.calls[0]!;
    expect(path).toMatch(new RegExp(`^${USER}/avatar-[0-9a-f]{32}\\.webp$`));
    expect(body).toEqual(Buffer.from("webp"));
    expect(opts).toMatchObject({ contentType: "image/webp", upsert: false });
    expect(profileUpdate).toHaveBeenCalledWith({ avatar_path: path });
    expect(adminRemove).toHaveBeenCalledWith([OLD]);
  });

  it.each([
    ["signed out", () => (signedIn = false)],
    ["an ended session", () => liveSession.mockResolvedValue(null)],
  ])("stores nothing for %s", async (_, arrange) => {
    arrange();
    expect(await uploadAvatar(form())).toMatchObject({ ok: false });
    expect(reencode).not.toHaveBeenCalled();
    expect(adminUpload).not.toHaveBeenCalled();
  });

  it("stores nothing the server could not re-encode", async () => {
    reencode.mockRejectedValue(new AvatarImageError("type"));
    expect(await uploadAvatar(form())).toMatchObject({ ok: false, error: /could not be read/ });
    expect(adminUpload).not.toHaveBeenCalled();
  });

  it("refuses oversized input before reading it", async () => {
    expect(await uploadAvatar(form(800 * 1024))).toMatchObject({ ok: false, error: /too large/ });
    expect(reencode).not.toHaveBeenCalled();
  });

  it("is rate limited", async () => {
    rpc.mockResolvedValue(ok(false));
    expect(await uploadAvatar(form())).toMatchObject({ ok: false, error: /Too many/ });
    expect(adminUpload).not.toHaveBeenCalled();
  });

  it("removes the new object when the profile update reaches no row (account or session gone)", async () => {
    profileUpdate.mockResolvedValue(ok([]));
    expect(await uploadAvatar(form())).toMatchObject({ ok: false });
    const stored = adminUpload.mock.calls[0]![0];
    expect(adminRemove).toHaveBeenCalledWith([stored]);
    expect(adminRemove).not.toHaveBeenCalledWith([OLD]);
  });

  it("keeps the old picture when the upload fails", async () => {
    adminUpload.mockResolvedValue({ data: null, error: { message: "x" } });
    expect(await uploadAvatar(form())).toMatchObject({ ok: false });
    expect(profileUpdate).not.toHaveBeenCalled();
    expect(adminRemove).not.toHaveBeenCalled();
  });

  it("reports success even when removing the old picture fails (the sweep retries it)", async () => {
    adminRemove.mockResolvedValue({ data: null, error: { message: "x" } });
    expect(await uploadAvatar(form())).toMatchObject({ ok: true });
  });

  it("never removes a path outside the user's folder", async () => {
    profileRead.mockResolvedValue(ok({ avatar_path: "someone-else/avatar-0123456789.webp" }));
    await uploadAvatar(form());
    expect(adminRemove).not.toHaveBeenCalled();
  });
});

describe("removeAvatar", () => {
  it("clears the profile before deleting the file", async () => {
    expect(await removeAvatar()).toEqual({ ok: true });
    expect(profileUpdate).toHaveBeenCalledWith({ avatar_path: null });
    expect(userRemove).toHaveBeenCalledWith([OLD]);
  });

  it("keeps the file when the profile cannot be updated", async () => {
    profileUpdate.mockResolvedValue({ data: null, error: { code: "42501" } });
    expect(await removeAvatar()).toMatchObject({ ok: false });
    expect(userRemove).not.toHaveBeenCalled();
  });

  it("does nothing for an ended session", async () => {
    liveSession.mockResolvedValue(null);
    expect(await removeAvatar()).toMatchObject({ ok: false });
    expect(profileUpdate).not.toHaveBeenCalled();
  });
});

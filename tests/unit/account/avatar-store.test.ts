import { beforeEach, describe, expect, it, vi } from "vitest";
import { removeAvatar, saveAvatar } from "@/features/account/avatar-store";

/** Upload / replace / remove ordering against a scripted Supabase client. */

const USER = "00000000-0000-4000-8000-0000000000a1";
const OLD = `${USER}/avatar-0123456789abcdef.png`;

const upload = vi.fn();
const remove = vi.fn();
const update = vi.fn();
const eq = vi.fn();
const db = {
  storage: { from: vi.fn(() => ({ upload, remove })) },
  from: vi.fn(() => ({ update: (v: unknown) => (update(v), { eq }) })),
} as never;

beforeEach(() => {
  upload.mockReset().mockResolvedValue({ data: {}, error: null });
  remove.mockReset().mockResolvedValue({ data: [], error: null });
  update.mockReset();
  eq.mockReset().mockResolvedValue({ error: null });
});

const image = (type = "image/webp", size = 1000) => new Blob([new Uint8Array(size)], { type });

describe("saveAvatar", () => {
  it("uploads a new object, points the profile at it, then removes the old one", async () => {
    const path = await saveAvatar(db, USER, image(), OLD);
    expect(path).toMatch(new RegExp(`^${USER}/avatar-[0-9a-f]{32}\\.webp$`));
    expect(upload).toHaveBeenCalledWith(path, expect.any(Blob), {
      contentType: "image/webp",
      cacheControl: "3600",
      upsert: false,
    });
    expect(update).toHaveBeenCalledWith({ avatar_path: path });
    expect(eq).toHaveBeenCalledWith("id", USER);
    expect(remove).toHaveBeenCalledExactlyOnceWith([OLD]);
  });

  it("removes the new upload again when the profile cannot be updated", async () => {
    eq.mockResolvedValue({ error: { message: "denied" } });
    await expect(saveAvatar(db, USER, image(), OLD)).rejects.toThrow(/could not be saved/);
    expect(remove).toHaveBeenCalledOnce();
    expect(remove.mock.calls[0]![0][0]).not.toBe(OLD);
  });

  it("keeps the old picture when the upload fails", async () => {
    upload.mockResolvedValue({ data: null, error: { message: "too large" } });
    await expect(saveAvatar(db, USER, image(), OLD)).rejects.toThrow(/could not be uploaded/);
    expect(update).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it("refuses types and sizes the bucket would reject", async () => {
    await expect(saveAvatar(db, USER, image("image/svg+xml"), null)).rejects.toThrow(/PNG/);
    await expect(
      saveAvatar(db, USER, image("image/png", 2 * 1024 * 1024 + 1), null),
    ).rejects.toThrow(/too large/);
    expect(upload).not.toHaveBeenCalled();
  });

  it("never deletes a path outside the user's folder", async () => {
    await saveAvatar(
      db,
      USER,
      image(),
      `00000000-0000-4000-8000-0000000000b2/avatar-0123456789.png`,
    );
    expect(remove).not.toHaveBeenCalled();
  });
});

describe("removeAvatar", () => {
  it("clears the profile before deleting the file", async () => {
    await removeAvatar(db, USER, OLD);
    expect(update).toHaveBeenCalledWith({ avatar_path: null });
    expect(remove).toHaveBeenCalledWith([OLD]);
    expect(update.mock.invocationCallOrder[0]!).toBeLessThan(remove.mock.invocationCallOrder[0]!);
  });

  it("keeps the file when the profile cannot be updated", async () => {
    eq.mockResolvedValue({ error: { message: "denied" } });
    await expect(removeAvatar(db, USER, OLD)).rejects.toThrow(/could not be removed/);
    expect(remove).not.toHaveBeenCalled();
  });
});

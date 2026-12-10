import { describe, expect, it, vi } from "vitest";
import { removeAllAvatars, sweepOrphanAvatars } from "@/lib/account/avatar-cleanup";

/** R4 (A04-002, A04-NV-2, OD-10): cleanup pages until empty and fails visibly. */

function folder(count: number, opts: { failRemoveAt?: number; stuck?: boolean } = {}) {
  let files = Array.from({ length: count }, (_, i) => ({ name: `avatar-${i}.webp` }));
  let removes = 0;
  return {
    list: vi.fn(async (_: string, { limit }: { limit: number }) => ({
      data: files.slice(0, limit),
      error: null,
    })),
    remove: vi.fn(async (paths: string[]) => {
      removes++;
      if (removes === opts.failRemoveAt) return { data: null, error: { message: "x" } };
      if (opts.stuck) return { data: [], error: null };
      const names = new Set(paths.map((p) => p.split("/")[1]));
      files = files.filter((f) => !names.has(f.name));
      return { data: paths, error: null };
    }),
    get left() {
      return files.length;
    },
  };
}

describe("removeAllAvatars", () => {
  it("removes more than one page (101+ objects) until the folder is empty", async () => {
    const f = folder(250);
    expect(await removeAllAvatars(f, "u")).toBe(true);
    expect(f.left).toBe(0);
    expect(f.remove).toHaveBeenCalledTimes(3);
  });

  it("reports a failed removal so the deletion can be retried", async () => {
    const f = folder(150, { failRemoveAt: 2 });
    expect(await removeAllAvatars(f, "u")).toBe(false);
    expect(f.left).toBe(50);
    expect(await removeAllAvatars(f, "u")).toBe(true);
  });

  it("reports a listing failure", async () => {
    const f = folder(1);
    f.list.mockResolvedValueOnce({ data: null, error: { message: "x" } } as never);
    expect(await removeAllAvatars(f, "u")).toBe(false);
  });

  it("stops instead of looping when a removal makes no progress", async () => {
    expect(await removeAllAvatars(folder(3, { stuck: true }), "u")).toBe(false);
  });
});

describe("sweepOrphanAvatars", () => {
  it("removes every orphan in batches of 100", async () => {
    let orphans = Array.from({ length: 230 }, (_, i) => `u/avatar-${i}.webp`);
    const remove = vi.fn(async (paths: string[]) => {
      orphans = orphans.filter((p) => !paths.includes(p));
      return { error: null };
    });
    const res = await sweepOrphanAvatars({
      orphans: async () => ({ data: orphans.slice(0, 1000), error: null }),
      remove,
    });
    expect(res).toEqual({ removed: 230, failed: false });
    expect(remove).toHaveBeenCalledTimes(3);
  });

  it("reports a failure and leaves the rest for the next run", async () => {
    const res = await sweepOrphanAvatars({
      orphans: async () => ({ data: ["u/a.webp"], error: null }),
      remove: async () => ({ error: { message: "x" } }),
    });
    expect(res).toEqual({ removed: 0, failed: true });
  });
});

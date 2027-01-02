import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  fetchAllResources,
  MAX_RESOURCES_IN_BROWSER,
  truncationNotice,
} from "@/lib/data/fetch-all";
import { DATA_API_PAGE, readAll, readSteady, ResultTooLargeError } from "@/lib/data/read-all";
import type { EstateRepository, ResourceQuery } from "@/lib/data/repository";
import type { Resource } from "@/lib/domain/types";

const fail = (e: { message: string }): never => {
  throw new Error(e.message);
};

/** A fake Data API that returns at most `cap` rows per request, like PostgREST max_rows. */
function table(total: number, cap = DATA_API_PAGE) {
  const calls: [number, number][] = [];
  const page = async (from: number, to: number) => {
    calls.push([from, to]);
    const end = Math.min(to + 1, from + cap, total);
    return {
      data: Array.from({ length: Math.max(0, end - from) }, (_, i) => from + i),
      error: null,
    };
  };
  return { page, calls };
}

describe("readSteady", () => {
  it.each([0, 1, 999, 1_000, 1_001, 1_999, 2_000, 2_345])("%i rows, each once", async (n) => {
    const rows = await readSteady("rows", table(n).page, fail);
    expect(rows).toEqual(Array.from({ length: n }, (_, i) => i));
  });

  /** After the first request one of its rows is deleted and another one appears further back. */
  const moving = (times: number) => {
    let list = Array.from({ length: 1_500 }, (_, i) => ({ id: `r${i}` }));
    let left = times;
    const page = async (from: number, to: number) => {
      const data = list.slice(from, to + 1);
      if (from === 0 && left-- > 0) list = [...list.slice(1), { id: `new${left}` }];
      return { data, error: null };
    };
    return { page, now: () => list };
  };

  it("reads again when a row moved between two pages, although their number is the same", async () => {
    const t = moving(2);
    const rows = await readSteady("rows", t.page, fail);
    expect(rows).toEqual(t.now());
  });

  it("changes that cancel each other out within a page read before leave no other row out", async () => {
    let list = Array.from({ length: 1_500 }, (_, i) => ({ id: `r${i}` }));
    const before = list;
    const rows = await readSteady(
      "rows",
      async (from, to) => {
        const data = list.slice(from, to + 1);
        if (from === 0) list = [{ id: "new" }, ...list.filter((r) => r.id !== "r5")];
        return { data, error: null };
      },
      fail,
    );
    expect(rows).toEqual(before);
  });

  it("fails, instead of leaving a row out, when the list never stands still", async () => {
    await expect(readSteady("Clients", moving(9).page, fail)).rejects.toThrow(
      "Clients: the list changed while it was read. Try again.",
    );
  });
});

describe("readAll (F-502, F-531)", () => {
  it("reads every row past the 1,000-row cap, one page at a time", async () => {
    const t = table(2_345);
    const rows = await readAll("rows", t.page, fail);
    expect(rows).toHaveLength(2_345);
    expect(rows.at(-1)).toBe(2_344);
    expect(t.calls).toEqual([
      [0, 999],
      [1000, 1999],
      [2000, 2999],
    ]);
  });

  it("reads one extra empty page when the total is a multiple of the page size", async () => {
    const t = table(2_000);
    expect(await readAll("rows", t.page, fail)).toHaveLength(2_000);
    expect(t.calls).toHaveLength(3);
  });

  it("fails instead of truncating beyond its bound", async () => {
    await expect(readAll("Big read", table(5_000).page, fail, 3_000)).rejects.toBeInstanceOf(
      ResultTooLargeError,
    );
  });

  it("passes database errors to the caller", async () => {
    const page = async () => ({ data: null, error: { message: "boom" } });
    await expect(readAll("rows", page, fail)).rejects.toThrow("boom");
  });

  it("is configured for a Data API cap of at least one page", () => {
    // A lower max_rows would make the first short page look final (deployment requirement).
    const toml = readFileSync("supabase/config.toml", "utf8");
    const maxRows = Number(/^max_rows\s*=\s*(\d+)/m.exec(toml)?.[1]);
    expect(maxRows).toBeGreaterThanOrEqual(DATA_API_PAGE);
  });
});

describe("fetchAllResources (F-402)", () => {
  function repo(total: number) {
    const pages: number[] = [];
    const r = {
      async listResources(q: ResourceQuery) {
        const page = q.page ?? 1;
        const size = q.pageSize ?? 50;
        pages.push(page);
        const start = (page - 1) * size;
        const n = Math.max(0, Math.min(size, total - start));
        return {
          rows: Array.from({ length: n }, (_, i) => ({ id: `r${start + i}` }) as Resource),
          total,
        };
      },
    } as unknown as EstateRepository;
    return { r, pages };
  }

  it("reads every resource of a large estate, in order", async () => {
    const { r, pages } = repo(12_345);
    const all = await fetchAllResources(r, {});
    expect(all).toMatchObject({ total: 12_345, truncated: false });
    expect(all.rows.map((x) => x.id)).toEqual(Array.from({ length: 12_345 }, (_, i) => `r${i}`));
    expect(pages).toHaveLength(25);
  });

  it("marks a read above the bound as truncated and explains it", async () => {
    const { r } = repo(MAX_RESOURCES_IN_BROWSER + 10);
    const all = await fetchAllResources(r, {});
    expect(all.truncated).toBe(true);
    expect(all.rows).toHaveLength(MAX_RESOURCES_IN_BROWSER);
    expect(truncationNotice(all)).toBe(
      "Only the first 50,000 of 50,010 resources are included: the estate is larger than the 50,000 resources a browser report reads. Narrow the scope (client or filters) for complete results.",
    );
  });

  it("is complete for an empty estate", async () => {
    const all = await fetchAllResources(repo(0).r, {});
    expect(all).toEqual({ rows: [], total: 0, truncated: false, changed: false });
  });
});

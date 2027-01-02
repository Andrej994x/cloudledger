import { describe, expect, it } from "vitest";
import {
  clientResourceKey,
  fetchAllResources,
  fetchAllRows,
  fetchResourcesByKey,
  lookupParts,
  MAX_LOOKUP_CHARS,
  truncationNotice,
} from "@/lib/data/fetch-all";
import type { EstateRepository, ResourceQuery } from "@/lib/data/repository";
import type { Resource } from "@/lib/domain/types";

/** A list that `change` alters after its first page was read. */
function changing(ids: string[], change: (ids: string[]) => string[]) {
  let list = ids;
  return async ({ page = 1, pageSize = 50 }: { page?: number; pageSize?: number }) => {
    const answer = {
      rows: list.slice((page - 1) * pageSize, page * pageSize).map((id) => ({ id })),
      total: list.length,
    };
    if (page === 1) list = change(list);
    return answer;
  };
}
const ids = (n: number) => Array.from({ length: n }, (_, i) => `r${i}`);

describe("a complete read of a list that changes meanwhile", () => {
  it("a list that stays the same is complete", async () => {
    const all = await fetchAllRows(changing(ids(1200), (x) => x));
    expect(all.rows.map((r) => r.id)).toEqual(ids(1200));
    expect(all.partial).toBeNull();
  });

  it.each<[string, (x: string[]) => string[]]>([
    ["a new record at the start", (x) => ["new", ...x]],
    ["a removed record", (x) => x.slice(1)],
    ["a new record and a removed one", (x) => ["new", ...x.slice(0, -1)]],
  ])("%s: no record twice, and the file is not called complete", async (_name, change) => {
    const all = await fetchAllRows(changing(ids(500), change));
    expect(new Set(all.rows.map((r) => r.id)).size).toBe(all.rows.length);
    expect(all.partial).toMatch(/^The list changed during the export/);
  });

  it("resources: the notice names the change, not the size of the estate", async () => {
    const repo = {
      listResources: changing(ids(1200), (x) => ["new", ...x]),
    } as unknown as EstateRepository;
    const all = await fetchAllResources(repo, {});
    expect(all).toMatchObject({ truncated: true, changed: true });
    expect(truncationNotice(all)).toMatch(/^Resources changed while they were read/);
  });
});

describe("resources by Microsoft's id", () => {
  const disk = "/subscriptions/s/resourcegroups/rg/providers/microsoft.compute/disks/d";
  const row = (id: string, clientId: string, key: string, deletedAt: string | null = null) =>
    ({ id, clientId, externalId: key.toUpperCase(), deletedAt }) as Resource;
  const repo = (rows: Resource[]) =>
    ({
      async listResources(q: ResourceQuery) {
        const hits = rows.filter((r) => q.externalKeys!.includes(r.externalId.toLowerCase()));
        const [page, size] = [q.page ?? 1, q.pageSize ?? 50];
        return { rows: hits.slice((page - 1) * size, page * size), total: hits.length };
      },
    }) as unknown as EstateRepository;

  it("the same Azure resource of two clients stays apart", async () => {
    const found = await fetchResourcesByKey(
      repo([row("of-a", "a", disk), row("of-b", "b", disk)]),
      [disk],
      null,
    );
    expect(found.get(clientResourceKey("a", disk))?.id).toBe("of-a");
    expect(found.get(clientResourceKey("b", disk))?.id).toBe("of-b");
  });

  it("finds every resource, however many clients have it", async () => {
    const clients = ids(700);
    const found = await fetchResourcesByKey(
      repo(clients.map((c) => row(`x-${c}`, c, disk))),
      [disk],
      null,
    );
    expect(found.size).toBe(700);
  });

  it("the resource that still exists counts, not the deleted one", async () => {
    const rows = [row("gone", "a", disk, "2026-12-01"), row("here", "a", disk)];
    for (const order of [rows, [...rows].reverse()]) {
      const found = await fetchResourcesByKey(repo(order), [disk], null);
      expect(found.get(clientResourceKey("a", disk))?.id).toBe("here");
    }
  });
});

/** C-02: a Data API refuses an address above its length, so the length decides, not the number. */
describe("lookups by many values", () => {
  const armId = (i: number, length = 0) =>
    `/subscriptions/00000000-0000-4000-8000-000000000001/resourcegroups/rg-production-weu-${i}/providers/microsoft.compute/virtualmachines/vm-application-${i}${"x".repeat(length)}`;
  const sent = (part: readonly string[]) =>
    encodeURIComponent(part.map((v) => `"${v}"`).join(",")).length;

  it.each([1, 100, 196, 250, 2_000])("%i resource IDs: each once, none too long", (n) => {
    const all = Array.from({ length: n }, (_, i) => armId(i));
    const parts = lookupParts(all, 100);
    expect(parts.flat()).toEqual(all);
    for (const p of parts) {
      expect(p.length).toBeLessThanOrEqual(100);
      expect(sent(p)).toBeLessThanOrEqual(MAX_LOOKUP_CHARS);
    }
  });

  it("counts the characters as they are sent", () => {
    const parts = lookupParts(
      Array.from({ length: 100 }, (_, i) => `${"ж".repeat(40)}${i}`),
      100,
    );
    for (const p of parts) expect(sent(p)).toBeLessThanOrEqual(MAX_LOOKUP_CHARS);
    expect(parts.length).toBeGreaterThan(5);
  });

  it("a value that is too long alone is asked for alone, never left out", () => {
    const long = armId(1, MAX_LOOKUP_CHARS);
    expect(lookupParts([armId(0), long, armId(2)], 100)).toEqual([[armId(0)], [long], [armId(2)]]);
    expect(lookupParts([], 100)).toEqual([]);
  });

  it("finds 1,000 resources with long IDs without one request above the limit", async () => {
    const all = Array.from({ length: 1_000 }, (_, i) => armId(i, i % 90));
    let longest = 0;
    const repo = {
      async listResources(q: ResourceQuery) {
        longest = Math.max(longest, sent(q.externalKeys!));
        if (sent(q.externalKeys!) > 7_000) throw new Error("414 URI Too Long");
        const rows = q.externalKeys!.map(
          (k) => ({ id: `id-${k}`, clientId: "a", externalId: k, deletedAt: null }) as Resource,
        );
        return { rows, total: rows.length };
      },
    } as unknown as EstateRepository;
    const found = await fetchResourcesByKey(repo, all, null);
    expect(found.size).toBe(1_000);
    expect(longest).toBeGreaterThan(0);
  });
});

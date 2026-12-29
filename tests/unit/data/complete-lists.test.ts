import { describe, expect, it } from "vitest";
import {
  clientResourceKey,
  fetchAllResources,
  fetchAllRows,
  fetchResourcesByKey,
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

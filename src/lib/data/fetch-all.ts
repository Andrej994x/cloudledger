import type { Resource } from "@/lib/domain/types";
import type { EstateRepository, ResourceQuery } from "./repository";

/**
 * Upper bound for whole-estate reads in the browser (exports, reports, rule previews,
 * governance). Below it every matching resource is read; above it the result is marked
 * `truncated` and every consumer says so (F-402).
 */
export const MAX_RESOURCES_IN_BROWSER = 50_000;

const PAGE_SIZE = 500;
const CONCURRENCY = 4;

export interface AllResources {
  rows: Resource[];
  /** Resources matching the query; more than `rows.length` when `truncated`. */
  total: number;
  truncated: boolean;
  /** Resources appeared or disappeared between two pages, so rows can be missing. */
  changed?: boolean;
}

/** Pages of a list that was changed in between repeat records or no longer agree on the total. */
function joinPages<T extends { id: string }>(
  pages: readonly { rows: readonly T[]; total: number }[],
): { rows: T[]; changed: boolean } {
  const byId = new Map<string, T>();
  let read = 0;
  for (const p of pages)
    for (const r of p.rows) {
      read++;
      if (!byId.has(r.id)) byId.set(r.id, r);
    }
  return {
    rows: [...byId.values()],
    changed: byId.size < read || pages.some((p) => p.total !== pages[0]!.total),
  };
}

/**
 * Reads every resource matching `query` (500 per request, four requests at a time) up to
 * `max`. `truncated` tells the caller when the estate is larger than the bound so the UI can
 * say so instead of implying completeness.
 */
export async function fetchAllResources(
  repo: EstateRepository,
  query: Omit<ResourceQuery, "page" | "pageSize">,
  max = MAX_RESOURCES_IN_BROWSER,
): Promise<AllResources> {
  const first = await repo.listResources({ ...query, page: 1, pageSize: PAGE_SIZE });
  const total = first.total;
  const wanted = Math.min(total, max);
  const pages = Math.ceil(wanted / PAGE_SIZE);
  const read = [first];
  for (let next = 2; next <= pages; next += CONCURRENCY) {
    const batch = await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, pages - next + 1) }, (_, i) =>
        repo.listResources({ ...query, page: next + i, pageSize: PAGE_SIZE }),
      ),
    );
    read.push(...batch);
  }
  const all = joinPages(read);
  const rows = all.rows.slice(0, max);
  const changed = all.changed || rows.length < wanted;
  return { rows, total, truncated: changed || total > rows.length, changed };
}

/**
 * Most characters the values of one request may take in its address, as they are sent. A Data API
 * refuses a longer address as a whole (HTTP 414; the local one above about 8,000 characters), and
 * the other half is left to the columns, the order and the remaining filters.
 */
export const MAX_LOOKUP_CHARS = 4_000;

/**
 * Splits values for one `in` filter each: at most `max` values and `MAX_LOOKUP_CHARS` characters.
 * Azure resource IDs differ in length and grow when encoded, so a fixed number of them is not
 * enough. Every value is in exactly one part; one that is too long alone gets its own request.
 */
export function lookupParts(values: readonly string[], max: number): string[][] {
  const parts: string[][] = [];
  let chars = 0;
  for (const value of values) {
    // The separator, and the quotes around a value that needs them, are encoded too.
    const length = encodeURIComponent(value).length + 9;
    const part = parts.at(-1);
    if (part && part.length < max && chars + length <= MAX_LOOKUP_CHARS) {
      part.push(value);
      chars += length;
    } else {
      parts.push([value]);
      chars = length;
    }
  }
  return parts;
}

/** Runs `load` for parts of `items`, four at a time: a request names a bounded number of them. */
async function inParts<R>(
  items: readonly string[],
  max: number,
  load: (part: string[]) => Promise<R[]>,
): Promise<R[]> {
  const parts = lookupParts(items, max);
  const out: R[] = [];
  for (let i = 0; i < parts.length; i += CONCURRENCY)
    for (const rows of await Promise.all(parts.slice(i, i + CONCURRENCY).map(load)))
      out.push(...rows);
  return out;
}

/**
 * The named resources, deleted ones included, by their id. Every id is looked up, however many
 * there are: a name that is missing afterwards is not in the inventory the user may read.
 */
export async function fetchResourcesById(
  repo: EstateRepository,
  ids: readonly (string | null)[],
): Promise<Map<string, Resource>> {
  const unique = [...new Set(ids.filter((x): x is string => !!x))].sort();
  const rows = await inParts(unique, 200, async (part) => {
    const page = await repo.listResources({ ids: part, includeDeleted: true, pageSize: 200 });
    return page.rows;
  });
  return new Map(rows.map((r) => [r.id, r]));
}

/** Two clients can read the same Azure subscription: a resource belongs to the client it is under. */
export const clientResourceKey = (clientId: string, resourceKey: string): string =>
  `${clientId}|${resourceKey.toLowerCase()}`;

/** The same by Microsoft's resource id, as `clientResourceKey`. */
export async function fetchResourcesByKey(
  repo: EstateRepository,
  keys: readonly (string | null)[],
  clientId: string | null,
): Promise<Map<string, Resource>> {
  const unique = [...new Set(keys.filter((x): x is string => !!x))].sort();
  const rows = await inParts(unique, 100, async (part) => {
    const all = await fetchAllResources(repo, {
      clientId,
      externalKeys: part,
      includeDeleted: true,
    });
    if (all.truncated) throw new Error("The resources changed while they were read. Try again.");
    return all.rows;
  });
  const byKey = new Map<string, Resource>();
  for (const r of rows) {
    const key = clientResourceKey(r.clientId, r.externalId);
    // Two connections of a client can hold the same resource: the one that still exists counts.
    if (!byKey.has(key) || byKey.get(key)!.deletedAt) byKey.set(key, r);
  }
  return byKey;
}

/** The sentence every consumer shows for a truncated read. */
export function truncationNotice(r: Pick<AllResources, "rows" | "total" | "changed">): string {
  if (r.changed)
    return "Resources changed while they were read, so some can be missing here. Load the page again for a complete list.";
  return `Only the first ${r.rows.length.toLocaleString("en")} of ${r.total.toLocaleString("en")} resources are included: the estate is larger than the ${MAX_RESOURCES_IN_BROWSER.toLocaleString("en")} resources a browser report reads. Narrow the scope (client or filters) for complete results.`;
}

/** Most rows of one list an export reads; above it the file says that it is partial. */
export const MAX_ROWS_IN_EXPORT = 50_000;

/**
 * Every row of a paged list for an export. `partial` says how many are missing when there are
 * more than `max`, or when the list changed while its pages were read (F-402).
 */
export async function fetchAllRows<T extends { id: string }>(
  load: (at: { page: number; pageSize: number }) => Promise<{ rows: readonly T[]; total: number }>,
  { pageSize = 200, max = MAX_ROWS_IN_EXPORT }: { pageSize?: number; max?: number } = {},
): Promise<{ rows: T[]; partial: string | null }> {
  const first = await load({ page: 1, pageSize });
  const pages = Math.ceil(Math.min(first.total, max) / pageSize);
  const read = [first];
  for (let next = 2; next <= pages; next += CONCURRENCY) {
    const batch = await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, pages - next + 1) }, (_, i) =>
        load({ page: next + i, pageSize }),
      ),
    );
    read.push(...batch);
  }
  const { rows, changed } = joinPages(read);
  const n = (x: number) => x.toLocaleString("en");
  return {
    rows,
    partial:
      first.total > max
        ? `The file has the first ${n(rows.length)} of ${n(first.total)} rows. Narrow the filters for a complete file.`
        : changed || rows.length < first.total
          ? `The list changed during the export, so rows can be missing (${n(rows.length)} of ${n(first.total)} exported). Export it again.`
          : null,
  };
}

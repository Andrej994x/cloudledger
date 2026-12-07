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
  const rest: Resource[][] = [];
  for (let next = 2; next <= pages; next += CONCURRENCY) {
    const batch = await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, pages - next + 1) }, (_, i) =>
        repo.listResources({ ...query, page: next + i, pageSize: PAGE_SIZE }),
      ),
    );
    rest.push(...batch.map((b) => b.rows));
  }
  const rows = [first.rows, ...rest].flat().slice(0, max);
  return { rows, total, truncated: total > rows.length };
}

/** The sentence every consumer shows for a truncated read. */
export function truncationNotice(r: Pick<AllResources, "rows" | "total">): string {
  return `Only the first ${r.rows.length.toLocaleString("en")} of ${r.total.toLocaleString("en")} resources are included: the estate is larger than the ${MAX_RESOURCES_IN_BROWSER.toLocaleString("en")} resources a browser report reads. Narrow the scope (client or filters) for complete results.`;
}

import type { Resource } from "@/lib/domain/types";
import type { EstateRepository, ResourceQuery } from "./repository";

/** Upper bound for whole-estate reads in the browser (exports, rule previews, governance). */
export const MAX_RESOURCES_IN_BROWSER = 5_000;

/**
 * Reads every resource matching `query`, 500 per request, up to `max`. `truncated` tells the
 * caller when the estate is larger than the bound so the UI can say so instead of implying
 * completeness.
 */
export async function fetchAllResources(
  repo: EstateRepository,
  query: Omit<ResourceQuery, "page" | "pageSize">,
  max = MAX_RESOURCES_IN_BROWSER,
): Promise<{ rows: Resource[]; total: number; truncated: boolean }> {
  const rows: Resource[] = [];
  let total = 0;
  for (let page = 1; rows.length < max; page++) {
    const res = await repo.listResources({ ...query, page, pageSize: 500 });
    total = res.total;
    rows.push(...res.rows);
    if (rows.length >= res.total || res.rows.length === 0) break;
  }
  return { rows: rows.slice(0, max), total, truncated: total > max };
}

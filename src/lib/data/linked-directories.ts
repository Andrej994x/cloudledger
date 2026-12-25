import {
  DIRECTORY_RESOURCE_TYPES,
  linkedDirectories,
  type FoundDirectory,
} from "@/lib/domain/customer-directories";
import type { EstateRepository } from "./repository";

const PAGE = 500;

/**
 * Every directory the stored Azure inventory names, read to the last page with the reader's own
 * access: a list cut off without saying so would make "none found" untrue.
 */
export async function readLinkedDirectories(
  r: Pick<EstateRepository, "listResources">,
  clientId: string | null,
): Promise<FoundDirectory[]> {
  const rows = [];
  for (let page = 1; ; page++) {
    const res = await r.listResources({
      clientId,
      providerTypes: DIRECTORY_RESOURCE_TYPES,
      withProperties: true,
      page,
      pageSize: PAGE,
    });
    rows.push(...res.rows);
    if (res.rows.length < PAGE || rows.length >= res.total) return linkedDirectories(rows);
  }
}

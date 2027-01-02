import {
  APPLICATION_LISTS,
  CAPABILITY_OF_TYPE,
  type ApplicationList,
  type DirectoryObject,
} from "@/lib/domain/directory";
import { pluralize } from "@/lib/domain/format";
import type { GraphConnection } from "@/lib/domain/types";
import { fetchAllRows } from "./fetch-all";
import type { EstateRepository } from "./repository";

/** Per list with a complete read; null: it could not be loaded, which is not zero. */
export type ExpiredApplications = Partial<Record<ApplicationList, number | null>>;

/** "3 app registrations" */
export const expiredCountText = (type: ApplicationList, count: number): string =>
  pluralize(count, type === "application" ? "app registration" : "enterprise application");

/** One list's applications with an expired credential of any age; null: they could not be loaded. */
export interface ExpiredList {
  connectionId: string;
  type: ApplicationList;
  objects: DirectoryObject[] | null;
}

/**
 * The applications of each list with an expired credential, of any age. The credential alerts end
 * a fixed number of days after the end date; these stay until a complete read no longer returns
 * the credential. A list without a complete read is left out: it says nothing about credentials.
 * All directories are read together, a page at a time, however many there are.
 */
export async function listExpiredApplications(
  repo: EstateRepository,
  connections: readonly Pick<GraphConnection, "id" | "capabilities">[],
  clientId?: string | null,
): Promise<ExpiredList[]> {
  const lists = connections.flatMap((c) =>
    APPLICATION_LISTS.filter((t) => c.capabilities[CAPABILITY_OF_TYPE[t]]?.lastCompleteAt).map(
      (type) => ({ connectionId: c.id, type }),
    ),
  );
  if (!lists.length) return [];
  const rows = await everyRow(repo, clientId);
  const byList = new Map<string, DirectoryObject[]>();
  for (const o of rows ?? []) {
    const key = `${o.connectionId}|${o.type}`;
    const list = byList.get(key);
    if (list) list.push(o);
    else byList.set(key, [o]);
  }
  return lists.map((l) => ({
    ...l,
    objects: rows && (byList.get(`${l.connectionId}|${l.type}`) ?? []),
  }));
}

/** The same as numbers per connection. */
export async function countExpiredApplications(
  repo: EstateRepository,
  connections: readonly Pick<GraphConnection, "id" | "capabilities">[],
  clientId?: string | null,
): Promise<Map<string, ExpiredApplications>> {
  const totals = new Map<string, ExpiredApplications>(connections.map((c) => [c.id, {}]));
  for (const l of await listExpiredApplications(repo, connections, clientId))
    totals.get(l.connectionId)![l.type] = l.objects?.length ?? null;
  return totals;
}

async function everyRow(
  repo: EstateRepository,
  clientId: string | null | undefined,
): Promise<DirectoryObject[] | null> {
  // A list that a synchronization changed in between is read once more.
  for (let attempt = 0; attempt < 2; attempt++) {
    const read = await fetchAllRows((at) => repo.expiredApplications({ clientId, ...at }), {
      pageSize: 500,
    }).catch(() => null);
    if (!read) return null;
    if (!read.partial) return read.rows;
  }
  return null;
}

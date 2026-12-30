import { CAPABILITY_OF_TYPE, type DirectoryObject } from "@/lib/domain/directory";
import { pluralize } from "@/lib/domain/format";
import type { GraphConnection } from "@/lib/domain/types";
import { fetchAllRows } from "./fetch-all";
import type { EstateRepository } from "./repository";

/** The two lists that hold application credentials. */
export const APPLICATION_LISTS = ["application", "service_principal"] as const;
export type ApplicationList = (typeof APPLICATION_LISTS)[number];

/** Per list with a complete read; null: it could not be loaded, which is not zero. */
export type ExpiredApplications = Partial<Record<ApplicationList, number | null>>;

/** The lists of a connection that were read completely; the others say nothing about credentials. */
const readLists = (c: Pick<GraphConnection, "capabilities">) =>
  APPLICATION_LISTS.filter((t) => c.capabilities[CAPABILITY_OF_TYPE[t]]?.lastCompleteAt);

/**
 * How many applications of each list have an expired credential, of any age. The credential
 * alerts end a fixed number of days after the end date; this number stays until a complete read
 * no longer returns the credential. A list without a complete read is left out, and a number that
 * cannot be loaded is missing for that list alone. The same number of rows is behind the filter
 * "Expired credential" in Identity.
 */
export async function countExpiredApplications(
  repo: EstateRepository,
  connection: Pick<GraphConnection, "id" | "capabilities">,
): Promise<ExpiredApplications> {
  const totals: ExpiredApplications = {};
  for (const type of readLists(connection))
    totals[type] = await repo
      .searchDirectory({ connectionId: connection.id, type, filter: "expired", pageSize: 1 })
      .then(
        (page) => page?.total ?? null,
        () => null,
      );
  return totals;
}

/**
 * The numbers as a page shows them: null for a list whose number could not be loaded. Nothing for
 * lists without a complete read, and nothing while the numbers are being loaded.
 */
export function expiredTotals(
  totals: ExpiredApplications | "failed" | undefined,
  connection: Pick<GraphConnection, "capabilities">,
): { type: ApplicationList; count: number | null; text: string }[] {
  if (!totals) return [];
  return readLists(connection).flatMap((type) => {
    const count = totals === "failed" ? null : totals[type];
    return count === undefined ? [] : [{ type, count, text: expiredCountText(type, count ?? 0) }];
  });
}

/** "3 app registrations" */
export const expiredCountText = (type: ApplicationList, count: number): string =>
  pluralize(count, type === "application" ? "app registration" : "enterprise application");

/** One list's applications with an expired credential of any age; null: they could not be loaded. */
export interface ExpiredList {
  connectionId: string;
  type: ApplicationList;
  objects: DirectoryObject[] | null;
}

/** The same as rows, for each connection, for items that name the applications. */
export async function listExpiredApplications(
  repo: EstateRepository,
  connections: readonly Pick<GraphConnection, "id" | "capabilities">[],
): Promise<ExpiredList[]> {
  const lists = connections.flatMap((c) =>
    readLists(c).map((type) => ({ connectionId: c.id, type })),
  );
  const out: ExpiredList[] = [];
  // A few lists at a time: an organization can have many directories.
  for (let i = 0; i < lists.length; i += 4)
    out.push(
      ...(await Promise.all(
        lists.slice(i, i + 4).map(async (list) => ({ ...list, objects: await rowsOf(repo, list) })),
      )),
    );
  return out;
}

async function rowsOf(
  repo: EstateRepository,
  { connectionId, type }: Pick<ExpiredList, "connectionId" | "type">,
): Promise<DirectoryObject[] | null> {
  // A list that a synchronization changed in between is read once more.
  for (let attempt = 0; attempt < 2; attempt++) {
    const read = await fetchAllRows(
      async (at) => {
        const page = await repo.searchDirectory({ connectionId, type, filter: "expired", ...at });
        if (!page) throw new Error("The connection is no longer available to you.");
        return page;
      },
      { pageSize: 500 },
    ).catch(() => null);
    if (!read) return null;
    if (!read.partial) return read.rows;
  }
  return null;
}

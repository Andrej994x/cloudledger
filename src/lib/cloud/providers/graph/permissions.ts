import { POSSIBLY_ANOTHER_API, type PermissionCheck } from "@/lib/domain/directory";
import reference from "./app-permissions.json";
import { GROUP_MEMBERS_TOGETHER, REQUIRED_PERMISSIONS } from "./requests";

/**
 * What the connected application's own Microsoft API permissions allow (GR-10).
 *
 * Microsoft Graph returns only role ids (`appRoleAssignments`), so the names come from
 * Microsoft's published permissions reference, stored in `app-permissions.json`. Microsoft
 * publishes no "read-only" flag; the operation part of the name (`Resource.Operation.Scope`)
 * is what says it. Three outcomes are kept apart and never merged:
 *   read    the operation is one of Microsoft's read operations;
 *   write   any other known operation: it changes something or acts in the tenant;
 *   unclear the name does not tell (access chosen elsewhere, processing, exporting), the id is
 *           not in the reference, or the permission belongs to another API. Role ids are chosen
 *           per API, so Graph's reference proves nothing about another one, even where an id is
 *           the same; that id is named, because some Microsoft APIs do reuse Graph's.
 */

const NAMES = reference.applicationPermissions as Readonly<Record<string, string>>;
export const PERMISSION_REFERENCE = { source: reference.source, readOn: reference.readOn };

const READ_OPERATIONS: ReadonlySet<string> = new Set([
  "Read",
  "ReadAnonymous",
  "ReadBasic",
  "ReadExecutions",
  "ReadForChat",
  "ReadForTeam",
  "ReadForUser",
  "ReadSelectedForChat",
  "ReadSelectedForTeam",
  "ReadSelectedForUser",
]);

const UNCLEAR_OPERATIONS: ReadonlySet<string> = new Set([
  "AccessMedia",
  "Compute",
  "Evaluate",
  "Export",
  "Process",
  "Receive",
  "Selected",
  "SelectedOperations",
  "Sign",
]);

/** Named like a read, but Microsoft's description says it also updates. */
const WRITE_DESPITE_NAME: ReadonlySet<string> = new Set(["Policy.Read.Recovery"]);

export type PermissionClass = "read" | "write" | "unclear";

export function classifyPermission(name: string): PermissionClass {
  if (WRITE_DESPITE_NAME.has(name)) return "write";
  const operation = name.split(".")[1];
  if (!operation || UNCLEAR_OPERATIONS.has(operation)) return "unclear";
  return READ_OPERATIONS.has(operation) ? "read" : "write";
}

const GRAPH_NAME = "Microsoft Graph";

export interface AppRoleAssignment {
  appRoleId: string;
  resourceDisplayName: string | null;
  /** The API's object id in the tenant. */
  resourceId: string | null;
}

/** The rows of `appRoleAssignments`, or null when one has no role id. */
export function parseAssignments(rows: readonly unknown[]): AppRoleAssignment[] | null {
  const out: AppRoleAssignment[] = [];
  for (const row of rows) {
    const r = (row ?? {}) as Record<string, unknown>;
    if (typeof r.appRoleId !== "string") return null;
    out.push({
      appRoleId: r.appRoleId.toLowerCase(),
      resourceDisplayName:
        typeof r.resourceDisplayName === "string" ? r.resourceDisplayName.slice(0, 120) : null,
      resourceId: typeof r.resourceId === "string" ? r.resourceId.toLowerCase() : null,
    });
  }
  return out;
}

export function checkAssignments(
  assignments: readonly AppRoleAssignment[],
  checkedAt: string,
): PermissionCheck {
  const write = new Set<string>();
  const extraRead = new Set<string>();
  const unclear = new Set<string>();
  const held = new Set<string>();
  // The list can only be read with a permission of the real Microsoft Graph, so it is always
  // among the APIs with that name. A second one with the same name makes its reads uncertain. A
  // write is still refused, because it can belong to the real one, and says that this is not sure.
  const sameName = new Set(
    assignments.filter((a) => a.resourceDisplayName === GRAPH_NAME).map((a) => a.resourceId),
  );
  const ambiguous = sameName.size > 1;
  for (const a of assignments) {
    const name = NAMES[a.appRoleId];
    const graph = a.resourceDisplayName === GRAPH_NAME;
    if (!graph) {
      const api = a.resourceDisplayName ?? "another API";
      unclear.add(`A permission of ${api}${name ? ` (same id as Microsoft Graph's ${name})` : ""}`);
      continue;
    }
    if (!name) {
      unclear.add(`Unknown permission ${a.appRoleId}`);
      continue;
    }
    const kind = classifyPermission(name);
    if (kind === "write") write.add(ambiguous ? `${name} ${POSSIBLY_ANOTHER_API}` : name);
    else if (ambiguous) {
      unclear.add(`${name} (more than one API is named ${GRAPH_NAME})`);
      held.add(name);
    } else if (kind === "unclear") unclear.add(name);
    else {
      held.add(name);
      if (!(REQUIRED_PERMISSIONS as readonly string[]).includes(name)) extraRead.add(name);
    }
  }
  const sorted = (s: ReadonlySet<string>) => [...s].sort().slice(0, 100);
  return {
    result: write.size ? "write" : unclear.size ? "unclear" : "read_only",
    checkedAt,
    write: sorted(write),
    extraRead: sorted(extraRead),
    unclear: sorted(unclear),
    missing: REQUIRED_PERMISSIONS.filter((p) => !held.has(p)),
  };
}

export function notChecked(checkedAt: string): PermissionCheck {
  return { result: "not_checked", checkedAt, write: [], extraRead: [], unclear: [], missing: [] };
}

/** Whether groups may be asked for together with their members (`GROUP_MEMBERS_TOGETHER`). */
export const readsMembersTogether = (check: PermissionCheck): boolean =>
  check.extraRead.some((p) => GROUP_MEMBERS_TOGETHER.includes(p));

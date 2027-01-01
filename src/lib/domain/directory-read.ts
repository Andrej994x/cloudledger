import {
  CAPABILITY_OF_TYPE,
  CONSENT_ROLES,
  DIRECTORY_OBJECT_TYPES,
  DIRECTORY_PERMISSION,
  DIRECTORY_SHORT,
  type CredentialAlert,
  type DirectoryName,
  type DirectoryObjectType,
} from "./directory";
import { formatDate } from "./format";
import { formatAge } from "./freshness";
import { connectionRead } from "./read-coverage";
import type { SourceReadState } from "./read-status";
import type { Connection, GraphConnection } from "./types";

/**
 * What may be said about one list of one Microsoft Entra tenant: whether it was read, when, and
 * why not. Same rules as `sourceRead` for Azure (C7.3): a count or "none" is only shown for a
 * complete read, always with its date, and a failed read never replaces the stored data.
 */
export interface DirectoryRead {
  connectionId: string;
  type: DirectoryObjectType;
  state: SourceReadState;
  /** The latest attempt was refused by Microsoft (HTTP 403). */
  denied: boolean;
  /** Why the latest attempt did not complete, in one sentence; null when it did. */
  reason: string | null;
  /** The stored message, unchanged. */
  message: string | null;
  lastAttemptAt: string | null;
  lastCompleteAt: string | null;
  hasCompleteRead: boolean;
  ageHours: number | null;
}

/** What `directoryRead` needs to know of a connection. */
export type ReadableConnection = Pick<
  GraphConnection,
  "id" | "capabilities" | "status" | "statusMessage" | "lastSyncAt"
>;

/**
 * A synchronization can stop before any list is read: sign-in refused, a write permission, an
 * unusable credential. It is recorded on the connection, not on the lists, so a list whose own
 * latest answer was fine must still say that the latest attempt did not reach it.
 */
export function directoryRead(
  c: ReadableConnection,
  type: DirectoryObjectType,
  now: Date,
  staleAfterHours: number,
): DirectoryRead {
  const status = c.capabilities[CAPABILITY_OF_TYPE[type]];
  const read = connectionRead(status, now, staleAfterHours);
  const bySync = !!status && status.source !== "connection_check" && status.status !== "unknown";
  const failed = bySync && status.status !== "available";
  const denied = failed && status.status === "missing_permission";
  const stopped = !denied && c.status === "error";
  const age = read.completeAt ? (now.getTime() - Date.parse(read.completeAt)) / 3_600_000 : null;
  return {
    connectionId: c.id,
    type,
    state:
      read.outcome === "complete"
        ? read.stale
          ? "stale"
          : read.latestIncomplete || stopped
            ? "outdated"
            : "complete"
        : read.outcome === "not_collected" && !stopped
          ? "not_read"
          : "unavailable",
    denied,
    reason: stopped
      ? "Synchronization is stopped for this connection."
      : !failed
        ? null
        : denied
          ? `Microsoft refused access to ${DIRECTORY_SHORT[type]}. Needed: ${DIRECTORY_PERMISSION[type]} as an application permission with admin consent by a ${CONSENT_ROLES}.`
          : status.waitUntil
            ? "Microsoft Graph limited the requests."
            : "The last read failed.",
    message: stopped ? c.statusMessage : failed ? (status.message ?? null) : null,
    lastAttemptAt: stopped ? c.lastSyncAt : bySync ? (status.checkedAt ?? null) : null,
    lastCompleteAt: read.completeAt,
    hasCompleteRead: read.outcome === "complete",
    ageHours: age !== null && Number.isFinite(age) ? age : null,
  };
}

export function directoryReads(
  c: ReadableConnection,
  now: Date,
  staleAfterHours: number,
): DirectoryRead[] {
  return DIRECTORY_OBJECT_TYPES.map((t) => directoryRead(c, t, now, staleAfterHours));
}

const when = (iso: string | null) => (iso ? formatDate(iso, { time: true }) : "an unknown time");

/** Why the list is missing or old; null when the last read is complete and current. */
export function directoryReadText(r: DirectoryRead): string | null {
  switch (r.state) {
    case "complete":
      return null;
    case "not_read":
      return "Connected. The first read has not finished.";
    case "stale":
      return `Last complete read ${when(r.lastCompleteAt)}${
        r.ageHours === null ? "" : `, ${formatAge(r.ageHours)} ago`
      }.${r.reason ? ` ${r.reason}` : ""}`;
    case "outdated":
      return `${r.reason ?? "The last read failed."} Showing data of ${when(r.lastCompleteAt)}.`;
    default:
      return `${r.reason ?? "The last read failed."} No ${DIRECTORY_SHORT[r.type]} were read yet.`;
  }
}

/**
 * One line on a directory's last successful read. The oldest of its lists is named, because the
 * others are at least as recent; a list that was never read completely is counted, not hidden.
 * It says "lists": owners, permissions and members are read one by one and can lack something.
 */
export function lastReadText(reads: readonly DirectoryRead[]): string {
  const dates = reads.flatMap((r) => (r.lastCompleteAt ? [r.lastCompleteAt] : [])).sort();
  if (!dates.length) return "No list was read completely yet";
  return dates.length === reads.length
    ? `Last complete read of the lists ${when(dates[0]!)} UTC`
    : `${dates.length} of ${reads.length} lists read completely, the oldest ${when(dates[0]!)} UTC`;
}

/** "Microsoft returned no groups on 24 Dec 2026, 10:00." Only for a complete read. */
export function directoryEmptyText(r: DirectoryRead): string {
  return `Microsoft returned no ${DIRECTORY_SHORT[r.type]} on ${when(r.lastCompleteAt)}.`;
}

/** Days a disconnected connection's data is kept (GR-05). */
export const DIRECTORY_RETENTION_DAYS = 30;

/** Said wherever data of a disconnected connection is shown; null while it is connected. */
export function disconnectedText(
  c: Pick<GraphConnection, "status" | "disconnectedAt">,
): string | null {
  if (c.status !== "disabled") return null;
  if (!c.disconnectedAt) return "Disconnected. The data shown is no longer updated.";
  const until = new Date(
    Date.parse(c.disconnectedAt) + DIRECTORY_RETENTION_DAYS * 86_400_000,
  ).toISOString();
  return `Disconnected on ${formatDate(c.disconnectedAt)}. The data shown is no longer updated and is deleted after ${formatDate(until)}.`;
}

/**
 * Lists of disconnected connections that another connection of the same client and tenant has read
 * completely since, as `connection|list`. Their stored data describes the same directory a second
 * time, so what is listed from the newer read is not listed again from the older one. Until that
 * read exists, the older data is the only one and stays.
 */
export function replacedLists(
  connections: readonly Pick<
    GraphConnection,
    "id" | "clientId" | "externalTenantId" | "status" | "capabilities"
  >[],
): Set<string> {
  const tenant = (c: { externalTenantId: string | null }) => c.externalTenantId?.toLowerCase();
  const out = new Set<string>();
  for (const old of connections) {
    if (old.status !== "disabled" || !tenant(old)) continue;
    for (const type of DIRECTORY_OBJECT_TYPES) {
      const cap = CAPABILITY_OF_TYPE[type];
      const before = Date.parse(old.capabilities[cap]?.lastCompleteAt ?? "") || 0;
      const newer = connections.some(
        (c) =>
          c.status !== "disabled" &&
          c.clientId === old.clientId &&
          tenant(c) === tenant(old) &&
          Date.parse(c.capabilities[cap]?.lastCompleteAt ?? "") >= before,
      );
      if (newer) out.add(`${old.id}|${type}`);
    }
  }
  return out;
}

/** The alerts without credentials of replaced lists; an application of both lists keeps the rest. */
export function withoutReplaced(
  alerts: readonly CredentialAlert[],
  connections: Parameters<typeof replacedLists>[0],
): CredentialAlert[] {
  const replaced = replacedLists(connections);
  if (!replaced.size) return [...alerts];
  return alerts.flatMap((a) => {
    const credentials = a.credentials.filter((c) => !replaced.has(`${a.connectionId}|${c.type}`));
    if (credentials.length === a.credentials.length) return [a];
    if (!credentials.length) return [];
    const type = credentials.some((c) => c.type === a.type) ? a.type : credentials[0]!.type;
    return [{ ...a, type, credentials, firstEndAt: credentials[0]!.endAt }];
  });
}

// ---------------------------------------------------------------- names in Azure RBAC (plan 5.4)

/** Azure RBAC's principal types that Microsoft Graph Core reads. */
const TYPE_OF_PRINCIPAL: Record<string, Exclude<DirectoryObjectType, "application">> = {
  User: "user",
  Group: "group",
  ServicePrincipal: "service_principal",
};

/**
 * Why a principal has no name (F-04). Only "not_found" says something about the principal itself;
 * every other cause is a limit of what was read.
 */
export type NameCause =
  "not_found" | "incomplete" | "no_permission" | "unsupported" | "not_connected";
export const NAME_CAUSES = [
  "not_found",
  "incomplete",
  "no_permission",
  "unsupported",
  "not_connected",
] as const satisfies readonly NameCause[];
export const NAME_CAUSE_LABEL: Record<NameCause, string> = {
  not_found: "Not found in the directory",
  incomplete: "Directory not fully read",
  no_permission: "No permission to read names",
  unsupported: "Type that is not read",
  not_connected: "Directory not connected",
};

export type PrincipalLookup =
  | {
      kind: "name";
      name: string;
      secondary: string | null;
      /** Why the name may be out of date; null when the last complete read returned it. */
      note: string | null;
      /** The directory is read, but no longer returns this object. */
      gone: boolean;
      /** The object the name comes from. */
      object: { connectionId: string; type: DirectoryObjectType; objectId: string };
    }
  /**
   * The id stays, with the reason; null while names are loading or the role has no access. The
   * reason is one sentence without a full stop, which the page adds where it needs one.
   */
  | { kind: "id"; reason: string | null; cause: NameCause | null };

/**
 * The name of an Azure role assignment's principal, only when the match is certain: same client
 * (the caller passes one client's data), the tenant of the Azure connection equals the tenant of
 * the Graph connection, the principal type equals the object type, and the object id is equal.
 * A service principal is matched by its own object id, never by an app registration. Everything
 * else keeps the id and says why; a principal that is not found is never called deleted.
 */
export function principalName(
  principal: { id: string; type: string | null; createdOn?: string | null },
  azure: Pick<Connection, "externalTenantId"> | undefined,
  graph: readonly GraphConnection[],
  names: readonly DirectoryName[],
  now: Date,
  staleAfterHours: number,
): PrincipalLookup {
  const without = (cause: NameCause, reason: string): PrincipalLookup => ({
    kind: "id",
    reason,
    cause,
  });
  const type = principal.type ? TYPE_OF_PRINCIPAL[principal.type] : undefined;
  if (!type)
    return without(
      "unsupported",
      principal.type
        ? `Name not available: Microsoft lists the type as ${principal.type}, and CloudLedger reads names only for users, groups and service principals`
        : "Name not available: Microsoft did not report the principal type",
    );
  const tenant = azure?.externalTenantId?.toLowerCase();
  if (!tenant) return without("not_connected", "The tenant of the Azure connection is not known");
  // The active connection first; a disconnected one still holds data for 30 days.
  const connections = graph
    .filter((g) => g.externalTenantId?.toLowerCase() === tenant)
    .sort((a, b) => Number(a.status === "disabled") - Number(b.status === "disabled"));
  const connection = connections[0];
  if (!connection)
    return without(
      "not_connected",
      graph.length
        ? "Microsoft Graph is not connected for this tenant"
        : "Microsoft Graph is not connected",
    );
  const read = directoryRead(connection, type, now, staleAfterHours);
  const id = principal.id.toLowerCase();
  const matchIn = (c: GraphConnection) =>
    names.find(
      (n) =>
        n.connectionId === c.id &&
        n.tenantId.toLowerCase() === tenant &&
        n.type === type &&
        n.objectId.toLowerCase() === id,
    );
  // A directory that was just connected again has no list yet. Until its first complete read the
  // names of the earlier connection of the same tenant and client stay, with their date (C-17).
  const from = read.hasCompleteRead ? [connection] : connections;
  const holder = from.find((c) => matchIn(c)?.displayName || matchIn(c)?.userPrincipalName);
  if (holder) {
    const match = matchIn(holder)!;
    const old =
      !!match.notReturnedSince || holder.status === "disabled" || read.state !== "complete";
    return {
      kind: "name",
      name: (match.displayName ?? match.userPrincipalName)!,
      secondary: match.displayName ? match.userPrincipalName : null,
      note: old ? `Last seen on ${formatDate(match.lastSeenAt)}` : null,
      gone: !!match.notReturnedSince && holder.status !== "disabled" && read.state === "complete",
      object: { connectionId: holder.id, type, objectId: match.objectId },
    };
  }
  if (matchIn(connection)) return without("incomplete", "Microsoft returned no name");
  if (connection.status === "disabled")
    return without("not_connected", "Microsoft Graph is disconnected");
  if (read.denied)
    return without("no_permission", `No permission to read ${DIRECTORY_SHORT[type]}`);
  if (!read.hasCompleteRead)
    return without(
      "incomplete",
      read.state === "not_read"
        ? `${capital(DIRECTORY_SHORT[type])} have not been read yet`
        : `${capital(DIRECTORY_SHORT[type])} could not be read`,
    );
  const last = formatDate(read.lastCompleteAt);
  if (principal.createdOn && Date.parse(principal.createdOn) > Date.parse(read.lastCompleteAt!))
    return without("incomplete", `Assigned after the last complete read (${last})`);
  return without(
    read.state === "complete" ? "not_found" : "incomplete",
    `Not found in the last complete read (${last})${read.state === "complete" ? "" : ", which is out of date"}`,
  );
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

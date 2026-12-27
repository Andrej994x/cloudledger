import type { AccessHealth } from "./access-health";
import { DIRECTORY_SHORT } from "./directory";
import { directoryReads } from "./directory-read";
import { formatAge, listCapabilitiesShort } from "./freshness";
import { formatDate, relativeTime } from "./format";
import { sourceRead, type SourceReadState } from "./read-status";
import { tenantConfirmed } from "./tenant-groups";
import {
  CAPABILITIES,
  type ActiveSyncJob,
  type Connection,
  type ConnectionSyncState,
  type GraphConnection,
} from "./types";

/**
 * The one main state of a Microsoft service of one tenant (owner request 2026-12-26). The states
 * are kept apart on purpose: confirmed access ("Connected") is not synchronized data ("Synced"),
 * and a queued job has not asked Microsoft anything yet. Every count comes from the reads of a
 * synchronization, never from the small requests of the access check.
 */
export type ServiceState =
  | "disconnected"
  | "not_checked"
  | "checking"
  | "connected"
  | "no_access"
  | "awaiting_selection"
  | "queued"
  | "syncing"
  | "synced"
  | "partial"
  | "stale"
  | "failed";

export const SERVICE_STATE_LABEL: Record<ServiceState, string> = {
  disconnected: "Disconnected",
  not_checked: "Access not checked",
  checking: "Checking access",
  connected: "Connected",
  no_access: "No access",
  awaiting_selection: "Awaiting selection",
  queued: "Queued",
  syncing: "Syncing",
  synced: "Synced",
  partial: "Partial",
  stale: "Stale data",
  failed: "Failed",
};

/** How the sources (Azure) or lists (Microsoft Graph) of a connection were last read. */
export interface ReadSummary {
  total: number;
  /** Read completely and current. */
  complete: number;
  /** At least one was read by a synchronization, completely or not. */
  read: boolean;
  /** The newest complete read is older than the organization's threshold. */
  allStale: boolean;
  newestAt: string | null;
  /** What is not complete, in words: "Unavailable: costs. Stale: metrics." */
  open: string | null;
}

export interface ServiceStatus {
  state: ServiceState;
  label: string;
  /** One short addition; null when the state says it all. */
  detail: string | null;
}

interface Read {
  name: string;
  state: SourceReadState;
  at: string | null;
}

/** More names than this are counted; the details list each of them. */
const NAMED = 3;
const OPEN: readonly (readonly [SourceReadState, string])[] = [
  ["unavailable", "Unavailable"],
  ["partial", "Partly read"],
  ["outdated", "Last attempt failed"],
  ["stale", "Stale"],
  ["not_read", "Not read yet"],
];

function summarize(reads: readonly Read[], noun: string): ReadSummary {
  const complete = reads.filter((r) => r.state === "complete");
  const dates = reads.flatMap((r) => (r.at ? [r.at] : [])).sort();
  const current = reads.some((r) => r.state === "complete" || r.state === "outdated");
  const open = OPEN.flatMap(([state, label]) => {
    const names = reads.filter((r) => r.state === state).map((r) => r.name);
    if (!names.length) return [];
    return [`${label}: ${names.length > NAMED ? `${names.length} ${noun}` : names.join(", ")}`];
  });
  return {
    total: reads.length,
    complete: complete.length,
    read: reads.some((r) => r.state !== "not_read"),
    allStale: !current && reads.some((r) => r.state === "stale"),
    newestAt: dates.at(-1) ?? null,
    open: open.length ? `${open.join(". ")}.` : null,
  };
}

export const azureReads = (c: Connection, now: Date, staleAfterHours: number): ReadSummary =>
  summarize(
    CAPABILITIES.map((k) => {
      const r = sourceRead(c, k, now, staleAfterHours);
      return { name: listCapabilitiesShort([k]), state: r.state, at: r.lastCompleteAt };
    }),
    "sources",
  );

export const graphReads = (c: GraphConnection, now: Date, staleAfterHours: number): ReadSummary =>
  summarize(
    directoryReads(c, now, staleAfterHours).map((r) => ({
      name: DIRECTORY_SHORT[r.type],
      state: r.state,
      at: r.lastCompleteAt,
    })),
    "lists",
  );

/** The jobs that read everything a connection has; the others read a part or only check. */
const isMain = (j: Pick<ActiveSyncJob, "kind">) => j.kind === "full" || j.kind === "identity";

export function serviceStatus(
  c: Connection | GraphConnection,
  o: {
    health: AccessHealth;
    reads: ReadSummary;
    /** Undefined while the jobs are not known, null when they could not be loaded. */
    sync: ConnectionSyncState | undefined | null;
    /** Azure: subscriptions were found and nobody chose which to read. */
    awaitsChoice?: boolean;
  },
  now: Date,
): ServiceStatus {
  const { health, reads, sync } = o;
  const status = (state: ServiceState, detail: string | null = null): ServiceStatus => ({
    state,
    label: SERVICE_STATE_LABEL[state],
    // What was read is known then; whether something runs or failed since is not.
    detail:
      sync === null
        ? [detail, "Current syncs could not be loaded."].filter(Boolean).join(" ")
        : detail,
  });
  const noun = c.provider === "microsoft_graph" ? "lists" : "sources";
  if (c.status === "disabled") return status("disconnected", "No secret stored. Nothing is read.");

  const running = sync?.active.find((j) => j.status === "running");
  if (running)
    return running.kind === "validate"
      ? status("checking", "Reading only the list of subscriptions")
      : status("syncing", running.stage);

  const failed = c.status === "error" || health.state === "refused";
  if (o.awaitsChoice && !failed)
    return status("awaiting_selection", "Nothing is synced before subscriptions are chosen.");

  const last = sync?.lastFinished;
  const unfinished = last?.status === "failed" && isMain(last);
  const queued = sync?.active.filter((j) => j.status === "queued") ?? [];
  const main = queued.find(isMain);
  // A partial job, such as an automatic retry of costs, does not hide what is known already.
  if (main || (queued.length > 0 && !reads.read && !failed)) {
    const wait = main && Date.parse(main.runAfter) > now.getTime() + 60_000;
    const when = wait
      ? `Not before ${formatDate(main.runAfter, { time: true })}`
      : main
        ? "Waiting to start"
        : "Access check waiting to start";
    if (failed) return status("queued", `${when}. Last result: ${health.title}.`);
    return status("queued", unfinished ? `${when}. The last sync did not finish.` : when);
  }
  const kept = reads.newestAt
    ? ` Showing data from ${relativeTime(reads.newestAt, now)}.`
    : " No data was read yet.";
  if (failed) return status("failed", `${health.title}.${kept}`);
  if (unfinished) return status("failed", `The last sync did not finish.${kept}`);
  // Everything that was asked for was refused, by the check or by a synchronization.
  const answers = Object.values(c.capabilities);
  if (answers.length > 0 && answers.every((s) => s?.status === "missing_permission"))
    return status("no_access", `${health.title}.${kept}`);

  // Only the access check answered: the access is known, the data is not.
  if (!reads.read) {
    if (health.state === "sign_in_failed") return status("failed", `${health.title}.${kept}`);
    if (!tenantConfirmed(c)) return status("not_checked", "No accepted sign-in is recorded yet.");
    if (health.confirmed) return status("connected", "Access confirmed. Not synced yet.");
    return status(
      "connected",
      health.state === "not_checked"
        ? "Sign-in accepted. Not synced yet."
        : `${health.title}. Not synced yet.`,
    );
  }
  // What is stored was read before the connection or its secret changed.
  if (c.status === "pending")
    return status("connected", `Not synced since it was reconnected.${kept}`);
  if (reads.allStale) {
    const age = (now.getTime() - Date.parse(reads.newestAt!)) / 3_600_000;
    return status("stale", `Last complete read ${formatAge(age)} ago.`);
  }
  if (reads.complete < reads.total)
    return status(
      "partial",
      `${reads.complete} of ${reads.total} ${noun} up to date. ${reads.open ?? ""}`.trim(),
    );
  return status("synced");
}

/**
 * Why "Sync now" cannot be used, in words; null when it can. The database refuses the same
 * requests, so this only explains what would happen.
 */
export function syncBlockedReason(o: {
  status: ServiceState;
  sync: ConnectionSyncState | undefined | null;
  /** A request of this page is on its way. */
  requesting: boolean;
  provider: Connection["provider"] | GraphConnection["provider"];
}): string | null {
  if (o.status === "disconnected") return "Disconnected. Reconnect it to sync.";
  if (o.status === "awaiting_selection") return "Choose subscriptions first.";
  if (o.sync === null) return "Current syncs could not be loaded. Reload the page.";
  if (!o.sync) return "Checking whether a sync is already active.";
  if (o.requesting) return "The sync is being requested.";
  if (o.sync.active.some((j) => j.status === "running")) return "A sync is already running.";
  // A narrow Azure job can wait beside a full one; Microsoft Graph has a single kind.
  if (o.provider === "microsoft_graph" ? o.sync.active.length > 0 : o.sync.active.some(isMain))
    return "A sync is already queued.";
  return null;
}

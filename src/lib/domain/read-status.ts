import { formatDate } from "./format";
import { formatAge } from "./freshness";
import { connectionRead } from "./read-coverage";
import type { Capability, CapabilityStatus, Connection } from "./types";

/**
 * What a person reads about one Microsoft source of one connection (C7.3; UI/UX backlog,
 * "Global C7 acceptance requirement"): whether its data is complete, stale, partly read or
 * unavailable, a short reason, the last attempt and the last complete read as two separate
 * times, and the stored message unchanged for "View details".
 *
 * The short reason only restates what the stored result already says (its status and the message
 * CloudLedger wrote for it). It names no cause or remedy that Microsoft did not report, and falls
 * back to "The latest read failed." when the message is not one it knows. Times are the stored
 * ones; a missing time is said to be missing.
 */

/**
 * Start of the message CloudLedger's Azure transport writes for HTTP 429/529 throttling
 * (`providers/azure/transport.ts`, tested against it). Older capability results carry no
 * structured reason, so CloudLedger's own message is the evidence that the failure was
 * throttling.
 */
export const THROTTLING_MESSAGE_PREFIX = "Azure is limiting requests (throttling";

export function isThrottled(status: CapabilityStatus | undefined): boolean {
  if (!status || status.source === "connection_check") return false;
  return !!status.waitUntil || !!status.message?.startsWith(THROTTLING_MESSAGE_PREFIX);
}

/** Names used in sentences: "Cost data is currently unavailable." */
const SUBJECT: Record<Capability, [name: string, verb: "is" | "are"]> = {
  inventory: ["Inventory data", "is"],
  costs: ["Cost data", "is"],
  metrics: ["Metrics", "are"],
  advisor: ["Azure Advisor recommendations", "are"],
  secure_score: ["Microsoft Secure Score", "is"],
  defender: ["Defender for Cloud findings", "are"],
  activity: ["Activity Log events", "are"],
  resource_health: ["Resource Health data", "is"],
  service_health: ["Service Health data", "is"],
  change_history: ["Azure change history", "is"],
  locks: ["Management locks", "are"],
  rbac: ["Role assignments", "are"],
  cost_forecast: ["The cost forecast", "is"],
  defender_plans: ["Defender plan settings", "are"],
  policy: ["Azure Policy data", "is"],
  monitor_alerts: ["Azure Monitor alerts", "are"],
  backup_items: ["Backup items", "are"],
  backup_jobs: ["Backup jobs", "are"],
  patch_assessment: ["Update assessments", "are"],
  impacted_resources: ["Impacted resources", "are"],
  maintenance: ["Maintenance updates", "are"],
};

/** "Cost data is" / "Management locks are" */
export function sourceSubject(capability: Capability): string {
  return SUBJECT[capability].join(" ");
}

/** The only HTTP status a message names, or null when it names none or several. */
function httpStatus(message: string): number | null {
  const found = new Set([...message.matchAll(/\bHTTP (\d{3})\b/g)].map((m) => Number(m[1])));
  return found.size === 1 ? [...found][0]! : null;
}

/**
 * Why the latest read did not complete, in one short sentence; null when it completed or no
 * synchronization read the source yet.
 */
export function readReason(status: CapabilityStatus | undefined): string | null {
  if (!status || status.source === "connection_check") return null;
  if (status.status === "available" || status.status === "unknown") return null;
  // A partial result can carry several reasons at once; none of them is singled out.
  if (status.status === "partial") return "Only part of the data could be read.";
  if (isThrottled(status)) return "Azure limited the request.";
  const message = status.message ?? "";
  const http = httpStatus(message);
  if (status.status === "missing_permission")
    return "The connection does not have permission to read it.";
  if (status.status === "unsupported") {
    if (message.includes("SubscriptionCostDisabled"))
      return "Microsoft reports that cost data is disabled for this subscription.";
    if (/does not offer this capability/.test(message)) return "This provider does not offer it.";
    return "Azure reports that it is not available for this scope.";
  }
  if (/did not respond in time/.test(message)) return "Azure did not respond in time.";
  if (/could not be reached/.test(message)) return "Azure could not be reached.";
  if (http === 401) return "Azure rejected the connection's sign-in.";
  if (http === 400) return "Azure did not accept the request.";
  if (http !== null && http >= 500) return "Azure had a service problem.";
  return "The latest read failed.";
}

/**
 * complete: read completely, not older than the organization's threshold, latest attempt fine;
 * outdated: a complete read exists, but a later attempt did not complete;
 * stale: the last complete read is older than the threshold;
 * partial: only part was ever read; unavailable: nothing could be read; not_read: no
 * synchronization read it yet.
 * limited (only owners, members and the like of a directory): everything that can be read was
 * read, and the answer is known not to be the whole, so it is never called complete.
 */
export type SourceReadState =
  "complete" | "limited" | "outdated" | "stale" | "partial" | "unavailable" | "not_read";

/** The states of one Azure source; "limited" is only said about a directory. */
export type AzureReadState = Exclude<SourceReadState, "limited">;

export interface SourceRead {
  connectionId: string;
  connection: string;
  capability: Capability;
  state: AzureReadState;
  /** Short reason the latest attempt did not complete; null when it did or none was made. */
  reason: string | null;
  /** The stored message of the latest attempt, unchanged. */
  message: string | null;
  lastAttemptAt: string | null;
  /** A synchronization read the source completely at least once. */
  hasCompleteRead: boolean;
  /** When that was, or null when there was none or the time was not recorded. */
  lastCompleteAt: string | null;
  /** Hours since the last complete read. */
  ageHours: number | null;
}

export function sourceRead(
  c: Pick<Connection, "id" | "displayName" | "capabilities">,
  capability: Capability,
  now: Date,
  staleAfterHours: number,
): SourceRead {
  const status = c.capabilities[capability];
  const read = connectionRead(status, now, staleAfterHours);
  const bySync = !!status && status.source !== "connection_check" && status.status !== "unknown";
  const age = read.completeAt ? (now.getTime() - Date.parse(read.completeAt)) / 3_600_000 : null;
  const state: AzureReadState =
    read.outcome === "complete"
      ? read.stale
        ? "stale"
        : read.latestIncomplete
          ? "outdated"
          : "complete"
      : read.outcome === "not_collected"
        ? "not_read"
        : read.outcome === "incomplete"
          ? "partial"
          : "unavailable";
  return {
    connectionId: c.id,
    connection: c.displayName,
    capability,
    state,
    reason: readReason(status),
    message: bySync && status.status !== "available" ? (status.message ?? null) : null,
    lastAttemptAt: bySync ? (status.checkedAt ?? null) : null,
    hasCompleteRead: read.outcome === "complete",
    lastCompleteAt: read.completeAt,
    ageHours: age !== null && Number.isFinite(age) ? age : null,
  };
}

export const SOURCE_READ_LABEL: Record<SourceReadState, string> = {
  complete: "Read completely",
  limited: "Read with limits",
  outdated: "Latest attempt not complete",
  stale: "Stale",
  partial: "Partly read",
  unavailable: "Unavailable",
  not_read: "Not read yet",
};

/** One sentence (or two) for a source without a complete current result; null when it has one. */
export function sourceReadText(r: SourceRead): string | null {
  const subject = sourceSubject(r.capability);
  const last = r.lastCompleteAt
    ? formatDate(r.lastCompleteAt, { time: true })
    : "time not recorded";
  switch (r.state) {
    case "complete":
      return null;
    case "not_read":
      return `${subject.replace(/ (is|are)$/, (v) => (v === " is" ? " has" : " have"))} not been read yet.`;
    case "partial":
      return `${subject} incomplete. ${r.reason ?? ""}`.trim();
    case "unavailable":
      return `${subject} currently unavailable. ${r.reason ?? ""}`.trim();
    case "stale":
      return `${subject} stale: last complete read ${last}${
        r.ageHours === null ? "" : ` (${formatAge(r.ageHours)} ago)`
      }.${r.reason ? ` The latest attempt did not complete. ${r.reason}` : ""}`;
    case "outdated":
      return `${subject} shown as of the last complete read, ${last}. The latest attempt did not complete. ${r.reason ?? ""}`.trim();
  }
}

/**
 * What stands after the name of a source or connection where its state is already said: the
 * reason and the age of the data, without naming the source again. Null when read completely.
 */
export function shortReadText(r: SourceRead): string | null {
  const last = r.ageHours === null ? "at a time not recorded" : `${formatAge(r.ageHours)} ago`;
  switch (r.state) {
    case "complete":
      return null;
    case "not_read":
      return "Not read yet.";
    case "partial":
    case "unavailable":
      return r.reason ?? "The latest read failed.";
    case "stale":
    case "outdated":
      return `Last complete read ${last}.${
        r.reason ? ` The latest attempt did not complete. ${r.reason}` : ""
      }`;
  }
}

/**
 * The same for every connection in scope: one sentence when they all say the same, otherwise how
 * many connections have no complete or no current result (each is listed under "View details").
 */
export function sourceReadsText(reads: readonly SourceRead[]): string | null {
  const open = reads.filter((r) => r.state !== "complete");
  if (!open.length) return null;
  if (reads.length === 1) return sourceReadText(open[0]!);
  const subject = sourceSubject(open[0]!.capability);
  const reasons = new Set(open.map((r) => `${r.state}|${r.reason ?? ""}`));
  if (reasons.size === 1 && open.length === reads.length) {
    const r = open[0]!;
    if (r.state === "not_read") return sourceReadText(r);
    if (r.state === "unavailable" || r.state === "partial")
      return `${sourceReadText(r)} This applies to all ${reads.length} connections.`;
  }
  const count = (s: AzureReadState) => open.filter((r) => r.state === s).length;
  const parts = [
    count("unavailable") ? `${count("unavailable")} unavailable` : null,
    count("partial") ? `${count("partial")} partly read` : null,
    count("not_read") ? `${count("not_read")} not read yet` : null,
    count("stale") ? `${count("stale")} stale` : null,
    count("outdated") ? `${count("outdated")} with a later attempt that did not complete` : null,
  ].filter(Boolean);
  // A complete read stands behind every one of them: the data is old, not missing.
  const lacking = open.every((r) => r.hasCompleteRead) ? "current" : "complete";
  return `${subject} not ${lacking} for ${open.length} of ${reads.length} connections: ${parts.join(", ")}.`;
}

/** Reads of one source for the connections in scope (disabled ones are the customer's choice). */
export function sourceReads(
  connections: readonly Pick<Connection, "id" | "displayName" | "status" | "capabilities">[],
  capability: Capability,
  now: Date,
  staleAfterHours: number,
): SourceRead[] {
  return connections
    .filter((c) => c.status !== "disabled")
    .map((c) => sourceRead(c, capability, now, staleAfterHours));
}

/**
 * One word for the reads behind a value, or null when every connection was read completely and
 * recently. "partial" also stands for connections in different states: the value then covers
 * only some of them.
 */
export function readsState(
  reads: readonly SourceRead[],
): Exclude<AzureReadState, "complete"> | null {
  const open = reads.filter((r) => r.state !== "complete");
  if (!open.length) return null;
  const lacking = reads.filter((r) => !r.hasCompleteRead);
  if (!lacking.length) return open.some((r) => r.state === "stale") ? "stale" : "outdated";
  const states = new Set(lacking.map((r) => r.state));
  return lacking.length === reads.length && states.size === 1
    ? (lacking[0]!.state as Exclude<AzureReadState, "complete">)
    : "partial";
}

/** The label of {@link readsState} on a tile or a line, where there is room for one word. */
export const READS_STATE_LABEL: Record<Exclude<AzureReadState, "complete">, string> = {
  outdated: "Not current",
  stale: "Stale",
  partial: "Partial",
  unavailable: "Unavailable",
  not_read: "Not read yet",
};

/**
 * What the state means for the value beside it, in a few words; the reason, the times and the
 * stored message of every connection are under its details. Null when there is nothing to add.
 */
export function readsShortText(reads: readonly SourceRead[]): string | null {
  const state = readsState(reads);
  if (!state) return null;
  const complete = reads.filter((r) => r.hasCompleteRead);
  const ages = complete.map((r) => r.ageHours).filter((h): h is number => h !== null);
  const oldest = ages.length ? `${formatAge(Math.max(...ages))} ago` : "at a time not recorded";
  switch (state) {
    case "stale":
      return `Last complete read ${oldest}`;
    case "outdated":
      return `From the last complete read, ${oldest}; a later attempt did not complete`;
    case "partial":
      return reads.length === 1
        ? "Only part of the data was read"
        : `Read completely for ${complete.length} of ${reads.length} connections`;
    case "unavailable": {
      const reasons = new Set(reads.map((r) => r.reason ?? "The latest read failed."));
      return reasons.size === 1
        ? [...reasons][0]!
        : `Not available for ${reads.length} connections, for different reasons`;
    }
    case "not_read":
      return "Filled by the next sync";
  }
}

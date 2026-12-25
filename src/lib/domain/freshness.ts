import { DIRECTORY_CAPABILITIES, DIRECTORY_SHORT, TYPE_OF_CAPABILITY } from "./directory";
import {
  CAPABILITIES,
  type Capability,
  type CapabilityStatus,
  type Connection,
  type GraphConnection,
  type SourceCapability,
} from "./types";

/**
 * Capability freshness (C1-13, C1-16; DATA_INTEGRITY_CONTRACT.md "Freshness contract", CBD-22).
 *
 * Freshness says when CloudLedger last obtained a complete result for a capability, judged
 * against the organization's configurable `stale_after_hours` at the moment it is read. It is
 * evaluated wherever it is shown, from stored timestamps and the current time, so it is correct
 * when no worker or synchronization is running.
 *
 * It is one dimension of a value and is never folded into the others: a stale capability still
 * has its stored data (never shown as zero or unavailable), and a capability that never completed
 * has no complete read (named by `noCompleteRead`), never stale. The latest attempt's outcome (partial, failed, waiting,
 * subscription not read) is reported beside the state and never refreshes it: only a complete
 * result moves `lastCompleteAt` (see `stage()` in the sync engine).
 *
 * Provider data latency (for example Cost Management's) is not part of this: it sets how far
 * the data reaches ("data through"), which is completeness, not freshness. No provider freshness
 * guarantee is assumed.
 */

/**
 * never_checked: no status recorded, or "unknown" (not checked yet) without a complete result;
 * never_collected: checked, but no complete result yet; fresh / stale: judged from the last
 * complete result. "Not applicable" (unsupported) is not a state: it is excluded (CX-R1-07).
 */
export type FreshnessState = "never_checked" | "never_collected" | "fresh" | "stale";

export interface CapabilityFreshness<C extends SourceCapability = Capability> {
  capability: C;
  state: FreshnessState;
  /** End of the last complete read, or null when none. */
  lastCompleteAt: string | null;
  /** Hours since `lastCompleteAt`, or null when none. */
  ageHours: number | null;
  /** The latest attempt's status when it did not complete (partial, error, …); else null. */
  latestAttempt: Exclude<CapabilityStatus["status"], "available"> | null;
  latestMessage: string | null;
  /**
   * A synchronization read this capability at least once (F-02, CBD-31). False when nothing is
   * recorded, the status is "unknown", or only the connect-time check (`connection_check`) ran.
   */
  attempted: boolean;
  /** When the latest recorded attempt finished (`checkedAt`), as stored; never invented. */
  latestAttemptAt: string | null;
}

/**
 * The freshness of one capability at `now`. Unsupported capabilities (never read by design) are
 * not applicable and return null. A capability without any status was never checked
 * (CX-R1-07). Stale when strictly more than `staleAfterHours` have passed since the last
 * complete result.
 */
export function capabilityFreshness<C extends SourceCapability>(
  capability: C,
  status: CapabilityStatus | undefined,
  now: Date,
  staleAfterHours: number,
): CapabilityFreshness<C> | null {
  if (status?.status === "unsupported") return null;
  if (!status)
    return {
      capability,
      state: "never_checked",
      lastCompleteAt: null,
      ageHours: null,
      latestAttempt: null,
      latestMessage: null,
      attempted: false,
      latestAttemptAt: null,
    };
  const last = status.lastCompleteAt ?? null;
  const parsed = last ? Date.parse(last) : Number.NaN;
  const ageHours = Number.isFinite(parsed) ? (now.getTime() - parsed) / 3_600_000 : null;
  const latestAttempt =
    status.status === "available" || status.status === "unknown" ? null : status.status;
  return {
    capability,
    state:
      ageHours === null
        ? status.status === "unknown"
          ? "never_checked"
          : "never_collected"
        : ageHours > staleAfterHours
          ? "stale"
          : "fresh",
    lastCompleteAt: ageHours === null ? null : last,
    ageHours,
    latestAttempt,
    latestMessage: latestAttempt ? (status.message ?? null) : null,
    attempted: status.status !== "unknown" && status.source !== "connection_check",
    latestAttemptAt: status.checkedAt ?? null,
  };
}

/**
 * What a capability without a complete result has (F-02, CBD-31), never "not yet collected"
 * when a read ran: a partial read stores what it obtained, and a failed attempt is reported as
 * failed. Null when a complete result exists (fresh or stale).
 */
export type NoCompleteRead = "not_read" | "partial" | "failed" | "not_permitted" | "no_complete";

export function noCompleteRead(f: CapabilityFreshness<SourceCapability>): NoCompleteRead | null {
  if (f.state === "fresh" || f.state === "stale") return null;
  if (!f.attempted) return "not_read";
  if (f.latestAttempt === "partial") return "partial";
  if (f.latestAttempt === "error") return "failed";
  if (f.latestAttempt === "missing_permission") return "not_permitted";
  return "no_complete";
}

export const NO_COMPLETE_READ_TEXT: Record<NoCompleteRead, string> = {
  not_read: "Not read yet",
  partial: "Partial read; data from it is stored; no complete read yet",
  failed: "Latest read failed; no complete read yet",
  not_permitted: "Latest read not permitted; no complete read yet",
  no_complete: "No complete read yet",
};

export interface ConnectionFreshness {
  /**
   * stale: at least one capability with a complete result is older than the threshold;
   * fresh: otherwise, when at least one has a complete result; never_collected: none has one but
   * at least one was checked; never_checked: none was checked.
   */
  state: FreshnessState;
  /** Capabilities that are stale, oldest first. */
  stale: CapabilityFreshness[];
  /** Checked, without a complete result. */
  neverCollected: Capability[];
  /** No status recorded, or not checked yet (CX-R1-07). */
  neverChecked: Capability[];
  /** Oldest last complete result among the stale capabilities, or null. */
  oldestStaleAt: string | null;
  byCapability: Partial<Record<Capability, CapabilityFreshness>>;
}

export function connectionFreshness(
  connection: Pick<Connection, "capabilities">,
  now: Date,
  staleAfterHours: number,
): ConnectionFreshness {
  const byCapability: Partial<Record<Capability, CapabilityFreshness>> = {};
  for (const k of CAPABILITIES) {
    const f = capabilityFreshness(k, connection.capabilities[k], now, staleAfterHours);
    if (f) byCapability[k] = f;
  }
  const all = Object.values(byCapability);
  const stale = all
    .filter((f) => f.state === "stale")
    .sort((a, b) => (a.lastCompleteAt ?? "").localeCompare(b.lastCompleteAt ?? ""));
  const neverCollected = all.filter((f) => f.state === "never_collected").map((f) => f.capability);
  const neverChecked = all.filter((f) => f.state === "never_checked").map((f) => f.capability);
  const anyComplete = all.some((f) => f.state === "fresh" || f.state === "stale");
  return {
    state:
      stale.length > 0
        ? "stale"
        : anyComplete
          ? "fresh"
          : neverCollected.length > 0
            ? "never_collected"
            : "never_checked",
    stale,
    neverCollected,
    neverChecked,
    oldestStaleAt: stale[0]?.lastCompleteAt ?? null,
    byCapability,
  };
}

/** The lists of a Graph connection whose last complete read is older than the threshold. */
export function staleDirectoryLists(
  connection: Pick<GraphConnection, "capabilities">,
  now: Date,
  staleAfterHours: number,
) {
  return DIRECTORY_CAPABILITIES.map((k) =>
    capabilityFreshness(k, connection.capabilities[k], now, staleAfterHours),
  )
    .filter((f) => f !== null)
    .filter((f) => f.state === "stale")
    .sort((a, b) => (a.lastCompleteAt ?? "").localeCompare(b.lastCompleteAt ?? ""));
}

/** Short capability names for sentences ("costs and inventory are stale"). */
export const CAPABILITY_SHORT: Record<SourceCapability, string> = {
  inventory: "inventory",
  costs: "costs",
  metrics: "metrics",
  advisor: "Advisor recommendations",
  secure_score: "Secure Score",
  defender: "Defender for Cloud",
  activity: "activity log",
  resource_health: "resource health",
  service_health: "service health",
  change_history: "change history",
  locks: "locks",
  rbac: "role assignments",
  cost_forecast: "cost forecast",
  defender_plans: "Defender plans",
  policy: "Azure Policy",
  monitor_alerts: "Azure Monitor alerts",
  backup_items: "backup items",
  backup_jobs: "backup jobs",
  patch_assessment: "patch assessment",
  impacted_resources: "impacted resources",
  maintenance: "maintenance updates",
  ...(Object.fromEntries(
    DIRECTORY_CAPABILITIES.map((c) => [c, DIRECTORY_SHORT[TYPE_OF_CAPABILITY[c]]]),
  ) as Record<(typeof DIRECTORY_CAPABILITIES)[number], string>),
};

/** "costs, metrics and inventory" */
export function listCapabilities(caps: readonly SourceCapability[]): string {
  const names = caps.map((c) => CAPABILITY_SHORT[c]);
  return names.length <= 1
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * The first three names and how many more there are: "costs, metrics, inventory and 9 more".
 * Wherever it is used, the whole list stays available in the details.
 */
export function listCapabilitiesShort(caps: readonly SourceCapability[]): string {
  if (caps.length <= 4) return listCapabilities(caps);
  const names = caps.slice(0, 3).map((c) => CAPABILITY_SHORT[c]);
  return `${names.join(", ")} and ${caps.length - 3} more`;
}

/** "13 days", "5 hours": the age of a stale result, rounded down. */
export function formatAge(hours: number): string {
  if (hours >= 48) return `${Math.floor(hours / 24)} days`;
  const h = Math.floor(hours);
  return `${h} hour${h === 1 ? "" : "s"}`;
}

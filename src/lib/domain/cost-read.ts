import type { CostCoverage } from "./costs";
import { connectionRead } from "./read-coverage";
import {
  isThrottled,
  sourceRead,
  sourceReadText,
  THROTTLING_MESSAGE_PREFIX,
  type SourceRead,
} from "./read-status";
import type { CapabilityStatus, Connection } from "./types";

/**
 * Whether Azure Cost Management was actually read for a scope (F-01, CBD-31), shared by every
 * cost surface: dashboard, clients, resource costs, projects, costs, budgets, reports and CSV.
 *
 * An empty cost result proves nothing by itself. It is "no costs returned" only when every
 * connection in scope has a complete cost read AND every selected subscription in scope has a
 * completely read cost history (`costCoverage`, F-504). Otherwise the empty result is stated with
 * its reason: never read, failed, throttled, incomplete, unavailable. Stored amounts are always
 * shown, with the same reason beside them when the scope is not completely read.
 *
 * Inputs are the persisted capability status (written by the synchronization) and the
 * subscriptions' cost coverage. Nothing is inferred from Azure subscription state or from
 * missing rows.
 */
export type CostReadState =
  "never_collected" | "failed" | "throttled" | "partial" | "unavailable" | "complete";

export { isThrottled, THROTTLING_MESSAGE_PREFIX };

export interface ConnectionCostRead {
  state: CostReadState;
  /** End of the last complete cost read, when known. */
  completeAt: string | null;
  /** A complete read exists and is older than the organization's threshold. */
  stale: boolean;
  /** A complete read exists but the latest attempt did not complete (failed, throttled, partial). */
  latestAttempt: Exclude<CostReadState, "complete" | "never_collected"> | null;
  message: string | null;
}

export function connectionCostRead(
  status: CapabilityStatus | undefined,
  now: Date,
  staleAfterHours: number,
): ConnectionCostRead {
  const read = connectionRead(status, now, staleAfterHours);
  const message = status && status.source !== "connection_check" ? (status.message ?? null) : null;
  const attempt = (): ConnectionCostRead["latestAttempt"] =>
    !status
      ? null
      : status.status === "error"
        ? isThrottled(status)
          ? "throttled"
          : "failed"
        : status.status === "partial"
          ? "partial"
          : status.status === "missing_permission" || status.status === "unsupported"
            ? "unavailable"
            : null;
  if (read.outcome === "complete")
    return {
      state: "complete",
      completeAt: read.completeAt,
      stale: read.stale,
      latestAttempt: read.latestIncomplete ? attempt() : null,
      message: read.latestIncomplete ? message : null,
    };
  const state: CostReadState =
    read.outcome === "not_collected"
      ? "never_collected"
      : read.outcome === "failed"
        ? isThrottled(status)
          ? "throttled"
          : "failed"
        : read.outcome === "incomplete"
          ? "partial"
          : "unavailable";
  return { state, completeAt: null, stale: false, latestAttempt: null, message };
}

export interface CostReadConnection extends ConnectionCostRead {
  connectionId: string;
  name: string;
  /** Short reason, times and unchanged message of the read ("View details"). */
  read: SourceRead;
}

export interface CostReadSummary {
  /** Connections in scope that are not disabled. */
  total: number;
  connections: CostReadConnection[];
  counts: Record<CostReadState, number>;
  stale: number;
  latestIncomplete: number;
  /** Selected subscriptions in scope without a completely read cost history. */
  uncoveredSubscriptions: number;
  /**
   * Every connection and selected subscription in scope has a complete cost read: an empty
   * result is "no costs returned" and amounts are complete up to the settled date.
   */
  complete: boolean;
}

export function costReadSummary(
  connections: readonly Pick<Connection, "id" | "displayName" | "status" | "capabilities">[],
  coverage: Pick<CostCoverage, "uncovered"> | null,
  now: Date,
  staleAfterHours: number,
): CostReadSummary {
  const counts: Record<CostReadState, number> = {
    never_collected: 0,
    failed: 0,
    throttled: 0,
    partial: 0,
    unavailable: 0,
    complete: 0,
  };
  const live = connections.filter((c) => c.status !== "disabled");
  const rows = live.map((c) => ({
    connectionId: c.id,
    name: c.displayName,
    read: sourceRead(c, "costs", now, staleAfterHours),
    ...connectionCostRead(c.capabilities.costs, now, staleAfterHours),
  }));
  for (const r of rows) counts[r.state]++;
  const uncovered = coverage?.uncovered ?? 0;
  return {
    total: live.length,
    connections: rows,
    counts,
    stale: rows.filter((r) => r.stale).length,
    latestIncomplete: rows.filter((r) => r.latestAttempt).length,
    uncoveredSubscriptions: uncovered,
    complete: live.length > 0 && counts.complete === live.length && uncovered === 0,
  };
}

const STATE_LABEL: Record<Exclude<CostReadState, "complete">, string> = {
  never_collected: "Costs not read yet",
  failed: "Cost read failed",
  throttled: "Cost read limited by Azure",
  partial: "Cost read incomplete",
  unavailable: "Costs unavailable",
};

const ORDER: Exclude<CostReadState, "complete">[] = [
  "throttled",
  "failed",
  "partial",
  "unavailable",
  "never_collected",
];

/**
 * Short value for a scope with no cost records: "None returned" only after a complete read of
 * the whole scope; otherwise why there is no amount. Never "0" and never "no spend".
 */
export function costEmptyLabel(s: CostReadSummary): string {
  if (s.total === 0) return "No cloud connection";
  if (s.complete) return "None returned";
  if (s.counts.complete > 0) return "Incomplete cost data";
  const first = ORDER.find((k) => s.counts[k] > 0);
  return first ? STATE_LABEL[first] : "Cost history incomplete";
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * The state of the cost reads behind an amount or an empty result, or null when the whole scope
 * is completely and freshly read. Used beside amounts (they are then incomplete, not
 * unavailable) and, with `forAmounts` false, as the explanation of an empty result.
 */
export function costReadNote(s: CostReadSummary, forAmounts = true): string | null {
  if (s.total === 0) return "No cloud connection in scope";
  if (s.total === 1) {
    // One plain sentence with the reason and the last complete read; the stored message with
    // Microsoft's code is in the read's details (C7.3).
    const c = s.connections[0]!;
    const parts = [
      forAmounts && c.read.state === "unavailable"
        ? `Cost data is incomplete: there is no complete read yet. The latest attempt did not complete. ${c.read.reason ?? ""}`.trim()
        : sourceReadText(c.read),
      s.uncoveredSubscriptions && c.state === "complete"
        ? `${plural(s.uncoveredSubscriptions, "subscription")} without a complete cost history.`
        : null,
    ].filter(Boolean);
    return parts.length ? parts.join(" ") : null;
  }
  if (s.complete && !s.stale && !s.latestIncomplete) return null;
  const detail = [
    s.counts.never_collected ? `${s.counts.never_collected} not read yet` : null,
    s.counts.failed ? `${s.counts.failed} failed` : null,
    s.counts.throttled ? `${s.counts.throttled} limited by Azure` : null,
    s.counts.partial ? `${s.counts.partial} incomplete` : null,
    s.counts.unavailable ? `${s.counts.unavailable} unavailable` : null,
    s.stale ? `${s.stale} stale` : null,
    s.latestIncomplete ? `${s.latestIncomplete} with an incomplete latest read` : null,
    s.uncoveredSubscriptions
      ? `${plural(s.uncoveredSubscriptions, "subscription")} without a complete cost history`
      : null,
  ].filter(Boolean);
  return `Complete Azure Cost Management read for ${s.counts.complete} of ${plural(
    s.total,
    "connection",
  )}${detail.length ? ` (${detail.join(", ")})` : ""}`;
}

/**
 * Sentence for a scope with no cost records. After a complete read: Azure Cost Management
 * returned no costs (which is not the same as a confirmed zero amount). Otherwise the reason.
 */
export function costEmptyText(s: CostReadSummary): string {
  const note = costReadNote(s, false);
  if (s.complete) {
    const base = "Azure Cost Management returned no costs for this period and scope";
    return note ? `${base}. ${note}` : base;
  }
  return note ?? "Cost data is not completely read for this scope";
}

/** The text as a finished sentence, for places that continue after it. */
export function asSentence(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

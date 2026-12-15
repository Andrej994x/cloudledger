import type { Capability, CapabilityStatus, Connection } from "./types";

/**
 * Whether a Microsoft source was actually read, per connection and across a scope (UI-1, UI-2;
 * DATA_INTEGRITY_CONTRACT.md I-5 and the freshness contract).
 *
 * A count of stored records is only as good as the reads behind it. Zero is shown only when
 * every connection in scope has a complete read: a source that was never read, could not be read
 * or was read incompletely has no confirmed zero. Records already stored are always shown, with
 * the state of the reads beside them.
 *
 * Evidence is the persisted capability status written by the synchronization:
 * - a complete read is a status with `lastCompleteAt`, or `available` written by a
 *   synchronization (older results carry no `lastCompleteAt`, and the engine writes `available`
 *   only for a complete stage);
 * - the connect-time check (`source: "connection_check"`, G-02) proves access, not collection,
 *   and never counts as a read.
 */
export type ReadOutcome = "not_collected" | "unavailable" | "failed" | "incomplete" | "complete";

export interface ConnectionRead {
  outcome: ReadOutcome;
  /** End of the last complete read, when known. */
  completeAt: string | null;
  /** A complete read exists and is older than the organization's threshold. */
  stale: boolean;
  /** A complete read exists, but the latest attempt after it did not complete. */
  latestIncomplete: boolean;
}

export function connectionRead(
  status: CapabilityStatus | undefined,
  now: Date,
  staleAfterHours: number,
): ConnectionRead {
  const fromSync = !!status && status.source !== "connection_check";
  const complete = fromSync && (!!status.lastCompleteAt || status.status === "available");
  if (!complete) {
    const outcome: ReadOutcome =
      !fromSync || status.status === "unknown" || status.status === "available"
        ? "not_collected"
        : status.status === "error"
          ? "failed"
          : status.status === "partial"
            ? "incomplete"
            : "unavailable";
    return { outcome, completeAt: null, stale: false, latestIncomplete: false };
  }
  const completeAt = status.lastCompleteAt ?? status.checkedAt ?? null;
  const parsed = completeAt ? Date.parse(completeAt) : Number.NaN;
  return {
    outcome: "complete",
    completeAt,
    stale: Number.isFinite(parsed) && (now.getTime() - parsed) / 3_600_000 > staleAfterHours,
    latestIncomplete: status.status !== "available",
  };
}

export interface ReadCoverage {
  /** Connections in scope that are not disabled. */
  total: number;
  counts: Record<ReadOutcome, number>;
  stale: number;
  latestIncomplete: number;
  /** Every connection in scope has a complete read, so an empty result is a confirmed zero. */
  zeroConfirmed: boolean;
}

export function readCoverage(
  connections: readonly Pick<Connection, "status" | "capabilities">[],
  capability: Capability,
  now: Date,
  staleAfterHours: number,
): ReadCoverage {
  const counts: Record<ReadOutcome, number> = {
    not_collected: 0,
    unavailable: 0,
    failed: 0,
    incomplete: 0,
    complete: 0,
  };
  let stale = 0;
  let latestIncomplete = 0;
  const live = connections.filter((c) => c.status !== "disabled");
  for (const c of live) {
    const r = connectionRead(c.capabilities[capability], now, staleAfterHours);
    counts[r.outcome]++;
    if (r.stale) stale++;
    if (r.latestIncomplete) latestIncomplete++;
  }
  return {
    total: live.length,
    counts,
    stale,
    latestIncomplete,
    zeroConfirmed: live.length > 0 && counts.complete === live.length,
  };
}

/**
 * What a record count shows: the count when there are records or a confirmed zero, otherwise a
 * short label saying why there is no number.
 */
export function countLabel(count: number, c: ReadCoverage): string | null {
  if (count > 0 || c.zeroConfirmed) return null;
  if (c.total === 0) return "No connection";
  if (c.counts.complete > 0) return "Incomplete";
  if (c.counts.not_collected === c.total) return "Not read yet";
  if (c.counts.failed > 0) return "Read failed";
  if (c.counts.incomplete > 0) return "Incomplete";
  return "Unavailable";
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * The state of the reads behind a count, or null when every connection in scope has a fresh,
 * complete latest read. `provider` is the Microsoft source, for example "Azure Advisor".
 */
export function readCoverageNote(c: ReadCoverage, provider: string): string | null {
  if (c.total === 0) return "No cloud connection in scope";
  const { counts } = c;
  if (c.total === 1) {
    if (counts.complete === 1) {
      const parts = [
        c.stale ? "stale (older than the organization's threshold)" : null,
        c.latestIncomplete ? `latest ${provider} read did not complete` : null,
      ].filter(Boolean);
      return parts.length ? `As of the last complete read: ${parts.join("; ")}` : null;
    }
    if (counts.not_collected) return `${provider} not read yet`;
    if (counts.failed) return `${provider} read failed; no complete read yet`;
    if (counts.incomplete) return `${provider} read incomplete; no complete read yet`;
    return `${provider} unavailable (missing permission or not available for this tenant)`;
  }
  if (counts.complete === c.total && !c.stale && !c.latestIncomplete) return null;
  const detail = [
    counts.not_collected ? `${counts.not_collected} not read yet` : null,
    counts.failed ? `${counts.failed} failed` : null,
    counts.incomplete ? `${counts.incomplete} incomplete` : null,
    counts.unavailable ? `${counts.unavailable} unavailable` : null,
    c.stale ? `${c.stale} stale` : null,
    c.latestIncomplete ? `${c.latestIncomplete} with an incomplete latest read` : null,
  ].filter(Boolean);
  return `Complete ${provider} read for ${counts.complete} of ${plural(c.total, "connection")}${
    detail.length ? ` (${detail.join(", ")})` : ""
  }`;
}

/**
 * Short value for a source with no stored record (S-1, CBD-29): "None returned" only when every
 * connection in scope has a complete read, so Microsoft confirmed there is nothing; otherwise why
 * there is no value ("Not read yet", "Read failed", …). Never a number.
 */
export function emptyValueLabel(c: ReadCoverage): string {
  return countLabel(0, c) ?? "None returned";
}

/**
 * Sentence for a source with no stored record. `noneReturned` states Microsoft's empty answer
 * (for example "Microsoft Defender for Cloud returned no Secure Score in the latest complete
 * read") and is used only after a complete read of every connection in scope.
 */
export function emptyReadText(c: ReadCoverage, provider: string, noneReturned: string): string {
  const note = readCoverageNote(c, provider);
  if (c.zeroConfirmed) return note ? `${noneReturned} (${note})` : noneReturned;
  return note ?? noneReturned;
}

/** Secure Score as a read source (S-1): its name in read-state notes and its empty answer. */
export const SECURE_SCORE_SOURCE = "Microsoft Secure Score";
export const SECURE_SCORE_NONE_RETURNED =
  "Microsoft Defender for Cloud returned no Secure Score in the latest complete read";

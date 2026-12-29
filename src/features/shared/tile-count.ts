import { CONNECTIONS_FAILED, type ConnectionsLookup } from "@/features/shared/connections-lookup";
import { formatNumber } from "@/lib/domain/format";
import { readsShortText, sourceReads, type SourceRead } from "@/lib/domain/read-status";
import type { Capability } from "@/lib/domain/types";

export interface TileCount {
  /** Null while the connections load: nothing is known yet (D-1). */
  value: string | null;
  hint: string | null;
  /** The reads behind the value when they need explaining. */
  reads?: SourceRead[];
}

/** Said beside a number that no complete read confirms: it is what was stored, not a total. */
export const STORED_EARLIER = "Stored earlier, not a complete count.";

/**
 * A count of Microsoft records, or why there is none (IV-02). Never `0` for a source that was
 * not read or whose records could not be loaded; a count that covers only some connections, or
 * comes from a read older than the organization's threshold, says so.
 */
export function tileCount(
  n: number,
  capability: Capability,
  lookup: ConnectionsLookup,
  source: string,
  error: unknown = null,
  at: { now: Date; staleAfterHours: number } = {
    now: new Date(),
    staleAfterHours: Number.POSITIVE_INFINITY,
  },
): TileCount {
  if (error)
    return {
      value: "Not available",
      hint: `${source} records could not be loaded. Reload to try again; this is not a count of zero.`,
    };
  if (lookup.state === "loading") return { value: null, hint: null };
  if (lookup.state === "failed") return { value: "Not available", hint: CONNECTIONS_FAILED };
  const reads = sourceReads(lookup.connections, capability, at.now, at.staleAfterHours);
  if (reads.length === 0) return { value: "—", hint: "No cloud connection" };
  const open = reads.filter((r) => r.state !== "complete");
  if (open.length === 0) return { value: formatNumber(n), hint: null };
  // A complete read stands behind every connection: the count is confirmed, only not current.
  if (n > 0 || reads.every((r) => r.hasCompleteRead))
    return {
      value: formatNumber(n),
      hint: [reads.some((r) => r.hasCompleteRead) ? null : STORED_EARLIER, readsShortText(reads)]
        .filter(Boolean)
        .join(" "),
      reads,
    };
  return {
    value: reads.every((r) => r.state === "not_read") ? "Not read yet" : "Not available",
    hint: readsShortText(reads),
    reads,
  };
}

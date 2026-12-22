import { readStateText } from "@/features/shared/capability-read-state";
import { formatNumber } from "@/lib/domain/format";
import { CONNECTIONS_FAILED, type ConnectionsLookup } from "@/features/shared/connections-lookup";
import type { Capability } from "@/lib/domain/types";

/**
 * A dashboard count of Microsoft records, or why there is none (IV-02). Never `0` for a source
 * that was not read or whose records could not be loaded; a count that covers only some
 * connections says so. The value is null while the connections load: nothing is known yet (D-1).
 */
export function tileCount(
  n: number,
  capability: Capability,
  lookup: ConnectionsLookup,
  source: string,
  error: unknown = null,
): { value: string | null; hint: string | null } {
  if (error)
    return {
      value: "Not available",
      hint: `${source} records could not be loaded. Reload the page to try again; this is not a count of zero.`,
    };
  if (lookup.state === "loading") return { value: null, hint: null };
  if (lookup.state === "failed") return { value: "Not available", hint: CONNECTIONS_FAILED };
  const live = lookup.connections.filter((c) => c.status !== "disabled");
  if (live.length === 0) return { value: "—", hint: "No cloud connection" };
  const read = live.filter((c) => {
    const s = c.capabilities[capability];
    return s && s.status !== "unknown" && s.source !== "connection_check";
  });
  const available = read.filter((c) => c.capabilities[capability]!.status === "available");
  const others = live.filter((c) => !available.includes(c));
  const othersText = others.map((c) => `${c.displayName}: ${readStateText(c, capability, source)}`);
  if (others.length === 0) return { value: formatNumber(n), hint: null };
  if (n > 0)
    return {
      value: formatNumber(n),
      hint: `Counted from ${available.length} of ${live.length} connections. ${othersText.join(" ")}`,
    };
  return {
    value: read.length === 0 ? "Not read yet" : "Not available",
    hint: othersText.join(" "),
  };
}

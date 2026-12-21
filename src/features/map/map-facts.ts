import type { Capability, Connection } from "@/lib/domain/types";

/** The Microsoft sources behind the map's badges, with the capability that reads each. */
export const MAP_FACT_SOURCES: readonly { capability: Capability; label: string }[] = [
  { capability: "locks", label: "management locks" },
  { capability: "monitor_alerts", label: "Azure Monitor alerts" },
  { capability: "backup_items", label: "Azure Backup items" },
  { capability: "impacted_resources", label: "Service Health impacted resources" },
];

/**
 * Why some badges may be missing from the map (IV-03): the badge records could not be loaded,
 * a source was not read completely for every connection, or the connections could not be
 * loaded, so that completeness is unknown (CX-C2C6-03). `null` when every source behind the
 * badges the user may see was read and loaded. The absence of a badge is never a statement.
 */
export function mapFactsNotice(
  error: unknown,
  connections: readonly Connection[],
  visible: readonly Capability[],
  connectionsError: unknown = null,
): string | null {
  if (error)
    return "Lock, alert, backup and impacted-resource badges could not be loaded, so none are shown. This does not mean there are none.";
  if (connectionsError && visible.length > 0)
    return "Badges may be missing: the connections could not be loaded, so whether locks, alerts, backup items and impacted resources were read completely is unknown. A missing badge does not mean unlocked, not backed up or unaffected.";
  const live = connections.filter((c) => c.status !== "disabled");
  const missing = MAP_FACT_SOURCES.filter(
    (s) =>
      visible.includes(s.capability) &&
      live.some((c) => c.capabilities[s.capability]?.status !== "available"),
  ).map((s) => s.label);
  if (missing.length === 0) return null;
  return `Badges may be missing: ${missing.join(", ")} not read completely for every connection. A missing badge does not mean unlocked, not backed up or unaffected.`;
}

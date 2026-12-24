"use client";

import { useConnections } from "@/lib/data/hooks";
import { useNow } from "@/lib/data/use-now";
import { useWorkspace } from "@/lib/data/workspace-context";
import { formatNumber } from "@/lib/domain/format";
import { countLabel, readCoverage, type ReadCoverage } from "@/lib/domain/read-coverage";
import { sourceReads, type SourceRead } from "@/lib/domain/read-status";
import type { Capability } from "@/lib/domain/types";
import type { ScopeFilter } from "./scope-filter";

/**
 * Read coverage of one Microsoft source for the connections in scope (UI-1). A subscription
 * scope covers the connection that reads it; a project or environment scope cuts across
 * resources, so the client's connections stand behind it. Null while loading.
 */
export function useReadCoverage(capability: Capability, scope: ScopeFilter): ReadCoverage | null {
  const { organization } = useWorkspace();
  const now = useNow();
  const q = useConnections(scope.scope.clientId);
  if (!q.data) return null;
  const connections = scope.scope.subscriptionId
    ? q.data.filter((c) => c.id === scope.subscriptionConnection)
    : q.data;
  return readCoverage(connections, capability, now, organization.settings.stale_after_hours);
}

/** The same connections' reads of one source, for "View details". Undefined while loading. */
export function useScopeReads(
  capability: Capability,
  scope: ScopeFilter,
): SourceRead[] | undefined {
  const { organization } = useWorkspace();
  const now = useNow();
  const q = useConnections(scope.scope.clientId);
  return q.data
    ? sourceReads(
        q.data.filter((c) => !scope.scope.subscriptionId || c.id === scope.subscriptionConnection),
        capability,
        now,
        organization.settings.stale_after_hours,
      )
    : undefined;
}

/** Records that could not be loaded: neither a count nor a statement about Microsoft's data. */
export function CountNotLoaded() {
  return (
    <span className="text-base text-muted-foreground" data-testid="count-unconfirmed">
      Not available
    </span>
  );
}
export const NOT_LOADED_HINT =
  "The stored records could not be loaded. Reload the page to try again; this is not a count of zero.";

/** A record count, or why there is none to show (I-5: missing is not zero). */
export function CountValue({ count, coverage }: { count: number; coverage: ReadCoverage }) {
  const label = countLabel(count, coverage);
  return label ? (
    <span className="text-base text-muted-foreground" data-testid="count-unconfirmed">
      {label}
    </span>
  ) : (
    <>{formatNumber(count)}</>
  );
}

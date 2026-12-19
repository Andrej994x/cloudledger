"use client";

import { useConnections } from "@/lib/data/hooks";
import { useNow } from "@/lib/data/use-now";
import { useWorkspace } from "@/lib/data/workspace-context";
import { formatNumber } from "@/lib/domain/format";
import { countLabel, readCoverage, type ReadCoverage } from "@/lib/domain/read-coverage";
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

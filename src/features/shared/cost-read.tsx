"use client";

import { useConnections, useSubscriptions } from "@/lib/data/hooks";
import { useNow } from "@/lib/data/use-now";
import { useWorkspace } from "@/lib/data/workspace-context";
import { costCoverage } from "@/lib/domain/costs";
import {
  costEmptyLabel,
  costEmptyText,
  costReadNote,
  costReadSummary,
  type CostReadSummary,
} from "@/lib/domain/cost-read";
import type { Connection, Subscription } from "@/lib/domain/types";

/**
 * Cost read state of a scope (F-01): the client's connections, or for a subscription scope the
 * connection that reads it and that subscription only. Project and environment scopes cut
 * across resources, so the client's connections stand behind them. Null while loading.
 */
export function costReadForScope(
  connections: readonly Connection[],
  subscriptions: readonly Subscription[],
  subscriptionId: string | null | undefined,
  now: Date,
  staleAfterHours: number,
  clientId?: string | null,
): CostReadSummary {
  const subs = clientId ? subscriptions.filter((s) => s.clientId === clientId) : subscriptions;
  const conns = clientId ? connections.filter((c) => c.clientId === clientId) : connections;
  const sub = subscriptionId ? subs.find((s) => s.id === subscriptionId) : null;
  const inScope = subscriptionId ? conns.filter((c) => c.id === sub?.connectionId) : conns;
  return costReadSummary(inScope, costCoverage(subs, subscriptionId), now, staleAfterHours);
}

export function useCostRead(
  clientId: string | null,
  subscriptionId?: string | null,
): CostReadSummary | null {
  const { organization } = useWorkspace();
  const now = useNow();
  const connections = useConnections(clientId);
  const subscriptions = useSubscriptions(clientId);
  if (!connections.data || !subscriptions.data) return null;
  return costReadForScope(
    connections.data,
    subscriptions.data,
    subscriptionId,
    now,
    organization.settings.stale_after_hours,
  );
}

/** An empty cost result: why there is no amount (never "no spend" unless completely read). */
export function CostEmpty({ read, compact }: { read: CostReadSummary; compact?: boolean }) {
  return (
    <span className="text-muted-foreground" data-testid="cost-empty" data-complete={read.complete}>
      {compact ? costEmptyLabel(read) : costEmptyText(read)}
    </span>
  );
}

/** Note beside stored amounts when the scope's cost read is incomplete or stale. */
export function CostIncompleteNote({ read }: { read: CostReadSummary | null }) {
  const note = read ? costReadNote(read) : null;
  if (!note) return null;
  return (
    <span className="text-xs text-warning" data-testid="cost-read-note">
      {note}
    </span>
  );
}

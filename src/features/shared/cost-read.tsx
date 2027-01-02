"use client";

import { DataUnavailable } from "@/components/shared/states";
import { useConnections, useSubscriptions } from "@/lib/data/hooks";
import { useNow } from "@/lib/data/use-now";
import { useWorkspace } from "@/lib/data/workspace-context";
import { costCoverage } from "@/lib/domain/costs";
import {
  asSentence,
  costEmptyLabel,
  costEmptyText,
  costReadNote,
  costReadSummary,
  type CostReadSummary,
} from "@/lib/domain/cost-read";
import { cn } from "@/lib/utils";
import type { Connection, Subscription } from "@/lib/domain/types";
import { ReadDetails } from "./read-details";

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

/** "View details" of the scope's cost reads: times, reason and the unchanged message. */
export function CostReadDetails({
  read,
  className,
}: {
  read: CostReadSummary | null;
  className?: string;
}) {
  return (
    <ReadDetails
      reads={read?.connections.map((c) => c.read)}
      title="Cost data"
      className={className}
    />
  );
}

/** Why there is no amount, in one sentence, with its details (never "0" and never "no spend"). */
export function CostUnavailable({ read }: { read: CostReadSummary }) {
  return (
    <DataUnavailable
      title={costEmptyLabel(read)}
      reason={asSentence(costEmptyText(read))}
      details={<CostReadDetails read={read} />}
    />
  );
}

/** An empty cost result: why there is no amount (never "no spend" unless completely read). */
export function CostEmpty({ read, compact }: { read: CostReadSummary; compact?: boolean }) {
  return (
    <span
      // Words in the place of an amount, not a headline.
      className={cn("text-muted-foreground", compact && "text-base")}
      data-testid="cost-empty"
      data-complete={read.complete}
    >
      {compact ? costEmptyLabel(read) : costEmptyText(read)}
    </span>
  );
}

/** In the place of an amount of this month, while Azure returned only costs of earlier days. */
export function CostNotReportedYet() {
  return <span className="text-base text-muted-foreground">Not reported yet</span>;
}

/** Note beside stored amounts when the scope's cost read is incomplete or stale. */
export function CostIncompleteNote({
  read,
  withDetails = true,
}: {
  read: CostReadSummary | null;
  /** False inside a link, which may not hold a button. */
  withDetails?: boolean;
}) {
  const note = read ? costReadNote(read) : null;
  if (!note) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 text-xs">
      <span className="text-warning" data-testid="cost-read-note">
        {note}
      </span>
      {withDetails && <CostReadDetails read={read} />}
    </span>
  );
}

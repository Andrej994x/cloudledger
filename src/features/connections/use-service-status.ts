"use client";

import { useNow } from "@/lib/data/use-now";
import { useWorkspace } from "@/lib/data/workspace-context";
import { azureHealth, graphHealth } from "@/lib/domain/access-health";
import { isGraph } from "@/lib/domain/shared-application";
import { azureReads, graphReads, serviceStatus } from "@/lib/domain/service-status";
import { awaitsChoice, subscriptionCounts } from "@/lib/domain/subscription-choice";
import type {
  Connection,
  ConnectionSyncState,
  GraphConnection,
  Subscription,
} from "@/lib/domain/types";

/**
 * The one main state of a connection, the same on every screen. `sync` is undefined while its
 * jobs are not known and null when they could not be loaded, `subscriptions` while the list of an Azure connection is not.
 */
export function useServiceStatus(
  c: Connection | GraphConnection,
  sync: ConnectionSyncState | undefined | null,
  subscriptions?: readonly Subscription[],
) {
  const now = useNow();
  const { organization } = useWorkspace();
  const hours = organization.settings.stale_after_hours;
  if (isGraph(c)) {
    const reads = graphReads(c, now, hours);
    return {
      reads,
      counts: null,
      choose: false,
      status: serviceStatus(c, { health: graphHealth(c), reads, sync }, now),
    };
  }
  const mine = subscriptions?.filter((s) => s.connectionId === c.id);
  const counts = mine ? subscriptionCounts(mine) : null;
  const choose = !!counts && awaitsChoice(counts) && c.status !== "disabled";
  const reads = azureReads(c, now, hours);
  return {
    reads,
    counts,
    choose,
    status: serviceStatus(
      c,
      { health: azureHealth(c, counts), reads, sync, awaitsChoice: choose },
      now,
    ),
  };
}

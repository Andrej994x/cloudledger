"use client";

import { useNow } from "@/lib/data/use-now";
import { useWorkspace } from "@/lib/data/workspace-context";
import { azureHealth, graphHealth } from "@/lib/domain/access-health";
import { isGraph } from "@/lib/domain/shared-application";
import {
  azureReads,
  connectionStatus,
  graphReads,
  lastSync,
  serviceStatus,
  syncActivity,
} from "@/lib/domain/service-status";
import { awaitsChoice, subscriptionCounts } from "@/lib/domain/subscription-choice";
import type {
  Connection,
  ConnectionSyncState,
  GraphConnection,
  Subscription,
} from "@/lib/domain/types";

/**
 * The state of a connection, the same on every screen: in one word (`status`) where there is room
 * for one, and as three separate answers (`connection`, `last`, `reads`) on its own page. `sync`
 * is undefined while its jobs are not known and null when they could not be loaded,
 * `subscriptions` while the list of an Azure connection is not.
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
    const known = { health: graphHealth(c), reads: graphReads(c, now, hours), sync };
    return { ...answers(c, known, now), counts: null, choose: false };
  }
  const mine = subscriptions?.filter((s) => s.connectionId === c.id);
  const counts = mine ? subscriptionCounts(mine) : null;
  const choose = !!counts && awaitsChoice(counts) && c.status !== "disabled";
  const known = {
    health: azureHealth(c, counts),
    reads: azureReads(c, now, hours),
    sync,
    awaitsChoice: choose,
  };
  return { ...answers(c, known, now), counts, choose };
}

function answers(
  c: Connection | GraphConnection,
  known: Parameters<typeof serviceStatus>[1],
  now: Date,
) {
  const status = serviceStatus(c, known, now);
  return {
    status,
    connection: connectionStatus(c, known, now),
    activity: syncActivity(status),
    last: lastSync(c, known.sync),
    reads: known.reads,
  };
}

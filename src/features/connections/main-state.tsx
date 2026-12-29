"use client";

import { useSubscriptions, useSyncStates } from "@/lib/data/hooks";
import type { Connection, GraphConnection } from "@/lib/domain/types";
import { knownSyncState } from "./job-state";
import { ServiceStatusBadge } from "./service-row";
import { useServiceStatus } from "./use-service-status";

/** The main state of a connection where only its name is shown: the same word as in Connections. */
export function MainStateBadge({ connection: c }: { connection: Connection | GraphConnection }) {
  const states = useSyncStates(c.clientId);
  const subscriptions = useSubscriptions(c.clientId);
  const { status } = useServiceStatus(c, knownSyncState(states, c.id), subscriptions.data);
  return <ServiceStatusBadge status={status} />;
}

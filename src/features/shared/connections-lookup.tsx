"use client";

import type { ReactNode } from "react";
import { useConnections, useSubscriptions } from "@/lib/data/hooks";
import type { Connection } from "@/lib/domain/types";

/**
 * D-1: "no cloud connection" is a statement about the scope, so it needs a finished read. While
 * the connections load, or when loading them failed, their absence is unknown. Views take this
 * lookup instead of a bare list, so an unfinished read cannot pass as an empty one.
 */
export interface ConnectionsLookup {
  state: "loading" | "failed" | "ready";
  /** Empty unless `state` is `ready`. */
  connections: readonly Connection[];
}

export function connectionsLookup(q: {
  data?: readonly Connection[];
  error?: unknown;
}): ConnectionsLookup {
  // Connections already read stay usable when a later refresh fails.
  if (q.data) return { state: "ready", connections: q.data };
  return { state: q.error ? "failed" : "loading", connections: [] };
}

export function useConnectionsLookup(clientId?: string | null): ConnectionsLookup {
  return connectionsLookup(useConnections(clientId));
}

export const CONNECTIONS_FAILED =
  "Cloud connections could not be loaded. Reload the page to try again; this does not mean that there is no connection.";

/**
 * Stands in for a value that depends on the scope's connections and subscriptions: `children`
 * (a skeleton) while they load, and "Not available" with the reason when they could not be
 * loaded, instead of loading forever.
 */
export function ConnectionsPending({
  clientId,
  children,
}: {
  clientId: string | null;
  children: ReactNode;
}) {
  const connections = useConnections(clientId);
  const subscriptions = useSubscriptions(clientId);
  const failed =
    (!connections.data && connections.error) || (!subscriptions.data && subscriptions.error);
  if (!failed) return children;
  return (
    <span className="block" data-testid="connections-failed">
      <span className="block text-base text-muted-foreground">Not available</span>
      <span className="block text-xs font-normal tracking-normal text-muted-foreground">
        {!connections.data && connections.error
          ? CONNECTIONS_FAILED
          : "Subscriptions could not be loaded. Reload the page to try again."}
      </span>
    </span>
  );
}

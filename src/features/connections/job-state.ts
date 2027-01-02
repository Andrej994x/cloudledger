import type { ConnectionSyncState, SyncStateOverview } from "@/lib/domain/types";

/** Undefined while the jobs are loading, null when they could not be loaded. */
export const knownSyncState = (
  q: { data?: SyncStateOverview; isFetched: boolean },
  connectionId: string,
): ConnectionSyncState | undefined | null =>
  q.data ? syncStateOf(q.data, connectionId) : q.isFetched ? null : undefined;

/** The connection's synchronization state, or an empty one while it is not known yet. */
export function syncStateOf(
  overview: SyncStateOverview | undefined,
  connectionId: string,
): ConnectionSyncState {
  return (
    overview?.connections.find((c) => c.connectionId === connectionId) ?? {
      connectionId,
      active: [],
      lastFinished: null,
      capabilities: {},
    }
  );
}

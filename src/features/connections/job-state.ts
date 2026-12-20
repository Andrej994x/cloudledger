import type { ActiveSyncJob, ConnectionSyncState, SyncStateOverview } from "@/lib/domain/types";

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

/** A pending job of another kind can coexist with a manual full request. */
export function fullSyncBlocked(state: ConnectionSyncState): boolean {
  return state.active.some((job) => job.kind === "full" || job.status === "running");
}

/** The job to show as in progress: the running one, otherwise the oldest queued one. */
export function activeJobOf(state: ConnectionSyncState): ActiveSyncJob | undefined {
  return state.active.find((j) => j.status === "running") ?? state.active[0];
}

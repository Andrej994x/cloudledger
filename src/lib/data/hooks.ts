"use client";

import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryKey,
  type UseQueryOptions,
} from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { toast } from "sonner";
import { directoryTitles, nameWithoutService } from "@/lib/domain/connection-name";
import type { Client, GraphConnection, SyncStateOverview } from "@/lib/domain/types";
import { usePage } from "@/lib/use-page";
import { StepUpCancelledError, withStepUp } from "@/lib/mfa/step-up";
import { fetchResourcesById } from "./fetch-all";
import { AccessChangedError } from "./leased-repository";
import type { EstateRepository } from "./repository";
import { DemoActionUnavailableError } from "./repository";
import { useScope } from "./scope-context";
import { useRepository, useWorkspace } from "./workspace-context";

/**
 * TanStack Query bindings over the active repository. Keys are namespaced by workspace
 * mode and organization so switching organizations never shows stale data from another.
 */

export function useWorkspaceKey(): readonly unknown[] {
  const ws = useWorkspace();
  return useMemo(() => [ws.mode, ws.organization.id] as const, [ws.mode, ws.organization.id]);
}

/**
 * The last part of every key: what was read by one person or with one role is not shown to
 * another, also where the page asks for the permission only before the request (C-16).
 */
function useAccessKey(): string {
  const { user, role, clientAccess } = useWorkspace();
  return `${user.id}:${role}:${clientAccess}`;
}

export function useRepoQuery<T>(
  key: QueryKey,
  fn: (repo: EstateRepository) => Promise<T>,
  options?: Omit<UseQueryOptions<T, Error, T, QueryKey>, "queryKey" | "queryFn">,
) {
  const repo = useRepository();
  const ns = useWorkspaceKey();
  const access = useAccessKey();
  return useQuery<T, Error, T, QueryKey>({
    queryKey: [...ns, ...key, access],
    queryFn: () => fn(repo),
    ...options,
  });
}

/**
 * One page of a list that is searched, filtered and sorted in the repository. `key` names the
 * list; another key starts on page 1. While the next page of the same list is read, the rows of
 * the page before stay (`busy`); rows of another filter or client never do.
 */
export function usePagedQuery<T>(
  key: QueryKey,
  load: (
    repo: EstateRepository,
    at: { page: number; pageSize: number },
  ) => Promise<{ rows: T[]; total: number } | null>,
  { pageSize, enabled }: { pageSize?: number; enabled?: boolean } = {},
) {
  const ns = useWorkspaceKey();
  const access = useAccessKey();
  const listKey = JSON.stringify([...ns, ...key]);
  const pager = usePage(listKey, pageSize);
  const at = { page: pager.page, pageSize: pager.pageSize };
  const query = useRepoQuery([...key, at.page, at.pageSize], (r) => load(r, at), {
    enabled,
    placeholderData: (previous, before) =>
      before?.queryKey.at(-1) === access && JSON.stringify(before.queryKey.slice(0, -3)) === listKey
        ? previous
        : undefined,
  });
  const total = query.data?.total ?? 0;
  return {
    ...query,
    rows: query.data?.rows ?? [],
    total,
    busy: query.isPlaceholderData,
    pagination: { ...pager, total },
  };
}

/**
 * The resources that records name by id, deleted ones included. Undefined until the lookup has
 * finished: until then nothing is known about a name.
 */
export function useResourcesById(ids: readonly (string | null)[]) {
  const unique = useMemo(() => [...new Set(ids.filter((x): x is string => !!x))].sort(), [ids]);
  return useRepoQuery(["resources", "names", unique], (r) => fetchResourcesById(r, unique)).data;
}

/** Mutation that shows a toast, explains demo restrictions and refreshes affected queries. */
export function useRepoMutation<TInput, TResult = unknown>(
  fn: (repo: EstateRepository, input: TInput) => Promise<TResult>,
  opts: {
    success?: string | ((r: TResult, input: TInput) => string);
    invalidate?: readonly string[];
    onSuccess?: (r: TResult, input: TInput) => void;
  } = {},
) {
  const repo = useRepository();
  const ns = useWorkspaceKey();
  const qc = useQueryClient();
  return useMutation<TResult, Error, TInput>({
    // Sensitive changes may need a fresh authenticator code (step-up); ask once and retry.
    mutationFn: (input) => withStepUp(() => fn(repo, input)),
    onSuccess: async (result, input) => {
      if (opts.success)
        toast.success(
          typeof opts.success === "function" ? opts.success(result, input) : opts.success,
        );
      await Promise.all(
        (opts.invalidate ?? []).map((k) => qc.invalidateQueries({ queryKey: [...ns, k] })),
      );
      opts.onSuccess?.(result, input);
    },
    onError: (error) => {
      if (error instanceof StepUpCancelledError) {
        toast.info("Not changed", { description: error.message });
      } else if (error instanceof DemoActionUnavailableError) {
        toast.info("Not available in the public demo", { description: error.message });
      } else if (error instanceof AccessChangedError) {
        // The database may have accepted the change before the access ended.
        toast.info(error.message, { description: "Check whether your last change was saved." });
      } else {
        toast.error("Action failed", { description: error.message });
      }
    },
  });
}

export function useClients(opts?: { includeArchived?: boolean }) {
  return useRepoQuery(["clients", !!opts?.includeArchived], (r) => r.listClients(opts));
}

export function useClientMap(): Map<string, Client> {
  const { data } = useClients({ includeArchived: true });
  return useMemo(() => new Map((data ?? []).map((c) => [c.id, c])), [data]);
}

/**
 * Name of a client for a row. Until the list of clients has loaded nothing is known about a name
 * (C71-B6), so the row says "…" and not that there is none.
 */
export function useClientName(): (id: string | null | undefined) => string {
  const { isSuccess, isError } = useClients({ includeArchived: true });
  const map = useClientMap();
  return useCallback(
    (id) =>
      !id
        ? "—"
        : (map.get(id)?.name ?? (isSuccess ? "Removed client" : isError ? "Name not loaded" : "…")),
    [map, isSuccess, isError],
  );
}

export function useScopeClient(): Client | null {
  const { clientId } = useScope();
  const map = useClientMap();
  return clientId ? (map.get(clientId) ?? null) : null;
}

export function useSubscriptions(clientId?: string | null) {
  return useRepoQuery(["subscriptions", clientId ?? null], (r) => r.listSubscriptions(clientId));
}

export function useEnvironments() {
  return useRepoQuery(["environments"], (r) => r.listEnvironments());
}

export function useProjects(clientId?: string | null) {
  return useRepoQuery(["projects", clientId ?? null], (r) => r.listProjects(clientId));
}

/**
 * Refreshes the workspace's queries when a synchronization job in scope reaches a final state,
 * so the connection's status, capabilities and sync times, and the data the job wrote, are never
 * shown stale next to the finished job (CB-13).
 *
 * Driven by the polled synchronization state (connection_sync_states): its `cursor` is the
 * organization's finish sequence, which every job reaching a final state advances, so a change
 * is noticed however many jobs finished between two looks and whatever their age or finish
 * time (CX-C1-R2-03). A queued or running job that is no longer active also refreshes. A
 * change of workspace starts over without a refresh (CX-C1-10).
 */
export function useRefreshOnSyncFinished(states: SyncStateOverview | undefined) {
  const qc = useQueryClient();
  const ns = useWorkspaceKey();
  const seen = useRef<{ scope: string; cursor: number; active: Set<string> } | null>(null);
  useEffect(() => {
    if (!states) return;
    const scope = JSON.stringify(ns);
    const before = seen.current?.scope === scope ? seen.current : null;
    const active = new Set(states.connections.flatMap((c) => c.active.map((j) => j.id)));
    const changed =
      !!before &&
      (states.cursor !== before.cursor || [...before.active].some((id) => !active.has(id)));
    seen.current = { scope, cursor: states.cursor, active };
    if (changed) void qc.invalidateQueries({ queryKey: [...ns] });
  }, [states, qc, ns]);
}

/**
 * Exact per-connection state from the database, polled fast while a job is queued or running and
 * otherwise once a minute, so a scheduled or automatic job that starts and finishes between two
 * looks is noticed (CX-C1-R-04, CX-C1-R2-03). What a finished job wrote is then read again.
 */
export function useSyncStates(clientId: string | null) {
  const states = useRepoQuery(["sync-states", clientId], (r) => r.getSyncStates(clientId), {
    refetchInterval: (q) =>
      q.state.data?.connections.some((c) => c.active.length > 0) ? 5_000 : 60_000,
  });
  useRefreshOnSyncFinished(states.data);
  return states;
}

export function useConnections(clientId?: string | null) {
  return useRepoQuery(["connections", clientId ?? null], (r) => r.listConnections(clientId));
}

export function useGraphConnections(clientId?: string | null) {
  return useRepoQuery(["graph-connections", clientId ?? null], (r) =>
    r.listGraphConnections(clientId),
  );
}

/** What a directory is called, the same on every page; see `directoryTitles`. */
export function useDirectoryTitle(): (c: GraphConnection | string | null | undefined) => string {
  const { data } = useGraphConnections();
  const titles = useMemo(() => directoryTitles(data ?? []), [data]);
  return useCallback(
    (c) => {
      const id = typeof c === "string" ? c : c?.id;
      return (
        (id && titles.get(id)) ||
        (typeof c === "object" && c ? nameWithoutService(c.displayName) : "Directory")
      );
    },
    [titles],
  );
}

export function useMembers() {
  return useRepoQuery(["members"], (r) => r.listMembers());
}

/** Resolves a user id to a display name (members of the current organization). */
export function useMemberName(): (userId: string | null) => string | null {
  const { data } = useMembers();
  const map = useMemo(
    () => new Map((data ?? []).map((m) => [m.userId, m.fullName ?? m.email])),
    [data],
  );
  // Until the members have loaded nothing is known about a name.
  const missing = data ? "Former member" : "…";
  return useCallback((id) => (id ? (map.get(id) ?? missing) : null), [map, missing]);
}

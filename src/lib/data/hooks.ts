"use client";

import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryKey,
  type UseQueryOptions,
} from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { toast } from "sonner";
import type { Client } from "@/lib/domain/types";
import { StepUpCancelledError, withStepUp } from "@/lib/mfa/step-up";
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

export function useRepoQuery<T>(
  key: QueryKey,
  fn: (repo: EstateRepository) => Promise<T>,
  options?: Omit<UseQueryOptions<T, Error, T, QueryKey>, "queryKey" | "queryFn">,
) {
  const repo = useRepository();
  const ns = useWorkspaceKey();
  return useQuery<T, Error, T, QueryKey>({
    queryKey: [...ns, ...key],
    queryFn: () => fn(repo),
    ...options,
  });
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

export function useConnections(clientId?: string | null) {
  return useRepoQuery(["connections", clientId ?? null], (r) => r.listConnections(clientId));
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
  return useCallback((id) => (id ? (map.get(id) ?? "Former member") : null), [map]);
}

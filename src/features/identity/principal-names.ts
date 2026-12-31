"use client";

import { useMemo } from "react";
import { useGraphConnections, useRepoQuery } from "@/lib/data/hooks";
import { useNow } from "@/lib/data/use-now";
import { useCan, useWorkspace } from "@/lib/data/workspace-context";
import { principalName, type PrincipalLookup } from "@/lib/domain/directory-read";
import type { Connection } from "@/lib/domain/types";

export interface PrincipalRef {
  id: string;
  type: string | null;
  clientId: string;
  /** The Azure connection that listed the assignment; its tenant must equal the directory's. */
  connectionId: string | null;
  /** When the assignment was created, by Microsoft. */
  createdOn?: string | null;
}

/**
 * Names for Azure role assignment principals from the connected Microsoft Entra directory
 * (plan 5.4). Each client is looked up on its own, so a principal of one client can never take a
 * name from another client's connection. Without `identity.view` nothing is requested and the
 * page keeps the ids.
 */
export function usePrincipalNames(
  principals: readonly PrincipalRef[],
  connections: readonly Connection[],
  clientId: string | null,
): { allowed: boolean; lookup: (p: PrincipalRef) => PrincipalLookup } {
  const allowed = useCan()("identity.view");
  const { organization } = useWorkspace();
  const now = useNow();
  const graph = useGraphConnections(clientId);
  const wanted = useMemo(() => {
    const withGraph = new Set((graph.data ?? []).map((g) => g.clientId));
    const byClient = new Map<string, Set<string>>();
    for (const p of principals) {
      if (!withGraph.has(p.clientId)) continue;
      const ids = byClient.get(p.clientId) ?? new Set<string>();
      ids.add(p.id.toLowerCase());
      byClient.set(p.clientId, ids);
    }
    return [...byClient].map(([client, ids]) => [client, [...ids].sort()] as const);
  }, [principals, graph.data]);
  const names = useRepoQuery(
    ["directory", "names", wanted],
    async (r) =>
      new Map(
        await Promise.all(
          wanted.map(
            async ([client, ids]) => [client, await r.directoryNames(client, ids)] as const,
          ),
        ),
      ),
    { enabled: allowed && wanted.length > 0 },
  );
  return {
    allowed,
    lookup: (p) => {
      if (!allowed) return { kind: "id", reason: null, cause: null };
      if (graph.isError || names.isError)
        return { kind: "id", reason: "Names could not be loaded", cause: "incomplete" };
      if (!graph.data || (wanted.length > 0 && !names.data))
        return { kind: "id", reason: null, cause: null };
      return principalName(
        p,
        connections.find((c) => c.id === p.connectionId),
        graph.data.filter((g) => g.clientId === p.clientId),
        names.data?.get(p.clientId) ?? [],
        now,
        organization.settings.stale_after_hours,
      );
    },
  };
}

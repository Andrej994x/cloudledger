"use client";

import { useCallback, useMemo } from "react";
import { fetchAllResources } from "@/lib/data/fetch-all";
import { useRepoQuery, useSubscriptions } from "@/lib/data/hooks";
import type { ResourceQuery } from "@/lib/data/repository";
import { isRefined, useScope, type Refinement } from "@/lib/data/scope-context";
import type { Budget } from "@/lib/domain/types";

/**
 * Subscription / project / environment narrowing of a page's rows (G-01, R8.4).
 *
 * Rows tied to a resource are in scope when that resource is (resource ids come from the
 * same server-side resource filters the inventory uses, deleted resources included so
 * history stays visible). Rows tied only to a subscription are in scope for a subscription
 * refinement without project or environment. Client-level rows (for example a client's
 * missing budget) have no subscription, project or environment and are excluded from a
 * refined scope — `excludedClientLevel` lets the page say so.
 */

export interface ScopedRow {
  resourceId?: string | null;
  subscriptionId?: string | null;
}

/** Resource filters for a scope; empty when not refined. */
export function resourceScopeQuery(
  s: Refinement,
): Pick<ResourceQuery, "subscriptionId" | "projectIds" | "environmentIds"> {
  return {
    ...(s.subscriptionId ? { subscriptionId: s.subscriptionId } : {}),
    ...(s.projectId ? { projectIds: [s.projectId] } : {}),
    ...(s.environmentId ? { environmentIds: [s.environmentId] } : {}),
  };
}

/** Pure predicate behind `useScopeFilter` (exported for tests). */
export function inRefinedScope(
  row: ScopedRow,
  s: Refinement,
  resourceIds: ReadonlySet<string> | null,
): boolean {
  if (!isRefined(s)) return true;
  if (row.resourceId) return resourceIds?.has(row.resourceId) ?? false;
  if (s.subscriptionId && !s.projectId && !s.environmentId)
    return row.subscriptionId === s.subscriptionId;
  return false;
}

/**
 * A budget is in a refined scope when it is defined on exactly that scope: a subscription
 * budget for a subscription scope, a project budget for a project scope, an environment budget
 * for an environment scope. Client and organization budgets cover more than the refined scope
 * and a budget on one dimension says nothing about a scope narrowed on two.
 */
export function budgetInScope(
  b: Pick<Budget, "scopeType" | "subscriptionId" | "projectId" | "environmentId">,
  s: Refinement,
): boolean {
  if (!isRefined(s)) return true;
  const dims = [s.subscriptionId, s.projectId, s.environmentId].filter(Boolean).length;
  if (dims !== 1) return false;
  if (s.subscriptionId)
    return b.scopeType === "subscription" && b.subscriptionId === s.subscriptionId;
  if (s.projectId) return b.scopeType === "project" && b.projectId === s.projectId;
  return b.scopeType === "environment" && b.environmentId === s.environmentId;
}

/**
 * A connection is in a subscription scope when it reads that subscription; project and
 * environment scopes cut across connections, so connection-level items are left out there.
 */
export function connectionInScope(
  connectionId: string,
  s: Refinement,
  subscriptionConnection: string | null,
): boolean {
  if (!isRefined(s)) return true;
  if (s.projectId || s.environmentId) return false;
  return subscriptionConnection === connectionId;
}

export function useScopeFilter() {
  const scope = useScope();
  const refined = isRefined(scope);
  const query = useRepoQuery(
    ["scope-resources", scope.clientId, scope.subscriptionId, scope.projectId, scope.environmentId],
    async (r) =>
      refined
        ? fetchAllResources(r, {
            clientId: scope.clientId,
            includeDeleted: true,
            ...resourceScopeQuery(scope),
          })
        : null,
  );
  const resourceIds = useMemo(
    () => (query.data ? new Set(query.data.rows.map((r) => r.id)) : null),
    [query.data],
  );
  const { data: subscriptions } = useSubscriptions(scope.clientId);
  const subscriptionConnection = scope.subscriptionId
    ? (subscriptions?.find((x) => x.id === scope.subscriptionId)?.connectionId ?? null)
    : null;
  const matches = useCallback(
    (row: ScopedRow) => inRefinedScope(row, scope, resourceIds),
    [scope, resourceIds],
  );
  const filter = useCallback(
    <T extends ScopedRow>(rows: readonly T[]): T[] =>
      refined ? rows.filter((r) => matches(r)) : [...rows],
    [refined, matches],
  );
  const budget = useCallback(
    (b: Parameters<typeof budgetInScope>[0]) => budgetInScope(b, scope),
    [scope],
  );
  const connection = useCallback(
    (connectionId: string) => connectionInScope(connectionId, scope, subscriptionConnection),
    [scope, subscriptionConnection],
  );
  const reads = useCallback(
    (connectionId: string) => !scope.subscriptionId || connectionId === subscriptionConnection,
    [scope.subscriptionId, subscriptionConnection],
  );
  const ready = !refined || !!query.data;
  const truncated = query.data?.truncated ?? false;
  return useMemo(
    () => ({
      refined,
      /** False while the scope's resources are loading (refined scopes only). */
      ready,
      error: query.error,
      resourceIds,
      /** True when the resource list behind the filter hit the browser bound. */
      truncated,
      matches,
      filter,
      /** Connection that reads the selected subscription, if any. */
      subscriptionConnection,
      budget,
      connection,
      /**
       * Whether a connection's reads are behind what the scope shows: all of them, or only the one
       * that reads the selected subscription. A project or environment does not narrow them.
       */
      reads,
      /** Explains what a refined scope leaves out, or null. */
      excludedClientLevel: refined
        ? scope.projectId || scope.environmentId
          ? "Items that belong to the client or subscription as a whole (not to one resource) are not shown in a project or environment scope."
          : "Items that belong to the client as a whole are not shown in a subscription scope."
        : null,
      scope,
    }),
    [
      refined,
      ready,
      query.error,
      resourceIds,
      truncated,
      matches,
      filter,
      subscriptionConnection,
      budget,
      connection,
      reads,
      scope,
    ],
  );
}

export type ScopeFilter = ReturnType<typeof useScopeFilter>;

"use client";

import { useMemo } from "react";
import {
  clientResourceKey,
  fetchAllRows,
  fetchResourcesById,
  fetchResourcesByKey,
} from "@/lib/data/fetch-all";
import { useRepoQuery } from "@/lib/data/hooks";
import type { Refinement } from "@/lib/data/scope-context";
import { useNow } from "@/lib/data/use-now";
import { listExpiredApplications } from "@/lib/data/expired-applications";
import { useCan, useWorkspace } from "@/lib/data/workspace-context";
import { buildActionItems, NEW_GRANT_DAYS, type ActionItem } from "@/lib/domain/action-center";
import { actionCoverage, type ActionCoverage } from "@/lib/domain/action-coverage";
import { budgetSpend, evaluateBudget, type BudgetStatus } from "@/lib/domain/budgets";
import {
  costCoverage,
  denseDailySeries,
  knownSum,
  lastDataDate,
  monthOverMonth,
  unknownDays,
  type DailyPoint,
  type PeriodComparison,
} from "@/lib/domain/costs";
import { addDays, startOfMonth, todayISO } from "@/lib/domain/dates";
import type { Budget, CostRow } from "@/lib/domain/types";

/** Composite read models shared by the dashboard, Action Center and client pages. */

export const ACTIVE_FINDING_STATUSES = ["open", "acknowledged", "in_progress"] as const;
export const ACTIVE_RECOMMENDATION_STATUSES = ["open", "acknowledged", "in_progress"] as const;

export interface CurrencyOverview {
  currency: string;
  series: DailyPoint[];
  monthToDate: number;
  mom: (PeriodComparison & { previousFullMonth: number; incomplete: boolean }) | null;
  dataThrough: string | null;
  /** Days of this month whose cost is unknown (shown as gaps, never as zero). */
  unknownDays: number;
}

/**
 * Which days of the scope's cost are known (F-13, F-24), from the coverage of its selected
 * subscriptions. Read together with the costs so both describe the same moment.
 */
export function useCostCoverage(clientId: string | null, subscriptionId?: string | null) {
  return useRepoQuery(["costs", "coverage", clientId, subscriptionId ?? null], async (r) =>
    costCoverage(await r.listSubscriptions(clientId), subscriptionId),
  );
}

/** Daily spend since the start of last month, per currency (never converted or summed). */
export function useCostOverview(clientId: string | null, refine: Partial<Refinement> = {}) {
  const today = todayISO();
  const from = startOfMonth(addDays(startOfMonth(today), -1));
  const subscriptionId = refine.subscriptionId ?? null;
  const projectId = refine.projectId ?? null;
  const environmentId = refine.environmentId ?? null;
  const query = useRepoQuery(
    ["costs", "overview", clientId, subscriptionId, projectId, environmentId, from, today],
    async (r) => {
      const [rows, subscriptions] = await Promise.all([
        r.costSummary({
          from,
          to: today,
          groupBy: "day",
          clientId,
          subscriptionId,
          projectId,
          environmentId,
        }),
        r.listSubscriptions(clientId),
      ]);
      // Coverage of the subscription in scope only (G-01).
      return { rows, coverage: costCoverage(subscriptions, subscriptionId) };
    },
  );
  const overview = useMemo<CurrencyOverview[]>(() => {
    const rows = query.data?.rows ?? [];
    const coverage = query.data?.coverage;
    if (!coverage) return [];
    const currencies = [...new Set(rows.map((r) => r.currency))];
    return currencies
      .map((currency) => {
        const series = denseDailySeries(rows, currency, from, today, coverage);
        const dataThrough = lastDataDate(series);
        const month = series.filter((p) => p.date >= startOfMonth(today));
        return {
          currency,
          series,
          monthToDate: knownSum(month),
          mom: dataThrough ? monthOverMonth(series, dataThrough) : null,
          dataThrough,
          unknownDays: unknownDays(month.filter((p) => !dataThrough || p.date <= dataThrough)),
        };
      })
      .sort((a, b) => b.monthToDate - a.monthToDate);
  }, [query.data, from, today]);
  return { ...query, overview, from, today, coverage: query.data?.coverage ?? null };
}

export interface BudgetWithStatus {
  budget: Budget;
  status: BudgetStatus;
  period: { start: string; end: string };
  /** Spend in other currencies within the budget scope (excluded from utilization). */
  otherCurrencies: string[];
  /** Days of the period whose cost is unknown (never counted as zero). */
  unknownDays: number;
}

export function useBudgetStatuses(clientId: string | null) {
  const today = todayISO();
  return useRepoQuery(["budgets", "statuses", clientId, today], async (r) => {
    const budgets = (await r.listBudgets(clientId)).filter((b) => b.active);
    return Promise.all(
      budgets.map(async (budget): Promise<BudgetWithStatus> => {
        const yearStart = `${today.slice(0, 4)}-01-01`;
        const from = budget.period === "monthly" ? addDays(startOfMonth(today), -10) : yearStart;
        const subscriptionId = budget.scopeType === "subscription" ? budget.subscriptionId : null;
        const [rows, subscriptions]: [CostRow[], Awaited<ReturnType<typeof r.listSubscriptions>>] =
          await Promise.all([
            r.costSummary({
              from,
              to: today,
              groupBy: "day",
              clientId: budget.clientId,
              subscriptionId,
              projectId: budget.scopeType === "project" ? budget.projectId : null,
              environmentId: budget.scopeType === "environment" ? budget.environmentId : null,
            }),
            r.listSubscriptions(budget.clientId),
          ]);
        const coverage = costCoverage(subscriptions, subscriptionId);
        const series = denseDailySeries(rows, budget.currency, from, today, coverage);
        const spend = budgetSpend(series, budget.period, today);
        return {
          budget,
          status: evaluateBudget(budget, spend.spent),
          period: { start: spend.start, end: spend.end },
          unknownDays: spend.unknownDays,
          otherCurrencies: [
            ...new Set(rows.filter((x) => x.currency !== budget.currency).map((x) => x.currency)),
          ],
        };
      }),
    );
  });
}

/**
 * Microsoft Secure Score items as last read, one per subscription and score (P-19). Each is
 * shown on its own: scores of different subscriptions are never averaged or combined. In the order
 * of the subscriptions' names, so every screen starts with the same ones.
 */
export function useSecureScores(clientId: string | null) {
  return useRepoQuery(["secure-scores", clientId], async (r) => {
    const [scores, subscriptions] = await Promise.all([
      r.listSecureScores(clientId),
      // Without the names the scores are still shown, in the order of the database.
      r.listSubscriptions(clientId).catch(() => []),
    ]);
    const name = new Map(subscriptions.map((x) => [x.id, x.displayName]));
    const of = (x: (typeof scores)[number]) => name.get(x.subscriptionId) ?? "";
    return [...scores].sort((a, b) => of(a).localeCompare(of(b), "en"));
  });
}

/** Narrowing applied to action items in a refined scope (see `useScopeFilter`). */
export interface ActionScope {
  refined: boolean;
  ready: boolean;
  matches: (row: { resourceId?: string | null; subscriptionId?: string | null }) => boolean;
  budget: (b: Budget) => boolean;
  connection: (connectionId: string) => boolean;
  /** Whether the connection's reads are behind the scope's items. */
  reads: (connectionId: string) => boolean;
}

export function useActionItems(clientId: string | null, scope?: ActionScope) {
  const { organization } = useWorkspace();
  // CX-R1-06: Action Center freshness items advance with time on an open page.
  const now = useNow();
  const can = useCan();
  const identity = can("identity.view");
  const budgets = useBudgetStatuses(clientId);
  // A new day moves the period of the newly granted permissions, here and where the item leads.
  const today = todayISO(now);
  const base = useRepoQuery(["actions", clientId, identity, today], async (r) => {
    const [
      findings,
      recommendations,
      connections,
      syncStates,
      healthEvents,
      rawAlerts,
      graphConnections,
    ] = await Promise.all([
      r.listFindings({ clientId, statuses: [...ACTIVE_FINDING_STATUSES] }),
      r.listRecommendations({ clientId, statuses: [...ACTIVE_RECOMMENDATION_STATUSES] }),
      r.listConnections(clientId),
      r.getSyncStates(clientId),
      r.listHealthEvents({ clientId, activeOnly: true }),
      r.listMonitorAlerts({ clientId, statuses: ["open", "acknowledged", "in_progress"] }),
      r.listGraphConnections(clientId),
    ]);
    // Nothing for a member without `identity.view`; the database decides the same.
    const [credentialAlerts, expiredApplications, directoryChecks, newGrants] =
      identity && graphConnections.length
        ? await Promise.all([
            r.listCredentialAlerts(clientId),
            listExpiredApplications(r, graphConnections, clientId),
            r.directoryChecks(clientId),
            fetchAllRows(
              (at) =>
                r.listDirectoryChanges({
                  clientId,
                  area: "granted_permission",
                  action: "added",
                  highImpact: true,
                  // Today is one of the days, as in the period the item links to.
                  from: addDays(today, 1 - NEW_GRANT_DAYS),
                  ...at,
                }),
              { pageSize: 500 },
            ).then((all) => all.rows),
          ])
        : [[], [], undefined, []];
    // Alert targets are ARM ids: resolve them to inventory resources (scope filter, links).
    const keys = [
      ...new Set(rawAlerts.map((a) => a.targetResourceKey).filter((k): k is string => !!k)),
    ];
    const byKey = await fetchResourcesByKey(r, keys, clientId);
    const targets = [...byKey.values()];
    const alerts = rawAlerts.map((a) => ({
      ...a,
      resourceId: a.targetResourceKey
        ? (byKey.get(clientResourceKey(a.clientId, a.targetResourceKey))?.id ?? null)
        : null,
    }));
    const ids = [
      ...new Set(
        [...findings, ...recommendations, ...healthEvents]
          .map((x) => x.resourceId)
          .filter((x): x is string => !!x),
      ),
    ];
    const resources = [...(await fetchResourcesById(r, ids)).values(), ...targets];
    return {
      findings,
      recommendations,
      connections,
      syncStates: syncStates.connections,
      healthEvents,
      alerts,
      resources,
      graphConnections,
      credentialAlerts,
      expiredApplications,
      directoryChecks,
      newGrants,
    };
  });

  const items = useMemo<ActionItem[] | undefined>(() => {
    if (!base.data || !budgets.data) return undefined;
    if (scope?.refined && !scope.ready) return undefined;
    // A refined scope (G-01) keeps items of its resources, its budgets and its connection, and
    // those of the client's directories.
    const keep = scope?.refined ? scope : null;
    return buildActionItems({
      now,
      findings: keep ? base.data.findings.filter(keep.matches) : base.data.findings,
      recommendations: keep
        ? base.data.recommendations.filter(keep.matches)
        : base.data.recommendations,
      budgets: budgets.data
        .filter((b) => !keep || keep.budget(b.budget))
        .map((b) => ({ budget: b.budget, status: b.status })),
      connections: keep
        ? base.data.connections.filter((c) => keep.connection(c.id))
        : base.data.connections,
      // A subscription, project or environment divides Azure. A directory belongs to a whole
      // tenant, so none of them narrows what Microsoft Graph returned.
      graphConnections: base.data.graphConnections,
      credentialAlerts: base.data.credentialAlerts,
      expiredApplications: base.data.expiredApplications,
      directoryChecks: base.data.directoryChecks,
      newGrants: base.data.newGrants,
      credentialAlertDays: organization.settings.credential_alert_days,
      syncStates: keep
        ? base.data.syncStates.filter(
            (s) =>
              keep.connection(s.connectionId) ||
              base.data.graphConnections.some((c) => c.id === s.connectionId),
          )
        : base.data.syncStates,
      healthEvents: keep ? base.data.healthEvents.filter(keep.matches) : base.data.healthEvents,
      alerts: keep ? base.data.alerts.filter(keep.matches) : base.data.alerts,
      resources: new Map(base.data.resources.map((r) => [r.id, r])),
      staleAfterHours: organization.settings.stale_after_hours,
    });
  }, [base.data, budgets.data, organization.settings, scope, now]);

  // What the list is based on, from the same read as the list itself.
  const coverage = useMemo<ActionCoverage | undefined>(() => {
    if (!base.data || (scope?.refined && !scope.ready)) return undefined;
    return actionCoverage({
      connections: base.data.connections.filter((c) => !scope || scope.reads(c.id)),
      graphConnections: base.data.graphConnections,
      failedLists: base.data.expiredApplications.filter((l) => l.objects === null),
      can,
      now,
      staleAfterHours: organization.settings.stale_after_hours,
    });
  }, [base.data, organization.settings, scope, now, can]);

  return {
    items,
    coverage,
    /** The scope is refined and the client has directories, which it does not narrow. */
    wholeTenantItems: !!scope?.refined && !!base.data?.graphConnections.length,
    isLoading: base.isLoading || budgets.isLoading || (!!scope?.refined && !scope.ready),
    error: base.error ?? budgets.error,
    refetch: () => {
      void base.refetch();
      void budgets.refetch();
    },
  };
}

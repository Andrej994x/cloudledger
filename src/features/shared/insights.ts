"use client";

import { useMemo } from "react";
import { useRepoQuery } from "@/lib/data/hooks";
import type { Refinement } from "@/lib/data/scope-context";
import { useWorkspace } from "@/lib/data/workspace-context";
import { buildActionItems, type ActionItem } from "@/lib/domain/action-center";
import { budgetSpend, evaluateBudget, type BudgetStatus } from "@/lib/domain/budgets";
import {
  costCoverage,
  denseDailySeries,
  forecastMonthEnd,
  knownSum,
  lastDataDate,
  monthOverMonth,
  unknownDays,
  type DailyPoint,
  type MonthForecast,
  type PeriodComparison,
} from "@/lib/domain/costs";
import { addDays, startOfMonth, todayISO } from "@/lib/domain/dates";
import {
  combinePosture,
  hasPostureStats,
  type CombinedPosture,
  type PostureSnapshot,
} from "@/lib/domain/security-rules";
import type { Budget, CostRow, SyncJob } from "@/lib/domain/types";

/** Composite read models shared by the dashboard, Action Center and client pages. */

export const ACTIVE_FINDING_STATUSES = ["open", "acknowledged", "in_progress"] as const;
export const ACTIVE_RECOMMENDATION_STATUSES = ["open", "acknowledged", "in_progress"] as const;

export interface CurrencyOverview {
  currency: string;
  series: DailyPoint[];
  monthToDate: number;
  forecast: MonthForecast | null;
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
          forecast: forecastMonthEnd(series, today),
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
  /** Days of the period whose cost is unknown (projected at the run rate, never zero). */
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
          status: evaluateBudget(budget, spend.spent, spend.forecast),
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

/** Latest completed sync per connection. */
export function latestJobs(jobs: readonly SyncJob[]): Map<string, SyncJob> {
  const out = new Map<string, SyncJob>();
  for (const j of jobs) {
    if (!["succeeded", "partial", "failed"].includes(j.status)) continue;
    const prev = out.get(j.connectionId);
    if (!prev || (j.finishedAt ?? j.createdAt) > (prev.finishedAt ?? prev.createdAt))
      out.set(j.connectionId, j);
  }
  return out;
}

export interface PostureView extends CombinedPosture {
  /** Oldest evaluation used, so the UI can say "as of". */
  asOf: string | null;
  /** Connections without any security evaluation yet. */
  missingConnections: number;
}

export function usePosture(clientId: string | null) {
  return useRepoQuery(["posture", clientId], async (r) => {
    const [jobs, connections, accepted] = await Promise.all([
      r.listSyncJobs({ clientId, limit: 500 }),
      r.listConnections(clientId),
      r.listFindings({
        clientId,
        statuses: ["accepted_risk", "false_positive"],
        sources: ["cloudledger"],
      }),
    ]);
    const snapshots: PostureSnapshot[] = [];
    let asOf: string | null = null;
    let missing = 0;
    for (const c of connections) {
      const evaluated = jobs
        .filter((j) => j.connectionId === c.id && hasPostureStats(j.stats))
        .sort((a, b) => (b.finishedAt ?? "").localeCompare(a.finishedAt ?? ""))[0];
      if (!evaluated) {
        missing++;
        continue;
      }
      snapshots.push({ clientId: evaluated.clientId, stats: evaluated.stats });
      if (evaluated.finishedAt && (!asOf || evaluated.finishedAt < asOf))
        asOf = evaluated.finishedAt;
    }
    return {
      ...combinePosture(snapshots, accepted),
      asOf,
      missingConnections: missing,
    } satisfies PostureView;
  });
}

/** Narrowing applied to action items in a refined scope (see `useScopeFilter`). */
export interface ActionScope {
  refined: boolean;
  ready: boolean;
  matches: (row: { resourceId?: string | null; subscriptionId?: string | null }) => boolean;
  budget: (b: Budget) => boolean;
  connection: (connectionId: string) => boolean;
}

export function useActionItems(clientId: string | null, scope?: ActionScope) {
  const { organization } = useWorkspace();
  const budgets = useBudgetStatuses(clientId);
  const base = useRepoQuery(["actions", clientId], async (r) => {
    const [findings, recommendations, connections, syncJobs, healthEvents] = await Promise.all([
      r.listFindings({ clientId, statuses: [...ACTIVE_FINDING_STATUSES] }),
      r.listRecommendations({ clientId, statuses: [...ACTIVE_RECOMMENDATION_STATUSES] }),
      r.listConnections(clientId),
      r.listSyncJobs({ clientId, limit: 200 }),
      r.listHealthEvents({ clientId, activeOnly: true }),
    ]);
    const ids = [
      ...new Set(
        [...findings, ...recommendations, ...healthEvents]
          .map((x) => x.resourceId)
          .filter((x): x is string => !!x),
      ),
    ];
    const resources = ids.length
      ? (await r.listResources({ ids, pageSize: 500, includeDeleted: true })).rows
      : [];
    return { findings, recommendations, connections, syncJobs, healthEvents, resources };
  });

  const items = useMemo<ActionItem[] | undefined>(() => {
    if (!base.data || !budgets.data) return undefined;
    if (scope?.refined && !scope.ready) return undefined;
    // A refined scope (G-01) keeps items of its resources, its budgets and its connection.
    const keep = scope?.refined ? scope : null;
    return buildActionItems({
      now: new Date(),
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
      syncJobs: keep
        ? base.data.syncJobs.filter((j) => keep.connection(j.connectionId))
        : base.data.syncJobs,
      healthEvents: keep ? base.data.healthEvents.filter(keep.matches) : base.data.healthEvents,
      resources: new Map(base.data.resources.map((r) => [r.id, r])),
      staleAfterHours: organization.settings.stale_after_hours,
    });
  }, [base.data, budgets.data, organization.settings.stale_after_hours, scope]);

  return {
    items,
    isLoading: base.isLoading || budgets.isLoading || (!!scope?.refined && !scope.ready),
    error: base.error ?? budgets.error,
    refetch: () => {
      void base.refetch();
      void budgets.refetch();
    },
  };
}

"use client";

import {
  ArrowRight,
  Cable,
  Lightbulb,
  ListChecks,
  Server,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
  Wallet,
} from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { BarList, TimeSeriesChart } from "@/components/shared/charts";
import { SEVERITY_META, SeverityBadge, syncStatusLabel } from "@/components/shared/badges";
import { CurrencyAmounts } from "@/components/shared/money";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState, ErrorState } from "@/components/shared/states";
import { StatTile, TILE_GRID } from "@/components/shared/stat-tile";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { Segmented, SegmentedItem } from "@/components/ui/segmented";
import { connectionLabel } from "@/lib/domain/connection-name";
import {
  useClientMap,
  useConnections,
  useGraphConnections,
  useRepoQuery,
  useSubscriptions,
} from "@/lib/data/hooks";
import { ConnectFirst, useNothingConnected } from "@/features/connections/connect-first";
import { ConnectionsPending } from "@/features/shared/connections-lookup";
import { SubscriptionStates } from "@/features/shared/subscription-state";
import { useCan, useHref } from "@/lib/data/workspace-context";
import { hasUnreadSources, noActionsText } from "@/lib/domain/action-coverage";
import { BUDGET_STATE_LABELS } from "@/lib/domain/budgets";
import { totalsByCurrency } from "@/lib/domain/costs";
import { countLabel, emptyValueLabel, SECURE_SCORE_SOURCE } from "@/lib/domain/read-coverage";
import { addDays, startOfMonth } from "@/lib/domain/dates";
import {
  formatCurrency,
  formatNumber,
  formatPercent,
  formatShortDate,
  formatSignedPercent,
  pluralize,
  relativeTime,
} from "@/lib/domain/format";
import { readsShortText } from "@/lib/domain/read-status";
import type {
  Connection,
  ConnectionSyncState,
  GraphConnection,
  HealthState,
  Subscription,
} from "@/lib/domain/types";
import {
  ACTIVE_FINDING_STATUSES,
  useActionItems,
  useBudgetStatuses,
  useCostOverview,
  useSecureScores,
} from "@/features/shared/insights";
import { advisorSavingsValues } from "@/features/recommendations/advisor-savings";
import {
  resourceScopeQuery,
  useScopeFilter,
  type ScopeFilter,
} from "@/features/shared/scope-filter";
import { ScopeNotice } from "@/features/shared/scope-notice";
import { ACTION_KIND } from "@/features/actions/action-kind";
import { knownSyncState } from "@/features/connections/job-state";
import { ServiceStatusBadge } from "@/features/connections/service-row";
import { useServiceStatus } from "@/features/connections/use-service-status";
import { DashboardDataNotice } from "./data-notice";
import { OperationsRow } from "./operations-row";
import {
  CountNotLoaded,
  CountValue,
  NOT_LOADED_HINT,
  useReadCoverage,
  useScopeReads,
} from "@/features/shared/read-coverage";
import { DataState, dataState } from "@/features/shared/data-state";
import { StatePair } from "@/features/shared/state-pair";
import {
  CostEmpty,
  CostNotReportedYet,
  CostIncompleteNote,
  CostUnavailable,
  useCostRead,
} from "@/features/shared/cost-read";
import { asSentence, costEmptyText, costReadNote } from "@/lib/domain/cost-read";

export function DashboardPage() {
  const scope = useScopeFilter();
  const can = useCan();
  const href = useHref();
  const nothing = useNothingConnected(scope.scope.clientId);

  // One action instead of a page of empty numbers and charts.
  if (nothing)
    return (
      <>
        <PageHeader title="Dashboard" />
        <ConnectFirst clientId={scope.scope.clientId} />
      </>
    );
  return (
    <>
      <PageHeader
        title="Dashboard"
        actions={
          can("reports.generate") && (
            <Button asChild variant="outline" size="sm">
              <Link href={href("/reports")}>Generate report</Link>
            </Button>
          )
        }
      />
      <ScopeNotice filter={scope} />
      <div className="space-y-4">
        <DashboardDataNotice scope={scope} />
        <KpiRow scope={scope} />
        <OperationsRow clientId={scope.scope.clientId} />
        {can("costs.view") && <SpendRow scope={scope} />}
        <div className="grid gap-4 xl:grid-cols-3">
          <TopActionsCard
            scope={scope}
            className={can("costs.view") ? "xl:col-span-2" : "xl:col-span-3"}
          />
          {can("costs.view") && <BudgetsCard scope={scope} />}
        </div>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {can("security.view") && <FindingsBySeverityCard scope={scope} />}
          {can("changes.view") && <RecentChangesCard scope={scope} />}
          <ConnectionsCard scope={scope} />
        </div>
      </div>
    </>
  );
}

/** Two charts; without any cost to draw the tile above says why, and there is no empty chart. */
function SpendRow({ scope }: { scope: ScopeFilter }) {
  const { clientId, subscriptionId } = scope.scope;
  const { overview, isLoading, error } = useCostOverview(clientId, scope.scope);
  const costRead = useCostRead(clientId, subscriptionId);
  if (!isLoading && !error && overview.length === 0 && costRead) return null;
  return (
    <div className="grid gap-4 xl:grid-cols-3">
      <CostTrendCard scope={scope} />
      <SpendByCard scope={scope} />
    </div>
  );
}

function KpiRow({ scope }: { scope: ScopeFilter }) {
  const { clientId } = scope.scope;
  const can = useCan();
  const href = useHref();
  const costs = useCostOverview(clientId, scope.scope);
  const secureScores = useSecureScores(clientId);
  const subs = useRepoQuery(["subscriptions", clientId], (r) => r.listSubscriptions(clientId));
  // Secure Score belongs to a subscription: a project or environment scope shows none (G-01).
  const scores = (secureScores.data ?? []).filter(
    (x) => !scope.refined || scope.matches({ subscriptionId: x.subscriptionId }),
  );
  const subName = (id: string) =>
    subs.data?.find((x) => x.id === id)?.displayName ?? "Subscription";
  const actions = useActionItems(clientId, scope);
  const refine = {
    subscriptionId: scope.scope.subscriptionId,
    projectId: scope.scope.projectId,
    environmentId: scope.scope.environmentId,
  };
  const facets = useRepoQuery(["facets", clientId, refine], (r) =>
    r.resourceFacets(clientId, refine),
  );

  const resourceTotal = facets.data
    ?.filter((f) => f.facet === "category")
    .reduce((s, f) => s + f.count, 0);
  const health = (state: HealthState) =>
    facets.data?.find((f) => f.facet === "health_state" && f.value === state)?.count ?? 0;
  // F-07: the availability counts cover only resources Azure Resource Health reported on.
  const healthReported = useRepoQuery(["resources", "health-reported", clientId, refine], (r) =>
    r
      .listResources({
        clientId,
        ...resourceScopeQuery(scope.scope),
        healthReported: true,
        pageSize: 1,
      })
      .then((p) => p.total),
  );
  const mtd = Object.fromEntries(
    costs.overview.flatMap((o) => (o.monthToDate == null ? [] : [[o.currency, o.monthToDate]])),
  );
  // Left out of the amounts, but not without a word.
  const unreported = costs.overview.filter((o) => o.monthToDate == null).map((o) => o.currency);
  // Current Azure Advisor records: a count, never a savings total (PC-10, CBD-28a).
  const advisor = useRepoQuery(["recommendations", "current", clientId], (r) =>
    r.listRecommendations({ clientId, view: "current" }),
  );
  const advisorRows = scope.ready ? scope.filter(advisor.data ?? []) : [];
  const withEstimate = advisorRows.filter((x) => advisorSavingsValues(x).length > 0).length;
  // UI-1: zero only after a complete Azure Advisor read of every connection in scope.
  const advisorCoverage = useReadCoverage("advisor", scope);
  const secureCoverage = useReadCoverage("secure_score", scope);
  const advisorReads = useScopeReads("advisor", scope);
  const secureReads = useScopeReads("secure_score", scope);
  const inventoryReads = useScopeReads("inventory", scope);
  const inventoryCoverage = useReadCoverage("inventory", scope);
  const inventoryUnread = inventoryCoverage && countLabel(resourceTotal ?? 0, inventoryCoverage);
  const primary = costs.overview[0];
  // F-01: an empty cost result is "no spend" only after a complete read of the whole scope.
  const costRead = useCostRead(clientId, scope.scope.subscriptionId);
  const costNote = costRead ? costReadNote(costRead) : null;
  const loading = <Skeleton className="h-7 w-28" />;

  return (
    <div data-tour="kpis" className={TILE_GRID[4]}>
      {can("costs.view") && (
        <StatTile
          label="Spend this month"
          icon={<Wallet />}
          href={href("/costs")}
          value={
            costs.isLoading ? (
              loading
            ) : costs.error ? (
              <CountNotLoaded />
            ) : !costRead ? (
              <ConnectionsPending clientId={clientId}>{loading}</ConnectionsPending>
            ) : costs.overview.length === 0 ? (
              <CostEmpty read={costRead} compact />
            ) : Object.keys(mtd).length === 0 ? (
              <CostNotReportedYet />
            ) : (
              <>
                <CurrencyAmounts totals={mtd} compact />
                {unreported.length > 0 && (
                  <span className="block text-xs font-normal text-muted-foreground">
                    {unreported.join(", ")}: not reported yet
                  </span>
                )}
              </>
            )
          }
          state={dataState(
            costRead?.connections.map((c) => c.read),
            "Cost data",
          )}
          hint={
            costs.error ? (
              "Could not be loaded. Reload to try again; this does not mean that there was no spend."
            ) : costRead && costs.overview.length === 0 && !costs.isLoading ? (
              // The reason stands once, here; the charts are left out.
              <span data-testid="cost-read-note">{asSentence(costEmptyText(costRead))}</span>
            ) : costNote && costRead && !costRead.complete ? (
              <span className="text-warning" data-testid="cost-read-note">
                Not the whole scope: some costs are missing
              </span>
            ) : primary?.mom?.change != null ? (
              <span className="inline-flex items-center gap-1">
                {primary.mom.change >= 0 ? (
                  <TrendingUp aria-hidden className="size-3.5" />
                ) : (
                  <TrendingDown aria-hidden className="size-3.5" />
                )}
                {formatSignedPercent(primary.mom.change)} vs. same days last month
                {primary.mom.incomplete && " (some days not reported yet)"}
              </span>
            ) : primary?.dataThrough ? (
              `${primary.monthToDate == null ? "Costs are known through" : "Through"} ${formatShortDate(primary.dataThrough)}`
            ) : !costRead ? null : (
              "This month is not settled yet"
            )
          }
        />
      )}
      <StatTile
        label="Azure Advisor recommendations"
        icon={<Lightbulb />}
        href={href("/recommendations")}
        value={
          advisor.error ? (
            <CountNotLoaded />
          ) : advisor.isLoading || !scope.ready ? (
            loading
          ) : !advisorCoverage ? (
            <ConnectionsPending clientId={clientId}>{loading}</ConnectionsPending>
          ) : (
            <CountValue count={advisorRows.length} coverage={advisorCoverage} />
          )
        }
        state={advisor.error ? undefined : dataState(advisorReads, "Azure Advisor")}
        hint={
          advisor.error
            ? NOT_LOADED_HINT
            : !advisor.data || !advisorCoverage
              ? null
              : countLabel(advisorRows.length, advisorCoverage)
                ? advisorReads && readsShortText(advisorReads)
                : `${formatNumber(withEstimate)} with a savings estimate`
        }
      />
      {can("security.view") && (
        <StatTile
          label="Microsoft Secure Score"
          icon={<ShieldCheck />}
          href={href("/security")}
          value={
            secureScores.isLoading ? (
              loading
            ) : secureScores.error ? (
              <CountNotLoaded />
            ) : scores.length === 0 && scope.refined && (secureScores.data?.length ?? 0) > 0 ? (
              <span className="text-base text-muted-foreground">Not available in this scope</span>
            ) : scores.length === 0 ? (
              // S-1: a complete read with no score is not "not read yet".
              <span className="text-base text-muted-foreground" data-testid="secure-score-empty">
                {secureCoverage ? (
                  emptyValueLabel(secureCoverage)
                ) : (
                  <ConnectionsPending clientId={clientId}>…</ConnectionsPending>
                )}
              </span>
            ) : (
              <span className="block text-base leading-6">
                {scores.slice(0, 2).map((x) => (
                  <span key={x.id} className="block wrap-anywhere">
                    <span className="tabular-nums">
                      {x.current === null
                        ? "Not provided"
                        : formatNumber(x.current, { maximumFractionDigits: 2 })}
                      {x.max === null
                        ? ""
                        : ` / ${formatNumber(x.max, { maximumFractionDigits: 2 })}`}
                    </span>
                    <span className="text-sm font-normal text-muted-foreground">
                      {" "}
                      · {subName(x.subscriptionId)}
                    </span>
                  </span>
                ))}
              </span>
            )
          }
          state={
            secureScores.error || (scope.refined && scores.length === 0)
              ? undefined
              : dataState(secureReads, SECURE_SCORE_SOURCE)
          }
          hint={
            secureScores.error
              ? "Could not be loaded. Reload to try again."
              : scores.length > 2
                ? `${scores.length - 2} more subscriptions`
                : scores.length === 0 && !scope.refined && secureCoverage
                  ? secureCoverage.zeroConfirmed
                    ? "In the latest complete read"
                    : secureReads && readsShortText(secureReads)
                  : scores.length
                    ? "Per subscription"
                    : null
          }
        />
      )}
      <StatTile
        label="Resources"
        icon={<Server />}
        href={href("/inventory")}
        value={
          facets.error ? (
            <CountNotLoaded />
          ) : facets.isLoading ? (
            loading
          ) : !inventoryCoverage ? (
            <ConnectionsPending clientId={clientId}>{loading}</ConnectionsPending>
          ) : (
            <CountValue count={resourceTotal ?? 0} coverage={inventoryCoverage} />
          )
        }
        state={facets.error ? undefined : dataState(inventoryReads, "Inventory")}
        hint={
          facets.error ? (
            NOT_LOADED_HINT
          ) : inventoryUnread && inventoryReads ? (
            readsShortText(inventoryReads)
          ) : healthReported.data === 0 && resourceTotal ? (
            <span data-testid="resources-health-hint">
              Availability unknown: no Azure Resource Health data
            </span>
          ) : facets.data && healthReported.data != null ? (
            <span data-testid="resources-health-hint">
              {formatNumber(health("unhealthy"))} unavailable, {formatNumber(health("warning"))}{" "}
              degraded
              {resourceTotal != null && resourceTotal > healthReported.data
                ? `, ${formatNumber(resourceTotal - healthReported.data)} without health data`
                : ""}
            </span>
          ) : null
        }
      />
      {!can("costs.view") && (
        <StatTile
          label="Open actions"
          icon={<ListChecks />}
          href={href("/actions")}
          value={actions.items ? formatNumber(actions.items.length) : loading}
          hint={
            actions.coverage && hasUnreadSources(actions.coverage)
              ? "In the data read so far"
              : actions.wholeTenantItems
                ? "Whole Microsoft Entra directories included"
                : "In the Action Center"
          }
        />
      )}
    </div>
  );
}

function CostTrendCard({ scope }: { scope: ScopeFilter }) {
  const { clientId } = scope.scope;
  const { overview, isLoading, error, refetch } = useCostOverview(clientId, scope.scope);
  const costRead = useCostRead(clientId, scope.scope.subscriptionId);
  const [selected, setSelected] = useState<string | null>(null);
  const current = overview.find((o) => o.currency === selected) ?? overview[0];
  const data = useMemo(
    () =>
      current?.series
        .filter(
          (p) =>
            !!current.dataThrough &&
            p.date <= current.dataThrough &&
            p.date >= addDays(current.dataThrough, -59),
        )
        .map((p) => ({
          date: p.date,
          amount: p.amount == null ? null : Math.round(p.amount * 100) / 100,
        })) ?? [],
    [current],
  );
  return (
    <Card className="xl:col-span-2">
      <CardHeader>
        <div>
          <CardTitle>Daily spend</CardTitle>
          <CardDescription>
            Last 60 days
            {current?.dataThrough ? `, through ${formatShortDate(current.dataThrough)}` : ""}
          </CardDescription>
        </div>
        {overview.length > 1 && (
          <Segmented aria-label="Currency" value={current?.currency} onValueChange={setSelected}>
            {overview.map((o) => (
              <SegmentedItem key={o.currency} value={o.currency}>
                {o.currency}
              </SegmentedItem>
            ))}
          </Segmented>
        )}
      </CardHeader>
      <CardContent>
        {error ? (
          <ErrorState error={error} onRetry={() => void refetch()} />
        ) : isLoading ? (
          <Skeleton className="h-[220px]" />
        ) : !current ? (
          costRead ? (
            <CostUnavailable read={costRead} />
          ) : (
            <ConnectionsPending clientId={clientId}>
              <Skeleton className="h-[220px]" />
            </ConnectionsPending>
          )
        ) : (
          <TimeSeriesChart
            data={data}
            series={[{ key: "amount", label: `Daily spend (${current.currency})` }]}
            format={(v) => formatCurrency(v, current.currency)}
            kind="bar"
            height={220}
            summary={`Daily spend in ${current.currency} for the last 60 days. Month to date ${
              current.monthToDate == null
                ? "not reported yet"
                : formatCurrency(current.monthToDate, current.currency)
            }.`}
          />
        )}
        {current && (
          <p className="mt-2">
            <CostIncompleteNote read={costRead} />
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function SpendByCard({ scope }: { scope: ScopeFilter }) {
  const { clientId } = scope.scope;
  const href = useHref();
  const clients = useClientMap();
  const today = new Date().toISOString().slice(0, 10);
  const from = startOfMonth(today);
  const groupBy = clientId ? "service" : "client";
  const { subscriptionId, projectId, environmentId } = scope.scope;
  const q = useRepoQuery(
    ["costs", "by", groupBy, clientId, subscriptionId, projectId, environmentId, from],
    (r) =>
      r.costSummary({
        from,
        to: today,
        groupBy,
        clientId,
        subscriptionId,
        projectId,
        environmentId,
      }),
  );
  const rows = q.data ?? [];
  const totals = totalsByCurrency(rows);
  const shown = 5;
  const count = (currency: string) => rows.filter((r) => r.currency === currency).length;
  const costRead = useCostRead(clientId, subscriptionId);
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>{clientId ? "Top services" : "Spend by client"}</CardTitle>
          <CardDescription>Month to date</CardDescription>
        </div>
      </CardHeader>
      <CardContent>
        {q.error ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : q.isLoading ? (
          <Skeleton className="h-48" />
        ) : rows.length === 0 ? (
          costRead ? (
            <CostUnavailable read={costRead} />
          ) : (
            <ConnectionsPending clientId={clientId}>
              <Skeleton className="h-48" />
            </ConnectionsPending>
          )
        ) : (
          <div className="space-y-5">
            {Object.keys(totals).map((currency) => (
              <div key={currency}>
                {(Object.keys(totals).length > 1 || count(currency) > shown) && (
                  <p className="mb-2 text-xs font-medium text-muted-foreground">
                    {currency}
                    {count(currency) > shown && `, highest ${shown} of ${count(currency)}`}
                  </p>
                )}
                <BarList
                  format={(v) => formatCurrency(v, currency, { compact: true })}
                  colorIndex={0}
                  items={rows
                    .filter((r) => r.currency === currency)
                    .sort((a, b) => b.amount - a.amount)
                    .slice(0, shown)
                    .map((r) => ({
                      key: r.key,
                      label: clientId ? r.key : (clients.get(r.key)?.name ?? r.label ?? r.key),
                      value: r.amount,
                      href: clientId ? href("/costs") : href(`/clients/${r.key}`),
                    }))}
                />
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function TopActionsCard({ scope, className }: { scope: ScopeFilter; className?: string }) {
  const { clientId } = scope.scope;
  const href = useHref();
  const clients = useClientMap();
  const { items, coverage, wholeTenantItems, isLoading, error, refetch } = useActionItems(
    clientId,
    scope,
  );
  const incomplete = !!items?.length && !!coverage && hasUnreadSources(coverage);
  return (
    <Card className={className}>
      <CardHeader>
        <div>
          <CardTitle>What needs attention</CardTitle>
          <CardDescription>
            {items?.length ? `Newest of ${pluralize(items.length, "open item")}` : "Open items"}
            {wholeTenantItems && ". Whole Microsoft Entra directories included"}
            {incomplete && ". Some sources were never read completely"}
          </CardDescription>
        </div>
        <Button asChild variant="ghost" size="sm">
          <Link href={href("/actions")}>
            View all <ArrowRight aria-hidden />
          </Link>
        </Button>
      </CardHeader>
      <CardContent>
        {error ? (
          <ErrorState error={error} onRetry={refetch} />
        ) : isLoading || !items || !coverage ? (
          <Skeleton className="h-56" />
        ) : items.length === 0 ? (
          <EmptyState icon={ListChecks} {...noActionsText(coverage)} />
        ) : (
          <ul className="divide-y">
            {items.slice(0, 6).map((item) => (
              <li key={item.id}>
                <Link
                  href={href(item.href)}
                  className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  <span className="w-24 shrink-0 max-sm:w-auto">
                    {item.severity ? (
                      <SeverityBadge
                        severity={item.severity === "info" ? "informational" : item.severity}
                      />
                    ) : (
                      <span className="text-xs text-muted-foreground">
                        {ACTION_KIND[item.kind].label}
                      </span>
                    )}
                  </span>
                  <span className="min-w-0 flex-1 basis-56">
                    <span className="block text-sm font-medium wrap-anywhere">{item.title}</span>
                    <span className="block text-xs wrap-anywhere text-muted-foreground">
                      {[
                        item.resourceName,
                        item.clientId && !clientId ? clients.get(item.clientId)?.name : null,
                        item.since ? relativeTime(item.since) : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </span>
                  <StatePair microsoft={item.microsoft} team={item.team} />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function BudgetsCard({ scope }: { scope: ScopeFilter }) {
  const { clientId } = scope.scope;
  const href = useHref();
  const q = useBudgetStatuses(clientId);
  const list = (q.data ?? [])
    .filter((b) => scope.budget(b.budget))
    .slice()
    .sort((a, b) => (b.status.utilization ?? -1) - (a.status.utilization ?? -1))
    .slice(0, 5);
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Budgets</CardTitle>
          <CardDescription>Current period</CardDescription>
        </div>
        <Button asChild variant="ghost" size="sm">
          <Link href={href("/budgets")}>
            Manage <ArrowRight aria-hidden />
          </Link>
        </Button>
      </CardHeader>
      <CardContent>
        {q.error ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : q.isLoading ? (
          <Skeleton className="h-56" />
        ) : list.length === 0 ? (
          <EmptyState
            icon={Wallet}
            title={q.data?.length ? "No budget for this scope" : "No budgets yet"}
          />
        ) : (
          <ul className="space-y-3">
            {list.map(({ budget, status }) => {
              const pct = status.utilization == null ? null : status.utilization * 100;
              const tone =
                status.state === "exceeded"
                  ? "bg-danger"
                  : status.state === "warning"
                    ? "bg-warning"
                    : "bg-success";
              return (
                <li key={budget.id}>
                  <div className="flex items-baseline justify-between gap-2 text-sm">
                    <span className="min-w-0 font-medium wrap-anywhere">{budget.name}</span>
                    <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                      {status.spent == null
                        ? `No cost data, budget ${formatCurrency(budget.amount, budget.currency, { compact: true })}`
                        : `${formatCurrency(status.spent, budget.currency, { compact: true })} of ${formatCurrency(budget.amount, budget.currency, { compact: true })}`}
                    </span>
                  </div>
                  {/* An empty bar would read as 0 % used. */}
                  {pct != null && (
                    <>
                      <Progress
                        value={Math.min(pct, 100)}
                        className="mt-1.5 h-1.5"
                        indicatorClassName={tone}
                        aria-label={`${budget.name} utilization`}
                      />
                      <p className="mt-1 text-xs text-muted-foreground">
                        {BUDGET_STATE_LABELS[status.state]} · {formatPercent(pct / 100)} used
                      </p>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function FindingsBySeverityCard({ scope }: { scope: ScopeFilter }) {
  const { clientId } = scope.scope;
  const href = useHref();
  // Current Microsoft Defender for Cloud findings still open in the customer's workflow.
  const q = useRepoQuery(["findings", "current", "active", clientId], (r) =>
    r.listFindings({ clientId, view: "current", statuses: [...ACTIVE_FINDING_STATUSES] }),
  );
  const active = scope.ready && q.data ? scope.filter(q.data) : null;
  const total = active?.length ?? 0;
  // Every severity Microsoft returned; one that is unusual or missing shows only when it occurs.
  const counts = (["critical", "high", "medium", "low", "informational", null] as const)
    .map((s) => ({
      severity: s,
      count: (active ?? []).filter((f) => f.severity === s).length,
    }))
    .filter((c) => c.count > 0 || ["high", "medium", "low"].includes(c.severity ?? ""));
  // UI-1: zero only after a complete Defender for Cloud read of every connection in scope.
  const coverage = useReadCoverage("defender", scope);
  const reads = useScopeReads("defender", scope);
  const unconfirmed = coverage ? countLabel(total, coverage) : null;
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Microsoft Defender findings</CardTitle>
          <CardDescription>
            {active && coverage
              ? (unconfirmed ?? `${formatNumber(total)} open in your workflow`)
              : " "}
          </CardDescription>
        </div>
        <span className="ml-auto" data-testid="defender-read-state">
          <DataState reads={reads} title="Microsoft Defender for Cloud" />
        </span>
        <Button asChild variant="ghost" size="sm">
          <Link href={href("/security")}>
            Review <ArrowRight aria-hidden />
          </Link>
        </Button>
      </CardHeader>
      <CardContent>
        {q.error ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : q.isLoading || !coverage ? (
          <Skeleton className="h-40" />
        ) : unconfirmed ? (
          <p className="text-sm text-muted-foreground">
            {(reads && readsShortText(reads)) ?? "No complete read yet"}. This does not mean that
            there are no findings.
          </p>
        ) : (
          <>
            <ul className="space-y-2">
              {counts.map(({ severity, count }) => (
                <li key={severity ?? "none"} className="flex items-center gap-3">
                  <span className="w-24">
                    <SeverityBadge severity={severity} />
                  </span>
                  <span className="h-2 flex-1 rounded-full bg-muted">
                    <span
                      className="block h-2 rounded-full"
                      style={{
                        width: total ? `${(count / total) * 100}%` : 0,
                        background: severity
                          ? SEVERITY_META[severity].color
                          : "var(--muted-foreground)",
                      }}
                    />
                  </span>
                  <span className="w-8 text-right text-sm font-medium tabular-nums">{count}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function RecentChangesCard({ scope }: { scope: ScopeFilter }) {
  const { clientId } = scope.scope;
  const href = useHref();
  const refine = {
    subscriptionId: scope.scope.subscriptionId,
    projectId: scope.scope.projectId,
    environmentId: scope.scope.environmentId,
  };
  const q = useRepoQuery(["changes", "recent", clientId, refine], (r) =>
    r.listChanges({ clientId, pageSize: 6, scope: refine }),
  );
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Recent changes</CardTitle>
          <CardDescription>Detected by CloudLedger</CardDescription>
        </div>
        <Button asChild variant="ghost" size="sm">
          <Link href={href("/changes")}>
            All <ArrowRight aria-hidden />
          </Link>
        </Button>
      </CardHeader>
      <CardContent>
        {q.error ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : q.isLoading ? (
          <Skeleton className="h-48" />
        ) : !q.data?.rows.length ? (
          <EmptyState title="No changes detected yet" />
        ) : (
          <ul className="space-y-2">
            {q.data.rows.map((c) => (
              <li key={c.id} className="text-sm">
                <p className="wrap-anywhere">
                  {c.resourceId ? (
                    <Link
                      href={href(`/inventory/${c.resourceId}`)}
                      className="font-medium hover:underline"
                    >
                      {c.resourceName}
                    </Link>
                  ) : (
                    <span className="font-medium">{c.resourceName}</span>
                  )}
                </p>
                <p className="text-xs wrap-anywhere text-muted-foreground">
                  {c.summary} · {relativeTime(c.detectedAt)}
                </p>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * One connection, Azure or Microsoft Graph: its state in one word, and apart from it the result
 * of the last sync.
 */
function ConnectionLine({
  connection: c,
  client,
  sync,
  subscriptions,
  only,
}: {
  connection: Connection | GraphConnection;
  client: string | null;
  sync: ConnectionSyncState | undefined | null;
  subscriptions: Subscription[] | undefined;
  /** The subscription in scope. */
  only: string | null;
}) {
  const href = useHref();
  const { status, last } = useServiceStatus(c, sync, subscriptions);
  return (
    <li className="flex items-start justify-between gap-3 py-2 text-sm">
      <span className="min-w-0">
        <Link
          href={href(`/connections?connection=${c.id}`)}
          className="font-medium wrap-anywhere hover:underline"
        >
          {connectionLabel(c)}
        </Link>
        <span className="block text-xs wrap-anywhere text-muted-foreground">
          {[
            client,
            last && last !== "not_loaded"
              ? `last sync ${last.status ? `${syncStatusLabel(last.status).toLowerCase()} ` : ""}${relativeTime(last.at)}`
              : last === null
                ? "never synced"
                : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
        <SubscriptionStates
          subscriptions={(subscriptions ?? []).filter(
            (s) => s.connectionId === c.id && (!only || s.id === only),
          )}
          compact
        />
      </span>
      <ServiceStatusBadge status={status} />
    </li>
  );
}

function ConnectionsCard({ scope }: { scope: ScopeFilter }) {
  const { clientId } = scope.scope;
  const href = useHref();
  const clients = useClientMap();
  const { subscriptionId } = scope.scope;
  const azure = useConnections(clientId);
  const graph = useGraphConnections(clientId);
  // A subscription scope shows the connection that reads it; project and environment scopes
  // span the client's connections. A directory belongs to no subscription.
  const connections: (Connection | GraphConnection)[] = [
    ...(azure.data ?? []).filter((c) => !subscriptionId || c.id === scope.subscriptionConnection),
    ...(subscriptionId ? [] : (graph.data ?? [])),
  ].sort((a, b) => a.displayName.localeCompare(b.displayName));
  // Not known is not the same as none, and what was loaded before is not the current state.
  const graphFailed = !subscriptionId && !!graph.error;
  // Each connection's last finished job, exact per connection (CX-C1-R2-03).
  const states = useRepoQuery(["sync-states", clientId], (r) => r.getSyncStates(clientId));
  // F-08: Microsoft's subscription state per subscription, as context.
  const subs = useSubscriptions(clientId);
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Connections</CardTitle>
          <CardDescription>State and last sync</CardDescription>
        </div>
        <Button asChild variant="ghost" size="sm">
          <Link href={href("/connections")}>
            Manage <ArrowRight aria-hidden />
          </Link>
        </Button>
      </CardHeader>
      <CardContent>
        {azure.error ? (
          <ErrorState error={azure.error} onRetry={() => void azure.refetch()} />
        ) : azure.isLoading || (!subscriptionId && graph.isLoading) ? (
          <Skeleton className="h-40" />
        ) : !connections.length && !graphFailed ? (
          <EmptyState
            icon={Cable}
            title="No cloud connections"
            description="Connect an Azure tenant to start discovering resources."
          />
        ) : (
          <ul className="-my-2 divide-y">
            {connections.slice(0, 6).map((c) => (
              <ConnectionLine
                key={c.id}
                connection={c}
                client={clientId ? null : (clients.get(c.clientId)?.name ?? null)}
                sync={knownSyncState(states, c.id)}
                subscriptions={subs.data}
                only={subscriptionId}
              />
            ))}
            {connections.length > 6 && (
              <li className="py-2 text-sm">
                <Link href={href("/connections")} className="text-primary hover:underline">
                  {pluralize(connections.length - 6, "more connection")}
                </Link>
              </li>
            )}
            {graphFailed && (
              <li className="py-2 text-xs text-muted-foreground">
                {graph.data
                  ? "Microsoft Graph connections could not be refreshed. An earlier state is shown."
                  : "Microsoft Graph connections could not be loaded."}
              </li>
            )}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

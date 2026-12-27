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
import {
  HealthBadge,
  SEVERITY_META,
  SeverityBadge,
  SyncStatusBadge,
} from "@/components/shared/badges";
import { CurrencyAmounts } from "@/components/shared/money";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState, ErrorState } from "@/components/shared/states";
import { StatTile } from "@/components/shared/stat-tile";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { Segmented, SegmentedItem } from "@/components/ui/segmented";
import { useClientMap, useConnections, useRepoQuery, useSubscriptions } from "@/lib/data/hooks";
import { ConnectFirst, useNothingConnected } from "@/features/connections/connect-first";
import { ConnectionsPending } from "@/features/shared/connections-lookup";
import { SubscriptionStates } from "@/features/shared/subscription-state";
import { useCan, useHref, useWorkspace } from "@/lib/data/workspace-context";
import { BUDGET_STATE_LABELS } from "@/lib/domain/budgets";
import { totalsByCurrency } from "@/lib/domain/costs";
import {
  countLabel,
  emptyReadText,
  emptyValueLabel,
  readCoverageNote,
  SECURE_SCORE_NONE_RETURNED,
  SECURE_SCORE_SOURCE,
} from "@/lib/domain/read-coverage";
import { addDays, startOfMonth } from "@/lib/domain/dates";
import {
  formatCurrency,
  formatNumber,
  formatPercent,
  formatSignedPercent,
  relativeTime,
} from "@/lib/domain/format";
import { connectionStatusMessage } from "@/lib/domain/connection-state";
import type { HealthState } from "@/lib/domain/types";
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
import { ScopeNotice, WHOLE_TENANT_ITEMS } from "@/features/shared/scope-notice";
import { OperationsRow } from "./operations-row";
import { ConnectionReadNotes } from "@/features/connections/freshness";
import {
  CountNotLoaded,
  CountValue,
  NOT_LOADED_HINT,
  useReadCoverage,
  useScopeReads,
} from "@/features/shared/read-coverage";
import { readDetails } from "@/features/shared/read-details";
import { StatePair } from "@/features/shared/state-pair";
import {
  CostEmpty,
  CostIncompleteNote,
  CostUnavailable,
  useCostRead,
} from "@/features/shared/cost-read";
import { costEmptyText, costReadNote } from "@/lib/domain/cost-read";

export function DashboardPage() {
  const { organization } = useWorkspace();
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
        description={`Consolidated view of ${organization.name}'s cloud estate.`}
        actions={
          can("reports.generate") && (
            <Button asChild variant="outline" size="sm">
              <Link href={href("/reports")}>Generate report</Link>
            </Button>
          )
        }
      />
      <ScopeNotice filter={scope} />
      <div className="space-y-5">
        <KpiRow scope={scope} />
        <OperationsRow clientId={scope.scope.clientId} />
        <div className="grid gap-5 xl:grid-cols-3">
          {can("costs.view") && <CostTrendCard scope={scope} />}
          {can("costs.view") && <SpendByCard scope={scope} />}
        </div>
        <div className="grid gap-5 xl:grid-cols-2">
          <TopActionsCard scope={scope} />
          {can("costs.view") && <BudgetsCard scope={scope} />}
        </div>
        <div className="grid gap-5 xl:grid-cols-3">
          {can("security.view") && <FindingsBySeverityCard scope={scope} />}
          {can("changes.view") && <RecentChangesCard scope={scope} />}
          <ConnectionsCard scope={scope} />
        </div>
      </div>
    </>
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
  const mtd = Object.fromEntries(costs.overview.map((o) => [o.currency, o.monthToDate]));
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
  const advisorNote = advisorCoverage && readCoverageNote(advisorCoverage, "Azure Advisor");
  const primary = costs.overview[0];
  // F-01: an empty cost result is "no spend" only after a complete read of the whole scope.
  const costRead = useCostRead(clientId, scope.scope.subscriptionId);
  const costNote = costRead ? costReadNote(costRead) : null;
  const loading = <Skeleton className="h-7 w-28" />;

  return (
    <div data-tour="kpis" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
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
            ) : Object.keys(mtd).length === 0 ? (
              <CostEmpty read={costRead} compact />
            ) : (
              <CurrencyAmounts totals={mtd} compact />
            )
          }
          details={readDetails(
            costRead?.connections.map((c) => c.read),
            "Cost data",
          )}
          hint={
            costs.error ? (
              "The stored costs could not be loaded. Reload the page to try again; this does not mean that there was no spend."
            ) : costRead && Object.keys(mtd).length === 0 && !costs.isLoading ? (
              <span
                className={costRead.complete ? undefined : "text-warning"}
                data-testid="cost-read-note"
              >
                {costEmptyText(costRead)}
              </span>
            ) : costNote ? (
              <span className="text-warning" data-testid="cost-read-note">
                {costNote}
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
              `Billing data through ${primary.dataThrough}`
            ) : !costRead ? null : (
              "Billing data for this month is not settled yet"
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
        details={advisor.error ? undefined : readDetails(advisorReads, "Azure Advisor")}
        hint={
          advisor.error
            ? NOT_LOADED_HINT
            : !advisor.data || !advisorCoverage
              ? null
              : countLabel(advisorRows.length, advisorCoverage)
                ? advisorNote
                : [
                    `Current in Azure Advisor · ${formatNumber(withEstimate)} with a savings estimate`,
                    advisorNote,
                  ]
                    .filter(Boolean)
                    .join(" · ")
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
              <span className="block space-y-0.5 text-base">
                {scores.slice(0, 3).map((x) => (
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
          details={
            secureScores.error || (scope.refined && scores.length === 0)
              ? undefined
              : readDetails(secureReads, SECURE_SCORE_SOURCE)
          }
          hint={
            secureScores.error
              ? "The stored Secure Score could not be loaded. Reload the page to try again."
              : scores.length > 3
                ? `${scores.length - 3} more on the security page · per subscription, never averaged`
                : scores.length === 0 && !scope.refined && secureCoverage
                  ? emptyReadText(secureCoverage, SECURE_SCORE_SOURCE, SECURE_SCORE_NONE_RETURNED)
                  : "As reported by Microsoft Defender for Cloud, per subscription"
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
        details={facets.error ? undefined : readDetails(inventoryReads, "Inventory")}
        hint={
          facets.error ? (
            NOT_LOADED_HINT
          ) : inventoryUnread && inventoryCoverage ? (
            readCoverageNote(inventoryCoverage, "Azure inventory")
          ) : healthReported.data === 0 && resourceTotal ? (
            <span data-testid="resources-health-hint">
              No Azure Resource Health data for these resources; their availability is unknown
            </span>
          ) : facets.data && healthReported.data != null ? (
            <span className="inline-flex flex-wrap gap-x-2" data-testid="resources-health-hint">
              <span>{formatNumber(health("unhealthy"))} unavailable</span>
              <span>{formatNumber(health("warning"))} degraded</span>
              <span>
                of {formatNumber(healthReported.data)} with Azure Resource Health data
                {resourceTotal != null && resourceTotal > healthReported.data
                  ? ` (${formatNumber(resourceTotal - healthReported.data)} without)`
                  : ""}
              </span>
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
            actions.wholeTenantItems
              ? "Open items in the Action Center, those of whole Microsoft Entra directories included"
              : "Open items in the Action Center"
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
            {current?.dataThrough ? `, billing data through ${current.dataThrough}` : ""}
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
          <Skeleton className="h-[260px]" />
        ) : !current ? (
          costRead ? (
            <CostUnavailable read={costRead} />
          ) : (
            <ConnectionsPending clientId={clientId}>
              <Skeleton className="h-[260px]" />
            </ConnectionsPending>
          )
        ) : (
          <TimeSeriesChart
            data={data}
            series={[{ key: "amount", label: `Daily spend (${current.currency})` }]}
            format={(v) => formatCurrency(v, current.currency)}
            kind="bar"
            summary={`Daily spend in ${current.currency} for the last 60 days. Month to date ${formatCurrency(
              current.monthToDate,
              current.currency,
            )}.`}
          />
        )}
        {overview.length > 1 && (
          <p className="mt-2 text-xs text-muted-foreground">
            Amounts in different currencies are shown separately and never converted.
          </p>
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
                {Object.keys(totals).length > 1 && (
                  <p className="mb-2 text-xs font-medium text-muted-foreground">{currency}</p>
                )}
                <BarList
                  format={(v) => formatCurrency(v, currency, { compact: true })}
                  colorIndex={0}
                  items={rows
                    .filter((r) => r.currency === currency)
                    .sort((a, b) => b.amount - a.amount)
                    .slice(0, 6)
                    .map((r) => ({
                      key: r.key,
                      label: clientId ? r.key : (clients.get(r.key)?.name ?? r.label ?? r.key),
                      value: r.amount,
                      href: clientId ? href("/costs") : href(`/clients/${r.key}`),
                    }))}
                />
              </div>
            ))}
            <CostIncompleteNote read={costRead} />
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function TopActionsCard({ scope }: { scope: ScopeFilter }) {
  const { clientId } = scope.scope;
  const href = useHref();
  const clients = useClientMap();
  const { items, wholeTenantItems, isLoading, error, refetch } = useActionItems(clientId, scope);
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>What needs attention</CardTitle>
          <CardDescription>
            Newest items from the Action Center.{wholeTenantItems && ` ${WHOLE_TENANT_ITEMS}`}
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
        ) : isLoading || !items ? (
          <Skeleton className="h-56" />
        ) : items.length === 0 ? (
          <EmptyState
            icon={ListChecks}
            title="No open items"
            description="No open items in the data read so far. The Action Center names sources that are not read completely."
          />
        ) : (
          <ul className="divide-y">
            {items.slice(0, 6).map((item) => (
              <li key={item.id}>
                <Link
                  href={href(item.href)}
                  className="flex items-start gap-3 py-2.5 hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  {item.severity ? (
                    <SeverityBadge
                      severity={item.severity === "info" ? "informational" : item.severity}
                      className="mt-0.5"
                    />
                  ) : null}
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium wrap-anywhere">{item.title}</span>
                    <StatePair microsoft={item.microsoft} team={item.team} className="my-1" />
                    <span className="block text-xs wrap-anywhere text-muted-foreground">
                      {item.clientId && !clientId
                        ? `${clients.get(item.clientId)?.name ?? ""} · `
                        : ""}
                      {item.why}
                    </span>
                  </span>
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
          <CardDescription>Current period utilization</CardDescription>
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
            title="No budgets yet"
            description="Create a budget to track spend against a target."
          />
        ) : (
          <ul className="space-y-4">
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
                        ? "No data"
                        : `${formatCurrency(status.spent, budget.currency, { compact: true })} of ${formatCurrency(budget.amount, budget.currency, { compact: true })}`}
                    </span>
                  </div>
                  <Progress
                    value={Math.min(pct ?? 0, 100)}
                    className="mt-1.5 h-1.5"
                    indicatorClassName={tone}
                    aria-label={`${budget.name} utilization`}
                  />
                  <p className="mt-1 text-xs text-muted-foreground">
                    {BUDGET_STATE_LABELS[status.state]}
                    {pct != null && ` · ${formatPercent(pct / 100)} used`}
                  </p>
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
  const counts = (["high", "medium", "low", null] as const).map((s) => ({
    severity: s,
    count: (active ?? []).filter((f) => f.severity === s).length,
  }));
  const total = counts.reduce((s, c) => s + c.count, 0);
  // UI-1: zero only after a complete Defender for Cloud read of every connection in scope.
  const coverage = useReadCoverage("defender", scope);
  const note = coverage && readCoverageNote(coverage, "Microsoft Defender for Cloud");
  const details = readDetails(useScopeReads("defender", scope), "Microsoft Defender for Cloud");
  const unconfirmed = coverage ? countLabel(total, coverage) : null;
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Microsoft Defender findings</CardTitle>
          <CardDescription>
            {active && coverage
              ? (unconfirmed ?? `${formatNumber(total)} current, open in your workflow`)
              : " "}
          </CardDescription>
        </div>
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
          <p className="text-sm text-muted-foreground" data-testid="defender-read-state">
            {note} {details}
          </p>
        ) : (
          <>
            {note && (
              <p className="mb-2 text-xs text-muted-foreground" data-testid="defender-read-state">
                {note} {details}
              </p>
            )}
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
          <CardDescription>Detected configuration and lifecycle changes</CardDescription>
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
          <ul className="space-y-3">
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

function ConnectionsCard({ scope }: { scope: ScopeFilter }) {
  const { clientId } = scope.scope;
  const { organization } = useWorkspace();
  const href = useHref();
  const clients = useClientMap();
  const listed = useConnections(clientId);
  // A subscription scope shows the connection that reads it; project and environment scopes
  // span the client's connections.
  const connections = {
    ...listed,
    data: listed.data?.filter(
      (c) => !scope.scope.subscriptionId || c.id === scope.subscriptionConnection,
    ),
  };
  // Each connection's last finished job, exact per connection (CX-C1-R2-03).
  const states = useRepoQuery(["sync-states", clientId], (r) => r.getSyncStates(clientId));
  // F-08: Microsoft's subscription state per subscription, as context.
  const subs = useSubscriptions(clientId);
  const latest = useMemo(
    () => new Map((states.data?.connections ?? []).map((s) => [s.connectionId, s.lastFinished])),
    [states.data],
  );
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Connections & sync</CardTitle>
          <CardDescription>Latest synchronization per connection</CardDescription>
        </div>
        <Button asChild variant="ghost" size="sm">
          <Link href={href("/connections")}>
            Manage <ArrowRight aria-hidden />
          </Link>
        </Button>
      </CardHeader>
      <CardContent>
        {connections.error ? (
          <ErrorState error={connections.error} onRetry={() => void connections.refetch()} />
        ) : connections.isLoading ? (
          <Skeleton className="h-40" />
        ) : !connections.data?.length ? (
          <EmptyState
            icon={Cable}
            title="No cloud connections"
            description="Connect an Azure tenant to start discovering resources."
          />
        ) : (
          <ul className="space-y-3">
            {connections.data.map((c) => {
              const job = latest.get(c.id);
              return (
                <li key={c.id} className="flex items-start justify-between gap-3 text-sm">
                  <span className="min-w-0">
                    <span className="block font-medium wrap-anywhere">{c.displayName}</span>
                    <span className="block text-xs wrap-anywhere text-muted-foreground">
                      {clients.get(c.clientId)?.name} ·{" "}
                      {c.lastSuccessfulSyncAt
                        ? `last successful sync ${relativeTime(c.lastSuccessfulSyncAt)}`
                        : "no successful sync yet"}
                      {job?.finishedAt && job.finishedAt !== c.lastSuccessfulSyncAt
                        ? ` · last attempt ${relativeTime(job.finishedAt)}`
                        : ""}
                    </span>
                    <SubscriptionStates
                      subscriptions={(subs.data ?? []).filter(
                        (s) =>
                          s.connectionId === c.id &&
                          (!scope.scope.subscriptionId || s.id === scope.scope.subscriptionId),
                      )}
                      compact
                    />
                    <span className="mt-1 block">
                      <ConnectionReadNotes
                        connection={c}
                        staleAfterHours={organization.settings.stale_after_hours}
                        message={c.status === "degraded" ? connectionStatusMessage(c) : null}
                        compact
                      />
                    </span>
                  </span>
                  {job ? <SyncStatusBadge status={job.status} /> : <HealthBadge state="unknown" />}
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

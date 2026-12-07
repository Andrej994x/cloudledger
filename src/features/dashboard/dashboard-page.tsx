"use client";

import {
  AlertTriangle,
  ArrowRight,
  Cable,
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
import { DataUnavailable, EmptyState, ErrorState } from "@/components/shared/states";
import { StatTile } from "@/components/shared/stat-tile";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { SegmentedList, SegmentedTrigger, Tabs } from "@/components/ui/tabs";
import { useClientMap, useConnections, useRepoQuery } from "@/lib/data/hooks";
import { useScope } from "@/lib/data/scope-context";
import { useCan, useHref, useWorkspace } from "@/lib/data/workspace-context";
import { BUDGET_STATE_LABELS } from "@/lib/domain/budgets";
import { totalsByCurrency } from "@/lib/domain/costs";
import { addDays, startOfMonth } from "@/lib/domain/dates";
import {
  formatCurrency,
  formatNumber,
  formatPercent,
  formatSignedPercent,
  relativeTime,
} from "@/lib/domain/format";
import { SEVERITIES, type HealthState } from "@/lib/domain/types";
import {
  ACTIVE_FINDING_STATUSES,
  latestJobs,
  useActionItems,
  useBudgetStatuses,
  useCostOverview,
  usePosture,
} from "@/features/shared/insights";
import { POSTURE_SHORT } from "@/features/shared/posture-provenance";

export function DashboardPage() {
  const { organization } = useWorkspace();
  const { clientId } = useScope();
  const can = useCan();
  const href = useHref();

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
      <div className="space-y-5">
        <KpiRow clientId={clientId} />
        <div className="grid gap-5 xl:grid-cols-3">
          {can("costs.view") && <CostTrendCard clientId={clientId} />}
          {can("costs.view") && <SpendByCard clientId={clientId} />}
        </div>
        <div className="grid gap-5 xl:grid-cols-2">
          <TopActionsCard clientId={clientId} />
          {can("costs.view") && <BudgetsCard clientId={clientId} />}
        </div>
        <div className="grid gap-5 xl:grid-cols-3">
          {can("security.view") && <FindingsBySeverityCard clientId={clientId} />}
          {can("changes.view") && <RecentChangesCard clientId={clientId} />}
          <ConnectionsCard clientId={clientId} />
        </div>
      </div>
    </>
  );
}

function KpiRow({ clientId }: { clientId: string | null }) {
  const can = useCan();
  const href = useHref();
  const costs = useCostOverview(clientId);
  const posture = usePosture(clientId);
  const actions = useActionItems(clientId);
  const facets = useRepoQuery(["facets", clientId], (r) => r.resourceFacets(clientId));

  const resourceTotal = facets.data
    ?.filter((f) => f.facet === "category")
    .reduce((s, f) => s + f.count, 0);
  const health = (state: HealthState) =>
    facets.data?.find((f) => f.facet === "health_state" && f.value === state)?.count ?? 0;
  const mtd = Object.fromEntries(costs.overview.map((o) => [o.currency, o.monthToDate]));
  const forecast = Object.fromEntries(
    costs.overview.filter((o) => o.forecast).map((o) => [o.currency, o.forecast!.forecast]),
  );
  const primary = costs.overview[0];
  const loading = <Skeleton className="h-7 w-28" />;

  return (
    <div data-tour="kpis" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {can("costs.view") && (
        <StatTile
          label="Spend this month"
          icon={<Wallet />}
          href={href("/costs")}
          value={costs.isLoading ? loading : <CurrencyAmounts totals={mtd} compact />}
          hint={
            primary?.mom?.change != null ? (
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
            ) : (
              "No billing data yet"
            )
          }
        />
      )}
      {can("costs.view") && (
        <StatTile
          label="Forecast month-end"
          icon={<TrendingUp />}
          href={href("/costs")}
          value={
            costs.isLoading ? (
              loading
            ) : Object.keys(forecast).length ? (
              <CurrencyAmounts totals={forecast} compact />
            ) : (
              <span className="text-base text-muted-foreground">Not enough data</span>
            )
          }
          hint={
            costs.overview.some((o) => o.unknownDays > 0)
              ? "Estimate: month-to-date + 7-day run rate; days not reported yet are projected"
              : "Estimate: month-to-date + 7-day run rate"
          }
        />
      )}
      {can("security.view") && (
        <StatTile
          label="Security posture"
          icon={<ShieldCheck />}
          href={href("/security")}
          tone={
            posture.data?.score == null
              ? "default"
              : posture.data.score >= 85
                ? "success"
                : posture.data.score >= 65
                  ? "warning"
                  : "danger"
          }
          value={
            posture.isLoading ? (
              loading
            ) : posture.data?.score == null ? (
              <span className="text-base text-muted-foreground">Not assessed</span>
            ) : (
              <>
                {posture.data.score}
                <span className="text-sm font-normal text-muted-foreground"> / 100</span>
              </>
            )
          }
          hint={
            posture.data && posture.data.score != null
              ? `${POSTURE_SHORT} · ${formatNumber(posture.data.failed)} failing of ${formatNumber(posture.data.assessed)} assessed${
                  posture.data.coverage != null
                    ? ` · ${formatPercent(posture.data.coverage)} coverage`
                    : ""
                }${
                  posture.data.missingConnections
                    ? ` · ${posture.data.missingConnections} connection(s) not assessed`
                    : ""
                }`
              : POSTURE_SHORT
          }
        />
      )}
      <StatTile
        label="Resources"
        icon={<Server />}
        href={href("/inventory")}
        value={facets.isLoading ? loading : formatNumber(resourceTotal ?? 0)}
        hint={
          facets.data ? (
            <span className="inline-flex flex-wrap gap-x-2">
              <span>{formatNumber(health("unhealthy"))} unhealthy</span>
              <span>{formatNumber(health("warning"))} warning</span>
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
          hint="Prioritized in the Action Center"
        />
      )}
    </div>
  );
}

function CostTrendCard({ clientId }: { clientId: string | null }) {
  const { overview, isLoading, error, refetch } = useCostOverview(clientId);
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
          <Tabs value={current?.currency} onValueChange={setSelected}>
            <SegmentedList aria-label="Currency">
              {overview.map((o) => (
                <SegmentedTrigger key={o.currency} value={o.currency}>
                  {o.currency}
                </SegmentedTrigger>
              ))}
            </SegmentedList>
          </Tabs>
        )}
      </CardHeader>
      <CardContent>
        {error ? (
          <ErrorState error={error} onRetry={() => void refetch()} />
        ) : isLoading ? (
          <Skeleton className="h-[260px]" />
        ) : !current ? (
          <DataUnavailable
            title="No cost data"
            reason="Cost data appears after the first successful cost synchronization."
          />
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
      </CardContent>
    </Card>
  );
}

function SpendByCard({ clientId }: { clientId: string | null }) {
  const href = useHref();
  const clients = useClientMap();
  const today = new Date().toISOString().slice(0, 10);
  const from = startOfMonth(today);
  const groupBy = clientId ? "service" : "client";
  const q = useRepoQuery(["costs", "by", groupBy, clientId, from], (r) =>
    r.costSummary({ from, to: today, groupBy, clientId }),
  );
  const rows = q.data ?? [];
  const totals = totalsByCurrency(rows);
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
          <DataUnavailable title="No spend this month yet" />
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
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function TopActionsCard({ clientId }: { clientId: string | null }) {
  const href = useHref();
  const clients = useClientMap();
  const { items, isLoading, error, refetch } = useActionItems(clientId);
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>What needs attention</CardTitle>
          <CardDescription>Highest-priority items from the Action Center</CardDescription>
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
            title="Nothing needs attention"
            description="No open findings, budget risks or failing connections."
          />
        ) : (
          <ul className="divide-y">
            {items.slice(0, 6).map((item) => (
              <li key={item.id}>
                <Link
                  href={href(item.href)}
                  className="flex items-start gap-3 py-2.5 hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  <SeverityBadge
                    severity={item.severity === "info" ? "informational" : item.severity}
                    className="mt-0.5"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{item.title}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {item.clientId && !clientId
                        ? `${clients.get(item.clientId)?.name ?? ""} · `
                        : ""}
                      {item.nextStep}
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

function BudgetsCard({ clientId }: { clientId: string | null }) {
  const href = useHref();
  const q = useBudgetStatuses(clientId);
  const list = (q.data ?? [])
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
                    : status.state === "forecast_over"
                      ? "bg-warning"
                      : "bg-success";
              return (
                <li key={budget.id}>
                  <div className="flex items-baseline justify-between gap-2 text-sm">
                    <span className="truncate font-medium">{budget.name}</span>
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
                    {status.forecastUtilization != null &&
                      ` · forecast ${formatPercent(status.forecastUtilization)}`}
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

function FindingsBySeverityCard({ clientId }: { clientId: string | null }) {
  const href = useHref();
  const q = useRepoQuery(["findings", "active", clientId], (r) =>
    r.listFindings({ clientId, statuses: [...ACTIVE_FINDING_STATUSES] }),
  );
  const counts = SEVERITIES.map((s) => ({
    severity: s,
    count: (q.data ?? []).filter((f) => f.severity === s).length,
  }));
  const total = counts.reduce((s, c) => s + c.count, 0);
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Open security findings</CardTitle>
          <CardDescription>{q.data ? `${formatNumber(total)} active` : " "}</CardDescription>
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
        ) : q.isLoading ? (
          <Skeleton className="h-40" />
        ) : (
          <ul className="space-y-2">
            {counts.map(({ severity, count }) => (
              <li key={severity} className="flex items-center gap-3">
                <span className="w-24">
                  <SeverityBadge severity={severity} />
                </span>
                <span className="h-2 flex-1 rounded-full bg-muted">
                  <span
                    className="block h-2 rounded-full"
                    style={{
                      width: total ? `${(count / total) * 100}%` : 0,
                      background: SEVERITY_META[severity].color,
                    }}
                  />
                </span>
                <span className="w-8 text-right text-sm font-medium tabular-nums">{count}</span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function RecentChangesCard({ clientId }: { clientId: string | null }) {
  const href = useHref();
  const q = useRepoQuery(["changes", "recent", clientId], (r) =>
    r.listChanges({ clientId, pageSize: 6 }),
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
                <p className="truncate">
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
                <p className="line-clamp-2 text-xs text-muted-foreground">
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

function ConnectionsCard({ clientId }: { clientId: string | null }) {
  const href = useHref();
  const clients = useClientMap();
  const connections = useConnections(clientId);
  const jobs = useRepoQuery(["sync-jobs", clientId], (r) =>
    r.listSyncJobs({ clientId, limit: 100 }),
  );
  const latest = useMemo(() => latestJobs(jobs.data ?? []), [jobs.data]);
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
                    <span className="block truncate font-medium">{c.displayName}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {clients.get(c.clientId)?.name} · synced{" "}
                      {relativeTime(c.lastSuccessfulSyncAt)}
                    </span>
                    {c.status === "degraded" && c.statusMessage && (
                      <span className="mt-0.5 flex items-start gap-1 text-xs text-warning">
                        <AlertTriangle aria-hidden className="mt-0.5 size-3 shrink-0" />
                        <span className="line-clamp-2">{c.statusMessage}</span>
                      </span>
                    )}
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

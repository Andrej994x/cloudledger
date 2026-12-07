"use client";

import type { ColumnDef } from "@tanstack/react-table";
import { AlertTriangle, TrendingDown, TrendingUp } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { TimeSeriesChart } from "@/components/shared/charts";
import { DataTable } from "@/components/shared/data-table";
import { ExportCsvButton, FilterBar } from "@/components/shared/filters";
import { CurrencyAmounts } from "@/components/shared/money";
import { PageHeader } from "@/components/shared/page-header";
import { DataUnavailable, ErrorState, LoadingBlock } from "@/components/shared/states";
import { StatTile } from "@/components/shared/stat-tile";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { SegmentedList, SegmentedTrigger, Tabs } from "@/components/ui/tabs";
import {
  useClientMap,
  useEnvironments,
  useProjects,
  useRepoQuery,
  useSubscriptions,
} from "@/lib/data/hooks";
import { useScope } from "@/lib/data/scope-context";
import { useHref } from "@/lib/data/workspace-context";
import {
  denseDailySeries,
  detectAnomalies,
  share,
  totalsByCurrency,
  type Anomaly,
  costCoverage,
  unknownDays,
} from "@/lib/domain/costs";
import {
  addDays,
  rangeFromPreset,
  RANGE_PRESET_LABELS,
  type RangePreset,
} from "@/lib/domain/dates";
import {
  formatCurrency,
  formatNumber,
  formatPercent,
  formatShortDate,
  formatSignedPercent,
} from "@/lib/domain/format";
import { CATEGORY_LABELS } from "@/lib/domain/resource-types";
import type { CostGroupBy, CostRow, ResourceCategory } from "@/lib/domain/types";
import { useCostCoverage, useCostOverview } from "@/features/shared/insights";
import { CostCoverageNotice } from "@/features/shared/cost-coverage-notice";

const GROUPS: { value: CostGroupBy; label: string; clientOnly?: boolean }[] = [
  { value: "service", label: "Service" },
  { value: "client", label: "Client" },
  { value: "subscription", label: "Subscription" },
  { value: "resource_group", label: "Resource group" },
  { value: "resource", label: "Resource" },
  { value: "project", label: "Project" },
  { value: "environment", label: "Environment" },
  { value: "category", label: "Category" },
  { value: "region", label: "Region" },
  { value: "charge_type", label: "Charge type" },
];

const ALL = "__all__";

export function CostsPage() {
  const scope = useScope();
  const { clientId } = scope;
  const href = useHref();
  const [preset, setPreset] = useState<RangePreset>("30d");
  const [groupBy, setGroupBy] = useState<CostGroupBy>(clientId ? "service" : "client");
  const [currency, setCurrency] = useState<string | null>(null);
  const [subscriptionId, setSubscriptionId] = useState<string>(ALL);
  const [projectId, setProjectId] = useState<string>(ALL);
  const [environmentId, setEnvironmentId] = useState<string>(ALL);
  const range = rangeFromPreset(preset);
  const clients = useClientMap();
  const { data: subs = [] } = useSubscriptions(clientId);
  const { data: projects = [] } = useProjects(clientId);
  const { data: environments = [] } = useEnvironments();
  const filters = {
    clientId,
    // The top-bar scope (G-01) wins; the page selects narrow further when it leaves a level open.
    subscriptionId: scope.subscriptionId ?? (subscriptionId === ALL ? null : subscriptionId),
    projectId: scope.projectId ?? (projectId === ALL ? null : projectId),
    environmentId: scope.environmentId ?? (environmentId === ALL ? null : environmentId),
  };
  const overview = useCostOverview(clientId, filters);
  const daily = useRepoQuery(["costs", "daily", range, filters], (r) =>
    r.costSummary({ ...range, groupBy: "day", ...filters }),
  );
  const coverage = useCostCoverage(clientId, filters.subscriptionId).data ?? null;
  const previous = useRepoQuery(["costs", "previous", range, filters], (r) => {
    const days = Math.round((Date.parse(range.to) - Date.parse(range.from)) / 86_400_000) + 1;
    return r.costSummary({
      from: addDays(range.from, -days),
      to: addDays(range.from, -1),
      groupBy: "total",
      ...filters,
    });
  });
  const breakdown = useRepoQuery(["costs", "breakdown", range, groupBy, filters], (r) =>
    r.costSummary({ ...range, groupBy, ...filters }),
  );

  const totals = totalsByCurrency(daily.data ?? []);
  const currencies = Object.keys(totals).sort((a, b) => totals[b]! - totals[a]!);
  const cur = currency && currencies.includes(currency) ? currency : currencies[0];
  // Unknown days are gaps, confirmed zero days are 0 (F-13, F-24).
  const series =
    cur && coverage ? denseDailySeries(daily.data ?? [], cur, range.from, range.to, coverage) : [];
  const unknown = unknownDays(series);
  const prevTotal = (previous.data ?? []).find((r) => r.currency === cur)?.amount ?? null;
  const change = prevTotal ? ((totals[cur ?? ""] ?? 0) - prevTotal) / prevTotal : null;

  const label = (row: CostRow): string => {
    if (groupBy === "client") return clients.get(row.key)?.name ?? row.label ?? row.key;
    if (groupBy === "category") return CATEGORY_LABELS[row.key as ResourceCategory] ?? row.key;
    // Several services and charge types on one resource and day that Azure's documented
    // queries cannot separate (F-01): the amount is exact, the charge-type split is not known.
    if (groupBy === "charge_type" && row.key === "mixed") return "Mixed (split not reported)";
    if (row.key === "(unassigned)") return "Unassigned";
    if (row.key === "(unattributed)") return "Not attributed to a resource";
    if (row.key === "(none)") return "None";
    return row.label ?? row.key;
  };
  const rowHref = (row: CostRow): string | null => {
    if (groupBy === "resource" && !row.key.startsWith("(")) return href(`/inventory/${row.key}`);
    if (groupBy === "client") return href(`/clients/${row.key}`);
    return null;
  };
  const breakdownRows = (breakdown.data ?? [])
    .filter((r) => r.currency === cur)
    .sort((a, b) => b.amount - a.amount);
  const breakdownTotal = breakdownRows.reduce((s, r) => s + r.amount, 0);

  const columns: ColumnDef<CostRow>[] = [
    {
      id: "label",
      header: GROUPS.find((g) => g.value === groupBy)?.label ?? "Group",
      accessorFn: (r) => label(r),
      cell: ({ row }) => {
        const h = rowHref(row.original);
        return h ? (
          <Link href={h} className="font-medium hover:underline">
            {label(row.original)}
          </Link>
        ) : (
          <span className="font-medium">{label(row.original)}</span>
        );
      },
    },
    {
      id: "amount",
      header: "Cost",
      accessorKey: "amount",
      cell: ({ row }) => (
        <span className="tabular-nums">
          {formatCurrency(row.original.amount, row.original.currency)}
        </span>
      ),
    },
    {
      id: "share",
      header: "Share",
      accessorFn: (r) => share(r.amount, breakdownTotal),
      cell: ({ row }) => (
        <div className="flex items-center gap-2">
          <span className="h-1.5 w-20 rounded-full bg-muted">
            <span
              className="block h-1.5 rounded-full bg-[var(--chart-1)]"
              style={{ width: `${Math.max(0, share(row.original.amount, breakdownTotal)) * 100}%` }}
            />
          </span>
          <span className="w-12 text-right text-muted-foreground tabular-nums">
            {formatPercent(share(row.original.amount, breakdownTotal), 1)}
          </span>
        </div>
      ),
      meta: { className: "hidden sm:table-cell" },
    },
    {
      id: "resources",
      header: "Resources",
      accessorKey: "resourceCount",
      cell: ({ row }) => (
        <span className="tabular-nums">{formatNumber(row.original.resourceCount)}</span>
      ),
      meta: { className: "hidden md:table-cell" },
    },
  ];

  const primary = overview.overview.find((o) => o.currency === cur);

  return (
    <>
      <PageHeader
        title="Costs"
        description="Actual cost from Azure Cost Management: Azure's estimate until invoiced, without credits; the charges included depend on the agreement. Different currencies are always shown separately."
        actions={
          <ExportCsvButton<CostRow>
            name={`costs-by-${groupBy}`}
            disabled={!breakdown.data?.length}
            load={() =>
              (breakdown.data ?? [])
                .slice()
                .sort((a, b) => a.currency.localeCompare(b.currency) || b.amount - a.amount)
            }
            columns={[
              { header: "Group", value: (r) => label(r) },
              { header: "Key", value: (r) => r.key },
              { header: "Currency", value: (r) => r.currency },
              { header: "Amount", value: (r) => Math.round(r.amount * 100) / 100 },
              { header: "Resources", value: (r) => r.resourceCount },
              { header: "From", value: () => range.from },
              { header: "To", value: () => range.to },
            ]}
          />
        }
      />
      <FilterBar>
        <Tabs value={preset} onValueChange={(v) => setPreset(v as RangePreset)}>
          <SegmentedList aria-label="Date range">
            {(Object.keys(RANGE_PRESET_LABELS) as RangePreset[]).map((p) => (
              <SegmentedTrigger key={p} value={p}>
                {RANGE_PRESET_LABELS[p]}
              </SegmentedTrigger>
            ))}
          </SegmentedList>
        </Tabs>
        {!scope.subscriptionId && (
          <ScopeSelect
            id="cost-subscription"
            label="Subscription"
            value={subscriptionId}
            onChange={setSubscriptionId}
            options={subs.map((s) => ({ value: s.id, label: s.displayName }))}
          />
        )}
        {!scope.projectId && (
          <ScopeSelect
            id="cost-project"
            label="Project"
            value={projectId}
            onChange={setProjectId}
            options={projects.map((p) => ({ value: p.id, label: p.name }))}
          />
        )}
        {!scope.environmentId && (
          <ScopeSelect
            id="cost-env"
            label="Environment"
            value={environmentId}
            onChange={setEnvironmentId}
            options={environments.map((e) => ({ value: e.id, label: e.name }))}
          />
        )}
        {currencies.length > 1 && (
          <Tabs value={cur} onValueChange={setCurrency} className="ml-auto">
            <SegmentedList aria-label="Currency">
              {currencies.map((c) => (
                <SegmentedTrigger key={c} value={c}>
                  {c}
                </SegmentedTrigger>
              ))}
            </SegmentedList>
          </Tabs>
        )}
      </FilterBar>
      <CostCoverageNotice clientId={clientId} />

      <div className="mb-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile
          label={RANGE_PRESET_LABELS[preset]}
          value={
            daily.isLoading ? (
              <Skeleton className="h-7 w-28" />
            ) : (
              <CurrencyAmounts totals={totals} compact />
            )
          }
          hint={
            change != null ? (
              <span className="inline-flex items-center gap-1">
                {change >= 0 ? (
                  <TrendingUp aria-hidden className="size-3.5" />
                ) : (
                  <TrendingDown aria-hidden className="size-3.5" />
                )}
                {formatSignedPercent(change)} vs. previous period ({cur})
              </span>
            ) : (
              "No comparable previous period"
            )
          }
        />
        <StatTile
          label="Month to date"
          value={
            primary ? formatCurrency(primary.monthToDate, primary.currency, { compact: true }) : "—"
          }
          hint={
            primary?.dataThrough
              ? `Billing data through ${formatShortDate(primary.dataThrough)}`
              : undefined
          }
        />
        <StatTile
          label="Forecast month-end"
          value={
            primary?.forecast
              ? formatCurrency(primary.forecast.forecast, primary.currency, { compact: true })
              : "Not enough data"
          }
          hint={
            primary?.forecast
              ? `Run rate ${formatCurrency(primary.forecast.dailyRunRate, primary.currency)}/day (7-day average)${primary.forecast.unknownDays ? `; ${primary.forecast.unknownDays} day(s) not reported yet are projected at it` : ""}`
              : undefined
          }
        />
        <StatTile
          label="Last month"
          value={
            primary?.mom
              ? formatCurrency(primary.mom.previousFullMonth, primary.currency, { compact: true })
              : "—"
          }
          hint={
            primary?.mom?.change != null
              ? `${formatSignedPercent(primary.mom.change)} month to date vs. same days${primary.mom.incomplete ? " (some days not reported yet)" : ""}`
              : undefined
          }
        />
      </div>

      <div className="grid gap-5 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader>
            <div>
              <CardTitle>Daily cost</CardTitle>
              <CardDescription>
                {range.from} – {range.to}
                {cur ? ` · ${cur}` : ""}
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent>
            {daily.error ? (
              <ErrorState error={daily.error} onRetry={() => void daily.refetch()} />
            ) : daily.isLoading ? (
              <Skeleton className="h-[280px]" />
            ) : !cur ? (
              <DataUnavailable title="No cost data for this period and scope" />
            ) : (
              <TimeSeriesChart
                kind={series.length > 45 ? "area" : "bar"}
                data={series.map((p) => ({
                  date: p.date,
                  amount: p.amount == null ? null : Math.round(p.amount * 100) / 100,
                }))}
                series={[{ key: "amount", label: `Daily cost (${cur})` }]}
                format={(v) => formatCurrency(v, cur)}
                height={280}
                summary={`Daily cost in ${cur} from ${range.from} to ${range.to}. Total ${formatCurrency(totals[cur] ?? 0, cur)}.${unknown ? ` The cost of ${unknown} day(s) is not known yet.` : ""}`}
              />
            )}
          </CardContent>
        </Card>
        <AnomaliesCard clientId={clientId} currency={cur ?? null} />
      </div>

      <div className="mt-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold">Breakdown</h2>
          <div className="flex items-center gap-2">
            <Label htmlFor="cost-group" className="text-sm text-muted-foreground">
              Group by
            </Label>
            <Select value={groupBy} onValueChange={(v) => setGroupBy(v as CostGroupBy)}>
              <SelectTrigger id="cost-group" className="w-44" size="sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {GROUPS.map((g) => (
                  <SelectItem key={g.value} value={g.value}>
                    {g.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        {breakdown.error ? (
          <ErrorState error={breakdown.error} onRetry={() => void breakdown.refetch()} />
        ) : (
          <DataTable
            caption={`Costs by ${groupBy}`}
            data={breakdownRows}
            columns={columns}
            isLoading={breakdown.isLoading}
            getRowId={(r) => `${r.key}|${r.currency}`}
            rowHref={rowHref}
            empty="No costs for this period and scope."
            pageSize={20}
          />
        )}
      </div>
    </>
  );
}

function ScopeSelect({
  id,
  label,
  value,
  onChange,
  options,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger id={id} size="sm" className="w-auto min-w-36" aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL}>All {label.toLowerCase()}s</SelectItem>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** Spikes in total daily spend and in the 8 most expensive resources (last 30 days). */
function AnomaliesCard({
  clientId,
  currency,
}: {
  clientId: string | null;
  currency: string | null;
}) {
  const href = useHref();
  const to = new Date().toISOString().slice(0, 10);
  const from = addDays(to, -44);
  const q = useRepoQuery(["costs", "anomalies", clientId, from], async (r) => {
    const [daily, top, subscriptions] = await Promise.all([
      r.costSummary({ from, to, groupBy: "day", clientId }),
      r.costSummary({ from: addDays(to, -29), to, groupBy: "resource", clientId }),
      r.listSubscriptions(clientId),
    ]);
    const coverage = costCoverage(subscriptions);
    const found: (Anomaly & { resourceId?: string })[] = [];
    for (const c of new Set(daily.map((d) => d.currency))) {
      found.push(
        ...detectAnomalies(denseDailySeries(daily, c, from, to, coverage), {
          key: "total",
          label: "Total spend",
          currency: c,
          minAbsolute: 25,
        }),
      );
    }
    const candidates = top
      .filter((t) => !t.key.startsWith("("))
      .sort((a, b) => b.amount - a.amount)
      .slice(0, 8);
    const perResource = await Promise.all(
      candidates.map(async (t) => {
        const rows = await r.resourceDailyCosts(t.key, from, to);
        return detectAnomalies(denseDailySeries(rows, t.currency, from, to, coverage), {
          key: t.key,
          label: t.label,
          currency: t.currency,
        }).map((a) => ({ ...a, resourceId: t.key }));
      }),
    );
    found.push(...perResource.flat());
    return found.sort((a, b) => b.date.localeCompare(a.date) || b.deviation - a.deviation);
  });
  const list = (q.data ?? []).filter((a) => !currency || a.currency === currency).slice(0, 6);
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Anomalies</CardTitle>
          <CardDescription>Unusual daily spikes, last 30 days</CardDescription>
        </div>
      </CardHeader>
      <CardContent>
        {q.error ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : q.isLoading ? (
          <LoadingBlock rows={4} />
        ) : list.length === 0 ? (
          <p className="text-sm text-muted-foreground">No unusual spikes detected.</p>
        ) : (
          <ul className="space-y-3">
            {list.map((a) => (
              <li key={`${a.key}-${a.date}`} className="flex items-start gap-2.5 text-sm">
                <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
                <div className="min-w-0">
                  <p className="truncate font-medium">
                    {a.resourceId ? (
                      <Link href={href(`/inventory/${a.resourceId}`)} className="hover:underline">
                        {a.label ?? "Resource"}
                      </Link>
                    ) : (
                      a.label
                    )}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {formatShortDate(a.date)}: {formatCurrency(a.actual, a.currency)} vs. typical{" "}
                    {formatCurrency(a.expected, a.currency)} ({formatSignedPercent(a.deviation, 0)})
                  </p>
                </div>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-4 text-xs text-muted-foreground">
          Detected when a day exceeds the trailing 14-day median by a robust margin.
        </p>
      </CardContent>
    </Card>
  );
}

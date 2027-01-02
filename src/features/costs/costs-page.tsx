"use client";

import { cn } from "@/lib/utils";
import type { ColumnDef } from "@tanstack/react-table";
import { TrendingDown, TrendingUp } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { TimeSeriesChart } from "@/components/shared/charts";
import { DataTable } from "@/components/shared/data-table";
import { ExportCsvButton, FilterBar } from "@/components/shared/filters";
import { CurrencyAmounts } from "@/components/shared/money";
import { PageHeader } from "@/components/shared/page-header";
import { DataUnavailable, ErrorState } from "@/components/shared/states";
import { StatTile, TILE_GRID } from "@/components/shared/stat-tile";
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
import { Segmented, SegmentedItem } from "@/components/ui/segmented";
import {
  useClientMap,
  useEnvironments,
  useProjects,
  useRepoQuery,
  useSubscriptions,
} from "@/lib/data/hooks";
import { useScope } from "@/lib/data/scope-context";
import { useHref } from "@/lib/data/workspace-context";
import { denseDailySeries, share, totalsByCurrency, unknownDays } from "@/lib/domain/costs";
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
  pluralize,
} from "@/lib/domain/format";
import { CATEGORY_LABELS } from "@/lib/domain/resource-types";
import type { CostGroupBy, CostRow, ResourceCategory, ForecastPoint } from "@/lib/domain/types";
import { useCostCoverage, useCostOverview } from "@/features/shared/insights";
import { CapabilityReadState, AboutData } from "@/features/shared/capability-read-state";
import { CostCoverageNotice } from "@/features/shared/cost-coverage-notice";
import { ConnectionsPending } from "@/features/shared/connections-lookup";
import {
  FORECAST_SOURCE,
  ForecastChart,
  ForecastTileValue,
  forecastState,
  forecastTileHint,
  useForecast,
} from "@/features/shared/forecast";
import {
  CostEmpty,
  CostNotReportedYet,
  CostUnavailable,
  useCostRead,
} from "@/features/shared/cost-read";
import { CountNotLoaded } from "@/features/shared/read-coverage";
import { asSentence, costEmptyText, costReadNote } from "@/lib/domain/cost-read";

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
  // A choice made for another client is not a choice for this one.
  const chosen = (id: string, options: readonly { id: string }[]) =>
    id !== ALL && options.some((o) => o.id === id) ? id : null;
  const filters = {
    clientId,
    // The top-bar scope (G-01) wins; the page selects narrow further when it leaves a level open.
    subscriptionId: scope.subscriptionId ?? chosen(subscriptionId, subs),
    projectId: scope.projectId ?? chosen(projectId, projects),
    environmentId: scope.environmentId ?? chosen(environmentId, environments),
  };
  const overview = useCostOverview(clientId, filters);
  const forecast = useForecast({
    clientId,
    subscriptionId: filters.subscriptionId,
    narrowed: !!(filters.projectId || filters.environmentId),
  });
  const daily = useRepoQuery(["costs", "daily", range, filters], (r) =>
    r.costSummary({ ...range, groupBy: "day", ...filters }),
  );
  const coverage = useCostCoverage(clientId, filters.subscriptionId).data ?? null;
  // F-01: the cost read state of the selected scope decides what an empty result means.
  const costRead = useCostRead(clientId, filters.subscriptionId);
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
    },
    {
      id: "resources",
      header: "Resources",
      accessorKey: "resourceCount",
      cell: ({ row }) => (
        <span className="tabular-nums">{formatNumber(row.original.resourceCount)}</span>
      ),
    },
  ];

  const primary = overview.overview.find((o) => o.currency === cur);
  // No amount at all in this scope: the reason then stands once instead of in every tile, chart
  // and table.
  const nothing =
    !!costRead &&
    !daily.isLoading &&
    !daily.error &&
    !overview.isLoading &&
    !overview.error &&
    !currencies.length &&
    !overview.overview.length;
  const hasForecast = !!forecast.summary && Object.keys(forecast.summary.totals).length > 0;

  const forecastCard = (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Microsoft forecast</CardTitle>
          <CardDescription>
            {formatShortDate(forecast.range.from)} – {formatShortDate(forecast.range.to)}, apart
            from actual cost
          </CardDescription>
        </div>
        <ExportCsvButton<ForecastPoint>
          name="microsoft-forecast"
          disabled={forecast.byProjectOrEnvironment || !forecast.summary?.subscriptions}
          load={() =>
            forecast.points
              .filter(
                (p) =>
                  p.usageDate >= forecast.range.from &&
                  p.usageDate <= forecast.range.to &&
                  (!forecast.subs || forecast.subs.has(p.subscriptionId)),
              )
              .sort(
                (a, b) =>
                  a.subscriptionId.localeCompare(b.subscriptionId) ||
                  a.usageDate.localeCompare(b.usageDate),
              )
          }
          columns={[
            {
              header: "Subscription",
              value: (p) => subs.find((x) => x.id === p.subscriptionId)?.displayName ?? "",
            },
            {
              header: "Subscription ID",
              value: (p) => subs.find((x) => x.id === p.subscriptionId)?.externalId ?? "",
            },
            { header: "Date", value: (p) => p.usageDate },
            { header: "Forecast cost", value: (p) => p.cost },
            { header: "Currency", value: (p) => p.currency },
            { header: "CostStatus (Microsoft)", value: (p) => p.costStatus ?? "" },
            { header: "Read at", value: (p) => p.retrievedAt },
            { header: "Source", value: () => "Microsoft Cost Management forecast" },
          ]}
        />
      </CardHeader>
      <CardContent>
        <ForecastChart forecast={forecast} currency={cur} />
      </CardContent>
    </Card>
  );

  return (
    <>
      <PageHeader
        title="Costs"
        description="Actual cost from Azure Cost Management, an estimate until invoiced."
        help={
          <AboutData
            title="Azure Cost Management"
            text={
              <p>
                Costs as Azure returns them, without credits; the charges included depend on the
                agreement. Amounts in different currencies are never added together. A day whose
                cost is not reported yet is a gap, not zero. {FORECAST_SOURCE}
              </p>
            }
          />
        }
        actions={
          <ExportCsvButton<CostRow>
            name={`costs-by-${groupBy}`}
            disabled={!breakdown.data?.length}
            load={() => ({
              rows: (breakdown.data ?? [])
                .slice()
                .sort((a, b) => a.currency.localeCompare(b.currency) || b.amount - a.amount),
              // F-01: amounts of an incompletely read scope are exported as partial.
              partial: costRead ? costReadNote(costRead) : null,
            })}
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
        <Segmented
          aria-label="Date range"
          value={preset}
          onValueChange={(v) => setPreset(v as RangePreset)}
        >
          {(Object.keys(RANGE_PRESET_LABELS) as RangePreset[]).map((p) => (
            <SegmentedItem key={p} value={p}>
              {RANGE_PRESET_LABELS[p]}
            </SegmentedItem>
          ))}
        </Segmented>
        {!scope.subscriptionId && (
          <ScopeSelect
            id="cost-subscription"
            label="Subscription"
            value={filters.subscriptionId ?? ALL}
            onChange={setSubscriptionId}
            options={subs.map((s) => ({ value: s.id, label: s.displayName }))}
          />
        )}
        {!scope.projectId && (
          <ScopeSelect
            id="cost-project"
            label="Project"
            value={filters.projectId ?? ALL}
            onChange={setProjectId}
            options={projects.map((p) => ({ value: p.id, label: p.name }))}
          />
        )}
        {!scope.environmentId && (
          <ScopeSelect
            id="cost-env"
            label="Environment"
            value={filters.environmentId ?? ALL}
            onChange={setEnvironmentId}
            options={environments.map((e) => ({ value: e.id, label: e.name }))}
          />
        )}
        {currencies.length > 1 && (
          <Segmented
            aria-label="Currency"
            value={cur}
            onValueChange={setCurrency}
            className="ml-auto"
          >
            {currencies.map((c) => (
              <SegmentedItem key={c} value={c}>
                {c}
              </SegmentedItem>
            ))}
          </Segmented>
        )}
      </FilterBar>
      {nothing ? (
        <>
          <CostUnavailable read={costRead} />
          {hasForecast ? (
            <div className="mt-4">{forecastCard}</div>
          ) : (
            !forecast.isLoading && (
              <p className="mt-3 flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
                Microsoft forecast: {forecastTileHint(forecast, costRead)}
                {forecastState(forecast)}
              </p>
            )
          )}
        </>
      ) : (
        <>
          {/* Not before the amounts are known: without any, the one message above replaces it. */}
          {!daily.isLoading && !overview.isLoading && (
            <CostCoverageNotice clientId={clientId} subscriptionId={filters.subscriptionId} />
          )}
          <CapabilityReadState
            capability="costs"
            provider="Azure cost data"
            clientId={clientId}
            onlyWhenComplete
          />

          <div className={cn(TILE_GRID[4], "mb-4")}>
            <StatTile
              label={RANGE_PRESET_LABELS[preset]}
              value={
                daily.error ? (
                  <CountNotLoaded />
                ) : daily.isLoading ? (
                  <Skeleton className="h-7 w-28" />
                ) : !costRead ? (
                  <ConnectionsPending clientId={clientId}>
                    <Skeleton className="h-7 w-28" />
                  </ConnectionsPending>
                ) : Object.keys(totals).length === 0 ? (
                  <CostEmpty read={costRead} compact />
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
                primary?.monthToDate != null ? (
                  formatCurrency(primary.monthToDate, primary.currency, { compact: true })
                ) : primary ? (
                  <CostNotReportedYet />
                ) : overview.error ? (
                  <CountNotLoaded />
                ) : costRead ? (
                  <CostEmpty read={costRead} compact />
                ) : (
                  "—"
                )
              }
              hint={
                primary?.dataThrough
                  ? `${primary.monthToDate == null ? "Costs are known through" : "Through"} ${formatShortDate(primary.dataThrough)}`
                  : undefined
              }
            />
            <StatTile
              label="Last month"
              value={
                primary?.lastMonth != null ? (
                  formatCurrency(primary.lastMonth, primary.currency, { compact: true })
                ) : overview.error ? (
                  <CountNotLoaded />
                ) : costRead && !primary ? (
                  // F-01: no amount without a complete read is never a dash that reads as zero.
                  <CostEmpty read={costRead} compact />
                ) : primary ? (
                  // Costs of this month only: what last month cost was not read.
                  <span className="text-base text-muted-foreground">Unknown</span>
                ) : (
                  "—"
                )
              }
              hint={
                [
                  // Of the amount above, so it stands first and never gives way.
                  primary?.lastMonth != null &&
                    primary.lastMonthUnknownDays > 0 &&
                    `${pluralize(primary.lastMonthUnknownDays, "day")} not known and not counted as zero.`,
                  primary?.mom?.change != null &&
                    `This month ${formatSignedPercent(primary.mom.change)} vs. same days${primary.mom.incomplete ? " (some days not reported yet)" : ""}`,
                ]
                  .filter(Boolean)
                  .join(" ") || undefined
              }
            />
            <StatTile
              label="Microsoft forecast, rest of month"
              value={
                forecast.isLoading ? (
                  <Skeleton className="h-7 w-28" />
                ) : (
                  <ForecastTileValue forecast={forecast} />
                )
              }
              hint={forecastTileHint(forecast)}
              state={forecastState(forecast)}
            />
          </div>

          <div className="grid gap-4 xl:grid-cols-3">
            <Card className="xl:col-span-2">
              <CardHeader>
                <div>
                  <CardTitle>Daily cost</CardTitle>
                  <CardDescription>
                    {formatShortDate(range.from)} – {formatShortDate(range.to)}
                    {cur ? `, ${cur}` : ""}
                  </CardDescription>
                </div>
              </CardHeader>
              <CardContent>
                {daily.error ? (
                  <ErrorState error={daily.error} onRetry={() => void daily.refetch()} />
                ) : daily.isLoading ? (
                  <Skeleton className="h-[240px]" />
                ) : !cur ? (
                  costRead ? (
                    <CostUnavailable read={costRead} />
                  ) : (
                    <DataUnavailable title="No cost data for this period and scope" />
                  )
                ) : (
                  <TimeSeriesChart
                    kind={series.length > 45 ? "area" : "bar"}
                    data={series.map((p) => ({
                      date: p.date,
                      amount: p.amount == null ? null : Math.round(p.amount * 100) / 100,
                    }))}
                    series={[{ key: "amount", label: `Daily cost (${cur})` }]}
                    format={(v) => formatCurrency(v, cur)}
                    height={240}
                    summary={`Daily cost in ${cur} from ${range.from} to ${range.to}. Total ${formatCurrency(totals[cur] ?? 0, cur)}.${unknown ? ` The cost of ${pluralize(unknown, "day")} is not known yet.` : ""}`}
                  />
                )}
              </CardContent>
            </Card>
            {forecastCard}
          </div>

          <div className="mt-4">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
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
                empty={
                  costRead
                    ? asSentence(costEmptyText(costRead))
                    : "No costs for this period and scope."
                }
                dense
                filterKey={JSON.stringify([groupBy, cur, preset, filters])}
              />
            )}
          </div>
        </>
      )}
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
      <SelectTrigger
        id={id}
        size="sm"
        className="w-auto max-w-full min-w-36 sm:max-w-64"
        aria-label={label}
      >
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

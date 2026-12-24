"use client";
import { eventClosed, overlapsPeriod, serviceWindowLabel } from "@/lib/domain/health-event";

import type { ReactNode } from "react";
import { SeverityBadge } from "@/components/shared/badges";
import { BarList, TimeSeriesChart } from "@/components/shared/charts";
import { LoadingBlock } from "@/components/shared/states";
import { TableScroll } from "@/components/ui/table";
import { CHANGE_TYPE_LABELS } from "@/features/changes/change-diff";
import {
  ACTIVE_FINDING_STATUSES,
  ACTIVE_RECOMMENDATION_STATUSES,
  useBudgetStatuses,
  type BudgetWithStatus,
  useSecureScores,
} from "@/features/shared/insights";
import {
  budgetInScope,
  connectionInScope,
  inRefinedScope,
  resourceScopeQuery,
  type ScopedRow,
} from "@/features/shared/scope-filter";
import type { EstateRepository } from "@/lib/data/repository";
import { isRefined, type Refinement } from "@/lib/data/scope-context";
import { fetchAllResources, truncationNotice, type AllResources } from "@/lib/data/fetch-all";
import { TruncationNotice } from "@/features/shared/truncation-notice";
import { useRepoQuery } from "@/lib/data/hooks";
import { BUDGET_STATE_LABELS } from "@/lib/domain/budgets";
import {
  compare,
  denseDailySeries,
  totalsByCurrency,
  type CurrencyTotals,
  costCoverage,
} from "@/lib/domain/costs";
import type { CsvColumn } from "@/lib/domain/csv";
import { addDays, diffDays } from "@/lib/domain/dates";
import {
  formatCurrency,
  formatDate,
  formatNumber,
  formatPercent,
  formatSignedPercent,
  titleCase,
} from "@/lib/domain/format";
import { connectionStatusMessage } from "@/lib/domain/connection-state";
import { emptyValueLabel, readCoverage, type ReadCoverage } from "@/lib/domain/read-coverage";
import { asSentence, costEmptyLabel, costEmptyText, costReadNote } from "@/lib/domain/cost-read";
import { costReadForScope } from "@/features/shared/cost-read";
import { useNow } from "@/lib/data/use-now";
import {
  missingTagsEmptyLabel,
  summarizeGovernance,
  tagCoverageEmptyLabel,
} from "@/lib/domain/governance";
import {
  healthLabel,
  METRIC_ARRIVAL_EMPTY,
  METRIC_ARRIVAL_LABELS,
  metricArrival,
  metricArrivalHint,
  metricArrivalSummary,
  summarizeHealth,
} from "@/lib/domain/health";
import { CATEGORY_LABELS, typeLabel } from "@/lib/domain/resource-types";
import {
  type Change,
  type CostGroupBy,
  type CostRow,
  type Finding,
  type SecureScore,
  type Recommendation,
  type ReportType,
  type Resource,
} from "@/lib/domain/types";
import {
  csv,
  csvOfSource,
  missingNotice,
  notLoaded,
  reportConnections,
  reportRead,
  Section,
  sectionOf,
  withSections,
  type Built,
  type ReportCsv,
} from "./report-parts";
import type { ReportParams } from "./report-types";
import {
  GOVERNANCE_COUNTS,
  HEALTH_COUNTS,
  RecordCounts,
  SECURITY_COUNTS,
  useReportAzureChanges,
  useReportForecast,
  useReportRecords,
} from "./report-c2c6";
import { CapabilityReadState } from "@/features/shared/capability-read-state";
import {
  AdvisorSavingsCell,
  advisorSavingsValues,
} from "@/features/recommendations/advisor-savings";
import { ADVISOR_SAVINGS_LIMITATIONS, SAVINGS_PERIOD_LABEL } from "@/lib/domain/advisor";
import { useWorkspace } from "@/lib/data/workspace-context";

/** The report's subscription / project / environment refinement (F-404). */
function refineOf(p: ReportParams): Refinement {
  return {
    subscriptionId: p.subscription ?? null,
    projectId: p.project ?? null,
    environmentId: p.environment ?? null,
  };
}

/** Cost filters of the report scope. */
function costScope(p: ReportParams) {
  return { clientId: p.client, ...refineOf(p) };
}

/** Resource filters of the report scope. */
function resourceScope(p: ReportParams) {
  return { clientId: p.client, ...resourceScopeQuery(refineOf(p)) };
}

/**
 * Resources of a refined report scope (deleted ones included, so history stays attributable),
 * or null for a client or organization report.
 */
async function scopeResources(r: EstateRepository, p: ReportParams): Promise<AllResources | null> {
  return isRefined(refineOf(p))
    ? fetchAllResources(r, { ...resourceScope(p), includeDeleted: true })
    : null;
}

/** Rows of a refined report scope; all rows otherwise. */
function inReportScope<T extends ScopedRow>(
  rows: readonly T[],
  p: ReportParams,
  scope: AllResources | null,
): T[] {
  if (!scope) return [...rows];
  const ids = new Set(scope.rows.map((x) => x.id));
  return rows.filter((row) => inRefinedScope(row, refineOf(p), ids));
}

/**
 * Microsoft Secure Score items in the report's scope: subscription-level, so a project or
 * environment scope has none. Each item stays on its own; they are never averaged.
 */
function scoresInScope(scores: SecureScore[], p: ReportParams): SecureScore[] {
  const refine = refineOf(p);
  if (refine.projectId || refine.environmentId) return [];
  return refine.subscriptionId
    ? scores.filter((x) => x.subscriptionId === refine.subscriptionId)
    : scores;
}

/** "31.2 / 58 · Production" per Secure Score item, as Microsoft reported it. */
function SecureScoreList({
  scores,
  subscriptionName,
  params,
  coverage,
}: {
  /** Undefined when they could not be loaded. */
  scores: SecureScore[] | undefined;
  subscriptionName: (id: string) => string;
  params: ReportParams;
  /** Secure Score read state of the connections in the report's scope (S-1). */
  coverage: ReadCoverage;
}) {
  const refine = refineOf(params);
  if (refine.projectId || refine.environmentId)
    return <>Not available in this scope (Microsoft reports it per subscription)</>;
  if (!scores) return <>Could not be loaded</>;
  // S-1: "None returned" only after a complete read; otherwise why there is no score.
  if (scores.length === 0) return <>{emptyValueLabel(coverage)}</>;
  return (
    <span className="block space-y-0.5 text-sm font-normal">
      {scores.map((x) => (
        <span key={x.id} className="block">
          <span className="font-semibold">
            {x.current === null
              ? "Not provided"
              : formatNumber(x.current, { maximumFractionDigits: 2 })}
            {x.max === null ? "" : ` / ${formatNumber(x.max, { maximumFractionDigits: 2 })}`}
          </span>{" "}
          <span className="text-muted-foreground">· {subscriptionName(x.subscriptionId)}</span>
        </span>
      ))}
    </span>
  );
}

const DEFENDER_SEVERITIES = ["high", "medium", "low", null] as const;
const severityRank = (f: Finding) => {
  const i = DEFENDER_SEVERITIES.indexOf(f.severity as (typeof DEFENDER_SEVERITIES)[number]);
  return i < 0 ? DEFENDER_SEVERITIES.length : i;
};

function partialOf(res: AllResources | null): string | null {
  return res?.truncated ? truncationNotice(res) : null;
}

function Kpis({ items }: { items: { label: string; value: ReactNode; hint?: ReactNode }[] }) {
  return (
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {items.map((i) => (
        <div key={i.label} className="rounded-md border p-3">
          <dt className="text-xs text-muted-foreground">{i.label}</dt>
          <dd className="mt-1 text-lg font-semibold tabular-nums">{i.value}</dd>
          {i.hint && <dd className="text-xs text-muted-foreground">{i.hint}</dd>}
        </div>
      ))}
    </dl>
  );
}

function SimpleTable<T>({
  rows,
  columns,
  limit = 200,
  empty = "None",
}: {
  rows: readonly T[];
  columns: { header: string; cell: (r: T) => ReactNode; className?: string }[];
  limit?: number;
  empty?: string;
}) {
  if (!rows.length) return <p className="text-sm text-muted-foreground">{empty}</p>;
  return (
    <>
      <TableScroll>
        <table className="w-full text-left text-xs">
          <thead className="border-b text-muted-foreground">
            <tr>
              {columns.map((c) => (
                <th
                  key={c.header}
                  scope="col"
                  className={`py-1.5 pr-3 font-medium ${c.className ?? ""}`}
                >
                  {c.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y">
            {rows.slice(0, limit).map((r, i) => (
              <tr key={i} className="break-inside-avoid">
                {columns.map((c) => (
                  <td key={c.header} className={`py-1.5 pr-3 align-top ${c.className ?? ""}`}>
                    {c.cell(r)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
      {rows.length > limit && (
        <p className="mt-2 text-xs text-muted-foreground">
          Showing {limit} of {formatNumber(rows.length)} rows. The CSV download contains all of
          them.
        </p>
      )}
    </>
  );
}

function money(totals: CurrencyTotals): string {
  const e = Object.entries(totals).sort((a, b) => b[1] - a[1]);
  return e.length ? e.map(([c, a]) => formatCurrency(a, c)).join(" + ") : "No cost data";
}

function byKey(rows: readonly CostRow[], currency: string, n = 10) {
  return rows
    .filter((r) => r.currency === currency)
    .sort((a, b) => b.amount - a.amount)
    .slice(0, n)
    .map((r) => ({ key: r.key, label: r.label ?? r.key, value: r.amount }));
}

const NO_RECOMMENDATIONS = "No current Azure Advisor recommendations open in your workflow.";

/** Azure Advisor records with their individual savings estimates (never summed, CBD-28a). */
function RecTable({ rows, empty }: { rows: readonly Recommendation[]; empty: string }) {
  return (
    <SimpleTable
      rows={rows}
      empty={empty}
      columns={[
        {
          header: "Recommendation",
          cell: (r) => (
            <span>
              <span className="font-medium">{r.title}</span>
              {r.externalId && (
                <span className="block text-xs break-all text-muted-foreground">
                  Azure Advisor id: {r.externalId}
                </span>
              )}
            </span>
          ),
        },
        {
          header: "Category",
          cell: (r) => (r.category ? titleCase(r.category) : "Not provided"),
        },
        {
          header: "Impact (Azure Advisor)",
          cell: (r) => (r.impact ? titleCase(r.impact) : "Not provided"),
        },
        {
          header: "Savings estimate (Azure Advisor)",
          cell: (r) => <AdvisorSavingsCell rec={r} />,
        },
        {
          header: "Solution (Azure Advisor)",
          cell: (r) => r.recommendedAction ?? "Not provided",
        },
      ]}
    />
  );
}

/** CSV columns of Advisor records: exact values as returned, one row per record. */
const ADVISOR_CSV_COLUMNS: CsvColumn<Recommendation>[] = [
  { header: "Title", value: (r) => r.title },
  { header: "Category", value: (r) => r.category ?? "Not provided" },
  { header: "Impact (Azure Advisor)", value: (r) => r.impact ?? "Not provided" },
  { header: "savingsAmount (Azure Advisor)", value: (r) => r.advisorSavingsAmount ?? "" },
  {
    header: "annualSavingsAmount (Azure Advisor)",
    value: (r) => r.advisorAnnualSavingsAmount ?? "",
  },
  { header: "Savings currency", value: (r) => r.savingsCurrency ?? "" },
  {
    header: "Savings period",
    value: (r) => (advisorSavingsValues(r).length ? SAVINGS_PERIOD_LABEL : ""),
  },
  { header: "Savings limitations", value: (r) => r.limitations ?? "" },
  { header: "Solution (Azure Advisor)", value: (r) => r.recommendedAction ?? "Not provided" },
  { header: "Azure Advisor id", value: (r) => r.externalId ?? "" },
];

// ---------------------------------------------------------------- executive
function useExecutive(p: ReportParams): Built | null {
  const forecast = useReportForecast(p);
  return withSections(useExecutiveBase(p), forecast);
}

function BudgetSection({ rows, refine }: { rows: BudgetWithStatus[]; refine: Refinement }) {
  return (
    <Section
      title="Budgets"
      note={
        isRefined(refine)
          ? "Status as of today for the current budget period. Only budgets defined on exactly this scope are shown."
          : "Status as of today for the current budget period."
      }
    >
      <SimpleTable
        rows={rows}
        empty="No active budgets."
        columns={[
          { header: "Budget", cell: (b) => b.budget.name },
          { header: "Period", cell: (b) => `${b.period.start} – ${b.period.end}` },
          {
            header: "Spent",
            cell: (b) =>
              b.status.spent != null
                ? formatCurrency(b.status.spent, b.budget.currency)
                : "No data",
          },
          {
            header: "Amount",
            cell: (b) => formatCurrency(b.budget.amount, b.budget.currency),
          },
          { header: "Status", cell: (b) => BUDGET_STATE_LABELS[b.status.state] },
        ]}
      />
    </Section>
  );
}

function useExecutiveBase(p: ReportParams): Built | null {
  const { organization } = useWorkspace();
  const clientId = p.client;
  const days = diffDays(p.to, p.from) + 1;
  const refine = refineOf(p);
  const q = useRepoQuery(["report", "executive", p], async (r) => {
    const [cur, prev, services, findings, recs, res, latest, connections, subs, scoped] =
      await Promise.all([
        r.costSummary({ from: p.from, to: p.to, groupBy: "total", ...costScope(p) }),
        r.costSummary({
          from: addDays(p.from, -days),
          to: addDays(p.from, -1),
          groupBy: "total",
          ...costScope(p),
        }),
        r.costSummary({ from: p.from, to: p.to, groupBy: "service", ...costScope(p) }),
        r.listFindings({ clientId, view: "current", statuses: ACTIVE_FINDING_STATUSES }),
        r.listRecommendations({
          clientId,
          view: "current",
          statuses: ACTIVE_RECOMMENDATION_STATUSES,
        }),
        fetchAllResources(r, resourceScope(p)),
        r.latestMetricTimes(clientId),
        r.listConnections(clientId),
        r.listSubscriptions(clientId),
        scopeResources(r, p),
      ]);
    const subConnection = refine.subscriptionId
      ? (subs.find((x) => x.id === refine.subscriptionId)?.connectionId ?? null)
      : null;
    return {
      cur,
      prev,
      services,
      findings: inReportScope(findings, p, scoped),
      recs: inReportScope(recs, p, scoped),
      res,
      latest,
      connections: connections.filter((c) => connectionInScope(c.id, refine, subConnection)),
      allConnections: connections,
      subs,
      partial: partialOf(res) ?? partialOf(scoped),
    };
  });
  const secureScores = useSecureScores(clientId);
  const budgets = useBudgetStatuses(clientId);
  if (!q.data) return notLoaded(q, "Executive summary");
  if (secureScores.isLoading || budgets.isLoading) return null;
  const d = q.data;
  const at = { now: new Date(), staleAfterHours: organization.settings.stale_after_hours };
  const sources = reportConnections(d.allConnections, d.subs, p);
  const defender = reportRead(sources, "defender", at);
  const advisor = reportRead(sources, "advisor", at);
  const inventory = reportRead(sources, "inventory", at);
  const findings =
    d.findings.length || defender.confirmed
      ? `${d.findings.length} current Defender findings open in your workflow`
      : (defender.note ?? "");
  const budgetSection = sectionOf(budgets, "Budgets", (rows) => (
    <BudgetSection rows={rows.filter((b) => budgetInScope(b.budget, refine))} refine={refine} />
  ));
  const totals = totalsByCurrency(d.cur);
  const prev = totalsByCurrency(d.prev);
  const primary = Object.keys(totals).sort((a, b) => totals[b]! - totals[a]!)[0];
  const health = summarizeHealth(
    d.res.rows,
    d.latest,
    new Date(`${p.to}T23:59:59Z`),
    organization.settings.stale_after_hours,
  );
  const topRecs = [...d.recs].sort(byImpactThenDate).slice(0, 10);
  const change = primary && prev[primary] ? compare(totals[primary]!, prev[primary]!) : null;
  // F-01: an empty or partial cost result is disclosed with the scope's cost read state.
  const costRead = costReadForScope(
    d.allConnections,
    d.subs,
    p.subscription ?? null,
    new Date(),
    organization.settings.stale_after_hours,
  );
  const costNote = costReadNote(costRead);
  return {
    partial: d.partial,
    missing: [
      ...(secureScores.data ? [] : ["Microsoft Secure Score"]),
      ...(budgetSection.missing ? [budgetSection.missing] : []),
    ],
    csv: csv(
      "executive-summary",
      Object.entries(totals).length
        ? Object.entries(totals)
        : [["", Number.NaN] as [string, number]],
      [
        { header: "Currency", value: ([c]) => c },
        {
          header: "Spend in period",
          value: ([, a]) => (Number.isNaN(a) ? "" : a.toFixed(2)),
        },
        {
          header: "Previous period",
          value: ([c]) => (prev[c] != null ? prev[c].toFixed(2) : ""),
        },
        {
          header: "Cost data",
          value: ([c]) => (c ? (costNote ?? "Complete") : costEmptyText(costRead)),
        },
      ],
    ),
    body: (
      <>
        <Section
          title="Headline"
          note="Microsoft Secure Score is shown per subscription as last read from Microsoft Defender for Cloud, not for the report period."
        >
          <Kpis
            items={[
              {
                label: "Spend in period",
                value: Object.keys(totals).length ? money(totals) : costEmptyLabel(costRead),
                hint: !Object.keys(totals).length
                  ? costEmptyText(costRead)
                  : [
                      change?.change != null
                        ? `${formatSignedPercent(change.change)} vs previous ${days} days (${primary})`
                        : "No comparable previous period",
                      costNote,
                    ]
                      .filter(Boolean)
                      .join(" · "),
              },
              {
                label: "Microsoft Secure Score",
                value: (
                  <SecureScoreList
                    scores={secureScores.data && scoresInScope(secureScores.data, p)}
                    params={p}
                    subscriptionName={(id) =>
                      d.subs.find((x) => x.id === id)?.displayName ?? "Subscription"
                    }
                    coverage={readCoverage(
                      d.connections,
                      "secure_score",
                      new Date(),
                      organization.settings.stale_after_hours,
                    )}
                  />
                ),
                hint: findings,
              },
              {
                label: "Azure Advisor recommendations",
                ...advisor.count(
                  d.recs.length,
                  `current and open in your workflow; ${
                    d.recs.filter((r) => advisorSavingsValues(r).length > 0).length
                  } with a savings estimate`,
                ),
              },
              {
                label: "Resources",
                ...inventory.count(
                  health.total,
                  health.total === health.notReported
                    ? "No Azure Resource Health data for these resources; their availability is unknown"
                    : `${health.unhealthy} unavailable · ${health.warning} degraded of ${formatNumber(health.total - health.notReported)} with Azure Resource Health data; ${formatNumber(health.notReported)} without`,
                ),
              },
            ]}
          />
        </Section>
        {primary && (
          <Section title={`Top services (${primary})`}>
            <BarList
              items={byKey(d.services, primary, 6)}
              format={(v) => formatCurrency(v, primary)}
            />
          </Section>
        )}
        {budgetSection.node}
        <Section title="Current Microsoft Defender findings by Microsoft severity">
          {d.findings.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {defender.empty("No current findings open in your workflow.")}
            </p>
          ) : (
            <>
              <div className="flex flex-wrap gap-3 text-sm">
                {DEFENDER_SEVERITIES.map((s) => (
                  <span key={s ?? "none"} className="flex items-center gap-1.5">
                    <SeverityBadge severity={s} />{" "}
                    {d.findings.filter((f) => f.severity === s).length}
                  </span>
                ))}
              </div>
              {defender.note && (
                <p className="mt-2 text-xs text-muted-foreground">{defender.note}</p>
              )}
            </>
          )}
        </Section>
        <Section
          title="Azure Advisor recommendations by impact"
          note={`Highest Advisor impact first. Each savings estimate is shown on its own, never added together. ${ADVISOR_SAVINGS_LIMITATIONS}`}
        >
          <RecTable rows={topRecs} empty={advisor.empty(NO_RECOMMENDATIONS)} />
        </Section>
        <Section title="Connections">
          <SimpleTable
            rows={d.connections}
            columns={[
              { header: "Connection", cell: (c) => c.displayName },
              { header: "Status", cell: (c) => titleCase(c.status) },
              {
                header: "Last successful sync",
                cell: (c) => formatDate(c.lastSuccessfulSyncAt, { time: true }),
              },
              { header: "Note", cell: (c) => connectionStatusMessage(c) ?? "" },
            ]}
          />
        </Section>
      </>
    ),
  };
}

// ---------------------------------------------------------------- infrastructure
function useInfrastructure(p: ReportParams): Built | null {
  const { organization } = useWorkspace();
  const now = useNow();
  const q = useRepoQuery(["report", "infra", p], async (r) => {
    const [res, subs, envs, projects, connections] = await Promise.all([
      fetchAllResources(r, resourceScope(p)),
      r.listSubscriptions(p.client),
      r.listEnvironments(),
      r.listProjects(p.client),
      r.listConnections(p.client),
    ]);
    return { res, subs, envs, projects, connections };
  });
  if (!q.data) return notLoaded(q, "Client infrastructure");
  const inventory = reportRead(reportConnections(q.data.connections, q.data.subs, p), "inventory", {
    now,
    staleAfterHours: organization.settings.stale_after_hours,
  });
  const { res } = q.data;
  const subs = p.subscription ? q.data.subs.filter((x) => x.id === p.subscription) : q.data.subs;
  const env = new Map(q.data.envs.map((e) => [e.id, e.name]));
  const proj = new Map(q.data.projects.map((x) => [x.id, x.name]));
  const count = (f: (r: Resource) => string | null | undefined) => {
    const m = new Map<string, number>();
    for (const r of res.rows) {
      const k = f(r) ?? "(none)";
      m.set(k, (m.get(k) ?? 0) + 1);
    }
    return [...m].sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ key: k, label: k, value: v }));
  };
  const envOf = (r: Resource) => (r.environmentId ? env.get(r.environmentId) : "Unassigned");
  const projOf = (r: Resource) => (r.projectId ? proj.get(r.projectId) : "Unassigned");
  return {
    partial: partialOf(res),
    csv: csvOfSource(
      "infrastructure",
      res.rows,
      [
        { header: "Name", value: (r) => r.name },
        { header: "Type", value: (r) => r.providerType },
        { header: "Category", value: (r) => r.category },
        { header: "Resource group", value: (r) => r.resourceGroup ?? "" },
        { header: "Region", value: (r) => r.region ?? "" },
        { header: "SKU", value: (r) => r.sku ?? "" },
        { header: "Environment", value: (r) => envOf(r) ?? "" },
        { header: "Project", value: (r) => projOf(r) ?? "" },
        { header: "Health (Azure Resource Health)", value: (r) => healthLabel(r) },
        { header: "Resource ID", value: (r) => r.externalId },
      ],
      inventory,
    ),
    body: (
      <>
        {res.total === 0 && !inventory.confirmed ? (
          <Section title="Overview">
            <p className="text-sm text-muted-foreground">{inventory.note}</p>
          </Section>
        ) : (
          <>
            <Section title="Overview" note={inventory.note ?? undefined}>
              <Kpis
                items={[
                  { label: "Resources", value: formatNumber(res.total) },
                  { label: "Subscriptions", value: formatNumber(subs.length) },
                  {
                    label: "Regions",
                    value: formatNumber(new Set(res.rows.map((r) => r.region)).size),
                  },
                  {
                    label: "Resource groups",
                    value: formatNumber(
                      new Set(res.rows.map((r) => r.resourceGroup?.toLowerCase())).size,
                    ),
                  },
                ]}
              />
            </Section>
            <div className="grid gap-x-8 sm:grid-cols-2">
              <Section title="By category">
                <BarList items={count((r) => CATEGORY_LABELS[r.category])} format={formatNumber} />
              </Section>
              <Section title="By region">
                <BarList items={count((r) => r.region)} format={formatNumber} colorIndex={1} />
              </Section>
              <Section title="By environment">
                <BarList items={count(envOf)} format={formatNumber} colorIndex={2} />
              </Section>
              <Section title="By project">
                <BarList items={count(projOf)} format={formatNumber} colorIndex={3} />
              </Section>
            </div>
          </>
        )}
        <Section title="Subscriptions">
          <SimpleTable
            rows={subs}
            columns={[
              { header: "Name", cell: (s) => s.displayName },
              { header: "Subscription ID", cell: (s) => <code>{s.externalId}</code> },
              { header: "State", cell: (s) => s.state ?? "—" },
              { header: "Synced", cell: (s) => (s.isSelected ? "Yes" : "Excluded") },
            ]}
          />
        </Section>
        <Section title="Resources">
          <SimpleTable
            rows={[...res.rows].sort((a, b) => a.name.localeCompare(b.name))}
            empty={inventory.empty("None")}
            columns={[
              { header: "Name", cell: (r) => r.name },
              { header: "Type", cell: (r) => typeLabel(r.providerType, r.kind) },
              { header: "Resource group", cell: (r) => r.resourceGroup ?? "—" },
              { header: "Region", cell: (r) => r.region ?? "—" },
              { header: "Environment", cell: (r) => envOf(r) ?? "—" },
            ]}
          />
        </Section>
      </>
    ),
  };
}

// ---------------------------------------------------------------- costs
function useCostReport(p: ReportParams): Built | null {
  const forecast = useReportForecast(p);
  return withSections(useCostReportBase(p), forecast);
}

function useCostReportBase(p: ReportParams): Built | null {
  const { organization } = useWorkspace();
  const clientId = p.client;
  const q = useRepoQuery(["report", "costs", p], async (r) => {
    const g = (groupBy: CostGroupBy) =>
      r.costSummary({ from: p.from, to: p.to, groupBy, ...costScope(p) });
    const [day, service, subscription, rg, resource, subscriptions, connections] =
      await Promise.all([
        g("day"),
        g("service"),
        g("subscription"),
        g("resource_group"),
        g("resource"),
        r.listSubscriptions(clientId),
        r.listConnections(clientId),
      ]);
    return {
      day,
      service,
      subscription,
      rg,
      resource,
      subscriptions,
      connections,
      coverage: costCoverage(subscriptions, p.subscription ?? null),
    };
  });
  if (!q.data) return notLoaded(q, "Spend");
  const d = q.data;
  const totals = totalsByCurrency(d.day);
  const currencies = Object.keys(totals).sort((a, b) => totals[b]! - totals[a]!);
  // F-01: the cost read state of the report scope.
  const costRead = costReadForScope(
    d.connections,
    d.subscriptions,
    p.subscription ?? null,
    new Date(),
    organization.settings.stale_after_hours,
  );
  const costNote = costReadNote(costRead);
  return {
    partial: currencies.length > 0 ? costNote : null,
    csv: csv("costs-by-resource", d.resource.length ? d.resource : [null], [
      { header: "Resource", value: (r) => (r ? (r.label ?? r.key) : "") },
      { header: "Currency", value: (r) => r?.currency ?? "" },
      { header: "Amount", value: (r) => (r ? r.amount.toFixed(2) : "") },
      {
        header: "Cost data",
        value: (r) => (r ? (costNote ?? "Complete") : costEmptyText(costRead)),
      },
    ]),
    body:
      currencies.length === 0 ? (
        <Section title="Spend">
          <p className="text-sm text-muted-foreground" data-testid="cost-empty">
            {costEmptyLabel(costRead)}: {asSentence(costEmptyText(costRead))}
          </p>
        </Section>
      ) : (
        <>
          <Section
            title="Spend in period"
            note={`Currencies are reported separately and never converted.${costNote ? ` ${asSentence(costNote)}` : ""}`}
          >
            <Kpis
              items={currencies.map((c) => ({ label: c, value: formatCurrency(totals[c]!, c) }))}
            />
          </Section>
          {currencies.map((c) => (
            <div key={c}>
              <Section title={`Daily spend (${c})`}>
                <TimeSeriesChart
                  kind="bar"
                  height={200}
                  data={denseDailySeries(d.day, c, p.from, p.to, d.coverage).map((x) => ({
                    date: x.date,
                    amount: x.amount,
                  }))}
                  series={[{ key: "amount", label: `Spend (${c})` }]}
                  format={(v) => formatCurrency(v, c)}
                  summary={`Daily ${c} spend from ${p.from} to ${p.to}, total ${formatCurrency(totals[c]!, c)}.`}
                />
              </Section>
              <div className="grid gap-x-8 sm:grid-cols-2">
                <Section title={`By service (${c})`}>
                  <BarList items={byKey(d.service, c)} format={(v) => formatCurrency(v, c)} />
                </Section>
                <Section title={`By subscription (${c})`}>
                  <BarList
                    items={byKey(d.subscription, c)}
                    format={(v) => formatCurrency(v, c)}
                    colorIndex={1}
                  />
                </Section>
                <Section title={`By resource group (${c})`}>
                  <BarList
                    items={byKey(d.rg, c)}
                    format={(v) => formatCurrency(v, c)}
                    colorIndex={2}
                  />
                </Section>
                <Section title={`Top resources (${c})`}>
                  <BarList
                    items={byKey(d.resource, c)}
                    format={(v) => formatCurrency(v, c)}
                    colorIndex={3}
                  />
                </Section>
              </div>
            </div>
          ))}
        </>
      ),
  };
}

// ---------------------------------------------------------------- security
function useSecurity(p: ReportParams): Built | null {
  const title = "Defender plans and access (Microsoft)";
  const records = sectionOf(
    useReportRecords(p, ["defender_plan", "role_assignment"], false),
    title,
    (data) => (
      <RecordCounts
        title={title}
        note="Defender for Cloud plan settings per subscription (configuration, not protection) and Azure role assignments by principal id (not effective access)."
        data={data}
        counts={SECURITY_COUNTS}
      />
    ),
  );
  return withSections(useSecurityBase(p), records);
}

function useSecurityBase(p: ReportParams): Built | null {
  const { organization } = useWorkspace();
  const q = useRepoQuery(["report", "security", p], async (r) => {
    const [findings, scoped, subs, connections] = await Promise.all([
      r.listFindings({ clientId: p.client, view: "current", statuses: ACTIVE_FINDING_STATUSES }),
      scopeResources(r, p),
      r.listSubscriptions(p.client),
      r.listConnections(p.client),
    ]);
    const refine = refineOf(p);
    const subConnection = refine.subscriptionId
      ? (subs.find((x) => x.id === refine.subscriptionId)?.connectionId ?? null)
      : null;
    return {
      rows: inReportScope(findings, p, scoped),
      partial: partialOf(scoped),
      subs,
      sources: reportConnections(connections, subs, p),
      connections: connections.filter((c) => connectionInScope(c.id, refine, subConnection)),
    };
  });
  const secureScores = useSecureScores(p.client);
  if (!q.data) return notLoaded(q, "Microsoft security");
  if (secureScores.isLoading) return null;
  const defender = reportRead(q.data.sources, "defender", {
    now: new Date(),
    staleAfterHours: organization.settings.stale_after_hours,
  });
  const rows = [...q.data.rows].sort(
    (a, b) => severityRank(a) - severityRank(b) || a.title.localeCompare(b.title),
  );
  const subs = q.data.subs;
  return {
    partial: q.data.partial,
    csv: csvOfSource(
      "security-findings",
      rows,
      [
        { header: "Severity (Microsoft)", value: (f) => f.severity ?? "Not provided" },
        { header: "Title", value: (f) => f.title },
        { header: "Microsoft state", value: () => "Unhealthy" },
        { header: "Workflow status", value: (f) => f.status },
        { header: "Source", value: () => "Microsoft Defender for Cloud" },
        { header: "Microsoft identity", value: (f) => f.providerIdentity ?? "" },
        { header: "Remediation (Microsoft)", value: (f) => f.remediation ?? "" },
        { header: "First seen", value: (f) => f.firstDetectedAt },
      ],
      defender,
    ),
    missing: secureScores.data ? [] : ["Microsoft Secure Score"],
    body: (
      <>
        <Section
          title="Microsoft security"
          note="Microsoft Secure Score per subscription as last read from Microsoft Defender for Cloud (not for the report period), and current Defender for Cloud assessments still open in your workflow."
        >
          <Kpis
            items={[
              {
                label: "Microsoft Secure Score",
                value: (
                  <SecureScoreList
                    scores={secureScores.data && scoresInScope(secureScores.data, p)}
                    params={p}
                    subscriptionName={(id) =>
                      subs.find((x) => x.id === id)?.displayName ?? "Subscription"
                    }
                    coverage={readCoverage(
                      q.data.connections,
                      "secure_score",
                      new Date(),
                      organization.settings.stale_after_hours,
                    )}
                  />
                ),
              },
              ...DEFENDER_SEVERITIES.map((s) => ({
                label: s ? `${titleCase(s)} severity (Microsoft)` : "Severity not provided",
                value: defender.count(rows.filter((f) => f.severity === s).length, "").value,
              })),
            ]}
          />
          {defender.note && <p className="mt-2 text-xs text-muted-foreground">{defender.note}</p>}
        </Section>
        <Section title="Current Defender for Cloud findings open in your workflow">
          <SimpleTable
            rows={rows}
            empty={defender.empty("No current findings open in your workflow.")}
            columns={[
              {
                header: "Severity (Microsoft)",
                cell: (f) => <SeverityBadge severity={f.severity} />,
              },
              { header: "Assessment", cell: (f) => <span className="font-medium">{f.title}</span> },
              { header: "Workflow", cell: (f) => titleCase(f.status) },
              { header: "Remediation (Microsoft)", cell: (f) => f.remediation ?? "Not provided" },
              {
                header: "First seen",
                cell: (f) => formatDate(f.firstDetectedAt),
                className: "whitespace-nowrap",
              },
            ]}
          />
        </Section>
      </>
    ),
  };
}

// ---------------------------------------------------------------- health
function useHealth(p: ReportParams): Built | null {
  const title = "Alerts, backup, updates and maintenance (Microsoft)";
  const records = sectionOf(
    useReportRecords(p, ["backup_job", "patch_assessment", "maintenance_update"], true),
    title,
    (data) => (
      <RecordCounts
        title={title}
        note="Counts of records as Microsoft returned them in the latest read. A missing record does not mean protected, up to date or unaffected."
        data={data}
        counts={HEALTH_COUNTS}
      />
    ),
  );
  return withSections(useHealthBase(p), records);
}

function useHealthBase(p: ReportParams): Built | null {
  const { organization } = useWorkspace();
  const now = useNow();
  const q = useRepoQuery(["report", "health", p], async (r) => {
    const [res, latest, events, scoped, connections, subs] = await Promise.all([
      fetchAllResources(r, resourceScope(p)),
      r.latestMetricTimes(p.client),
      r.listHealthEvents({ clientId: p.client, limit: 500 }),
      scopeResources(r, p),
      r.listConnections(p.client),
      r.listSubscriptions(p.client),
    ]);
    return {
      res,
      latest,
      events: inReportScope(events, p, scoped),
      scoped,
      sources: reportConnections(connections, subs, p),
    };
  });
  if (!q.data) return notLoaded(q, "Current availability");
  const { res, latest } = q.data;
  // F-03: the same metric-arrival definition and threshold as Monitoring, judged at the end of
  // the period (or now, for a period that has not ended).
  const staleHours = organization.settings.stale_after_hours;
  const asOf = new Date(Math.min(Date.parse(`${p.to}T23:59:59Z`), now.getTime()));
  const s = summarizeHealth(res.rows, latest, asOf, staleHours);
  const arrival = metricArrivalSummary(res.rows, latest, asOf, staleHours);
  const reported = s.total - s.notReported;
  const events = q.data.events.filter((e) => overlapsPeriod(e, p.from, p.to));
  const gaps = arrival.gaps;
  const at = { now, staleAfterHours: staleHours };
  const inventory = reportRead(q.data.sources, "inventory", at);
  const resourceHealth = reportRead(q.data.sources, "resource_health", at);
  const serviceHealth = reportRead(q.data.sources, "service_health", at);
  // Resource Health returned nothing at all: "0 unavailable" would read as "all available".
  const availability = (n: number) => (reported ? formatNumber(n) : "No data");
  return {
    partial: partialOf(res) ?? partialOf(q.data.scoped),
    csv: csv("resource-health", res.rows, [
      { header: "Resource", value: (r) => r.name },
      { header: "Type", value: (r) => r.providerType },
      { header: "Health (Azure Resource Health)", value: (r) => healthLabel(r) },
      { header: "Latest metric", value: (r) => latest.get(r.id) ?? "" },
      {
        header: "Metric points",
        value: (r) => {
          const a = metricArrival(r, latest.get(r.id), asOf, staleHours);
          if (a.state === "excluded") return "Not expected";
          return `${METRIC_ARRIVAL_LABELS[a.state]}${a.incomplete ? " (latest read incomplete)" : ""}`;
        },
      },
    ]),
    body: (
      <>
        <Section
          title="Current availability"
          note={`Azure Resource Health availability as of the latest sync, for ${formatNumber(reported)} of ${formatNumber(s.total)} resources with Resource Health data. Resources it returned no status for are counted separately, never as available.`}
        >
          <Kpis
            items={[
              {
                label: "Available",
                value: availability(s.healthy),
                hint: `of ${formatNumber(reported)} reported`,
              },
              {
                label: "Degraded",
                value: availability(s.warning),
                hint: `of ${formatNumber(reported)} reported`,
              },
              {
                label: "Unavailable",
                value: availability(s.unhealthy),
                hint: `of ${formatNumber(reported)} reported`,
              },
              {
                label: "No Resource Health data",
                ...inventory.count(s.notReported, `${s.unknown} unknown`),
              },
            ]}
          />
          {resourceHealth.note && (
            <p className="mt-2 text-xs text-muted-foreground">{resourceHealth.note}</p>
          )}
        </Section>
        <Section title="Health events in period">
          <SimpleTable
            rows={events}
            empty={
              resourceHealth.confirmed && serviceHealth.confirmed
                ? "No health events in this period."
                : `No event of this period is stored, but not every health source was read completely. This does not mean that there were no incidents. ${[resourceHealth.note, serviceHealth.note].filter(Boolean).join(" ")}`
            }
            columns={[
              { header: "Event", cell: (e) => <span className="font-medium">{e.title}</span> },
              {
                header: "State",
                cell: (e) =>
                  e.source === "service_health" ? serviceWindowLabel(e) : titleCase(e.healthState),
              },
              {
                header: "Started",
                cell: (e) => formatDate(e.startedAt, { time: true }),
                className: "whitespace-nowrap",
              },
              {
                header: "End time",
                cell: (e) =>
                  e.resolvedAt
                    ? formatDate(e.resolvedAt, { time: true })
                    : eventClosed(e)
                      ? "Unavailable"
                      : "Ongoing",
                className: "whitespace-nowrap",
              },
              { header: "Summary", cell: (e) => e.summary ?? "" },
            ]}
          />
        </Section>
        <Section
          title="Without recent metric points"
          note={`${formatNumber(gaps.length)} of ${formatNumber(arrival.eligible)} resources CloudLedger reads platform metrics for: ${metricArrivalHint(arrival, staleHours)}. Missing or stale metrics say nothing about a resource's health.`}
        >
          <SimpleTable
            rows={gaps}
            empty={METRIC_ARRIVAL_EMPTY}
            columns={[
              { header: "Resource", cell: (g) => g.resource.name },
              { header: "Type", cell: (g) => typeLabel(g.resource.providerType, g.resource.kind) },
              { header: "Status", cell: (g) => g.resource.status ?? "—" },
              {
                header: "Metric points",
                cell: (g) =>
                  `${g.arrival.state === "excluded" ? "" : METRIC_ARRIVAL_LABELS[g.arrival.state]}${g.arrival.latestAt ? ` (newest ${formatDate(g.arrival.latestAt, { time: true })})` : ""}`,
              },
            ]}
          />
        </Section>
      </>
    ),
  };
}

// ---------------------------------------------------------------- changes
function useChanges(p: ReportParams): Built | null {
  const azure = useReportAzureChanges(p);
  return withSections(useChangesBase(p), azure);
}

function useChangesBase(p: ReportParams): Built | null {
  const { organization } = useWorkspace();
  const now = useNow();
  const q = useRepoQuery(["report", "changes", p], async (r) => {
    const rows: Change[] = [];
    let total = 0;
    for (let page = 1; page <= 10; page++) {
      const res = await r.listChanges({
        clientId: p.client,
        scope: refineOf(p),
        from: p.from,
        to: p.to,
        page,
        pageSize: 200,
      });
      total = res.total;
      rows.push(...res.rows);
      if (rows.length >= res.total || res.rows.length === 0) break;
    }
    const [connections, subs] = await Promise.all([
      r.listConnections(p.client),
      r.listSubscriptions(p.client),
    ]);
    return { rows, total, sources: reportConnections(connections, subs, p) };
  });
  if (!q.data) return notLoaded(q, "Changes detected by CloudLedger");
  // Changes come from comparing inventory snapshots: without a read there is nothing to compare.
  const inventory = reportRead(q.data.sources, "inventory", {
    now,
    staleAfterHours: organization.settings.stale_after_hours,
  });
  const none = inventory.empty("No changes detected in this period.");
  const { rows, total } = q.data;
  const counts = new Map<Change["changeType"], number>();
  for (const c of rows) counts.set(c.changeType, (counts.get(c.changeType) ?? 0) + 1);
  return {
    csv: csvOfSource(
      "changes",
      rows,
      [
        { header: "Detected", value: (c) => c.detectedAt },
        { header: "Resource", value: (c) => c.resourceName },
        { header: "Type", value: (c) => c.changeType },
        { header: "Summary", value: (c) => c.summary },
        { header: "Actor", value: (c) => c.actor ?? "" },
        { header: "Source", value: (c) => c.source },
      ],
      inventory,
    ),
    body: (
      <>
        <Section
          title="Changes detected by CloudLedger"
          note="From comparing inventory snapshots of successive reads."
        >
          <BarList
            items={[...counts]
              .sort((a, b) => b[1] - a[1])
              .map(([k, v]) => ({ key: k, label: CHANGE_TYPE_LABELS[k], value: v }))}
            format={formatNumber}
            emptyLabel={none}
          />
          {total > rows.length && (
            <p className="mt-2 text-xs text-warning">
              Only the {formatNumber(rows.length)} most recent of {formatNumber(total)} changes are
              included.
            </p>
          )}
        </Section>
        <Section title="Changes">
          <SimpleTable
            rows={rows}
            empty={none}
            columns={[
              {
                header: "Detected",
                cell: (c) => formatDate(c.detectedAt, { time: true }),
                className: "whitespace-nowrap",
              },
              { header: "Resource", cell: (c) => c.resourceName },
              { header: "Type", cell: (c) => CHANGE_TYPE_LABELS[c.changeType] },
              { header: "Summary", cell: (c) => c.summary },
              { header: "Actor", cell: (c) => c.actor ?? "Not reported" },
            ]}
          />
        </Section>
      </>
    ),
  };
}

// ---------------------------------------------------------------- optimization
function useOptimization(p: ReportParams): Built | null {
  const { organization } = useWorkspace();
  const now = useNow();
  const q = useRepoQuery(["report", "optimization", p], async (r) => {
    const [recs, scoped, connections, subs] = await Promise.all([
      r.listRecommendations({
        clientId: p.client,
        view: "current",
        statuses: ACTIVE_RECOMMENDATION_STATUSES,
      }),
      scopeResources(r, p),
      r.listConnections(p.client),
      r.listSubscriptions(p.client),
    ]);
    return {
      rows: inReportScope(recs, p, scoped),
      partial: partialOf(scoped),
      sources: reportConnections(connections, subs, p),
    };
  });
  if (!q.data) return notLoaded(q, "Azure Advisor recommendations");
  const advisor = reportRead(q.data.sources, "advisor", {
    now,
    staleAfterHours: organization.settings.stale_after_hours,
  });
  const rows = [...q.data.rows].sort(byImpactThenDate);
  return {
    partial: q.data.partial,
    csv: csvOfSource("recommendations", rows, ADVISOR_CSV_COLUMNS, advisor),
    body: (
      <>
        <Section
          title="Summary"
          note="Azure Advisor recommendations as Microsoft returns them. Savings estimates are shown per recommendation, with the field name and currency Microsoft returned, and never added together: Microsoft states that Advisor estimates use overlapping datasets."
        >
          <CapabilityReadState capability="advisor" provider="Azure Advisor" clientId={p.client} />
          <Kpis
            items={[
              {
                label: "Current, open in your workflow",
                value: advisor.count(rows.length, "").value,
              },
              {
                label: "With a savings estimate",
                value: advisor.count(
                  rows.filter((r) => advisorSavingsValues(r).length > 0).length,
                  "",
                ).value,
              },
              {
                label: "High impact (Azure Advisor)",
                value: advisor.count(rows.filter((r) => r.impact === "high").length, "").value,
              },
              {
                label: "Impact not provided",
                value: advisor.count(rows.filter((r) => r.impact === null).length, "").value,
              },
            ]}
          />
        </Section>
        <Section title="Azure Advisor recommendations" note={ADVISOR_SAVINGS_LIMITATIONS}>
          <RecTable rows={rows} empty={advisor.empty(NO_RECOMMENDATIONS)} />
        </Section>
      </>
    ),
  };
}

const IMPACT_ORDER = { critical: 0, high: 1, medium: 2, low: 3 } as const;
function byImpactThenDate(a: Recommendation, b: Recommendation) {
  return (
    (a.impact ? IMPACT_ORDER[a.impact] : 4) - (b.impact ? IMPACT_ORDER[b.impact] : 4) ||
    b.firstDetectedAt.localeCompare(a.firstDetectedAt)
  );
}

// ---------------------------------------------------------------- governance
function useGovernanceReport(p: ReportParams): Built | null {
  const title = "Azure Policy and management locks (Microsoft)";
  const records = sectionOf(
    useReportRecords(p, ["policy_assignment", "policy_state", "lock"], false),
    title,
    (data) => (
      <RecordCounts
        title={title}
        note="Azure Policy compliance records and management locks as Microsoft returned them; no compliance percentage is computed."
        data={data}
        counts={GOVERNANCE_COUNTS}
      />
    ),
  );
  return withSections(useGovernanceReportBase(p), records);
}

function useGovernanceReportBase(p: ReportParams): Built | null {
  const { organization } = useWorkspace();
  const now = useNow();
  const q = useRepoQuery(["report", "governance", p], async (r) => {
    const [res, policies, clients, budgets, connections, subs] = await Promise.all([
      fetchAllResources(r, resourceScope(p)),
      r.listPolicies(),
      r.listClients(),
      r.listBudgets(p.client),
      r.listConnections(p.client),
      r.listSubscriptions(p.client),
    ]);
    return {
      sources: reportConnections(connections, subs, p),
      summary: summarizeGovernance({
        resources: res.rows,
        policies,
        clients: p.client ? clients.filter((c) => c.id === p.client) : clients,
        budgets,
      }),
      partial: partialOf(res),
    };
  });
  if (!q.data) return notLoaded(q, "Governance");
  const s = q.data.summary;
  const inventory = reportRead(q.data.sources, "inventory", {
    now,
    staleAfterHours: organization.settings.stale_after_hours,
  });
  const pct = (n: number) => (s.totalResources ? formatPercent(n / s.totalResources) : "—");
  return {
    partial: q.data.partial,
    csv: csvOfSource(
      "governance-missing-tags",
      s.missingTagResources,
      [
        { header: "Resource", value: (x) => x.resource.name },
        { header: "Type", value: (x) => x.resource.providerType },
        { header: "Resource group", value: (x) => x.resource.resourceGroup ?? "" },
        { header: "Missing tags", value: (x) => x.missing.join("; ") },
      ],
      inventory,
    ),
    body: (
      <>
        <Section title="Summary" note={inventory.note ?? undefined}>
          <Kpis
            items={[
              { label: "Fully tagged", value: pct(s.fullyTagged) },
              { label: "Environment assigned", value: pct(s.environmentClassified) },
              {
                label: "Clients with a budget",
                value: `${s.clientsWithBudget} of ${s.totalClients}`,
              },
            ]}
          />
        </Section>
        <Section title="Required tag coverage">
          <BarList
            items={s.tagCoverage.map((t) => ({
              key: t.tag,
              label: t.tag,
              value: t.ratio * 100,
              hint: `${t.covered}/${t.total}`,
            }))}
            format={(v) => `${Math.round(v)}%`}
            emptyLabel={tagCoverageEmptyLabel(s)}
          />
        </Section>
        <Section title="Resources missing required tags">
          <SimpleTable
            rows={s.missingTagResources}
            empty={inventory.empty(missingTagsEmptyLabel(s))}
            columns={[
              { header: "Resource", cell: (x) => x.resource.name },
              { header: "Type", cell: (x) => typeLabel(x.resource.providerType, x.resource.kind) },
              { header: "Resource group", cell: (x) => x.resource.resourceGroup ?? "—" },
              { header: "Missing", cell: (x) => x.missing.join(", ") },
            ]}
          />
        </Section>
      </>
    ),
  };
}

const BUILDERS: Record<ReportType, (p: ReportParams) => Built | null> = {
  executive: useExecutive,
  client_infrastructure: useInfrastructure,
  monthly_cost: useCostReport,
  security_posture: useSecurity,
  operational_health: useHealth,
  infrastructure_changes: useChanges,
  optimization: useOptimization,
  governance: useGovernanceReport,
};

/**
 * Renders one report. The parent keys this component by report type, so each mounted
 * instance always calls the same builder hook.
 */
export function ReportBody({
  params,
  toolbar,
}: {
  params: ReportParams;
  /** `ready` is false while a section is still loading. */
  toolbar: (csv: ReportCsv | null, ready: boolean) => ReactNode;
}) {
  const built = BUILDERS[params.type](params);
  return (
    <>
      {toolbar(
        built?.csv ? { ...built.csv, partial: built.partial ?? null } : null,
        built !== null && !built.pending,
      )}
      {built ? (
        <>
          <TruncationNotice notice={built.partial} />
          <TruncationNotice notice={missingNotice(built.missing)} />
          <div className="grid gap-6">{built.body}</div>
        </>
      ) : (
        <LoadingBlock rows={10} />
      )}
    </>
  );
}

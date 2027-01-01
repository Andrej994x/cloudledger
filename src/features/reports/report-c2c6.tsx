"use client";

import { TimeSeriesChart } from "@/components/shared/charts";
import { fetchAllResources } from "@/lib/data/fetch-all";
import { useRepoQuery } from "@/lib/data/hooks";
import { useNow } from "@/lib/data/use-now";
import { useWorkspace } from "@/lib/data/workspace-context";
import { isRefined, type Refinement } from "@/lib/data/scope-context";
import { resourceScopeQuery } from "@/features/shared/scope-filter";
import { toISODate } from "@/lib/domain/dates";
import { forecastDaily, monthEnd, summarizeForecast } from "@/lib/domain/forecast";
import { formatCurrency, formatDate, formatNumber } from "@/lib/domain/format";
import type {
  Capability,
  Connection,
  ForecastPoint,
  MonitorAlert,
  ProviderRecord,
  ProviderRecordSource,
} from "@/lib/domain/types";
import { cn } from "@/lib/utils";
import {
  reportConnections,
  reportRead,
  Section,
  sectionOf,
  type Extra,
  type ReportRead,
} from "./report-parts";
import type { ReportParams } from "./report-types";

/**
 * C2–C6 report sections: Microsoft's forecast and Microsoft records in the report's scope,
 * attributed and with read state; counts are of records as returned, never percentages or
 * verdicts. A source that was not read says so instead of showing zero.
 */

type RecordScope = Pick<ReportParams, "client" | "subscription" | "project" | "environment">;

function refineOf(p: RecordScope): Refinement {
  return {
    subscriptionId: p.subscription ?? null,
    projectId: p.project ?? null,
    environmentId: p.environment ?? null,
  };
}

/** How reads are judged: now, with the organization's staleness threshold. */
function useReadAt() {
  const { organization } = useWorkspace();
  const now = useNow();
  return { now, staleAfterHours: organization.settings.stale_after_hours };
}

/** Microsoft's forecast for the rest of the current month (cost and executive reports). */
export function useReportForecast(p: ReportParams): Extra {
  const q = useRepoQuery(["report", "forecast", p.client], async (r) => ({
    points: await r.listCostForecast(p.client),
    connections: await r.listConnections(p.client),
    subscriptions: await r.listSubscriptions(p.client),
  }));
  const at = useReadAt();
  const refine = refineOf(p);
  if (refine.projectId || refine.environmentId)
    return {
      node: (
        <Section title="Forecast (Microsoft)">
          <p className="text-sm text-muted-foreground">
            Not available in this scope: Microsoft forecasts per subscription.
          </p>
        </Section>
      ),
      pending: false,
      missing: null,
    };
  return sectionOf(q, "Forecast (Microsoft)", (data) => (
    <Forecast
      points={data.points}
      read={reportRead(
        reportConnections(data.connections, data.subscriptions, p),
        "cost_forecast",
        at,
      )}
      subscription={refine.subscriptionId}
    />
  ));
}

function Forecast({
  points,
  read,
  subscription,
}: {
  points: ForecastPoint[];
  read: ReportRead;
  subscription: string | null;
}) {
  const today = toISODate(new Date());
  const range = { from: today, to: monthEnd(today) };
  const subs = subscription ? new Set([subscription]) : null;
  const s = summarizeForecast(points, range, subs);
  const currencies = Object.keys(s.totals).sort();
  return (
    <Section
      title="Forecast for the rest of this month (Microsoft)"
      note="Microsoft Cost Management forecast, actual cost excluded; shown apart from spend and never added to it. Currencies are not converted."
    >
      {currencies.length === 0 ? (
        <p className="text-sm text-muted-foreground" data-testid="report-forecast-empty">
          {read.empty("Microsoft returned no forecast for this scope.")}
        </p>
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {currencies.map((c) => (
              <div key={c} className="rounded-md border p-3">
                <dt className="text-xs text-muted-foreground">
                  {c}, {formatDate(s.firstDay)}–{formatDate(s.lastDay)}
                </dt>
                <dd className="mt-1 text-lg font-semibold tabular-nums">
                  {formatCurrency(s.totals[c]!, c)}
                </dd>
              </div>
            ))}
          </dl>
          {currencies.map((c) => (
            <div key={c} className="mt-3">
              <TimeSeriesChart
                kind="line"
                height={160}
                data={forecastDaily(points, c, subs).filter(
                  (x) => x.date >= range.from && x.date <= range.to,
                )}
                series={[{ key: "amount", label: `Microsoft forecast (${c})`, color: 3 }]}
                format={(v) => formatCurrency(v, c)}
                summary={`Microsoft's daily forecast in ${c} from ${range.from} to ${range.to}.`}
              />
            </div>
          ))}
          <p className="mt-2 text-xs text-muted-foreground">
            Forecast returned for {s.subscriptions} subscription{s.subscriptions === 1 ? "" : "s"};
            read {formatDate(s.retrievedAt, { time: true })}.{read.note ? ` ${read.note}` : ""}
          </p>
        </>
      )}
    </Section>
  );
}

/** Microsoft records and alerts in the report's scope (resource-level ones by resource in a project or environment scope). */
export function useReportRecords(
  p: RecordScope,
  sources: readonly ProviderRecordSource[],
  withAlerts = false,
) {
  return useRepoQuery(["report", "records", p, sources, withAlerts], async (r) => {
    const refine = refineOf(p);
    const [records, alerts, connections, subscriptions, scoped] = await Promise.all([
      r.listProviderRecords({
        clientId: p.client,
        subscriptionId: refine.subscriptionId,
        sources,
        view: "current",
      }),
      withAlerts
        ? r.listMonitorAlerts({ clientId: p.client, view: "current" })
        : Promise.resolve([] as MonitorAlert[]),
      r.listConnections(p.client),
      r.listSubscriptions(p.client),
      refine.projectId || refine.environmentId
        ? fetchAllResources(r, {
            clientId: p.client,
            includeDeleted: true,
            ...resourceScopeQuery(refine),
          })
        : Promise.resolve(null),
    ]);
    const keys = scoped ? new Set(scoped.rows.map((x) => x.externalId.toLowerCase())) : null;
    const keep = (k: string | null) => !keys || (k !== null && keys.has(k));
    return {
      records: records.filter((x) => keep(x.resourceKey)),
      alerts: alerts.filter(
        (a) =>
          (!refine.subscriptionId || a.subscriptionId === refine.subscriptionId) &&
          keep(a.targetResourceKey),
      ),
      connections: reportConnections(connections, subscriptions, p),
      refined: isRefined(refine),
      truncated: scoped?.truncated ?? false,
    };
  });
}

export type Count = {
  label: string;
  source: ProviderRecordSource | "alert";
  cap: Capability;
  count: (rows: ProviderRecord[], alerts: MonitorAlert[]) => number;
  hint: string;
};

/** Count tiles; a source that was never read completely shows why instead of a zero. */
export function RecordCounts({
  title,
  note,
  data,
  counts,
}: {
  title: string;
  note: string;
  data: { records: ProviderRecord[]; alerts: MonitorAlert[]; connections: Connection[] };
  counts: Count[];
}) {
  const at = useReadAt();
  return (
    <Section title={title} note={note}>
      <dl
        className={cn(
          "grid grid-cols-2 gap-3",
          counts.length === 5 ? "sm:grid-cols-3 lg:grid-cols-5" : "sm:grid-cols-4",
        )}
      >
        {counts.map((c) => {
          const n = c.count(data.records, data.alerts);
          const shown = reportRead(data.connections, c.cap, at).count(n, c.hint);
          return (
            <div key={c.label} className="rounded-md border p-3">
              <dt className="text-xs text-muted-foreground">{c.label}</dt>
              <dd className="mt-1 text-lg font-semibold tabular-nums">{shown.value}</dd>
              <dd className="text-xs text-muted-foreground">{shown.hint}</dd>
            </div>
          );
        })}
      </dl>
    </Section>
  );
}

export const str = (v: unknown) => (typeof v === "string" ? v : null);

/** Security report: Defender plan settings and role assignments. */
export const SECURITY_COUNTS: Count[] = [
  {
    label: "Defender plans on Standard tier",
    source: "defender_plan",
    cap: "defender_plans",
    count: (r) => r.filter((x) => x.source === "defender_plan" && x.state === "Standard").length,
    hint: "Plan settings as returned (not protection)",
  },
  {
    label: "Defender plans on Free tier",
    source: "defender_plan",
    cap: "defender_plans",
    count: (r) => r.filter((x) => x.source === "defender_plan" && x.state === "Free").length,
    hint: "Plan settings as returned",
  },
  {
    label: "Role assignments",
    source: "role_assignment",
    cap: "rbac",
    count: (r) => r.filter((x) => x.source === "role_assignment").length,
    hint: "Azure RBAC, by principal id (not effective access)",
  },
  {
    label: "Owner-role assignments",
    source: "role_assignment",
    cap: "rbac",
    count: (r) =>
      r.filter(
        (x) =>
          x.source === "role_assignment" &&
          str(x.data.roleDefinitionName) === "8e3af657-a8ff-443c-a75c-2fe8c4bcb635",
      ).length,
    hint: "Built-in Owner role id, as returned",
  },
];

/** Operational health report: alerts, backup, updates, maintenance. */
export const HEALTH_COUNTS: Count[] = [
  {
    label: "Azure Monitor alerts fired",
    source: "alert",
    cap: "monitor_alerts",
    count: (_r, a) => a.filter((x) => x.monitorCondition === "Fired").length,
    hint: "Monitor condition Fired",
  },
  {
    label: "Failed backup jobs",
    source: "backup_job",
    cap: "backup_jobs",
    count: (r) => r.filter((x) => x.source === "backup_job" && x.state === "Failed").length,
    hint: "Azure Backup, last 14 days read",
  },
  {
    label: "Machines with an assessment",
    source: "patch_assessment",
    cap: "patch_assessment",
    count: (r) => r.filter((x) => x.source === "patch_assessment").length,
    hint: "Update Manager, latest assessment",
  },
  {
    label: "Pending maintenance updates",
    source: "maintenance_update",
    cap: "maintenance",
    count: (r) =>
      r.filter((x) => x.source === "maintenance_update" && x.state === "Pending").length,
    hint: "Status Pending, as returned",
  },
];

/** Governance report: Azure Policy and locks. */
export const GOVERNANCE_COUNTS: Count[] = [
  {
    label: "Policy assignments",
    source: "policy_assignment",
    cap: "policy",
    count: (r) => r.filter((x) => x.source === "policy_assignment").length,
    hint: "Azure Policy, per subscription",
  },
  {
    label: "Non-compliant records",
    source: "policy_state",
    cap: "policy",
    count: (r) => r.filter((x) => x.source === "policy_state" && x.state === "NonCompliant").length,
    hint: "Policy state records (not a percentage)",
  },
  {
    label: "Error or Conflicting records",
    source: "policy_state",
    cap: "policy",
    count: (r) =>
      r.filter(
        (x) => x.source === "policy_state" && (x.state === "Error" || x.state === "Conflicting"),
      ).length,
    hint: "Policy state records",
  },
  {
    label: "Management locks",
    source: "lock",
    cap: "locks",
    count: (r) => r.filter((x) => x.source === "lock").length,
    hint: "Where each lock is defined",
  },
];

/** Changes report: Azure Resource Graph change history in the period. */
export function useReportAzureChanges(p: ReportParams): Extra {
  const q = useRepoQuery(["report", "azure-changes", p], async (r) => ({
    rows: await r.listProviderRecords({
      clientId: p.client,
      subscriptionId: p.subscription ?? null,
      sources: ["resource_change"],
      view: "all",
      from: p.from,
      to: p.to,
    }),
    connections: await r.listConnections(p.client),
    subscriptions: await r.listSubscriptions(p.client),
  }));
  const at = useReadAt();
  return sectionOf(q, "Azure Resource Graph change history", (data) => (
    <AzureChanges
      rows={data.rows}
      read={reportRead(
        reportConnections(data.connections, data.subscriptions, p),
        "change_history",
        at,
      )}
    />
  ));
}

function AzureChanges({ rows, read }: { rows: ProviderRecord[]; read: ReportRead }) {
  const byType = new Map<string, number>();
  for (const x of rows)
    byType.set(x.state ?? "Not reported", (byType.get(x.state ?? "Not reported") ?? 0) + 1);
  return (
    <Section
      title="Azure Resource Graph change history"
      note="Changes Microsoft recorded (retained for your change retention period), separate from CloudLedger's snapshot comparison. Project or environment refinement does not apply to this list."
    >
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {read.empty("Microsoft recorded no changes in this period.")}
        </p>
      ) : (
        <>
          <p className="text-sm">
            {[...byType.entries()].map(([t, n]) => `${t} ${formatNumber(n)}`).join(" · ")}
          </p>
          <ul className="mt-2 space-y-0.5 text-xs">
            {rows.slice(0, 25).map((x) => (
              <li key={x.id}>
                {x.providerTime ? formatDate(x.providerTime, { time: true }) : "Time not reported"}{" "}
                · {x.state ?? "Not reported"} ·{" "}
                <span className="font-mono">{x.resourceKey?.split("/").pop()}</span>
                {str(x.data.changedBy) ? ` · ${str(x.data.changedBy)}` : ""}
              </li>
            ))}
            {rows.length > 25 && (
              <li className="text-muted-foreground">
                {rows.length - 25} more, listed under Changes, Azure change history
              </li>
            )}
          </ul>
          {read.note && <p className="mt-2 text-xs text-muted-foreground">{read.note}</p>}
        </>
      )}
    </Section>
  );
}

"use client";
import { eventClosed, serviceEventState } from "@/lib/domain/health-event";

import { Activity, CheckCircle2, CircleHelp, Gauge, TriangleAlert, XCircle } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { HealthBadge } from "@/components/shared/badges";
import { DataTable } from "@/components/shared/data-table";
import { PageHeader } from "@/components/shared/page-header";
import { PagedResults } from "@/components/shared/pagination";
import { StatTile } from "@/components/shared/stat-tile";
import { ErrorState, LoadingBlock } from "@/components/shared/states";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useScope } from "@/lib/data/scope-context";
import { useQueryParam } from "@/lib/data/use-query-param";
import { MonitorAlerts } from "./monitor-alerts";
import { BackupView, MaintenanceView, PatchView } from "./operations-records";
import { fetchAllResources, truncationNotice } from "@/lib/data/fetch-all";
import { TruncationNotice } from "@/features/shared/truncation-notice";
import { useClientName, useRepoQuery } from "@/lib/data/hooks";
import { DETAILED_PAGE_SIZE, usePagedItems, useListKey } from "@/lib/use-page";
import { resourceScopeQuery, useScopeFilter } from "@/features/shared/scope-filter";
import { ScopeNotice } from "@/features/shared/scope-notice";
import { useHref, useWorkspace } from "@/lib/data/workspace-context";
import { formatDate, formatNumber, relativeTime } from "@/lib/domain/format";
import {
  hasHealthData,
  METRIC_ARRIVAL_EMPTY,
  METRIC_ARRIVAL_LABELS,
  metricArrivalHint,
  metricArrivalSummary,
  summarizeHealth,
  type MetricArrivalSummary,
} from "@/lib/domain/health";
import { CapabilityReadState } from "@/features/shared/capability-read-state";
import { readCoverage } from "@/lib/domain/read-coverage";
import { typeLabel } from "@/lib/domain/resource-types";
import type { Connection, HealthEvent } from "@/lib/domain/types";

const EVENT_STATE: Record<
  HealthEvent["healthState"],
  { label: string; variant: "danger" | "warning" | "success" | "muted" }
> = {
  unavailable: { label: "Unavailable", variant: "danger" },
  degraded: { label: "Degraded", variant: "warning" },
  available: { label: "Available", variant: "success" },
  unknown: { label: "Unknown", variant: "muted" },
};

const SOURCE_LABEL: Record<HealthEvent["source"], string> = {
  resource_health: "Resource Health",
  service_health: "Service Health",
  cloudledger: "CloudLedger",
};

/** Listed on the page; the inventory, filtered the same way, holds the rest. */
const ATTENTION_SHOWN = 8;

const MONITORING_TABS = ["health", "alerts", "backup", "updates", "maintenance"] as const;

export function MonitoringPage() {
  const { clientId } = useScope();
  const [tabParam, setTab] = useQueryParam("tab");
  const tab = (MONITORING_TABS as readonly string[]).includes(tabParam ?? "")
    ? tabParam!
    : "health";
  return (
    <>
      <PageHeader title="Monitoring" />
      <Tabs value={tab} onValueChange={(v) => setTab(v === "health" ? null : v)}>
        <TabsList>
          <TabsTrigger value="health">Health</TabsTrigger>
          <TabsTrigger value="alerts">Alerts</TabsTrigger>
          <TabsTrigger value="backup">Backup</TabsTrigger>
          <TabsTrigger value="updates">Updates</TabsTrigger>
          <TabsTrigger value="maintenance">Maintenance &amp; impact</TabsTrigger>
        </TabsList>
        <TabsContent value="health">
          <HealthOverview />
        </TabsContent>
        <TabsContent value="alerts">
          <MonitorAlerts clientId={clientId} />
        </TabsContent>
        <TabsContent value="backup">
          <BackupView clientId={clientId} />
        </TabsContent>
        <TabsContent value="updates">
          <PatchView clientId={clientId} />
        </TabsContent>
        <TabsContent value="maintenance">
          <MaintenanceView clientId={clientId} />
        </TabsContent>
      </Tabs>
    </>
  );
}

function HealthOverview() {
  const scope = useScopeFilter();
  const { organization } = useWorkspace();
  const { clientId } = scope.scope;
  const refine = resourceScopeQuery(scope.scope);
  const href = useHref();
  const clientName = useClientName();
  const [now] = useState(() => new Date());
  const listKey = useListKey();
  const data = useRepoQuery(["monitoring", clientId, refine], async (r) => {
    const [res, latest, events, connections] = await Promise.all([
      fetchAllResources(r, { clientId, ...refine }),
      r.latestMetricTimes(clientId),
      r.listHealthEvents({ clientId }),
      r.listConnections(clientId),
    ]);
    return { ...res, latest, events, connections };
  });

  if (data.error) return <ErrorState error={data.error} onRetry={() => void data.refetch()} />;
  const resources = data.data?.rows ?? [];
  const latest = data.data?.latest ?? new Map<string, string>();
  const summary = data.data
    ? summarizeHealth(resources, latest, now, organization.settings.stale_after_hours)
    : null;
  const attention = resources
    .filter(
      (r) =>
        !r.deletedAt &&
        hasHealthData(r) &&
        (r.healthState === "unhealthy" || r.healthState === "warning"),
    )
    .sort((a, b) =>
      a.healthState === b.healthState
        ? a.name.localeCompare(b.name)
        : a.healthState === "unhealthy"
          ? -1
          : 1,
    );
  // F-03: one metric-arrival definition (domain/health.ts) with the organization's threshold.
  const staleHours = organization.settings.stale_after_hours;
  const arrival = metricArrivalSummary(resources, latest, now, staleHours);
  const gaps = arrival.gaps;
  // F-07: availability counts state how many resources Resource Health reported on.
  const reported = summary ? summary.total - summary.notReported : 0;
  // Nothing reported is not "0 unavailable": there is no number to show then.
  const availability = (n: number) =>
    reported === 0 ? (
      <span className="text-base text-muted-foreground" data-testid="count-unconfirmed">
        No data
      </span>
    ) : (
      formatNumber(n)
    );
  // "No active events" is Microsoft's answer only after a complete read of both event sources.
  const scoped = (data.data?.connections ?? []).filter(
    (c) => !scope.scope.subscriptionId || c.id === scope.subscriptionConnection,
  );
  const eventsConfirmed = (["resource_health", "service_health"] as const).every(
    (cap) => readCoverage(scoped, cap, now, staleHours).zeroConfirmed,
  );
  // Events of resources (or, for a subscription scope, of the subscription) in scope (G-01).
  const events = scope.ready ? scope.filter(data.data?.events ?? []) : [];
  const active = events.filter((e) => !eventClosed(e));

  return (
    <>
      <ScopeNotice filter={scope} />
      {data.data && <HealthReadState clientId={clientId} connections={scoped} />}
      {!summary ? (
        <LoadingBlock rows={8} />
      ) : (
        <>
          <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            {/* Without any status from Microsoft four tiles would only repeat "No data". */}
            {reported > 0 && (
              <>
                <StatTile
                  label="Available"
                  value={availability(summary.healthy)}
                  icon={<CheckCircle2 />}
                  tone="success"
                  hint={`of ${formatNumber(reported)} with Resource Health data`}
                />
                <StatTile
                  label="Degraded"
                  value={availability(summary.warning)}
                  icon={<TriangleAlert />}
                  tone={summary.warning ? "warning" : "default"}
                />
                <StatTile
                  label="Unavailable"
                  value={availability(summary.unhealthy)}
                  icon={<XCircle />}
                  tone={summary.unhealthy ? "danger" : "default"}
                />
                <StatTile
                  label="Unknown"
                  value={availability(summary.unknown)}
                  icon={<CircleHelp />}
                  hint="Reported so by Microsoft"
                />
              </>
            )}
            <StatTile
              label="No health data"
              value={formatNumber(summary.notReported)}
              hint={`of ${formatNumber(summary.total)} resources`}
            />
            <StatTile
              label="No recent metrics"
              value={`${formatNumber(gaps.length)} of ${formatNumber(arrival.eligible)}`}
              icon={<Gauge />}
              tone={gaps.length ? "warning" : "default"}
              hint={metricArrivalHint(arrival, staleHours)}
            />
          </div>
          <TruncationNotice notice={data.data?.truncated ? truncationNotice(data.data) : null} />
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Active health events</CardTitle>
              </CardHeader>
              <CardContent>
                {active.length === 0 && !eventsConfirmed ? (
                  <p className="text-sm text-muted-foreground" data-testid="events-unconfirmed">
                    None in the data read. Not every health source was read completely, so this does
                    not mean that there are no incidents.
                  </p>
                ) : active.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No active events in the last complete read.
                  </p>
                ) : (
                  <EventList events={active} href={href} />
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Unavailable or degraded resources</CardTitle>
              </CardHeader>
              <CardContent>
                {attention.length === 0 ? (
                  <p className="text-sm text-muted-foreground" data-testid="health-attention-empty">
                    {reported === 0
                      ? "Azure Resource Health returned no status for these resources: their availability is unknown, not healthy."
                      : `None of the ${formatNumber(reported)} resources with Resource Health data.${summary.notReported ? ` ${formatNumber(summary.notReported)} have no data.` : ""}`}
                  </p>
                ) : (
                  <ul className="divide-y">
                    {attention.slice(0, ATTENTION_SHOWN).map((r) => (
                      <li
                        key={r.id}
                        className="flex flex-wrap items-center gap-x-3 gap-y-0.5 py-2 text-sm"
                      >
                        <HealthBadge state={r.healthState} noData={!hasHealthData(r)} />
                        <Link
                          href={href(`/inventory/${r.id}`)}
                          className="min-w-32 flex-1 font-medium wrap-anywhere hover:underline"
                        >
                          {r.name}
                        </Link>
                        <span className="text-xs text-muted-foreground max-sm:w-full">
                          {typeLabel(r.providerType, r.kind)}
                          {!clientId && ` · ${clientName(r.clientId)}`}
                        </span>
                      </li>
                    ))}
                    {attention.length > ATTENTION_SHOWN && (
                      <li className="py-2 text-sm">
                        <Link
                          href={href("/inventory?health=unhealthy,warning")}
                          className="text-primary hover:underline"
                        >
                          All {formatNumber(attention.length)} in the inventory
                        </Link>
                      </li>
                    )}
                  </ul>
                )}
              </CardContent>
            </Card>
          </div>
          <Tabs defaultValue="gaps" className="mt-4">
            <TabsList>
              <TabsTrigger value="gaps">No recent metrics ({gaps.length})</TabsTrigger>
              <TabsTrigger value="history">Event history ({events.length})</TabsTrigger>
            </TabsList>
            <TabsContent value="gaps" className="mt-4">
              <Card>
                <CardContent className="pt-4">
                  {gaps.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      {arrival.eligible === 0
                        ? "No resource in this scope has platform metrics that CloudLedger reads."
                        : METRIC_ARRIVAL_EMPTY}
                    </p>
                  ) : (
                    <DataTable<MetricArrivalSummary["gaps"][number]>
                      data={gaps}
                      filterKey={listKey}
                      getRowId={(g) => g.resource.id}
                      dense
                      columns={[
                        {
                          id: "name",
                          header: "Resource",
                          accessorFn: (g) => g.resource.name,
                          cell: ({ row }) => (
                            <Link
                              href={href(`/inventory/${row.original.resource.id}`)}
                              className="font-medium hover:underline"
                            >
                              {row.original.resource.name}
                            </Link>
                          ),
                        },
                        {
                          id: "type",
                          header: "Type",
                          accessorFn: (g) => typeLabel(g.resource.providerType, g.resource.kind),
                        },
                        ...(clientId
                          ? []
                          : [
                              {
                                id: "client",
                                header: "Client",
                                accessorFn: (g: MetricArrivalSummary["gaps"][number]) =>
                                  clientName(g.resource.clientId),
                              },
                            ]),
                        {
                          id: "status",
                          header: "Status",
                          accessorFn: (g) => g.resource.status ?? "—",
                        },
                        {
                          id: "arrival",
                          header: "Metric points",
                          accessorFn: (g) => g.arrival.state,
                          cell: ({ row }) => {
                            const a = row.original.arrival;
                            return (
                              <span className="text-sm">
                                {a.state === "stale" && a.latestAt ? (
                                  <span className="text-warning">
                                    Stale: newest point {relativeTime(a.latestAt, now)}
                                  </span>
                                ) : (
                                  <Badge variant="muted">
                                    {
                                      METRIC_ARRIVAL_LABELS[
                                        a.state as Exclude<typeof a.state, "excluded">
                                      ]
                                    }
                                  </Badge>
                                )}
                                {a.incomplete && (
                                  <span className="ml-2 text-xs text-muted-foreground">
                                    latest read incomplete
                                  </span>
                                )}
                              </span>
                            );
                          },
                        },
                      ]}
                    />
                  )}
                </CardContent>
              </Card>
            </TabsContent>
            <TabsContent value="history" className="mt-4">
              <Card>
                <CardContent className="pt-4">
                  {events.length === 0 ? (
                    <p className="text-sm text-muted-foreground">No health events recorded.</p>
                  ) : (
                    <EventList events={events} href={href} showResolved />
                  )}
                </CardContent>
              </Card>
            </TabsContent>
          </Tabs>
        </>
      )}
    </>
  );
}

/**
 * Which health sources delivered data, when, and which did not (F-14, UI-2, C7.3), one state for
 * each connection. A source that was not read shows no events, which is not "no incidents".
 */
export function HealthReadState({
  clientId,
  connections,
}: {
  clientId: string | null;
  connections: readonly Connection[];
}) {
  return (
    <CapabilityReadState
      capability="resource_health"
      provider="Resource Health"
      also={[{ capability: "service_health", provider: "Service Health" }]}
      clientId={clientId}
      connections={{ state: "ready", connections }}
      aboutHref="https://learn.microsoft.com/azure/service-health/overview"
      about={
        <p>
          Availability from Azure Resource Health, events from Azure Service Health, and whether
          platform metrics arrive. A resource without Resource Health data is counted separately,
          never as available. A source that was not read shows no events; that is not the same as no
          incidents.
        </p>
      }
    />
  );
}

function EventList({
  events,
  href,
  showResolved,
}: {
  events: HealthEvent[];
  href: (p: string) => string;
  showResolved?: boolean;
}) {
  const clientName = useClientName();
  const { visible, pagination } = usePagedItems(events, useListKey(), DETAILED_PAGE_SIZE);
  return (
    <PagedResults pagination={pagination} label="Health events" footerClassName="border-t">
      <ul className="divide-y">
        {visible.map((e) => {
          // Maintenance and advisories have no health state of their own (F-14).
          const state =
            e.source === "service_health"
              ? { label: serviceEventState(e), variant: "muted" as const }
              : EVENT_STATE[e.healthState];
          return (
            <li key={e.id} className="grid gap-0.5 py-2 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <Activity aria-hidden className="size-4 text-muted-foreground" />
                <span className="font-medium">{e.title}</span>
                <Badge variant={state.variant}>{state.label}</Badge>
                {showResolved && e.source !== "service_health" && e.resolvedAt && (
                  <Badge variant="outline">Resolved</Badge>
                )}
              </div>
              {e.summary && <p className="wrap-anywhere text-muted-foreground">{e.summary}</p>}
              <p className="text-xs text-muted-foreground">
                {SOURCE_LABEL[e.source]} · {clientName(e.clientId)}
                {e.impactedService && ` · ${e.impactedService}`}
                {e.impactedRegion && ` · ${e.impactedRegion}`} · started{" "}
                {formatDate(e.startedAt, { time: true })}
                {e.resolvedAt &&
                  ` · ${e.source === "service_health" ? "impact window ended" : "resolved"} ${formatDate(e.resolvedAt, { time: true })}`}
                {eventClosed(e) && !e.resolvedAt && " (end time unavailable)"}
                {e.resourceId && (
                  <>
                    {" · "}
                    <Link
                      href={href(`/inventory/${e.resourceId}`)}
                      className="text-primary underline underline-offset-2 hover:decoration-2"
                    >
                      View resource
                    </Link>
                  </>
                )}
              </p>
            </li>
          );
        })}
      </ul>
    </PagedResults>
  );
}

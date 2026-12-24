"use client";
import { eventClosed, serviceWindowLabel } from "@/lib/domain/health-event";

import {
  Activity,
  CheckCircle2,
  CircleHelp,
  Clock,
  Gauge,
  TriangleAlert,
  XCircle,
} from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { HealthBadge } from "@/components/shared/badges";
import { DataTable } from "@/components/shared/data-table";
import { PageHeader } from "@/components/shared/page-header";
import { StatTile } from "@/components/shared/stat-tile";
import { ErrorState, LoadingBlock } from "@/components/shared/states";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useScope } from "@/lib/data/scope-context";
import { useQueryParam } from "@/lib/data/use-query-param";
import { MonitorAlerts } from "./monitor-alerts";
import { BackupView, MaintenanceView, PatchView } from "./operations-records";
import { fetchAllResources, truncationNotice } from "@/lib/data/fetch-all";
import { TruncationNotice } from "@/features/shared/truncation-notice";
import { useClientMap, useRepoQuery } from "@/lib/data/hooks";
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
import { listCapabilities } from "@/lib/domain/freshness";
import { DetailsPopover, SourceReadList } from "@/features/shared/read-details";
import { useSourceReads } from "@/features/shared/source-reads";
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

const MONITORING_TABS = ["health", "alerts", "backup", "updates", "maintenance"] as const;

export function MonitoringPage() {
  const { clientId } = useScope();
  const [tabParam, setTab] = useQueryParam("tab");
  const tab = (MONITORING_TABS as readonly string[]).includes(tabParam ?? "")
    ? tabParam!
    : "health";
  return (
    <>
      <PageHeader
        title="Monitoring"
        description="Availability from Azure Resource Health, Azure Service Health, Azure Monitor alerts, Azure Backup, Update Manager assessments and scheduled maintenance, as Microsoft reports them. Missing data is never shown as healthy, protected or up to date."
      />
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
  const [now] = useState(() => new Date());
  const data = useRepoQuery(["monitoring", clientId, refine], async (r) => {
    const [res, latest, events, connections] = await Promise.all([
      fetchAllResources(r, { clientId, ...refine }),
      r.latestMetricTimes(clientId),
      r.listHealthEvents({ clientId, limit: 200 }),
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
  const coverageHint = summary
    ? `of ${formatNumber(reported)} resource${reported === 1 ? "" : "s"} with Resource Health data (${formatNumber(summary.total)} in scope)`
    : undefined;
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
      <p className="mb-3 text-xs text-muted-foreground">
        Availability from Azure Resource Health, Azure Service Health events for the connected
        subscriptions, and whether platform metrics are arriving. Resources without Resource Health
        data are counted separately, never as available.
      </p>
      <ScopeNotice filter={scope} />
      {data.data && (
        <SourceCoverage
          connections={data.data.connections.filter(
            (c) => !scope.scope.subscriptionId || c.id === scope.subscriptionConnection,
          )}
        />
      )}
      {scoped.length > 0 && <HealthFreshness connections={scoped} />}
      {!summary ? (
        <LoadingBlock rows={8} />
      ) : (
        <>
          <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6">
            <StatTile
              label="Available"
              value={availability(summary.healthy)}
              icon={<CheckCircle2 />}
              tone="success"
              hint={coverageHint}
            />
            <StatTile
              label="Degraded"
              value={availability(summary.warning)}
              icon={<TriangleAlert />}
              tone={summary.warning ? "warning" : "default"}
              hint={coverageHint}
            />
            <StatTile
              label="Unavailable"
              value={availability(summary.unhealthy)}
              icon={<XCircle />}
              tone={summary.unhealthy ? "danger" : "default"}
              hint={coverageHint}
            />
            <StatTile
              label="Unknown"
              value={availability(summary.unknown)}
              icon={<CircleHelp />}
              hint="As reported by Azure Resource Health"
            />
            <StatTile
              label="No Resource Health data returned"
              value={formatNumber(summary.notReported)}
              hint={`of ${formatNumber(summary.total)} resources`}
            />
            <StatTile
              label="Without recent metric points"
              value={`${formatNumber(gaps.length)} of ${formatNumber(arrival.eligible)}`}
              icon={<Gauge />}
              tone={gaps.length ? "warning" : "default"}
              hint={metricArrivalHint(arrival, staleHours)}
            />
          </div>
          <TruncationNotice notice={data.data?.truncated ? truncationNotice(data.data) : null} />
          <div className="grid gap-6 xl:grid-cols-2">
            <Card>
              <CardHeader>
                <div>
                  <CardTitle>Active health events</CardTitle>
                  <CardDescription>
                    Open incidents affecting resources or regions in scope
                  </CardDescription>
                </div>
              </CardHeader>
              <CardContent>
                {active.length === 0 && !eventsConfirmed ? (
                  <p className="text-sm text-muted-foreground" data-testid="events-unconfirmed">
                    No active event is stored, but not every health source was read completely. This
                    does not mean that there are no incidents.
                  </p>
                ) : active.length === 0 ? (
                  <p className="flex items-center gap-2 text-sm text-muted-foreground">
                    <CheckCircle2 aria-hidden className="size-4 text-success" /> No active events.
                  </p>
                ) : (
                  <EventList events={active} href={href} />
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <div>
                  <CardTitle>Needs attention</CardTitle>
                  <CardDescription>
                    Resources currently reported as unhealthy or degraded
                  </CardDescription>
                </div>
              </CardHeader>
              <CardContent>
                {attention.length === 0 ? (
                  <p className="text-sm text-muted-foreground" data-testid="health-attention-empty">
                    {reported === 0
                      ? "Azure Resource Health returned no status for any resource in scope; their availability is unknown, not healthy."
                      : `None of the ${formatNumber(reported)} resources with Resource Health data is reported unavailable or degraded; ${formatNumber(summary.notReported)} have no Resource Health data.`}
                  </p>
                ) : (
                  <ul className="divide-y">
                    {attention.slice(0, 12).map((r) => (
                      <li
                        key={r.id}
                        className="flex flex-wrap items-center gap-x-3 gap-y-0.5 py-2 text-sm"
                      >
                        <HealthBadge state={r.healthState} noData={!hasHealthData(r)} />
                        <Link
                          href={href(`/inventory/${r.id}`)}
                          className="min-w-0 flex-1 font-medium wrap-anywhere hover:underline"
                        >
                          {r.name}
                        </Link>
                        <span className="text-xs text-muted-foreground max-sm:w-full">
                          {typeLabel(r.providerType, r.kind)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          </div>
          <Tabs defaultValue="gaps" className="mt-6">
            <TabsList>
              <TabsTrigger value="gaps">Without recent metric points ({gaps.length})</TabsTrigger>
              <TabsTrigger value="history">Event history ({events.length})</TabsTrigger>
            </TabsList>
            <TabsContent value="gaps" className="mt-4">
              <Card>
                <CardContent className="pt-6">
                  <DataTable<MetricArrivalSummary["gaps"][number]>
                    data={gaps}
                    getRowId={(g) => g.resource.id}
                    dense
                    empty={METRIC_ARRIVAL_EMPTY}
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
                </CardContent>
              </Card>
            </TabsContent>
            <TabsContent value="history" className="mt-4">
              <Card>
                <CardContent className="pt-6">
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
 * Which health sources actually delivered data (F-14): Resource Health and Service Health are
 * separate reads, and a source that was not collected for a connection is said so, never
 * implied by an empty event list. Collection is judged from the persisted synchronization result
 * (UI-2): the connect-time check proves access, not collection, and an incomplete or failed
 * read is named as such.
 */
export function SourceCoverage({ connections }: { connections: readonly Connection[] }) {
  const live = connections.filter((c) => c.status !== "disabled");
  if (live.length === 0) return null;
  const line = (cap: "resource_health" | "service_health", label: string) => {
    // Freshness is shown elsewhere; this line states only whether the source was collected.
    const c = readCoverage(live, cap, new Date(), Number.POSITIVE_INFINITY);
    if (c.counts.complete === c.total && c.latestIncomplete === 0)
      return `${label}: collected for every connection`;
    const detail = [
      c.counts.not_collected ? `${c.counts.not_collected} not collected yet` : null,
      c.counts.failed ? `${c.counts.failed} failed` : null,
      c.counts.incomplete ? `${c.counts.incomplete} incomplete` : null,
      c.counts.unavailable ? `${c.counts.unavailable} unavailable` : null,
      c.latestIncomplete ? `${c.latestIncomplete} with an incomplete latest read` : null,
    ].filter(Boolean);
    return `${label}: complete read for ${c.counts.complete} of ${c.total} connection${
      c.total === 1 ? "" : "s"
    } (${detail.join(", ")})`;
  };
  return (
    <p className="-mt-2 mb-4 text-xs text-muted-foreground" data-testid="health-source-coverage">
      {line("resource_health", "Resource Health")} · {line("service_health", "Service Health")}. A
      source not collected shows no events for that connection; that is not the same as no
      incidents.
    </p>
  );
}

/** Stale health reads, said once and visibly, with each read's times in the details (C7.3). */
function HealthFreshness({ connections }: { connections: readonly Connection[] }) {
  const reads = [
    ...useSourceReads(connections, "resource_health"),
    ...useSourceReads(connections, "service_health"),
  ];
  const stale = reads
    .filter((r) => r.state === "stale")
    .sort((a, b) => (b.ageHours ?? 0) - (a.ageHours ?? 0));
  const oldest = stale[0];
  return (
    <div className="-mt-2 mb-4 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs">
      {oldest && (
        <span
          className="inline-flex items-start gap-1.5 rounded-md bg-warning-soft px-2 py-1 text-warning"
          data-testid="health-stale"
        >
          <Clock aria-hidden className="mt-0.5 size-3 shrink-0" />
          <span>
            <span className="font-semibold">
              Stale data: {listCapabilities([...new Set(stale.map((r) => r.capability))])}
            </span>
            , oldest complete read {formatDate(oldest.lastCompleteAt, { time: true })}
          </span>
        </span>
      )}
      <DetailsPopover title="Health sources" label="Last reads">
        <SourceReadList reads={reads} />
      </DetailsPopover>
    </div>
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
  const clients = useClientMap();
  return (
    <ul className="divide-y">
      {events.map((e) => {
        // Maintenance and advisories have no health state of their own (F-14).
        const state =
          e.source === "service_health"
            ? { label: serviceWindowLabel(e), variant: "muted" as const }
            : EVENT_STATE[e.healthState];
        return (
          <li key={e.id} className="grid gap-1 py-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <Activity aria-hidden className="size-4 text-muted-foreground" />
              <span className="font-medium">{e.title}</span>
              <Badge variant={state.variant}>{state.label}</Badge>
              {showResolved && e.source !== "service_health" && e.resolvedAt && (
                <Badge variant="outline">Resolved</Badge>
              )}
            </div>
            {e.summary && <p className="text-muted-foreground">{e.summary}</p>}
            <p className="text-xs text-muted-foreground">
              {SOURCE_LABEL[e.source]} · {clients.get(e.clientId)?.name ?? "Client"}
              {e.impactedService && ` · ${e.impactedService}`}
              {e.impactedRegion && ` · ${e.impactedRegion}`} · started{" "}
              {formatDate(e.startedAt, { time: true })}
              {e.resolvedAt &&
                ` · ${e.source === "service_health" ? "ended" : "resolved"} ${formatDate(e.resolvedAt, { time: true })}`}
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
  );
}

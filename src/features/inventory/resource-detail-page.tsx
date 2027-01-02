"use client";

import { SAVINGS_PERIOD_SHORT } from "@/lib/domain/advisor";
import { HEALTH_LABELS, hasHealthData } from "@/lib/domain/health";
import { ConnectionsPending } from "@/features/shared/connections-lookup";
import { useSourceReads } from "@/features/shared/source-reads";
import { ConfigurationProperties } from "./configuration-view";
import { NothingForResource, noHealthReason, useOwnConnection } from "./nothing-for-resource";
import { CapabilityReadState } from "@/features/shared/capability-read-state";
import {
  AdvisorSavingsCell,
  advisorSavingsValues,
} from "@/features/recommendations/advisor-savings";
import { ArrowLeft, ExternalLink, Link2, Lock } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useMemo, useState, type ReactNode } from "react";
import {
  FindingStatusBadge,
  HealthBadge,
  PriorityBadge,
  RecommendationStatusBadge,
  SeverityBadge,
} from "@/components/shared/badges";
import { TimeSeriesChart } from "@/components/shared/charts";
import { CopyId } from "@/components/shared/copy-id";
import { CHANGE_SOURCE_LABELS, ChangeDiff, DetectedFacts } from "@/features/changes/change-diff";
import { CurrencyAmounts } from "@/components/shared/money";
import { DataUnavailable, EmptyState, ErrorState, LoadingBlock } from "@/components/shared/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Segmented, SegmentedItem } from "@/components/ui/segmented";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ResourceMicrosoftRecords } from "./resource-microsoft-records";
import { MsValue } from "@/features/shared/provider-records";
import {
  useEnvironments,
  useProjects,
  useRepoMutation,
  useRepoQuery,
  useSubscriptions,
  useClientName,
  usePagedQuery,
} from "@/lib/data/hooks";
import { useQueryParam } from "@/lib/data/use-query-param";
import { useCan, useHref } from "@/lib/data/workspace-context";
import { objectHref } from "@/lib/domain/directory-findings";
import { sanitizeConfig } from "@/lib/domain/config-diff";
import { costCoverage, denseDailySeries, totalsByCurrency } from "@/lib/domain/costs";
import { asSentence, costEmptyLabel, costEmptyText, costReadNote } from "@/lib/domain/cost-read";
import { CostIncompleteNote, CostReadDetails, useCostRead } from "@/features/shared/cost-read";
import { addDays, todayISO } from "@/lib/domain/dates";
import {
  formatBytes,
  formatCurrency,
  formatDate,
  formatNumber,
  relativeTime,
  formatShortDate,
} from "@/lib/domain/format";
import { metricAvailability, noMetricsReason } from "@/lib/domain/health";
import {
  METRIC_META,
  metricLabel,
  METRIC_NAMES,
  RELATIONSHIP_INVERSE_LABELS,
  RELATIONSHIP_LABELS,
} from "@/lib/domain/metrics";
import { CATEGORY_LABELS, portalUrl, typeLabel } from "@/lib/domain/resource-types";
import type { MetricName, Resource } from "@/lib/domain/types";
import { RawBlock } from "@/features/shared/record-panel";
import { SubscriptionStateBadge } from "@/features/shared/subscription-state";
import { DETAILED_PAGE_SIZE } from "@/lib/use-page";
import { PagedResults } from "@/components/shared/pagination";

const NONE = "__none__";
const TABS = [
  "overview",
  "relationships",
  "costs",
  "metrics",
  "security",
  "changes",
  "microsoft",
  "configuration",
] as const;

export function ResourceDetailPage() {
  const { id } = useParams<{ id: string }>();
  const href = useHref();
  const q = useRepoQuery(["resource", id], (r) => r.getResource(id));

  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (q.isLoading) return <LoadingBlock rows={8} />;
  if (!q.data)
    return (
      <EmptyState
        title="Resource not found"
        description="It may belong to a client you don't have access to, or it was removed by retention."
        action={
          <Button asChild variant="outline" size="sm">
            <Link href={href("/inventory")}>Back to inventory</Link>
          </Button>
        }
      />
    );
  return <ResourceDetail resource={q.data} />;
}

function ResourceDetail({ resource: r }: { resource: Resource }) {
  const href = useHref();
  const clientName = useClientName();
  const { data: connections } = useRepoQuery(["connections", r.clientId], (repo) =>
    repo.listConnections(r.clientId),
  );
  const tenant = connections?.find((c) => c.id === r.connectionId)?.externalTenantId;
  const portal = portalUrl(r.provider, r.externalId, tenant);
  // In the address, so that "back" from a related resource returns to the tab it was opened from.
  const [tabParam, setTab] = useQueryParam("tab");
  const tab = (TABS as readonly string[]).includes(tabParam ?? "") ? tabParam! : "overview";

  return (
    <>
      <Button asChild variant="ghost" size="sm" className="mb-2 -ml-2">
        <Link href={href("/inventory")}>
          <ArrowLeft aria-hidden /> Inventory
        </Link>
      </Button>
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <p className="mb-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">
            {clientName(r.clientId)} · {typeLabel(r.providerType, r.kind)}
          </p>
          <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">{r.name}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Labelled label="Resource Health">
              <HealthBadge state={r.healthState} noData={!hasHealthData(r)} />
            </Labelled>
            {r.status && (
              <Labelled label="Resource status">
                <Badge variant="outline">{r.status}</Badge>
              </Labelled>
            )}
            <Badge variant="outline">{CATEGORY_LABELS[r.category]}</Badge>
            {r.deletedAt && <Badge variant="danger">Deleted {relativeTime(r.deletedAt)}</Badge>}
            {!r.deletedAt && r.missingSince && (
              <Badge
                variant="warning"
                title="Azure stopped returning this resource, and Azure Resource Manager has not confirmed a deletion. It is kept until it does."
              >
                Not returned by Azure since {relativeTime(r.missingSince)}
              </Badge>
            )}
          </div>
        </div>
        {portal && (
          <Button asChild variant="outline" size="sm" className="shrink-0 self-start">
            <a href={portal} target="_blank" rel="noreferrer">
              Open in Azure portal <ExternalLink aria-hidden />
            </a>
          </Button>
        )}
      </div>
      <Tabs value={tab} onValueChange={(v) => setTab(v === "overview" ? null : v)}>
        <TabsList className="mb-4">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="relationships">Relationships</TabsTrigger>
          <TabsTrigger value="costs">Costs</TabsTrigger>
          <TabsTrigger value="metrics">Metrics</TabsTrigger>
          <TabsTrigger value="security">Security & recommendations</TabsTrigger>
          <TabsTrigger value="changes">Changes</TabsTrigger>
          <TabsTrigger value="microsoft">Microsoft records</TabsTrigger>
          <TabsTrigger value="configuration">Configuration</TabsTrigger>
        </TabsList>
        <TabsContent value="overview">
          <Overview resource={r} />
        </TabsContent>
        <TabsContent value="relationships">
          <Relationships resource={r} />
        </TabsContent>
        <TabsContent value="costs">
          <Costs resource={r} />
        </TabsContent>
        <TabsContent value="metrics">
          <Metrics resource={r} />
        </TabsContent>
        <TabsContent value="security">
          <SecurityAndRecs resource={r} />
        </TabsContent>
        <TabsContent value="changes">
          <Changes resource={r} />
        </TabsContent>
        <TabsContent value="microsoft">
          <ResourceMicrosoftRecords resource={r} />
        </TabsContent>
        <TabsContent value="configuration">
          <Configuration resource={r} />
        </TabsContent>
      </Tabs>
    </>
  );
}

/** Two states stand side by side here, so each says what it is a state of. */
function Labelled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      {label} {children}
    </span>
  );
}

/** Why there is no Resource Health state. */
function NoHealthReason({ resource: r }: { resource: Resource }) {
  const own = useOwnConnection(r);
  const reads = useSourceReads(own.connections, "resource_health");
  const reason = noHealthReason(own.state, reads);
  return reason && <Help>{reason}</Help>;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-sm">{children ?? "—"}</dd>
    </div>
  );
}

const Help = ({ children }: { children: ReactNode }) => (
  <span className="block text-xs text-muted-foreground">{children}</span>
);

/**
 * The enterprise application Microsoft Entra ID holds for this resource's managed identity, by
 * the resource id Microsoft names there (F-08). Nothing without one: whether the resource has an
 * identity in a directory that is not connected is not known.
 */
function ManagedIdentities({ resource: r }: { resource: Resource }) {
  const href = useHref();
  const allowed = useCan()("identity.view");
  const { data } = useRepoQuery(
    ["directory", "azure-identities", r.clientId, r.externalId],
    (repo) => repo.azureIdentities(r.clientId, [r.externalId]),
    { enabled: allowed },
  );
  if (!data?.length) return null;
  return (
    <Field label="Managed identity">
      {data.map((x) => (
        <Link
          key={`${x.connectionId}|${x.objectId}`}
          href={href(
            objectHref({
              type: "service_principal",
              connectionId: x.connectionId,
              objectId: x.objectId,
            }),
          )}
          className="block font-medium wrap-anywhere text-primary hover:underline"
        >
          {x.displayName ?? x.objectId}
        </Link>
      ))}
      <Help>In Microsoft Entra ID</Help>
    </Field>
  );
}

function Overview({ resource: r }: { resource: Resource }) {
  const { data: subs } = useSubscriptions(r.clientId);
  const sub = subs?.find((s) => s.id === r.subscriptionId);
  const tags = Object.entries(r.tags);
  return (
    <div className="grid gap-4 xl:grid-cols-3">
      <Card className="xl:col-span-2">
        <CardHeader>
          <CardTitle>Details</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Subscription">
              {sub ? (
                <>
                  {sub.displayName} <SubscriptionStateBadge state={sub.state} />
                </>
              ) : undefined}
            </Field>
            <Field label="Resource group">
              <MsValue value={r.resourceGroup} mono />
            </Field>
            <Field label="Region">
              <MsValue value={r.region} />
            </Field>
            <Field label="SKU / size">
              <MsValue value={r.sku} />
            </Field>
            <Field label="Resource Health">
              {hasHealthData(r) ? (
                <>
                  {HEALTH_LABELS[r.healthState]}
                  <Help>Availability, as Azure Resource Health reports it</Help>
                </>
              ) : (
                <>
                  No data
                  <NoHealthReason resource={r} />
                </>
              )}
            </Field>
            <Field label="Resource status">
              {r.status && (
                <>
                  {r.status}
                  <Help>
                    {r.status === "Succeeded"
                      ? "The last create or update of it succeeded"
                      : "What the resource reports itself, not its health"}
                  </Help>
                </>
              )}
            </Field>
            <Field label="Kind">
              <MsValue value={r.kind} />
            </Field>
            <ManagedIdentities resource={r} />
            <Field label="First seen">{formatDate(r.firstSeenAt)}</Field>
            <Field label="Last seen in Azure">{relativeTime(r.lastSeenAt)}</Field>
            <Field label="Last read">{relativeTime(r.lastSyncedAt)}</Field>
          </dl>
          <dl className="mt-4 grid gap-4 border-t pt-4">
            <Field label="Provider type">
              <span className="font-mono text-xs break-all">{r.providerType}</span>
            </Field>
            <Field label="Resource ID">
              <CopyId full id={r.externalId} label="resource ID" />
            </Field>
          </dl>
        </CardContent>
      </Card>
      <ClassificationCard resource={r} />
      <Card className="xl:col-span-3">
        <CardHeader>
          <CardTitle>Tags{tags.length > 0 && ` (${tags.length})`}</CardTitle>
        </CardHeader>
        <CardContent>
          {tags.length ? (
            <ul className="flex flex-wrap gap-2">
              {tags.map(([k, v]) => (
                <li key={k}>
                  <Badge variant="outline" className="font-normal">
                    <span className="text-muted-foreground">{k}</span>
                    <span aria-hidden>:</span> {v || <em>empty</em>}
                  </Badge>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">This resource has no tags.</p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function ClassificationCard({ resource: r }: { resource: Resource }) {
  const can = useCan();
  const { data: projects = [] } = useProjects(r.clientId);
  const { data: environments = [] } = useEnvironments();
  const mutate = useRepoMutation(
    (repo, patch: { projectId?: string | null; environmentId?: string | null }) =>
      repo.setResourceClassification(r.id, patch),
    { success: "Classification updated", invalidate: ["resource", "resources", "facets", "costs"] },
  );
  const editable = can("classification.manage") && !r.deletedAt;
  const source = (s: Resource["projectSource"]) =>
    s === "manual" ? "set manually" : s === "rule" ? "from a classification rule" : "not assigned";

  return (
    <Card>
      <CardHeader>
        <CardTitle>Classification</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div>
          <label htmlFor="res-project" className="text-xs text-muted-foreground">
            Project
          </label>
          <Select
            value={r.projectId ?? NONE}
            disabled={!editable || mutate.isPending}
            onValueChange={(v) => mutate.mutate({ projectId: v === NONE ? null : v })}
          >
            <SelectTrigger id="res-project" className="mt-1 w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE}>Unassigned</SelectItem>
              {projects.map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  {p.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="mt-1 text-xs text-muted-foreground">{source(r.projectSource)}</p>
        </div>
        <div>
          <label htmlFor="res-env" className="text-xs text-muted-foreground">
            Environment
          </label>
          <Select
            value={r.environmentId ?? NONE}
            disabled={!editable || mutate.isPending}
            onValueChange={(v) => mutate.mutate({ environmentId: v === NONE ? null : v })}
          >
            <SelectTrigger id="res-env" className="mt-1 w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE}>Unassigned</SelectItem>
              {environments.map((e) => (
                <SelectItem key={e.id} value={e.id}>
                  {e.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="mt-1 text-xs text-muted-foreground">{source(r.environmentSource)}</p>
        </div>
        {editable && (
          <p className="text-xs text-muted-foreground">
            Saved as soon as you choose. Rules never change what is set by hand.
          </p>
        )}
        {!editable && (
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Lock aria-hidden className="size-3" />
            {r.deletedAt
              ? "Deleted resources cannot be reclassified."
              : "Your role cannot change classifications."}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function Relationships({ resource: r }: { resource: Resource }) {
  const href = useHref();
  const q = useRepoQuery(["relationships", r.id], (repo) => repo.listRelationshipsFor(r.id));
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (q.isLoading) return <LoadingBlock />;
  const byId = new Map(q.data!.related.map((x) => [x.id, x]));
  if (!q.data!.relationships.length)
    return (
      <EmptyState
        icon={Link2}
        title="No relationships found"
        description="None was verified or inferred from what Azure returned. That does not prove the resource is unconnected."
      />
    );
  return (
    <Card>
      <CardContent className="pt-4">
        <ul className="divide-y">
          {q.data!.relationships.map((rel) => {
            const outgoing = rel.sourceId === r.id;
            const other = byId.get(outgoing ? rel.targetId : rel.sourceId);
            return (
              <li
                key={rel.id}
                className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5 text-sm"
              >
                <span className="w-36 shrink-0 text-muted-foreground">
                  {outgoing ? RELATIONSHIP_LABELS[rel.type] : RELATIONSHIP_INVERSE_LABELS[rel.type]}
                </span>
                {other ? (
                  <Link
                    href={href(`/inventory/${other.id}`)}
                    className="font-medium hover:underline"
                  >
                    {other.name}
                  </Link>
                ) : (
                  <span className="text-muted-foreground">Unknown resource</span>
                )}
                {other && (
                  <span className="text-xs text-muted-foreground">
                    {typeLabel(other.providerType, other.kind)}
                  </span>
                )}
                {rel.origin !== "verified" && (
                  <Badge variant="outline" className="ml-auto">
                    {rel.origin === "inferred" ? "Inferred" : "Added by hand"}
                  </Badge>
                )}
              </li>
            );
          })}
        </ul>
        <p className="mt-2 text-xs text-muted-foreground">
          Read from the properties Azure returned.
          {q.data!.relationships.some((x) => x.origin === "inferred") &&
            " Inferred: CloudLedger concluded it from a tag Azure sets, not from a property that names the other resource."}
        </p>
        <Button asChild variant="link" size="sm" className="mt-1 px-0">
          <Link href={href(`/map?client=${r.clientId}&focus=${r.id}`)}>
            View on infrastructure map
          </Link>
        </Button>
      </CardContent>
    </Card>
  );
}

function Costs({ resource: r }: { resource: Resource }) {
  const to = todayISO();
  const from = addDays(to, -29);
  const can = useCan();
  // F-01: the subscription's cost read decides whether "no records" means anything.
  const costRead = useCostRead(r.clientId, r.subscriptionId);
  const q = useRepoQuery(
    ["resource-costs", r.id, from],
    async (repo) => {
      const [rows, subscriptions] = await Promise.all([
        repo.resourceDailyCosts(r.id, from, to),
        repo.listSubscriptions(r.clientId),
      ]);
      return { rows, coverage: costCoverage(subscriptions, r.subscriptionId) };
    },
    {
      enabled: can("costs.view"),
    },
  );
  if (!can("costs.view"))
    return <DataUnavailable title="Cost data is not available for your role" />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (q.isLoading) return <LoadingBlock />;
  if (!costRead)
    return (
      <ConnectionsPending clientId={r.clientId}>
        <LoadingBlock />
      </ConnectionsPending>
    );
  const rows = q.data?.rows ?? [];
  const coverage = q.data?.coverage ?? { from: null, settledThrough: null };
  const currencies = [...new Set(rows.map((x) => x.currency))];
  if (!currencies.length)
    return (
      <DataUnavailable
        title={
          costRead.complete
            ? "Azure Cost Management returned no cost records for this resource in the last 30 days"
            : costEmptyLabel(costRead)
        }
        reason={
          costRead.complete
            ? costReadNote(costRead)
            : `${asSentence(costEmptyText(costRead))} Whether this resource has costs is unknown.`
        }
        details={<CostReadDetails read={costRead} />}
      />
    );
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Daily cost, last 30 days</CardTitle>
          <CardDescription>
            Total <CurrencyAmounts totals={totalsByCurrency(rows)} />
          </CardDescription>
          <CostIncompleteNote read={costRead} />
        </div>
      </CardHeader>
      <CardContent className="space-y-6">
        {currencies.map((c) => (
          <TimeSeriesChart
            key={c}
            kind="bar"
            data={denseDailySeries(rows, c, from, to, coverage).map((p) => ({
              date: p.date,
              amount: p.amount,
            }))}
            series={[{ key: "amount", label: `Cost (${c})` }]}
            format={(v) => formatCurrency(v, c)}
            summary={`Daily cost of ${r.name} in ${c} over the last 30 days.`}
            height={220}
          />
        ))}
      </CardContent>
    </Card>
  );
}

function formatMetric(metric: MetricName, v: number): string {
  const unit = METRIC_META[metric].unit;
  if (unit === "percent") return `${formatNumber(v)}%`;
  if (unit === "ms") return `${formatNumber(v, { maximumFractionDigits: 0 })} ms`;
  if (unit === "bytes") return formatBytes(v);
  return formatNumber(v, { maximumFractionDigits: 0 });
}

function Metrics({ resource: r }: { resource: Resource }) {
  const [granularity, setGranularity] = useState<"PT1H" | "P1D">("PT1H");
  const q = useRepoQuery(["metrics", r.id, granularity], (repo) => {
    const now = Date.now();
    const days = granularity === "PT1H" ? 2 : 30;
    return repo.getMetrics({
      resourceId: r.id,
      metrics: METRIC_NAMES,
      granularity,
      from: new Date(now - days * 86_400_000).toISOString(),
      to: new Date(now).toISOString(),
    });
  });
  const byMetric = useMemo(() => {
    const m = new Map<MetricName, { date: string; value: number }[]>();
    for (const p of q.data ?? []) {
      const list = m.get(p.metric) ?? [];
      list.push({ date: p.t, value: p.value });
      m.set(p.metric, list);
    }
    for (const list of m.values()) list.sort((a, b) => a.date.localeCompare(b.date));
    return m;
  }, [q.data]);

  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  return (
    <div className="space-y-4">
      <Segmented
        aria-label="Time range"
        value={granularity}
        onValueChange={(v) => setGranularity(v as "PT1H" | "P1D")}
      >
        <SegmentedItem value="PT1H">48 hours (hourly)</SegmentedItem>
        <SegmentedItem value="P1D">30 days (daily)</SegmentedItem>
      </Segmented>
      {granularity === "PT1H" && byMetric.size > 0 && (
        <p className="text-xs text-muted-foreground">Times are in UTC.</p>
      )}
      {q.isLoading ? (
        <LoadingBlock />
      ) : byMetric.size === 0 ? (
        <DataUnavailable
          title="No metrics available"
          reason={noMetricsReason(metricAvailability(r), (t) =>
            t ? formatDate(t, { time: true }) : "time not recorded",
          )}
        />
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {[...byMetric.entries()].map(([metric, points]) => (
            <Card key={metric}>
              <CardHeader className="pb-1">
                <CardTitle>{metricLabel(metric, r.providerType)}</CardTitle>
              </CardHeader>
              <CardContent>
                <TimeSeriesChart
                  kind="line"
                  height={180}
                  data={points.map((p) => ({
                    // Two days of hours: without the day every hour would stand there twice.
                    date:
                      granularity === "PT1H"
                        ? `${formatShortDate(p.date.slice(0, 10))}, ${p.date.slice(11, 16)}`
                        : p.date.slice(0, 10),
                    value: p.value,
                  }))}
                  series={[{ key: "value", label: metricLabel(metric, r.providerType) }]}
                  format={(v) => formatMetric(metric, v)}
                  summary={`${metricLabel(metric, r.providerType)} for ${r.name}. Latest ${formatMetric(metric, points.at(-1)!.value)}.`}
                />
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

function SecurityAndRecs({ resource: r }: { resource: Resource }) {
  const href = useHref();
  const can = useCan();
  const findings = useRepoQuery(
    ["findings", "resource", r.id],
    (repo) => repo.listFindings({ resourceId: r.id }),
    {
      enabled: can("security.view"),
    },
  );
  const recs = useRepoQuery(["recommendations", "resource", r.id], (repo) =>
    repo.listRecommendations({ resourceId: r.id }),
  );
  // Only the connection that reads this resource says anything about it.
  const own = useOwnConnection(r);
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>Microsoft Defender for Cloud findings</CardTitle>
        </CardHeader>
        <CardContent>
          {can("security.view") && (
            <CapabilityReadState
              capability="defender"
              provider="Microsoft Defender for Cloud"
              clientId={r.clientId}
              connections={own}
            />
          )}
          {!can("security.view") ? (
            <DataUnavailable title="Security data is not available for your role" />
          ) : findings.error ? (
            <ErrorState error={findings.error} onRetry={() => void findings.refetch()} />
          ) : findings.isLoading ? (
            <LoadingBlock rows={3} />
          ) : !findings.data?.length ? (
            <NothingForResource
              resource={r}
              capability="defender"
              none="No current Defender for Cloud findings for this resource."
            />
          ) : (
            <ul className="divide-y">
              {findings.data.map((f) => (
                <li key={f.id} className="flex items-start gap-3 py-2.5">
                  <SeverityBadge severity={f.severity} className="mt-0.5" />
                  <Link
                    href={href(`/security?finding=${f.id}`)}
                    className="min-w-0 flex-1 text-sm hover:underline"
                  >
                    {f.title}
                  </Link>
                  <FindingStatusBadge status={f.status} />
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Azure Advisor recommendations</CardTitle>
        </CardHeader>
        <CardContent>
          <CapabilityReadState
            connections={own}
            capability="advisor"
            provider="Azure Advisor"
            clientId={r.clientId}
          />
          {recs.error ? (
            <ErrorState error={recs.error} onRetry={() => void recs.refetch()} />
          ) : recs.isLoading ? (
            <LoadingBlock rows={3} />
          ) : !recs.data?.length ? (
            <NothingForResource
              resource={r}
              capability="advisor"
              none="No current Azure Advisor recommendations for this resource."
            />
          ) : (
            <ul className="divide-y">
              {recs.data.map((x) => (
                <li key={x.id} className="flex items-start gap-3 py-2.5">
                  <PriorityBadge priority={x.impact} />
                  <div className="min-w-0 flex-1 text-sm">
                    <Link
                      href={href(`/recommendations?recommendation=${x.id}`)}
                      className="hover:underline"
                    >
                      {x.title}
                    </Link>
                    {advisorSavingsValues(x).length > 0 && (
                      <div className="text-xs">
                        <AdvisorSavingsCell rec={x} />
                        <span className="text-muted-foreground">
                          Savings estimate, {SAVINGS_PERIOD_SHORT}
                        </span>
                      </div>
                    )}
                  </div>
                  <RecommendationStatusBadge status={x.status} />
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function Changes({ resource: r }: { resource: Resource }) {
  const q = usePagedQuery(
    ["changes", "resource", r.id],
    (repo, at) => repo.listChanges({ resourceId: r.id, ...at }),
    { pageSize: DETAILED_PAGE_SIZE },
  );
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (q.isLoading) return <LoadingBlock />;
  if (!q.total)
    return (
      <EmptyState
        title="No changes recorded for this resource"
        description="CloudLedger compares each inventory read with the one before. Azure's own history is under Microsoft records."
      />
    );
  return (
    <Card>
      <CardContent className="pt-3">
        <PagedResults
          pagination={q.pagination}
          busy={q.busy}
          label="Changes of this resource"
          footerClassName="border-t px-0"
        >
          <ol className="divide-y">
            {q.rows.map((c) => (
              <li key={c.id} className="py-2">
                <p className="text-sm font-medium wrap-anywhere">{c.summary}</p>
                <p className="text-xs text-muted-foreground">
                  {formatDate(c.detectedAt, { time: true })} · {c.actor ?? "Actor not reported"} ·{" "}
                  {CHANGE_SOURCE_LABELS[c.source]}
                </p>
                <ChangeDiff
                  diff={c.diff}
                  title={c.summary}
                  facts={<DetectedFacts change={c} />}
                  resourceId={r.externalId}
                />
              </li>
            ))}
          </ol>
        </PagedResults>
      </CardContent>
    </Card>
  );
}

function Configuration({ resource: r }: { resource: Resource }) {
  const [mode, setMode] = useState<"properties" | "json">("properties");
  const q = useRepoQuery(["resource", "full", r.id], async (repo) => {
    const page = await repo.listResources({
      ids: [r.id],
      withProperties: true,
      includeDeleted: true,
    });
    return page.rows[0] ?? null;
  });
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (q.isLoading) return <LoadingBlock />;
  const props = q.data?.properties ?? {};
  if (!Object.keys(props).length) return <DataUnavailable title="No configuration captured" />;
  // Both views show this one sanitized copy.
  const shown = sanitizeConfig(props) as Record<string, unknown>;
  return (
    <Card>
      <CardHeader className="flex-wrap">
        <div className="min-w-0">
          <CardTitle>Configuration snapshot</CardTitle>
          <CardDescription>
            From the last inventory read. What may hold a secret is left out or hidden, and fields
            that change by themselves (etags, timestamps) are not kept.
          </CardDescription>
        </div>
        <Segmented
          aria-label="Configuration view"
          value={mode}
          onValueChange={(v) => setMode(v as "properties" | "json")}
        >
          <SegmentedItem value="properties">Properties</SegmentedItem>
          <SegmentedItem value="json">Raw JSON</SegmentedItem>
        </Segmented>
      </CardHeader>
      <CardContent>
        {mode === "json" ? (
          <RawBlock
            label="Configuration (JSON)"
            text={JSON.stringify(shown, null, 2)}
            className="max-h-[36rem]"
          />
        ) : (
          <ConfigurationProperties properties={shown} />
        )}
      </CardContent>
    </Card>
  );
}

import type { HealthState, MetricPoint, MetricsCollectionStatus, Resource } from "./types";

export interface HealthSummary {
  healthy: number;
  warning: number;
  unhealthy: number;
  unknown: number;
  /** Resources Azure Resource Health has returned no availability status for. */
  notReported: number;
  withoutMetrics: number;
  staleMetrics: number;
  total: number;
}

/**
 * Resource types whose platform metrics CloudLedger collects (C1-15). The single source of the
 * collection scope: the Azure adapter's metric definitions (`METRIC_SPECS`) are typed to cover
 * exactly these types, so the synchronization and every page agree. A type outside this list is
 * outside CloudLedger's collection scope; that says nothing about whether Azure emits metrics.
 */
export const METRIC_COLLECTED_TYPES = [
  "microsoft.compute/virtualmachines",
  "microsoft.web/sites",
  "microsoft.web/serverfarms",
  "microsoft.sql/servers/databases",
  "microsoft.storage/storageaccounts",
  "microsoft.containerservice/managedclusters",
  "microsoft.dbforpostgresql/flexibleservers",
  "microsoft.cache/redis",
  "microsoft.network/applicationgateways",
  "microsoft.network/loadbalancers",
] as const;
export type MetricCollectedType = (typeof METRIC_COLLECTED_TYPES)[number];

/** Resource types for which platform metrics are expected (others are not "missing"). */
export const METRIC_CAPABLE_TYPES: ReadonlySet<string> = new Set(METRIC_COLLECTED_TYPES);

/**
 * Whether Azure Resource Health has returned an availability status for this resource. Every
 * resource type is read (OD-C03-13); a resource Microsoft returned no status for has no Resource
 * Health data and is never counted with a state (F-12 addendum).
 */
export function hasHealthData(r: Pick<Resource, "healthCheckedAt">): boolean {
  return r.healthCheckedAt != null;
}

/**
 * Whether platform metrics should exist for this resource right now. Stopped or deallocated
 * VMs and consumption (Y1) plans emit no metrics, so their absence is not a monitoring gap.
 */
export function expectsMetrics(r: Pick<Resource, "providerType" | "status" | "sku">): boolean {
  const type = r.providerType.toLowerCase();
  if (!METRIC_CAPABLE_TYPES.has(type)) return false;
  return notExpectedReason(r) === null;
}

function notExpectedReason(
  r: Pick<Resource, "providerType" | "status" | "sku">,
): "stopped" | "consumption_plan" | null {
  const type = r.providerType.toLowerCase();
  const status = (r.status ?? "").toLowerCase();
  if (type === "microsoft.compute/virtualmachines" && /stopped|deallocated/.test(status))
    return "stopped";
  if (type === "microsoft.web/serverfarms" && /^y1$/i.test(r.sku ?? "")) return "consumption_plan";
  return null;
}

/**
 * What CloudLedger knows about a resource's platform metrics (C1-15), from the collection scope
 * and the outcome the synchronization recorded for its last metric read (`metrics_status`,
 * CB-10, CB-46). The recorded evidence decides the state: the synchronization reads every type in
 * scope, stopped VMs and consumption plans included, so a resource in scope without a recorded
 * outcome was never read (rows from before C1 included), whatever its state (CX-R1-08). The
 * resource's state is reported beside it as context, never in place of it.
 */
export type MetricAvailability =
  | { state: "not_in_scope" }
  | { state: "never_attempted"; context: MetricContext }
  | {
      state: MetricsCollectionStatus;
      attemptedAt: string | null;
      collectedAt: string | null;
      context: MetricContext;
    };

/** A resource state for which CloudLedger expects no platform metrics, or null. */
export type MetricContext = "stopped" | "consumption_plan" | null;

export function metricAvailability(
  r: Pick<
    Resource,
    | "providerType"
    | "status"
    | "sku"
    | "metricsStatus"
    | "metricsAttemptedAt"
    | "metricsCollectedAt"
  >,
): MetricAvailability {
  if (!METRIC_CAPABLE_TYPES.has(r.providerType.toLowerCase())) return { state: "not_in_scope" };
  const context = notExpectedReason(r);
  if (!r.metricsStatus) return { state: "never_attempted", context };
  return {
    state: r.metricsStatus,
    attemptedAt: r.metricsAttemptedAt ?? null,
    collectedAt: r.metricsCollectedAt ?? null,
    context,
  };
}

const CONTEXT_TEXT: Record<Exclude<MetricContext, null>, string> = {
  stopped:
    "The virtual machine is stopped or deallocated; CloudLedger expects no platform metrics while it is.",
  consumption_plan:
    "This is a consumption (Y1) plan; CloudLedger expects no platform metrics for it.",
};

/**
 * Why a resource's Metrics tab has no data points to show (C1-15, C1A-05). Every sentence states
 * only what CloudLedger recorded; none claims what Azure emits. `formatTime` renders a timestamp.
 */
export function noMetricsReason(
  a: MetricAvailability,
  formatTime: (iso: string | null) => string,
): string {
  if (a.state === "not_in_scope")
    return "CloudLedger does not collect platform metrics for this resource type.";
  const outcome = (() => {
    switch (a.state) {
      case "never_attempted":
        return "CloudLedger has not read metrics for this resource yet; they are read during synchronization.";
      case "no_data":
        return `Azure Monitor returned no data points for this resource at the last read (${formatTime(a.attemptedAt)}).`;
      case "rejected":
        return `Azure Monitor returned data points at the last read (${formatTime(a.attemptedAt)}), but none could be used.`;
      case "failed":
        return `The last metric read failed (${formatTime(a.attemptedAt)}); see the connection's synchronization details.`;
      case "deferred":
        return `The last metric read was postponed after a temporary failure (${formatTime(a.attemptedAt)}); it is retried at the next synchronization.`;
      case "partial":
      case "collected":
        return `No data points in the selected range. Metrics were last stored ${formatTime(a.collectedAt)}${a.state === "partial" ? "; some metrics could not be read at the last attempt" : ""}.`;
    }
  })();
  return a.context ? `${outcome} ${CONTEXT_TEXT[a.context]}` : outcome;
}

/**
 * Arrival of platform metrics for one resource (F-03, CBD-31): the single definition used by
 * Monitoring, the Operational health report and their exports. It says only whether CloudLedger
 * holds recent points; it is never a health statement.
 *
 * - `excluded`: outside the collection scope, or a state in which CloudLedger expects no metrics
 *   (stopped VM, consumption plan); not part of the denominator;
 * - `never_attempted`: no metric read recorded yet;
 * - `failed`: the latest read failed, was postponed or returned nothing usable, and no point is stored;
 * - `no_points`: the latest read completed and Azure Monitor returned no data points;
 * - `stale`: points are stored, the newest is older than the organization's `stale_after_hours`;
 * - `recent`: the newest stored point is within the threshold.
 * `incomplete` marks a latest read in which some metrics could not be read or used (for example
 * a metric Azure rejected as not valid for the resource).
 */
export type MetricArrivalState =
  "excluded" | "never_attempted" | "failed" | "no_points" | "stale" | "recent";

export interface MetricArrival {
  state: MetricArrivalState;
  latestAt: string | null;
  incomplete: boolean;
}

export function metricArrival(
  r: Pick<
    Resource,
    "providerType" | "status" | "sku" | "deletedAt" | "metricsStatus" | "metricsAttemptedAt"
  >,
  latestAt: string | null | undefined,
  now: Date,
  staleAfterHours: number,
): MetricArrival {
  const latest = latestAt ?? null;
  const incomplete = r.metricsStatus === "partial";
  if (r.deletedAt || !expectsMetrics(r)) return { state: "excluded", latestAt: latest, incomplete };
  if (latest) {
    const age = now.getTime() - Date.parse(latest);
    return {
      state: age > staleAfterHours * 3_600_000 ? "stale" : "recent",
      latestAt: latest,
      incomplete,
    };
  }
  if (!r.metricsStatus) return { state: "never_attempted", latestAt: null, incomplete };
  if (r.metricsStatus === "no_data") return { state: "no_points", latestAt: null, incomplete };
  if (r.metricsStatus === "collected" || r.metricsStatus === "partial")
    // Points were stored and have since aged out of the retained window.
    return { state: "no_points", latestAt: null, incomplete };
  return { state: "failed", latestAt: null, incomplete };
}

export const METRIC_ARRIVAL_LABELS: Record<Exclude<MetricArrivalState, "excluded">, string> = {
  never_attempted: "Not read yet",
  failed: "Latest read failed or returned nothing usable",
  no_points: "No data points returned",
  stale: "Stale: newest point older than the threshold",
  recent: "Recent points",
};

export interface MetricArrivalSummary {
  /** Resources for which CloudLedger expects platform metrics (the denominator). */
  eligible: number;
  counts: Record<Exclude<MetricArrivalState, "excluded">, number>;
  /** Eligible resources whose latest read was incomplete (some metrics not read or not usable). */
  incomplete: number;
  /** Eligible resources without recent points, with their state. */
  gaps: { resource: Resource; arrival: MetricArrival }[];
}

export function metricArrivalSummary(
  resources: readonly Resource[],
  latestMetricAt: ReadonlyMap<string, string>,
  now: Date,
  staleAfterHours: number,
): MetricArrivalSummary {
  const counts = { never_attempted: 0, failed: 0, no_points: 0, stale: 0, recent: 0 };
  const gaps: MetricArrivalSummary["gaps"] = [];
  let eligible = 0;
  let incomplete = 0;
  for (const r of resources) {
    const a = metricArrival(r, latestMetricAt.get(r.id), now, staleAfterHours);
    if (a.state === "excluded") continue;
    eligible++;
    counts[a.state]++;
    if (a.incomplete) incomplete++;
    if (a.state !== "recent") gaps.push({ resource: r, arrival: a });
  }
  return { eligible, counts, incomplete, gaps };
}

/** Breakdown of the resources without recent points, with the threshold in force. */
export function metricArrivalHint(s: MetricArrivalSummary, staleAfterHours: number): string {
  const parts = [
    `${s.counts.stale} stale (older than ${staleAfterHours} h)`,
    `${s.counts.no_points} no points returned`,
    s.counts.failed ? `${s.counts.failed} read failed` : null,
    s.counts.never_attempted ? `${s.counts.never_attempted} not read yet` : null,
    s.incomplete ? `${s.incomplete} with an incomplete latest read` : null,
  ].filter(Boolean);
  return parts.join(" · ");
}

/** Empty state of the list of resources without recent points (page, report and CSV). */
export const METRIC_ARRIVAL_EMPTY =
  "Every resource CloudLedger reads platform metrics for has recent data points.";

/**
 * @param latestMetricAt latest metric timestamp per resource id
 * @param staleAfterHours the organization's freshness threshold (`stale_after_hours`, C1-16);
 *   metrics whose latest point is older are counted as stale
 */
export function summarizeHealth(
  resources: readonly Resource[],
  latestMetricAt: ReadonlyMap<string, string>,
  now: Date,
  staleAfterHours: number,
): HealthSummary {
  const s: HealthSummary = {
    healthy: 0,
    warning: 0,
    unhealthy: 0,
    unknown: 0,
    notReported: 0,
    withoutMetrics: 0,
    staleMetrics: 0,
    total: 0,
  };
  for (const r of resources) {
    if (r.deletedAt) continue;
    s.total++;
    if (hasHealthData(r)) s[r.healthState]++;
    else s.notReported++;
    // Same definition as metricArrival (F-03): stale points are not "without metrics".
    const a = metricArrival(r, latestMetricAt.get(r.id), now, staleAfterHours);
    if (a.state === "stale") s.staleMetrics++;
    else if (a.state !== "excluded" && a.state !== "recent") s.withoutMetrics++;
  }
  return s;
}

export function latestMetricTimes(points: readonly MetricPoint[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const p of points) {
    const prev = out.get(p.resourceId);
    if (!prev || p.t > prev) out.set(p.resourceId, p.t);
  }
  return out;
}

/** Label of a resource's availability: Microsoft's label, or that none was returned. */
export function healthLabel(r: Pick<Resource, "healthState" | "healthCheckedAt">): string {
  return hasHealthData(r) ? HEALTH_LABELS[r.healthState] : NO_HEALTH_DATA;
}
export const NO_HEALTH_DATA = "No Resource Health data returned";

/** Azure Resource Health's own availability labels (stored keys map 1:1). */
export const HEALTH_LABELS: Record<HealthState, string> = {
  healthy: "Available",
  warning: "Degraded",
  unhealthy: "Unavailable",
  unknown: "Unknown",
};

/** Maps an Azure Resource Health availability state to CloudLedger's health state. */
export function mapAvailabilityState(state: string | null | undefined): HealthState {
  switch ((state ?? "").toLowerCase()) {
    case "available":
      return "healthy";
    case "degraded":
      return "warning";
    case "unavailable":
      return "unhealthy";
    default:
      return "unknown";
  }
}

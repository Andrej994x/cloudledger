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
  const staleAfterMs = staleAfterHours * 3_600_000;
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
    if (expectsMetrics(r)) {
      const latest = latestMetricAt.get(r.id);
      if (!latest) s.withoutMetrics++;
      else if (now.getTime() - new Date(latest).getTime() > staleAfterMs) s.staleMetrics++;
    }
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

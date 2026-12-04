import type { HealthState, MetricPoint, Resource } from "./types";

export interface HealthSummary {
  healthy: number;
  warning: number;
  unhealthy: number;
  unknown: number;
  withoutMetrics: number;
  staleMetrics: number;
  total: number;
}

/** Resource types for which platform metrics are expected (others are not "missing"). */
export const METRIC_CAPABLE_TYPES = new Set([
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
]);

export function expectsMetrics(r: Pick<Resource, "providerType">): boolean {
  return METRIC_CAPABLE_TYPES.has(r.providerType.toLowerCase());
}

/**
 * @param latestMetricAt latest metric timestamp per resource id
 * @param staleAfterMs metrics older than this are considered stale (default 48h)
 */
export function summarizeHealth(
  resources: readonly Resource[],
  latestMetricAt: ReadonlyMap<string, string>,
  now: Date,
  staleAfterMs = 48 * 3_600_000,
): HealthSummary {
  const s: HealthSummary = {
    healthy: 0,
    warning: 0,
    unhealthy: 0,
    unknown: 0,
    withoutMetrics: 0,
    staleMetrics: 0,
    total: 0,
  };
  for (const r of resources) {
    if (r.deletedAt) continue;
    s.total++;
    s[r.healthState]++;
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

export const HEALTH_LABELS: Record<HealthState, string> = {
  healthy: "Healthy",
  warning: "Warning",
  unhealthy: "Unhealthy",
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

import type { HealthState, MetricPoint, Resource } from "./types";

export interface HealthSummary {
  healthy: number;
  warning: number;
  unhealthy: number;
  unknown: number;
  /** Resources whose type Azure Resource Health does not report on. */
  notReported: number;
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

/** Resource types for which Azure Resource Health reports an availability state. */
export const HEALTH_REPORTING_TYPES = new Set([
  "microsoft.compute/virtualmachines",
  "microsoft.web/sites",
  "microsoft.web/serverfarms",
  "microsoft.sql/servers/databases",
  "microsoft.storage/storageaccounts",
  "microsoft.keyvault/vaults",
  "microsoft.network/loadbalancers",
  "microsoft.network/applicationgateways",
  "microsoft.network/publicipaddresses",
  "microsoft.containerservice/managedclusters",
  "microsoft.containerregistry/registries",
  "microsoft.cache/redis",
  "microsoft.dbforpostgresql/flexibleservers",
  "microsoft.dbformysql/flexibleservers",
  "microsoft.servicebus/namespaces",
  "microsoft.eventhub/namespaces",
  "microsoft.operationalinsights/workspaces",
  "microsoft.insights/components",
  "microsoft.documentdb/databaseaccounts",
]);

export function reportsHealth(providerType: string): boolean {
  return HEALTH_REPORTING_TYPES.has(providerType.toLowerCase());
}

/**
 * Whether platform metrics should exist for this resource right now. Stopped or deallocated
 * VMs and consumption (Y1) plans emit no metrics, so their absence is not a monitoring gap.
 */
export function expectsMetrics(r: Pick<Resource, "providerType" | "status" | "sku">): boolean {
  const type = r.providerType.toLowerCase();
  if (!METRIC_CAPABLE_TYPES.has(type)) return false;
  const status = (r.status ?? "").toLowerCase();
  if (type === "microsoft.compute/virtualmachines" && /stopped|deallocated/.test(status))
    return false;
  if (type === "microsoft.web/serverfarms" && /^y1$/i.test(r.sku ?? "")) return false;
  return true;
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
    notReported: 0,
    withoutMetrics: 0,
    staleMetrics: 0,
    total: 0,
  };
  for (const r of resources) {
    if (r.deletedAt) continue;
    s.total++;
    if (reportsHealth(r.providerType)) s[r.healthState]++;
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

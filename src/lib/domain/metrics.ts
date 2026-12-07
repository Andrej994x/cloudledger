import type { MetricName } from "./types";

/** How each normalized metric is aggregated into a time bucket (matches Azure Monitor). */
export const METRIC_AGGREGATION: Record<MetricName, "average" | "maximum" | "total"> = {
  cpu_percent: "average",
  memory_percent: "average",
  requests: "total",
  http_5xx: "total",
  response_time_ms: "average",
  dtu_percent: "average",
  storage_percent: "average",
  availability_percent: "average",
  network_in_bytes: "total",
  network_out_bytes: "total",
  disk_iops: "average",
};

export const METRIC_META: Record<
  MetricName,
  { label: string; unit: "percent" | "count" | "ms" | "bytes" | "iops" }
> = {
  cpu_percent: { label: "CPU", unit: "percent" },
  memory_percent: { label: "Memory", unit: "percent" },
  requests: { label: "Requests", unit: "count" },
  http_5xx: { label: "HTTP 5xx errors", unit: "count" },
  response_time_ms: { label: "Response time", unit: "ms" },
  dtu_percent: { label: "DTU utilization", unit: "percent" },
  storage_percent: { label: "Storage used", unit: "percent" },
  availability_percent: { label: "Availability", unit: "percent" },
  network_in_bytes: { label: "Network in", unit: "bytes" },
  network_out_bytes: { label: "Network out", unit: "bytes" },
  disk_iops: { label: "Disk IOPS", unit: "iops" },
};

export const METRIC_NAMES = Object.keys(METRIC_META) as MetricName[];

/**
 * Resource-specific meanings of a normalized metric (F-187). Several Azure metrics map to
 * `requests` but count different things (Microsoft supported-metrics reference, verified
 * 2026-12-07): Application Gateway `TotalRequests` counts successful requests served; App
 * Service `Requests` counts all requests regardless of status code; Storage `Transactions`
 * include successful and failed requests.
 */
const METRIC_LABELS_BY_TYPE: Record<string, Partial<Record<MetricName, string>>> = {
  "microsoft.network/applicationgateways": { requests: "Successful requests served" },
  "microsoft.web/sites": { requests: "Requests (all status codes)" },
  "microsoft.storage/storageaccounts": { requests: "Transactions (incl. failed)" },
};

/** The label of `metric` for a resource of `providerType`. */
export function metricLabel(metric: MetricName, providerType?: string | null): string {
  return (
    (providerType && METRIC_LABELS_BY_TYPE[providerType.toLowerCase()]?.[metric]) ??
    METRIC_META[metric].label
  );
}

export const RELATIONSHIP_LABELS = {
  hosted_on: "Hosted on",
  attached_to: "Attached to",
  member_of: "Member of",
  secured_by: "Secured by",
  exposes: "Exposes",
  connects_to: "Connects to",
  uses_identity: "Uses identity",
  private_link: "Private link",
  monitors: "Monitors",
  depends_on: "Depends on",
  contains: "Contains",
} as const;

/** The same relationships read from the target's side ("asp-1 hosts app-1"). */
export const RELATIONSHIP_INVERSE_LABELS: Record<keyof typeof RELATIONSHIP_LABELS, string> = {
  hosted_on: "Hosts",
  attached_to: "Has attached",
  member_of: "Has member",
  secured_by: "Secures",
  exposes: "Exposed by",
  connects_to: "Receives connections from",
  uses_identity: "Identity used by",
  private_link: "Private link from",
  monitors: "Monitored by",
  depends_on: "Required by",
  contains: "Contained in",
};

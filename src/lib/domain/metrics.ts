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

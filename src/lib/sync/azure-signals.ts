import type { MetricName } from "@/lib/domain/types";

/**
 * Mapping of Azure-specific signals (Resource Health, Defender for Cloud, Advisor, Azure
 * Monitor metric names) to CloudLedger's provider-independent model. Pure functions.
 */

export interface MetricSpec {
  azureName: string;
  metric: MetricName;
  aggregation: "Average" | "Total";
  /** Multiplier applied to the Azure value (e.g. seconds → milliseconds). */
  scale?: number;
}

export const METRIC_SPECS: Record<string, readonly MetricSpec[]> = {
  "microsoft.compute/virtualmachines": [
    { azureName: "Percentage CPU", metric: "cpu_percent", aggregation: "Average" },
    { azureName: "Network In Total", metric: "network_in_bytes", aggregation: "Total" },
    { azureName: "Network Out Total", metric: "network_out_bytes", aggregation: "Total" },
  ],
  "microsoft.web/sites": [
    { azureName: "Requests", metric: "requests", aggregation: "Total" },
    { azureName: "Http5xx", metric: "http_5xx", aggregation: "Total" },
    {
      azureName: "HttpResponseTime",
      metric: "response_time_ms",
      aggregation: "Average",
      scale: 1000,
    },
  ],
  "microsoft.web/serverfarms": [
    { azureName: "CpuPercentage", metric: "cpu_percent", aggregation: "Average" },
    { azureName: "MemoryPercentage", metric: "memory_percent", aggregation: "Average" },
  ],
  "microsoft.sql/servers/databases": [
    { azureName: "cpu_percent", metric: "cpu_percent", aggregation: "Average" },
    { azureName: "dtu_consumption_percent", metric: "dtu_percent", aggregation: "Average" },
    { azureName: "storage_percent", metric: "storage_percent", aggregation: "Average" },
  ],
  "microsoft.storage/storageaccounts": [
    { azureName: "Availability", metric: "availability_percent", aggregation: "Average" },
    { azureName: "Transactions", metric: "requests", aggregation: "Total" },
  ],
  "microsoft.containerservice/managedclusters": [
    { azureName: "node_cpu_usage_percentage", metric: "cpu_percent", aggregation: "Average" },
    {
      azureName: "node_memory_working_set_percentage",
      metric: "memory_percent",
      aggregation: "Average",
    },
  ],
  "microsoft.dbforpostgresql/flexibleservers": [
    { azureName: "cpu_percent", metric: "cpu_percent", aggregation: "Average" },
    { azureName: "memory_percent", metric: "memory_percent", aggregation: "Average" },
    { azureName: "storage_percent", metric: "storage_percent", aggregation: "Average" },
  ],
  "microsoft.cache/redis": [
    { azureName: "percentProcessorTime", metric: "cpu_percent", aggregation: "Average" },
    { azureName: "usedmemorypercentage", metric: "memory_percent", aggregation: "Average" },
  ],
  "microsoft.network/applicationgateways": [
    { azureName: "TotalRequests", metric: "requests", aggregation: "Total" },
  ],
  "microsoft.network/loadbalancers": [
    { azureName: "VipAvailability", metric: "availability_percent", aggregation: "Average" },
  ],
};

export type AvailabilityState = "available" | "degraded" | "unavailable" | "unknown";

export function availabilityState(value: unknown): AvailabilityState {
  switch (String(value ?? "").toLowerCase()) {
    case "available":
      return "available";
    case "degraded":
      return "degraded";
    case "unavailable":
      return "unavailable";
    default:
      return "unknown";
  }
}

export interface HealthSignal {
  externalId: string;
  targetResourceId: string;
  state: AvailabilityState;
  summary: string | null;
  reason: string | null;
  occurredAt: string | null;
}

/** Resource Graph `healthresources` availabilityStatuses row. */
export function parseHealthRow(row: { id?: unknown; properties?: unknown }): HealthSignal | null {
  const p = (row.properties ?? {}) as Record<string, unknown>;
  const id = typeof row.id === "string" ? row.id : null;
  // The status id is "<resourceId>/providers/Microsoft.ResourceHealth/availabilityStatuses/current".
  const target =
    typeof p.targetResourceId === "string"
      ? p.targetResourceId
      : (id?.replace(/\/providers\/microsoft\.resourcehealth\/availabilitystatuses\/.*$/i, "") ??
        null);
  if (!id || !target) return null;
  return {
    externalId: id,
    targetResourceId: target,
    state: availabilityState(p.availabilityState),
    summary: typeof p.summary === "string" ? p.summary.slice(0, 4000) : null,
    reason: typeof p.reasonType === "string" ? p.reasonType : null,
    occurredAt:
      typeof p.occuredTime === "string"
        ? p.occuredTime
        : typeof p.occurredTime === "string"
          ? p.occurredTime
          : null,
  };
}

export interface DefenderSignal {
  externalId: string;
  resourceId: string | null;
  title: string;
  severity: "high" | "medium" | "low";
  description: string;
  remediation: string | null;
  portalUrl: string | null;
}

/** Resource Graph `securityresources` assessment row (status Unhealthy). */
export function parseDefenderRow(row: {
  id?: unknown;
  properties?: unknown;
}): DefenderSignal | null {
  const p = (row.properties ?? {}) as Record<string, unknown>;
  const meta = (p.metadata ?? {}) as Record<string, unknown>;
  const details = (p.resourceDetails ?? {}) as Record<string, unknown>;
  const links = (p.links ?? {}) as Record<string, unknown>;
  if (typeof row.id !== "string") return null;
  const sev = String(meta.severity ?? "").toLowerCase();
  const portal = typeof links.azurePortal === "string" ? links.azurePortal : null;
  const resourceId =
    typeof details.Id === "string"
      ? details.Id
      : typeof details.id === "string"
        ? details.id
        : // Assessment ids are "<resourceId>/providers/Microsoft.Security/assessments/<guid>".
          row.id.replace(/\/providers\/microsoft\.security\/assessments\/.*$/i, "");
  return {
    externalId: row.id,
    resourceId: resourceId.startsWith("/subscriptions/") ? resourceId : null,
    title: String(p.displayName ?? meta.displayName ?? "Defender for Cloud recommendation").slice(
      0,
      300,
    ),
    severity: sev === "high" ? "high" : sev === "low" ? "low" : "medium",
    description:
      String(meta.description ?? p.displayName ?? "").slice(0, 4000) || "See Defender for Cloud.",
    remediation:
      typeof meta.remediationDescription === "string"
        ? meta.remediationDescription.slice(0, 4000)
        : null,
    portalUrl: portal
      ? portal.startsWith("https://")
        ? portal
        : `https://${portal.replace(/^\/+/, "")}`
      : null,
  };
}

/**
 * Advisor lifecycle state, `properties.recommendationStatus` in Resource Graph (Microsoft:
 * "Query Azure Advisor data with Azure Resource Graph", verified 2026-12-07): New,
 * InProgress, Completed, Postponed, Dismissed. Null when absent or not a documented value.
 */
export type AdvisorStatus = "New" | "InProgress" | "Completed" | "Postponed" | "Dismissed";
const ADVISOR_STATUSES: readonly AdvisorStatus[] = [
  "New",
  "InProgress",
  "Completed",
  "Postponed",
  "Dismissed",
];

/**
 * Whether an Advisor state means "not currently actionable" (F-185). Security
 * recommendations are exempt: Microsoft supports only the Active state for that category and
 * notes their Completed state "may not reflect the current status".
 */
export function advisorInactive(a: Pick<AdvisorSignal, "status" | "category">): boolean {
  return (
    (a.status === "Completed" || a.status === "Postponed" || a.status === "Dismissed") &&
    a.category.toLowerCase() !== "security"
  );
}

export interface AdvisorSignal {
  externalId: string;
  status: AdvisorStatus | null;
  category: string;
  impact: "High" | "Medium" | "Low";
  impactedField: string;
  resourceId: string | null;
  problem: string;
  solution: string;
  savings: number | null;
  savingsCurrency: string | null;
}

/** Resource Graph `advisorresources` recommendation row. */
export function parseAdvisorRow(row: { id?: unknown; properties?: unknown }): AdvisorSignal | null {
  const p = (row.properties ?? {}) as Record<string, unknown>;
  const short = (p.shortDescription ?? {}) as Record<string, unknown>;
  const meta = (p.resourceMetadata ?? {}) as Record<string, unknown>;
  const ext = (p.extendedProperties ?? {}) as Record<string, unknown>;
  if (typeof row.id !== "string" || typeof short.problem !== "string") return null;
  const impact = String(p.impact ?? "Medium");
  const savings = Number(ext.savingsAmount ?? (Number(ext.annualSavingsAmount) / 12 || NaN));
  const currency =
    typeof ext.savingsCurrency === "string" ? ext.savingsCurrency.toUpperCase() : null;
  const hasSavings =
    Number.isFinite(savings) && savings > 0 && !!currency && /^[A-Z]{3}$/.test(currency);
  const rawStatus = typeof p.recommendationStatus === "string" ? p.recommendationStatus : "";
  const status =
    ADVISOR_STATUSES.find((s) => s.toLowerCase() === rawStatus.trim().toLowerCase()) ?? null;
  return {
    externalId: row.id,
    status,
    category: String(p.category ?? "OperationalExcellence"),
    impact: impact === "High" || impact === "Low" ? impact : "Medium",
    impactedField: String(p.impactedField ?? ""),
    resourceId: typeof meta.resourceId === "string" ? meta.resourceId : null,
    problem: short.problem.slice(0, 300),
    solution: String(short.solution ?? short.problem).slice(0, 4000),
    savings: hasSavings ? Math.round(savings * 100) / 100 : null,
    savingsCurrency: hasSavings ? currency : null,
  };
}

/** Azure Service Health event kinds CloudLedger records (F-14). */
export const SERVICE_HEALTH_TYPES = [
  "ServiceIssue",
  "PlannedMaintenance",
  "HealthAdvisory",
  "SecurityAdvisory",
] as const;
export type ServiceHealthType = (typeof SERVICE_HEALTH_TYPES)[number];

export interface ServiceHealthSignal {
  /** ARG id of the event under one subscription (unique per subscription). */
  externalId: string;
  trackingId: string;
  subscriptionId: string;
  eventType: ServiceHealthType;
  /** "Active" / "Resolved" as reported; null when absent or unrecognized. */
  status: "Active" | "Resolved" | null;
  title: string;
  summary: string | null;
  services: string[];
  regions: string[];
  startedAt: string | null;
  mitigatedAt: string | null;
  lastUpdatedAt: string | null;
}

const isoOrNull = (v: unknown): string | null => {
  if (typeof v !== "string" || v === "") return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};

/** Row of `RG_QUERIES.serviceHealth`; null when it is not a recognizable event. */
export function parseServiceHealthRow(row: Record<string, unknown>): ServiceHealthSignal | null {
  const id = typeof row.id === "string" ? row.id : null;
  const sub = typeof row.subscriptionId === "string" ? row.subscriptionId.toLowerCase() : null;
  const type = SERVICE_HEALTH_TYPES.find((t) => t === row.eventType);
  if (!id || !sub || !type) return null;
  const impact = Array.isArray(row.impact) ? row.impact : [];
  const services = new Set<string>();
  const regions = new Set<string>();
  for (const i of impact) {
    if (!i || typeof i !== "object") continue;
    const rec = i as Record<string, unknown>;
    // ARG keeps the event document's casing; both spellings are read.
    const svc = rec.ImpactedService ?? rec.impactedService;
    if (typeof svc === "string" && svc) services.add(svc);
    const regs = rec.ImpactedRegions ?? rec.impactedRegions;
    if (Array.isArray(regs))
      for (const r of regs) {
        const name =
          r && typeof r === "object"
            ? ((r as Record<string, unknown>).ImpactedRegion ??
              (r as Record<string, unknown>).impactedRegion)
            : null;
        if (typeof name === "string" && name) regions.add(name);
      }
  }
  const title = typeof row.title === "string" && row.title.trim() ? row.title.trim() : null;
  return {
    externalId: id.toLowerCase(),
    trackingId: typeof row.name === "string" ? row.name : id.split("/").at(-1)!,
    subscriptionId: sub,
    eventType: type,
    status: row.status === "Active" || row.status === "Resolved" ? row.status : null,
    title: (title ?? `Azure ${type}`).slice(0, 280),
    // Service Health summaries are HTML; CloudLedger shows plain text.
    summary:
      typeof row.summary === "string" && row.summary.trim()
        ? row.summary
            .replace(/<[^>]*>/g, " ")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 4000) || null
        : null,
    services: [...services].sort(),
    regions: [...regions].sort(),
    startedAt: isoOrNull(row.impactStart),
    mitigatedAt: isoOrNull(row.impactMitigation),
    lastUpdatedAt: isoOrNull(row.lastUpdate),
  };
}

/**
 * Whether the event is still in effect at `now`: a service issue while Azure reports it
 * Active; maintenance and advisories until their mitigation (end) time, or while Active when
 * no end time is given. Unknown status without an end time is treated as in effect (it is
 * shown, never hidden).
 */
export function serviceHealthOpen(s: ServiceHealthSignal, now: Date): boolean {
  if (s.status === "Resolved") return false;
  if (s.eventType === "ServiceIssue") return true;
  if (s.mitigatedAt) return Date.parse(s.mitigatedAt) > now.getTime();
  return true;
}

import { serviceEnd } from "@/lib/domain/health-event";
import {
  SERVICE_HEALTH_TYPES,
  type AdvisorSignal,
  type AdvisorStatus,
  type AvailabilityState,
  type DefenderClosedSignal,
  type DefenderSignal,
  type HealthSignal,
  type MetricSpec,
  type SecureScoreSignal,
  type ServiceHealthSignal,
  type ServiceHealthType,
} from "@/lib/cloud/contract";
import type { MetricCollectedType } from "@/lib/domain/health";
import { checkPositiveDecimal } from "@/lib/domain/decimal";
import { INEXACT_NUMBER } from "./transport";

export { serviceHealthOpen, SERVICE_HEALTH_TYPES } from "@/lib/cloud/contract";
export type {
  AdvisorSignal,
  AdvisorStatus,
  AvailabilityState,
  DefenderSignal,
  HealthSignal,
  MetricSpec,
  ServiceHealthSignal,
  ServiceHealthType,
};

/**
 * Mapping of Azure-specific signals (Resource Health, Defender for Cloud, Advisor, Azure
 * Monitor metric names) to CloudLedger's provider-independent model. Pure functions.
 */

/**
 * Azure Monitor metrics read per resource type. Typed to cover exactly the domain's collection
 * scope (`METRIC_COLLECTED_TYPES`, C1-15): a type added on one side and not the other does not
 * compile.
 */
export const METRIC_SPECS: Record<MetricCollectedType, readonly MetricSpec[]> = {
  "microsoft.compute/virtualmachines": [
    { providerName: "Percentage CPU", metric: "cpu_percent", aggregation: "Average" },
    { providerName: "Network In Total", metric: "network_in_bytes", aggregation: "Total" },
    { providerName: "Network Out Total", metric: "network_out_bytes", aggregation: "Total" },
  ],
  "microsoft.web/sites": [
    { providerName: "Requests", metric: "requests", aggregation: "Total" },
    { providerName: "Http5xx", metric: "http_5xx", aggregation: "Total" },
    {
      providerName: "HttpResponseTime",
      metric: "response_time_ms",
      aggregation: "Average",
      scale: 1000,
    },
  ],
  "microsoft.web/serverfarms": [
    { providerName: "CpuPercentage", metric: "cpu_percent", aggregation: "Average" },
    { providerName: "MemoryPercentage", metric: "memory_percent", aggregation: "Average" },
  ],
  "microsoft.sql/servers/databases": [
    { providerName: "cpu_percent", metric: "cpu_percent", aggregation: "Average" },
    { providerName: "dtu_consumption_percent", metric: "dtu_percent", aggregation: "Average" },
    { providerName: "storage_percent", metric: "storage_percent", aggregation: "Average" },
  ],
  "microsoft.storage/storageaccounts": [
    { providerName: "Availability", metric: "availability_percent", aggregation: "Average" },
    { providerName: "Transactions", metric: "requests", aggregation: "Total" },
  ],
  "microsoft.containerservice/managedclusters": [
    { providerName: "node_cpu_usage_percentage", metric: "cpu_percent", aggregation: "Average" },
    {
      providerName: "node_memory_working_set_percentage",
      metric: "memory_percent",
      aggregation: "Average",
    },
  ],
  "microsoft.dbforpostgresql/flexibleservers": [
    { providerName: "cpu_percent", metric: "cpu_percent", aggregation: "Average" },
    { providerName: "memory_percent", metric: "memory_percent", aggregation: "Average" },
    { providerName: "storage_percent", metric: "storage_percent", aggregation: "Average" },
  ],
  "microsoft.cache/redis": [
    { providerName: "percentProcessorTime", metric: "cpu_percent", aggregation: "Average" },
    { providerName: "usedmemorypercentage", metric: "memory_percent", aggregation: "Average" },
  ],
  "microsoft.network/applicationgateways": [
    { providerName: "TotalRequests", metric: "requests", aggregation: "Total" },
  ],
  "microsoft.network/loadbalancers": [
    { providerName: "VipAvailability", metric: "availability_percent", aggregation: "Average" },
  ],
};

/**
 * Azure SQL Database service tiers of the vCore purchasing model, as `sku.tier` values. Microsoft
 * ("Compare vCore and DTU-based purchasing models"): the vCore model has the General Purpose,
 * Business Critical and Hyperscale tiers; the DTU model has Basic, Standard and Premium.
 */
const SQL_VCORE_TIERS = new Set(["generalpurpose", "businesscritical", "hyperscale"]);

/** Microsoft documents `dtu_consumption_percent` as "Applies to DTU-based databases". */
const SQL_DTU_METRIC = "dtu_consumption_percent";

/**
 * The SKU tier Azure Resource Manager reported for a database (stored with its properties), or
 * null when it reported none.
 */
function sqlTierOf(properties: Record<string, unknown> | null | undefined): string | null {
  const tier = (o: unknown) =>
    o && typeof o === "object" ? (o as { tier?: unknown }).tier : undefined;
  const t = tier(properties?.sku) ?? tier(properties?.currentSku);
  return typeof t === "string" ? t.toLowerCase() : null;
}

/**
 * Azure Monitor metrics to read for one resource. A database Microsoft reports in a vCore tier is
 * not asked for the DTU metric, which Microsoft documents for DTU-based databases only (Step A:
 * Azure rejected it for a General Purpose serverless database). Without a reported tier nothing
 * is assumed: every metric of the type is asked and a rejected name is recorded as before (CB-11).
 */
export function metricSpecsFor(
  providerType: string,
  properties?: Record<string, unknown> | null,
): readonly MetricSpec[] {
  const type = providerType.toLowerCase();
  const specs = (METRIC_SPECS as Record<string, readonly MetricSpec[] | undefined>)[type] ?? [];
  if (type !== "microsoft.sql/servers/databases") return specs;
  const tier = sqlTierOf(properties);
  return tier !== null && SQL_VCORE_TIERS.has(tier)
    ? specs.filter((s) => s.providerName !== SQL_DTU_METRIC)
    : specs;
}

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
    // Microsoft's severity only; anything else is "not provided", never a default (OD-C03-02).
    severity: sev === "high" || sev === "medium" || sev === "low" ? sev : null,
    description:
      typeof meta.description === "string" && meta.description.trim()
        ? meta.description.slice(0, 4000)
        : null,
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
 * Resource Graph `securityresources` assessment reported healthy (F-12): `code` is the
 * assessment's `properties.status.code` (Microsoft Defender for Cloud Assessments REST API,
 * AssessmentStatusCode). Any other value, NotApplicable included ("did not happen"), is
 * ignored: never a resolution.
 */
export function parseDefenderClosedRow(row: {
  id?: unknown;
  code?: unknown;
}): DefenderClosedSignal | null {
  if (typeof row.id !== "string" || typeof row.code !== "string") return null;
  const code = row.code.toLowerCase();
  return code === "healthy" ? { externalId: row.id, status: "Healthy" } : null;
}

/**
 * Advisor lifecycle state, `properties.recommendationStatus` in Resource Graph (Microsoft:
 * "Query Azure Advisor data with Azure Resource Graph", verified 2026-12-07): New,
 * InProgress, Completed, Postponed, Dismissed. Null when absent or not a documented value.
 */
const ADVISOR_STATUSES: readonly AdvisorStatus[] = [
  "New",
  "InProgress",
  "Completed",
  "Postponed",
  "Dismissed",
];

/** Resource Graph `advisorresources` recommendation row. */
export function parseAdvisorRow(row: { id?: unknown; properties?: unknown }): AdvisorSignal | null {
  if (typeof row.id !== "string" || !row.id) return null;
  const p = asObject(row.properties);
  const short = asObject(p.shortDescription);
  const meta = asObject(p.resourceMetadata);
  const ext = asObject(p.extendedProperties);
  const rawImpact = text(p.impact);
  const impact = IMPACTS.find((i) => i.toLowerCase() === rawImpact?.trim().toLowerCase()) ?? null;
  const rawStatus = text(p.recommendationStatus);
  const status =
    ADVISOR_STATUSES.find((s) => s.toLowerCase() === rawStatus?.trim().toLowerCase()) ?? null;
  const rawCurrency = text(ext.savingsCurrency);
  const currency =
    rawCurrency !== null && /^[A-Z]{3}$/.test(rawCurrency.trim()) ? rawCurrency.trim() : null;
  const savings: Pick<
    AdvisorSignal,
    "savingsAmount" | "annualSavingsAmount" | "savingsReturned" | "savingsUnusable"
  > = { savingsAmount: null, annualSavingsAmount: null, savingsReturned: [], savingsUnusable: [] };
  for (const field of ["savingsAmount", "annualSavingsAmount"] as const) {
    const v = ext[field];
    if (v === undefined || v === null) continue;
    const unusable = (source: string, reason: string) =>
      savings.savingsUnusable.push({ field, source: source.slice(0, 200), reason });
    if (v === INEXACT_NUMBER) {
      unusable("", "exact capture not supported by this runtime");
      continue;
    }
    if (typeof v === "number") {
      // Only the exact-text reader may deliver an Advisor amount (N8).
      unusable(String(v), "not captured exactly");
      continue;
    }
    if (typeof v !== "string") {
      unusable(JSON.stringify(v) ?? "", "not a decimal number");
      continue;
    }
    savings.savingsReturned.push({ field, source: v.slice(0, 200), currency: rawCurrency });
    const check = checkPositiveDecimal(v);
    if (!check.ok) unusable(v, check.reason);
    else if (!currency)
      unusable(
        v,
        "Azure Advisor returned a savings amount without a usable currency; not shown as a value",
      );
    else savings[field] = check.text;
  }
  const stored = savings.savingsAmount !== null || savings.annualSavingsAmount !== null;
  return {
    externalId: row.id,
    status,
    category: text(p.category),
    impact,
    impactedField: text(p.impactedField),
    resourceId: text(meta.resourceId),
    problem: text(short.problem)?.slice(0, 300) ?? null,
    solution: text(short.solution)?.slice(0, 4000) ?? null,
    ...savings,
    savingsCurrency: stored ? currency : null,
    raw: { impact: rawImpact, category: text(p.category), recommendationStatus: rawStatus },
  };
}

const IMPACTS = ["High", "Medium", "Low"] as const;

function asObject(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/** A non-empty string value, or null. */
function text(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v : null;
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
  const start = isoOrNull(row.impactStart);
  const startedAt = start?.startsWith("0001-") ? null : start;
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
    startedAt,
    mitigatedAt: serviceEnd(startedAt, isoOrNull(row.impactMitigation)),
    lastUpdatedAt: isoOrNull(row.lastUpdate),
  };
}

const finiteOrNull = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;
const textOrNull = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.slice(0, 300) : null;

/**
 * A Secure Score item or control row (Resource Graph `securityresources`, P-19). Values are
 * taken as Microsoft returned them; an absent or non-numeric value is null. Nothing is computed.
 */
export function parseSecureScoreRow(row: {
  id?: unknown;
  type?: unknown;
  name?: unknown;
  subscriptionId?: unknown;
  properties?: unknown;
}): SecureScoreSignal | null {
  if (typeof row.id !== "string" || typeof row.subscriptionId !== "string") return null;
  const p = (row.properties ?? {}) as Record<string, unknown>;
  const score = (p.score ?? {}) as Record<string, unknown>;
  const type = String(row.type ?? "").toLowerCase();
  const common = {
    externalId: row.id,
    subscriptionId: row.subscriptionId,
    displayName: textOrNull(p.displayName),
    current: finiteOrNull(score.current),
    max: finiteOrNull(score.max),
    percentage: finiteOrNull(score.percentage),
    weight: finiteOrNull(p.weight),
  };
  if (type === "microsoft.security/securescores") {
    const name = textOrNull(row.name);
    return name ? { kind: "score", name, ...common } : null;
  }
  if (type === "microsoft.security/securescores/securescorecontrols") {
    const m =
      /^(.*\/providers\/microsoft\.security\/securescores\/[^/]+)\/securescorecontrols\/[^/]+$/i.exec(
        row.id,
      );
    if (!m) return null;
    return {
      kind: "control",
      scoreExternalId: m[1],
      name: textOrNull(row.name),
      healthy: finiteOrNull(p.healthyResourceCount),
      unhealthy: finiteOrNull(p.unhealthyResourceCount),
      notApplicable: finiteOrNull(p.notApplicableResourceCount),
      ...common,
    };
  }
  return null;
}

import type {
  Capability,
  MetricName,
  RelationshipOrigin,
  RelationshipType,
  ResourceCategory,
  Tags,
} from "@/lib/domain/types";

/**
 * Provider-independent integration contract (R10, G-04).
 *
 * The synchronization engine depends only on this module: every cloud provider implements
 * `CloudProvider` and returns CloudLedger's normalized records (resources, relationships,
 * costs, metrics, activity, health, security assessments, recommendations). Provider-specific
 * request shapes, query languages and response parsing stay inside the provider's adapter
 * (Azure: `src/lib/cloud/providers/azure`). Azure is the only real provider; other providers
 * are documented extension points (docs/ARCHITECTURE.md) and are not implemented.
 */

// ------------------------------------------------------------------------------------------
// Read results and errors
// ------------------------------------------------------------------------------------------

/** Why a provider read could not be shown to be complete (F-12, F-150, F-256, F-02). */
export type IncompleteReason =
  | "page_limit"
  | "repeated_token"
  | "result_truncated"
  | "row_limit"
  | "malformed"
  | "inconsistent"
  | "no_subscriptions";

const INCOMPLETE_TEXT: Record<IncompleteReason, string> = {
  page_limit: "the page limit was reached with more results outstanding",
  repeated_token: "Azure repeated a continuation token",
  result_truncated: "Azure reported a truncated result",
  row_limit: "the row limit was reached",
  malformed: "the response did not have the documented shape",
  inconsistent: "the queried breakdowns did not add up to the same total",
  no_subscriptions: "no subscription was in scope, so nothing was read",
};

/**
 * A read whose result is known to be incomplete. Callers must never treat what was read as a
 * complete snapshot (no deletion, resolution or pruning may be inferred from it).
 */
export class IncompleteResultError extends Error {
  constructor(
    readonly reason: IncompleteReason,
    readonly operation: string,
  ) {
    super(`Azure ${operation} result is incomplete: ${INCOMPLETE_TEXT[reason]}`);
    this.name = "IncompleteResultError";
  }
}

export function incompleteText(reason: IncompleteReason): string {
  return INCOMPLETE_TEXT[reason];
}

/** How a failed provider read is reported for a capability. */
export type ReadErrorStatus = "available" | "missing_permission" | "unsupported" | "error";

/**
 * A provider read that failed. Adapters subclass it (Azure: `AzureApiError`) so the engine can
 * record the capability state without knowing the provider. The message must never contain
 * provider response text or secrets (F-240).
 */
export class ProviderReadError extends Error {
  readonly capabilityStatus: ReadErrorStatus = "error";
  /**
   * The failure may go away on its own (throttling, timeout, a provider-side 5xx) after the
   * adapter's own retries were used up, so a later attempt is worthwhile (CB-12).
   */
  readonly transient: boolean = false;
  /** How long the provider asked to wait before the next attempt, when it said so (CB-12). */
  readonly retryAfterMs: number | null = null;
  /**
   * The provider throttled the request (Azure: HTTP 429): its quota, not this source, asked to
   * wait, so other reads sharing that quota should wait too (C2–C6 IV-01).
   */
  readonly throttled: boolean = false;
  /**
   * The provider rejected the request itself as invalid (Azure: HTTP 400), for example one
   * unsupported name in a combined metric request, so narrower requests may succeed (CB-11).
   */
  readonly invalidRequest: boolean = false;
}

export interface ReadResult<T> {
  rows: T[];
  complete: boolean;
  reason?: IncompleteReason;
}

export interface NormalizedResource {
  externalId: string;
  subscriptionExternalId: string;
  name: string;
  providerType: string;
  category: ResourceCategory;
  region: string | null;
  resourceGroup: string | null;
  sku: string | null;
  kind: string | null;
  status: string | null;
  tags: Tags;
  properties: Record<string, unknown>;
  configHash: string;
  derived: boolean;
}

export interface RelationshipRef {
  sourceExternalId: string;
  targetExternalId: string;
  type: RelationshipType;
  origin: RelationshipOrigin;
  evidence: string;
}

/**
 * One daily ActualCost amount at the grain (date, resource, service, charge type, currency).
 * `chargeType` is `mixed` when Azure reported several services and several charge types for
 * the same resource and day: the two documented queries cannot separate them (F-01).
 */
export interface CostQueryRow {
  usageDate: string; // YYYY-MM-DD
  resourceId: string | null;
  serviceName: string;
  chargeType: string;
  cost: number;
  currency: string;
}

export interface ActivityEvent {
  eventDataId: string;
  operationName: string;
  status: string | null;
  caller: string | null;
  level: string | null;
  category: string | null;
  /** Shared by the events of one operation (Activity Log schema); null when absent. */
  correlationId: string | null;
  resourceId: string | null;
  eventTimestamp: string;
}

export interface MetricSeriesPoint {
  timeStamp: string;
  value: number;
}

/**
 * Why one requested metric has no usable series. A fixed set of codes the adapter assigns
 * itself: provider response text, including Azure's own per-metric `errorCode`, never reaches
 * diagnostics, messages or logs (F-240, CX-C1-01).
 *
 * - `ProviderError`: Azure answered HTTP 200 with an error for this metric (F-186).
 * - `NotReturned`: the metric was missing from the response.
 * - `InvalidRequest`: Azure rejected the request for this metric as not valid (HTTP 400).
 * - `IntervalAdjusted`: Azure answered in a different time grain than requested.
 */
export const METRIC_ERROR_CODES = [
  "ProviderError",
  "NotReturned",
  "InvalidRequest",
  "IntervalAdjusted",
] as const;
export type MetricErrorCode = (typeof METRIC_ERROR_CODES)[number];

/** Maps any value to a known metric error code; anything unknown is `ProviderError`. */
export function safeMetricErrorCode(code: unknown): MetricErrorCode {
  return (METRIC_ERROR_CODES as readonly unknown[]).includes(code)
    ? (code as MetricErrorCode)
    : "ProviderError";
}

/**
 * One requested metric. Empty `points` with no error means Azure has no data for the window.
 */
export interface MetricSeries {
  points: MetricSeriesPoint[];
  errorCode: MetricErrorCode | null;
}

// ------------------------------------------------------------------------------------------
// Normalized signals
// ------------------------------------------------------------------------------------------

export interface MetricSpec {
  /** The provider's own metric name. */
  providerName: string;
  metric: MetricName;
  aggregation: "Average" | "Total";
  /** Multiplier applied to the provider value (e.g. seconds → milliseconds). */
  scale?: number;
}

export type AvailabilityState = "available" | "degraded" | "unavailable" | "unknown";

export interface HealthSignal {
  externalId: string;
  targetResourceId: string;
  state: AvailabilityState;
  summary: string | null;
  reason: string | null;
  occurredAt: string | null;
}

export interface DefenderSignal {
  externalId: string;
  resourceId: string | null;
  title: string;
  /** Microsoft's severity; null when absent or not one of High, Medium, Low (never defaulted). */
  severity: "high" | "medium" | "low" | null;
  description: string | null;
  remediation: string | null;
  portalUrl: string | null;
}

/**
 * One Secure Score item or one of its controls, as Microsoft returned it (P-19). Values that are
 * absent or not numeric are null; nothing is computed.
 */
export type SecureScoreSignal =
  | {
      kind: "score";
      externalId: string;
      subscriptionId: string;
      name: string;
      displayName: string | null;
      current: number | null;
      max: number | null;
      percentage: number | null;
      weight: number | null;
    }
  | {
      kind: "control";
      externalId: string;
      subscriptionId: string;
      /** Id of the score item the control belongs to (the id prefix before /secureScoreControls/). */
      scoreExternalId: string;
      name: string | null;
      displayName: string | null;
      current: number | null;
      max: number | null;
      percentage: number | null;
      weight: number | null;
      healthy: number | null;
      unhealthy: number | null;
      notApplicable: number | null;
    };

/**
 * A provider security assessment the provider reports as healthy (Azure: Defender for Cloud
 * assessment status code Healthy). Affirmative evidence for resolving a finding; absence never
 * is, and neither is NotApplicable, which Microsoft documents as an assessment that did not
 * happen (F-12, CBD-22).
 */
export interface DefenderClosedSignal {
  externalId: string;
  status: "Healthy";
}

export type AdvisorStatus = "New" | "InProgress" | "Completed" | "Postponed" | "Dismissed";

/** A savings field Advisor returned, as returned (P-08). */
export interface AdvisorSavingsReturned {
  field: "savingsAmount" | "annualSavingsAmount";
  /** The exact text Microsoft returned (a number's source text, or the string). */
  source: string;
  /** `savingsCurrency` as returned, or null. */
  currency: string | null;
}

/** A savings value not stored, with the reason; its text is kept as evidence (N7, N8). */
export interface AdvisorSavingsUnusable {
  field: "savingsAmount" | "annualSavingsAmount";
  source: string;
  reason: string;
}

/**
 * One Azure Advisor recommendation as returned. Nothing is defaulted: a value Microsoft did not
 * return, or returned in an undocumented form, is null (V1 product contract).
 */
export interface AdvisorSignal {
  externalId: string;
  status: AdvisorStatus | null;
  /** Category as returned. */
  category: string | null;
  impact: "High" | "Medium" | "Low" | null;
  impactedField: string | null;
  resourceId: string | null;
  problem: string | null;
  solution: string | null;
  /** Exact positive decimal texts with a usable currency (CBD-28a). */
  savingsAmount: string | null;
  annualSavingsAmount: string | null;
  /** The currency of the stored amounts; null when none is stored. */
  savingsCurrency: string | null;
  savingsReturned: AdvisorSavingsReturned[];
  savingsUnusable: AdvisorSavingsUnusable[];
  /** Raw values kept as evidence. */
  raw: { impact: string | null; category: string | null; recommendationStatus: string | null };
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
  /** Microsoft's status as returned ("Active", "Resolved" or another value); null when absent. */
  status: string | null;
  title: string;
  summary: string | null;
  services: string[];
  regions: string[];
  startedAt: string | null;
  /** Microsoft's `ImpactMitigationTime`: the end date it gives, not proof of mitigation (D-2). */
  mitigatedAt: string | null;
  lastUpdatedAt: string | null;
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

// ------------------------------------------------------------------------------------------
// The provider contract
// ------------------------------------------------------------------------------------------

/**
 * Providers the data model accepts (`cloud_connections.provider`). Only Azure has an adapter;
 * the others are documented extension points and are shown as planned, never as working.
 */
export type ProviderId = "azure" | "aws" | "gcp" | "digitalocean" | "hetzner";

/** A subscription (account) visible to the connection's credentials. */
export interface DiscoveredSubscription {
  externalId: string;
  displayName: string;
  state: string | null;
  offerType: string | null;
  /** Directory/tenant the subscription belongs to, when the provider reports it. */
  tenantId: string | null;
}

/** Resource discovery result: normalized resources and the relationships they prove. */
export interface InventoryRead extends ReadResult<NormalizedResource> {
  relationships: RelationshipRef[];
}

export interface MetricQuery {
  from: string;
  to: string;
  interval: "PT1H" | "P1D";
  aggregation: "Average" | "Total" | "Maximum";
}

/**
 * Capability contract implemented by every provider adapter. Methods are read-only. A method
 * throws `ProviderReadError` (capability unavailable) or `IncompleteResultError` (result known
 * to be incomplete); a `ReadResult` with `complete: false` is a partial read that callers must
 * never treat as a full snapshot.
 */
export interface CloudProvider {
  readonly id: ProviderId;
  /** Capabilities this provider implements (capability detection, R10.2). */
  readonly capabilities: readonly Capability[];
  /** Provider requests made so far (statistics). */
  readonly requestCount: number;

  /**
   * Canonical comparison key of a provider resource identifier. Must equal the lower-cased
   * identifier: the database matches on `lower(external_id)`.
   */
  resourceKey(externalId: string): string;
  /** Key of the top-level resource that contains `key` (itself for a top-level resource). */
  topLevelKey(key: string): string;
  /** Subscription (account) id that a provider identifier belongs to, or null. */
  subscriptionOf(externalId: string): string | null;
  /** Resource container (Azure: resource group) named in a provider identifier, or null. */
  containerOf(externalId: string): string | null;

  /** Subscription (account) discovery; also proves the credentials work. */
  discoverSubscriptions(): Promise<DiscoveredSubscription[]>;
  /** Resource discovery with relationships provable from configuration. */
  readInventory(subscriptionIds: readonly string[]): Promise<InventoryRead>;
  /**
   * Keys of the resources the provider lists in one resource container (Azure: resource
   * group), or null when the container does not exist. Complete, or throws. Used to confirm
   * deletions (F-12).
   */
  listContainerResourceKeys(subscriptionId: string, container: string): Promise<Set<string> | null>;
  readResourceHealth(subscriptionIds: readonly string[]): Promise<ReadResult<HealthSignal>>;
  readServiceHealth(subscriptionIds: readonly string[]): Promise<ReadResult<ServiceHealthSignal>>;
  /** Provider security assessments (Azure: Microsoft Defender for Cloud). */
  readSecurityAssessments(subscriptionIds: readonly string[]): Promise<ReadResult<DefenderSignal>>;
  /** Provider security assessments reported as healthy (F-12). */
  readClosedSecurityAssessments(
    subscriptionIds: readonly string[],
  ): Promise<ReadResult<DefenderClosedSignal>>;
  /** Provider operational recommendations (Azure: Advisor). */
  readRecommendations(subscriptionIds: readonly string[]): Promise<ReadResult<AdvisorSignal>>;
  /** Microsoft Secure Score items and their controls (Azure: Defender for Cloud, P-19). */
  readSecureScores(subscriptionIds: readonly string[]): Promise<ReadResult<SecureScoreSignal>>;
  /** Daily actual cost of one subscription; complete or throwing (F-02). */
  readDailyCosts(subscriptionId: string, from: string, to: string): Promise<CostQueryRow[]>;
  /**
   * Metrics collected for a resource (empty when none). The resource's stored provider
   * properties may narrow them to what the provider documents for that resource.
   */
  metricSpecs(
    providerType: string,
    properties?: Record<string, unknown> | null,
  ): readonly MetricSpec[];
  readMetrics(
    resourceExternalId: string,
    providerMetricNames: readonly string[],
    query: MetricQuery,
  ): Promise<Map<string, MetricSeries>>;
  readActivity(
    subscriptionId: string,
    from: string,
    to: string,
  ): Promise<ReadResult<ActivityEvent>>;
  /**
   * C2–C6 record sources. `recordReadScope` tells whether the provider reads a capability for
   * many subscriptions at once ("batch", Azure Resource Graph) or one subscription per request
   * ("subscription", ARM lists); the engine reads per subscription in the second case so one
   * refused subscription does not hide the others.
   */
  recordReadScope(capability: RecordCapability): "batch" | "subscription";
  readProviderRecords(
    capability: RecordCapability,
    subscriptionIds: readonly string[],
  ): Promise<RecordRead>;
  /** Azure Monitor fired alerts (Alerts Management). */
  readMonitorAlerts(
    subscriptionIds: readonly string[],
  ): Promise<ReadResult<MonitorAlertSignal> & { skipped: number }>;
  /** Microsoft Cost Management forecast of one subscription; complete or throwing. */
  readCostForecast(subscriptionId: string, from: string, to: string): Promise<ForecastRow[]>;
}

// ------------------------------------------------------------------------------------------
// C2–C6 sources (docs/analysis/azure-api-coverage/10_PROVIDER_CONTRACT_DRAFTS.md)
// ------------------------------------------------------------------------------------------

/**
 * Microsoft record sources stored in `provider_records`. Every value is Microsoft's, as
 * returned; CloudLedger adds no verdict, score or inference.
 */
export { PROVIDER_RECORD_SOURCES } from "@/lib/domain/types";
export type { ProviderRecordSource } from "@/lib/domain/types";
import type { ProviderRecordSource } from "@/lib/domain/types";

/** Sources that are events: absence from a later read never marks them (history). */
export const EVENT_SOURCES: ReadonlySet<ProviderRecordSource> = new Set([
  "resource_change",
  "backup_job",
]);

/** One Microsoft record of a C2–C6 source. */
export interface ProviderRecordSignal {
  source: ProviderRecordSource;
  /** Lower-cased subscription id the record belongs to. */
  subscriptionId: string;
  /** Microsoft's identifier as returned. */
  externalId: string;
  /** Comparison key (lower-cased identifier, or a composite of Microsoft identifiers). */
  externalKey: string;
  /** Azure resource the record concerns (as returned), if any. */
  resourceId: string | null;
  title: string | null;
  /** Microsoft's primary state value, verbatim. */
  state: string | null;
  /** Microsoft's time of the record, ISO 8601. */
  providerTime: string | null;
  /** Further Microsoft fields, verbatim (bounded). */
  data: Record<string, unknown>;
}

/** Azure Monitor fired alert (Alerts Management `essentials`), values as returned. */
export interface MonitorAlertSignal {
  subscriptionId: string;
  externalId: string;
  name: string | null;
  severity: string | null;
  signalType: string | null;
  monitorCondition: string | null;
  alertState: string | null;
  monitorService: string | null;
  targetResourceId: string | null;
  targetResourceName: string | null;
  targetResourceType: string | null;
  targetResourceGroup: string | null;
  alertRule: string | null;
  description: string | null;
  startedAt: string | null;
  lastModifiedAt: string | null;
  conditionResolvedAt: string | null;
  lastModifiedBy: string | null;
}

/** One Microsoft Cost Management forecast row (daily), values as returned. */
export interface ForecastRow {
  usageDate: string;
  cost: number;
  currency: string;
  /** Microsoft's CostStatus column ("Forecast" documented), or null when not returned. */
  costStatus: string | null;
}

/** Capabilities stored as `provider_records`, and the record sources each one writes. */
export const RECORD_CAPABILITY_SOURCES = {
  change_history: ["resource_change"],
  locks: ["lock"],
  rbac: ["role_assignment", "role_definition"],
  defender_plans: ["defender_plan"],
  policy: ["policy_assignment", "policy_state"],
  backup_items: ["backup_item"],
  backup_jobs: ["backup_job"],
  patch_assessment: ["patch_assessment"],
  impacted_resources: ["impacted_resource"],
  maintenance: ["maintenance_update"],
} as const satisfies Record<string, readonly ProviderRecordSource[]>;
export type RecordCapability = keyof typeof RECORD_CAPABILITY_SOURCES;

/** A read of one record capability: `skipped` rows were returned but not recognizable. */
export interface RecordRead extends ReadResult<ProviderRecordSignal> {
  skipped: number;
}

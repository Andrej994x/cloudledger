/**
 * Provider-independent CloudLedger domain model.
 *
 * Every UI component and analytics function consumes these types. They are produced either
 * by the live data source (Supabase, RLS-scoped) or by the deterministic demo data source,
 * which is what lets the public demo reuse the real application components unchanged.
 */

import type { Role } from "@/lib/permissions";
import type { DirectoryCapabilities, IdentityCapability, PermissionCheck } from "./directory";

export const PROVIDERS = ["azure", "aws", "gcp", "digitalocean", "hetzner"] as const;
export type Provider = (typeof PROVIDERS)[number];

export const RESOURCE_CATEGORIES = [
  "compute",
  "containers",
  "networking",
  "storage",
  "databases",
  "identity",
  "security",
  "monitoring",
  "app_hosting",
  "messaging",
  "ai",
  "other",
] as const;
export type ResourceCategory = (typeof RESOURCE_CATEGORIES)[number];

export const SEVERITIES = ["critical", "high", "medium", "low", "informational"] as const;
export type Severity = (typeof SEVERITIES)[number];

export const FINDING_STATUSES = [
  "open",
  "acknowledged",
  "in_progress",
  "resolved",
  "accepted_risk",
  "false_positive",
] as const;
export type FindingStatus = (typeof FINDING_STATUSES)[number];

export const RECOMMENDATION_STATUSES = [
  "open",
  "acknowledged",
  "in_progress",
  "dismissed",
  "accepted_risk",
  "completed",
] as const;
export type RecommendationStatus = (typeof RECOMMENDATION_STATUSES)[number];

export const RECOMMENDATION_CATEGORIES = [
  "cost",
  "security",
  "reliability",
  "performance",
  "operational",
  "governance",
] as const;
export type RecommendationCategory = (typeof RECOMMENDATION_CATEGORIES)[number];

export type Priority = "critical" | "high" | "medium" | "low";
export type HealthState = "healthy" | "warning" | "unhealthy" | "unknown";
export type ClassificationSource = "manual" | "rule" | "none";
export type RelationshipOrigin = "verified" | "inferred" | "manual";
export type RelationshipType =
  | "hosted_on"
  | "attached_to"
  | "member_of"
  | "secured_by"
  | "exposes"
  | "connects_to"
  | "uses_identity"
  | "private_link"
  | "monitors"
  | "depends_on"
  | "contains";

export const CAPABILITIES = [
  "inventory",
  "costs",
  "metrics",
  "advisor",
  "secure_score",
  "defender",
  "activity",
  "resource_health",
  "service_health",
  // C2–C6 (each with its own status, freshness and coverage)
  "change_history",
  "locks",
  "rbac",
  "cost_forecast",
  "defender_plans",
  "policy",
  "monitor_alerts",
  "backup_items",
  "backup_jobs",
  "patch_assessment",
  "impacted_resources",
  "maintenance",
] as const;
export type Capability = (typeof CAPABILITIES)[number];
/** A source of any connection: the Azure capabilities and the Microsoft Entra directory lists. */
export type SourceCapability = Capability | IdentityCapability;
/** `partial`: the capability ran but its result is known to be incomplete (B2-W1). */
export type CapabilityState =
  "available" | "partial" | "missing_permission" | "unsupported" | "error" | "unknown";
export interface CapabilityStatus {
  status: CapabilityState;
  message?: string;
  checkedAt?: string;
  /** When this capability last completed with a complete result. */
  lastCompleteAt?: string;
  /**
   * Azure asked CloudLedger to wait (Retry-After) until this time before reading this
   * capability again (CX-C1-05). Until then no job reads it; the next read of the capability
   * replaces it. Whether an automatic retry is queued is shown from the queued jobs themselves.
   */
  waitUntil?: string;
  /**
   * The wait came from Microsoft throttling (HTTP 429), i.e. from a quota the capability shares
   * with others of the same quota scope (Resource Graph: the principal), not from the source
   * itself. While it lasts, the connection's other Resource Graph sources are not read either.
   */
  throttled?: boolean;
  /**
   * Microsoft Graph, relations of a directory: the last read that lacked nothing else than what the
   * documented limits leave out (`relationLimitText`). It is never called a complete one, and it is
   * no failure: a later synchronization reads the same. With the status `partial` and no message it
   * is the latest read.
   */
  limitedAt?: string;
  /**
   * `connection_check`: recorded by the read-only check when the connection was made (G-02),
   * before any synchronization; a synchronization replaces it. Absent for sync results.
   */
  source?: "connection_check";
}

export type ConnectionStatus = "pending" | "active" | "degraded" | "error" | "disabled";
export type SyncStatus = "queued" | "running" | "succeeded" | "partial" | "failed" | "cancelled";
export type SyncKind =
  | "full"
  | "inventory"
  | "costs"
  | "security"
  | "metrics"
  | "activity"
  | "validate"
  | "changes"
  | "governance"
  | "monitoring"
  | "identity";

export type OrganizationType = "msp" | "consulting" | "internal_it" | "other";

export interface OrganizationSettings {
  sync_interval_hours: number;
  stale_after_hours: number;
  retention_days: { metrics: number; changes: number; sync_events: number; notifications: number };
  /** Days before its end date a credential is first announced (GR-06); 30 when absent. */
  credential_alert_days?: number;
  /** Days that changes in Microsoft Entra ID are kept (F-01); 90 when absent. */
  identity_history_days?: number;
}

export interface Organization {
  id: string;
  name: string;
  type: OrganizationType;
  isDemo: boolean;
  defaultCurrency: string;
  timezone: string;
  settings: OrganizationSettings;
}

export interface Client {
  id: string;
  name: string;
  description: string | null;
  industry: string | null;
  color: string;
  contactName: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  website: string | null;
  tags: string[];
  notes: string | null;
  archivedAt: string | null;
  createdAt: string;
}

export interface Connection {
  id: string;
  clientId: string;
  provider: Provider;
  displayName: string;
  authMethod: "service_principal" | "multi_tenant_consent" | "synthetic";
  externalTenantId: string | null;
  externalTenantName: string | null;
  applicationId: string | null;
  status: ConnectionStatus;
  statusMessage: string | null;
  capabilities: Partial<Record<Capability, CapabilityStatus>>;
  /** Subscriptions found later: `ask` lists them, `include` monitors them without asking. */
  newSubscriptions: "ask" | "include";
  isSynthetic: boolean;
  credentialExpiresAt: string | null;
  lastValidatedAt: string | null;
  lastSyncAt: string | null;
  lastSuccessfulSyncAt: string | null;
  createdAt: string;
}

/**
 * An optional Microsoft Graph connection: one Microsoft Entra tenant read with the customer's own
 * application. Kept apart from `Connection` (Azure), so an Azure page can never count it as an
 * Azure source and the other way round.
 */
export interface GraphConnection extends Omit<
  Connection,
  "provider" | "authMethod" | "capabilities" | "newSubscriptions"
> {
  provider: "microsoft_graph";
  authMethod: "service_principal" | "synthetic";
  capabilities: DirectoryCapabilities;
  /** What the last check of the application's own permissions established; null before one. */
  permissionCheck: PermissionCheck | null;
  /** When it was disconnected; its data is kept for 30 days from then (GR-05). */
  disconnectedAt: string | null;
}

export interface Subscription {
  id: string;
  clientId: string;
  connectionId: string;
  provider: Provider;
  externalId: string;
  displayName: string;
  state: string | null;
  /** The directory Azure named for it at the last list; null when it did not, or not yet. */
  tenantId: string | null;
  /** Read by the synchronizations. */
  isSelected: boolean;
  /**
   * How that was decided. `waiting`: found and not read until somebody chooses. `automatic`: the
   * connection includes new ones. `person`: a member decided. `earlier`: not recorded.
   */
  choice: "earlier" | "waiting" | "automatic" | "person";
  lastSyncAt: string | null;
  /** First day of the contiguous, completely read cost history (F-504). */
  costHistoryFrom: string | null;
  /** When the last complete cost read was committed (F-504). */
  costCompleteAt: string | null;
}

export interface Environment {
  id: string;
  name: string;
  kind: "production" | "staging" | "uat" | "testing" | "development" | "custom";
  color: string;
  sortOrder: number;
}

export interface Project {
  id: string;
  clientId: string;
  name: string;
  description: string | null;
  ownerName: string | null;
  color: string;
  archivedAt: string | null;
}

export type Tags = Record<string, string>;

export interface Resource {
  id: string;
  clientId: string;
  connectionId: string;
  subscriptionId: string;
  provider: Provider;
  externalId: string;
  name: string;
  providerType: string;
  category: ResourceCategory;
  region: string | null;
  resourceGroup: string | null;
  sku: string | null;
  kind: string | null;
  status: string | null;
  healthState: HealthState;
  /**
   * When Azure Resource Health last returned an availability status for this resource. Null or
   * absent when none was ever returned: the resource has no Resource Health data (OD-C03-13).
   */
  healthCheckedAt?: string | null;
  tags: Tags;
  properties: Record<string, unknown>;
  projectId: string | null;
  projectSource: ClassificationSource;
  environmentId: string | null;
  environmentSource: ClassificationSource;
  firstSeenAt: string;
  lastSeenAt: string;
  lastSyncedAt: string;
  deletedAt: string | null;
  /**
   * First complete inventory read that no longer returned this resource, while Azure Resource
   * Manager has not confirmed its deletion (F-12). Null or absent while it is returned.
   */
  missingSince?: string | null;
  /** Outcome of the last metric read for this resource (C1-15); null when never attempted. */
  metricsStatus?: MetricsCollectionStatus | null;
  metricsAttemptedAt?: string | null;
  metricsCollectedAt?: string | null;
}

/** `resources.metrics_status`, written by the sync for every metric read (CB-10, CB-46). */
export type MetricsCollectionStatus =
  "collected" | "no_data" | "rejected" | "partial" | "deferred" | "failed";

export interface Relationship {
  id: string;
  clientId: string;
  sourceId: string;
  targetId: string;
  type: RelationshipType;
  origin: RelationshipOrigin;
  evidence: string | null;
}

export interface CostRecord {
  clientId: string;
  subscriptionId: string;
  resourceId: string | null;
  usageDate: string;
  serviceName: string;
  resourceGroup: string | null;
  region: string | null;
  chargeType: "usage" | "purchase" | "refund" | "credit" | "tax" | "other" | "mixed";
  cost: number;
  currency: string;
}

export type CostGroupBy =
  | "day"
  | "month"
  | "client"
  | "subscription"
  | "resource_group"
  | "resource"
  | "service"
  | "region"
  | "project"
  | "environment"
  | "category"
  | "charge_type"
  | "total";

/** One aggregated cost bucket. Amounts are never summed across currencies. */
export interface CostRow {
  key: string;
  label: string | null;
  currency: string;
  amount: number;
  resourceCount: number;
}

export type BudgetScope = "organization" | "client" | "subscription" | "project" | "environment";
export interface Budget {
  id: string;
  clientId: string | null;
  scopeType: BudgetScope;
  subscriptionId: string | null;
  projectId: string | null;
  environmentId: string | null;
  name: string;
  amount: number;
  currency: string;
  period: "monthly" | "quarterly" | "annual";
  thresholds: number[];
  active: boolean;
  createdAt: string;
}

export interface BudgetAlert {
  id: string;
  budgetId: string;
  periodStart: string;
  threshold: number;
  actualAmount: number;
  forecastAmount: number | null;
  currency: string;
  triggeredAt: string;
}

export type FindingSource = "cloudledger" | "defender" | "advisor";
export interface Finding {
  id: string;
  clientId: string;
  subscriptionId: string | null;
  resourceId: string | null;
  ruleId: string;
  source: FindingSource;
  title: string;
  /** Microsoft's severity; null when Microsoft did not provide one (never defaulted). */
  severity: Severity | null;
  description: string | null;
  evidence: Record<string, unknown>;
  risk: string | null;
  remediation: string | null;
  portalUrl: string | null;
  /** The customer's workflow status. Synchronization never changes it (OD-C03-18). */
  status: FindingStatus;
  assignedTo: string | null;
  firstDetectedAt: string;
  lastObservedAt: string;
  resolvedAt: string | null;
  /** Microsoft's own state (Defender: Unhealthy or Healthy), separate from the workflow. */
  providerStatus: "Unhealthy" | "Healthy" | null;
  providerStatusAt: string | null;
  providerIdentity: string | null;
  /** Current Microsoft finding: not archived, not closed in Microsoft, not unreturned or deleted. */
  isCurrent: boolean;
  /** Archived CloudLedger record (retired by the V1 product contract), or null. */
  retiredAt: string | null;
  retiredReason: string | null;
}

/** Which findings or recommendations a list shows (`docs/PRODUCT_CONTRACT.md` §3). */
export type RecordView = "current" | "closed_in_microsoft" | "not_returned" | "archived" | "all";

/** Microsoft Secure Score of one subscription, as Microsoft returned it (P-19). */
export interface SecureScoreControl {
  externalId: string;
  name: string | null;
  displayName: string | null;
  current: number | null;
  max: number | null;
  percentage: number | null;
  weight: number | null;
  healthy: number | null;
  unhealthy: number | null;
  notApplicable: number | null;
  observedAt: string;
}
export interface SecureScore {
  id: string;
  clientId: string;
  subscriptionId: string;
  /** Microsoft's id of the score item. */
  externalId: string;
  scoreName: string;
  displayName: string | null;
  current: number | null;
  max: number | null;
  /** Microsoft's ratio (0–1) as returned; never computed by CloudLedger. */
  percentage: number | null;
  weight: number | null;
  controls: SecureScoreControl[];
  controlsComplete: boolean;
  observedAt: string;
  notReturnedSince: string | null;
}

export interface HistoryEntry {
  id: string;
  eventType:
    | "detected"
    | "status_changed"
    | "note"
    | "reopened"
    | "auto_resolved"
    | "assigned"
    | "provider_state"
    | "retired";
  fromStatus: string | null;
  toStatus: string | null;
  note: string | null;
  actorLabel: string | null;
  createdAt: string;
}

/**
 * An Azure Advisor recommendation (V1 product contract), or an archived earlier record. Values
 * are Microsoft's, unchanged; null means Microsoft provided none. `status` and `assignedTo` are
 * the customer's workflow; Advisor's own state is `providerStatus`.
 */
export interface Recommendation {
  id: string;
  clientId: string;
  subscriptionId: string | null;
  resourceId: string | null;
  ruleId: string;
  /** Advisor category; null when not provided or not documented. */
  category: RecommendationCategory | null;
  /** Advisor impact (High, Medium, Low); null when not provided. */
  impact: Priority | null;
  title: string;
  explanation: string | null;
  evidence: Record<string, unknown>;
  recommendedAction: string | null;
  /** Exact decimal text of Advisor's `savingsAmount` (CBD-28a); period not specified. */
  advisorSavingsAmount: string | null;
  /** Exact decimal text of Advisor's `annualSavingsAmount`; period not specified. */
  advisorAnnualSavingsAmount: string | null;
  savingsCurrency: string | null;
  limitations: string | null;
  sources: string[];
  status: RecommendationStatus;
  assignedTo: string | null;
  firstDetectedAt: string;
  lastEvaluatedAt: string;
  externalId: string | null;
  /** Advisor's state (New, InProgress, Completed, Postponed, Dismissed); null when not reported. */
  providerStatus: string | null;
  providerStatusAt: string | null;
  providerIdentity: string | null;
  isCurrent: boolean;
  retiredAt: string | null;
  retiredReason: string | null;
  /** Migrated record whose values were not read again from Advisor since the V1 update. */
  notYetReread: boolean;
}

export type MetricName =
  | "cpu_percent"
  | "memory_percent"
  | "requests"
  | "http_5xx"
  | "response_time_ms"
  | "dtu_percent"
  | "storage_percent"
  | "availability_percent"
  | "network_in_bytes"
  | "network_out_bytes"
  | "disk_iops";

export interface MetricPoint {
  resourceId: string;
  metric: MetricName;
  granularity: "PT1H" | "P1D";
  t: string;
  value: number;
}

export interface HealthEvent {
  id: string;
  clientId: string;
  subscriptionId: string | null;
  resourceId: string | null;
  source: "resource_health" | "service_health" | "cloudledger";
  healthState: "available" | "degraded" | "unavailable" | "unknown";
  title: string;
  summary: string | null;
  impactedService: string | null;
  impactedRegion: string | null;
  startedAt: string;
  resolvedAt: string | null;
  /** Microsoft's identifier (lower-cased ARM id of a Service Health event). */
  externalId?: string;
  /** Service Health only, as Microsoft returned them (C5): event type, status, impact end. */
  eventType?: string | null;
  providerStatus?: string | null;
  /** Microsoft's ImpactMitigationTime; for planned maintenance the end of the window. */
  impactEndAt?: string | null;
  providerUpdatedAt?: string | null;
}

export type ChangeType =
  | "created"
  | "deleted"
  | "config_changed"
  | "tags_changed"
  | "status_changed"
  | "classification_changed"
  | "finding_opened"
  | "finding_resolved";

export interface DiffEntry {
  path: string;
  before: unknown;
  after: unknown;
}

export interface Change {
  id: string;
  clientId: string;
  resourceId: string | null;
  resourceName: string;
  resourceType: string | null;
  changeType: ChangeType;
  summary: string;
  diff: DiffEntry[];
  detectedAt: string;
  providerEventAt: string | null;
  actor: string | null;
  source: "sync" | "activity_log" | "user";
}

export interface SyncJob {
  id: string;
  clientId: string;
  connectionId: string;
  kind: SyncKind;
  trigger: "initial" | "manual" | "scheduled" | "retry";
  status: SyncStatus;
  attempts: number;
  progress: number;
  stage: string | null;
  capabilityResults: Partial<
    Record<
      SourceCapability,
      { status: "succeeded" | "partial" | "skipped" | "failed"; message?: string; count?: number }
    >
  >;
  stats: Record<string, number>;
  errorSummary: string | null;
  createdAt: string;
  /** Earliest time a queued job may run (for an automatic retry: Azure's wait included). */
  runAfter: string;
  /**
   * For an automatic retry (trigger "retry"): the capabilities it was queued to read again.
   * Null for other jobs and for retries queued before this was recorded (CX-C1-R-04).
   */
  retryCapabilities: SourceCapability[] | null;
  startedAt: string | null;
  finishedAt: string | null;
}

/** A capability's result in one job. */
export type CapabilityRunResult = NonNullable<SyncJob["capabilityResults"][SourceCapability]>;

/** A queued or running job of a connection (at most one per kind). */
export interface ActiveSyncJob {
  id: string;
  kind: SyncKind;
  trigger: SyncJob["trigger"];
  status: "queued" | "running";
  runAfter: string;
  stage: string | null;
  progress: number;
  retryCapabilities: SourceCapability[] | null;
}

/** A capability's result in a finished job, with the job it belongs to. */
export interface CapabilityRun {
  jobId: string;
  finishedAt: string;
  result: CapabilityRunResult;
}

/**
 * What one connection's synchronization looks like now, computed per connection by the
 * database (connection_sync_states) without global row limits (CX-C1-R2-03).
 */
export interface ConnectionSyncState {
  connectionId: string;
  /** Every queued or running job of the connection. */
  active: ActiveSyncJob[];
  /** The most recently finished job (succeeded, partial or failed). */
  lastFinished: {
    id: string;
    kind: SyncKind;
    status: SyncStatus;
    finishedAt: string;
    errorSummary: string | null;
  } | null;
  capabilities: Partial<
    Record<
      SourceCapability,
      {
        /** The latest finished job that read the capability; a skip is never a read. */
        lastRead?: CapabilityRun;
        /** Set when the latest finished job that held the capability skipped it. */
        skipped?: CapabilityRun;
        /** The automatic retry queued for this capability. */
        retry?: { jobId: string; runAfter: string };
      }
    >
  >;
}

export interface SyncStateOverview {
  /**
   * Changes whenever a job in scope reaches a final state (the organization's finish sequence),
   * so a refresh is never missed, however many jobs finish between two looks.
   */
  cursor: number;
  connections: ConnectionSyncState[];
}

export interface GovernancePolicy {
  id: string;
  clientId: string | null;
  requiredTags: string[];
  requireEnvironment: boolean;
  requireProject: boolean;
  requireBudget: boolean;
  enabled: boolean;
}

export type NotificationCategory =
  | "budget_threshold"
  | "cost_anomaly"
  | "security_finding"
  | "resource_health"
  | "sync_failed"
  | "credential_expiring"
  | "infrastructure_change"
  | "recommendation"
  | "monitor_alert"
  | "app_credential_expiry"
  | "identity_alert";
/**
 * Categories CloudLedger produces today (the synchronization's `notify` and the worker's
 * credential and identity notices), and so the only ones
 * offered as delivery preferences (F-04, OD-30-7). `cost_anomaly` remains only on earlier
 * notifications: anomaly detection was retired by the V1 product contract (PC-1).
 */
export const NOTIFICATION_CATEGORIES: NotificationCategory[] = [
  "budget_threshold",
  "security_finding",
  "resource_health",
  "monitor_alert",
  "sync_failed",
  "credential_expiring",
  "app_credential_expiry",
  "identity_alert",
  "infrastructure_change",
];

/**
 * Categories without a producer in V1 (F-04, OD-30-7): hidden from the preferences, deferred.
 * Preferences already stored for them are kept unchanged (saving upserts only the categories
 * shown), and any notification of these categories stays in the inbox and its filter.
 * `infrastructure_change` left this list when subscriptions found later began to be announced.
 */
export const DEFERRED_NOTIFICATION_CATEGORIES: NotificationCategory[] = ["recommendation"];

export interface AppNotification {
  id: string;
  clientId: string | null;
  category: NotificationCategory;
  severity: "critical" | "high" | "medium" | "low" | "info";
  title: string;
  body: string | null;
  linkPath: string | null;
  readAt: string | null;
  createdAt: string;
}

export interface NotificationPreference {
  category: NotificationCategory;
  inApp: boolean;
  email: boolean;
}

export interface AuditEntry {
  id: string;
  actorLabel: string;
  action: string;
  targetType: string;
  targetId: string | null;
  clientId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface Member {
  userId: string;
  email: string;
  fullName: string | null;
  role: Role;
  clientAccess: "all" | "restricted";
  clientIds: string[];
  createdAt: string;
}

export interface Invitation {
  id: string;
  email: string;
  role: Role;
  clientAccess: "all" | "restricted";
  expiresAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface ClassificationRule {
  id: string;
  clientId: string | null;
  name: string;
  matchType: "tag" | "resource_group" | "subscription" | "name_pattern";
  matchKey: string | null;
  matchValue: string;
  projectId: string | null;
  environmentId: string | null;
  priority: number;
  enabled: boolean;
  createdAt: string;
}

export type SavedViewPage = "inventory" | "security" | "recommendations" | "changes";

/** A user's named page state (F-17). `state` is validated by the page that applies it. */
export interface SavedView {
  id: string;
  page: SavedViewPage;
  name: string;
  state: unknown;
  createdAt: string;
}

export interface ReportLogEntry {
  id: string;
  clientId: string | null;
  /** Refinement of the client scope (F-404); null when not refined. */
  subscriptionId: string | null;
  projectId: string | null;
  environmentId: string | null;
  /** The one directory an identity report covers (H-09); null for every directory. */
  connectionId: string | null;
  reportType: ReportType;
  dateFrom: string;
  dateTo: string;
  format: "html" | "csv" | "pdf";
  generatedAt: string;
  generatedBy: string | null;
}

export type ReportType =
  | "executive"
  | "client_infrastructure"
  | "monthly_cost"
  | "security_posture"
  | "operational_health"
  | "infrastructure_changes"
  | "optimization"
  | "governance"
  | "identity";

export interface Page<T> {
  rows: T[];
  total: number;
}

// ------------------------------------------------------------------------------------------
// C2–C6: Microsoft records (stored as returned; docs/analysis/azure-api-coverage)
// ------------------------------------------------------------------------------------------

export const PROVIDER_RECORD_SOURCES = [
  "resource_change",
  "lock",
  "role_assignment",
  "role_definition",
  "defender_plan",
  "policy_assignment",
  "policy_state",
  "backup_item",
  "backup_job",
  "patch_assessment",
  "impacted_resource",
  "maintenance_update",
] as const;
export type ProviderRecordSource = (typeof PROVIDER_RECORD_SOURCES)[number];

/**
 * One Microsoft record of a C2–C6 source. `state` and `data` are Microsoft's values verbatim;
 * `notReturnedSince` means a later complete read did not return the record, which is never
 * deletion, resolution, recovery or protection.
 */
export interface ProviderRecord {
  id: string;
  clientId: string;
  subscriptionId: string;
  source: ProviderRecordSource;
  externalId: string;
  /** Lower-cased ARM id of the resource concerned, if any (may be absent from inventory). */
  resourceKey: string | null;
  title: string | null;
  state: string | null;
  providerTime: string | null;
  data: Record<string, unknown>;
  firstObservedAt: string;
  observedAt: string;
  notReturnedSince: string | null;
}

/** Which Microsoft records to list: still returned, no longer returned, or both. */
export type ProviderRecordView = "current" | "not_returned" | "all";

/** Microsoft Cost Management forecast, one day of one subscription (never actual cost). */
export interface ForecastPoint {
  clientId: string;
  subscriptionId: string;
  usageDate: string;
  cost: number;
  currency: string;
  /** Microsoft's CostStatus as returned ("Forecast" documented); null when not returned. */
  costStatus: string | null;
  retrievedAt: string;
}

export type AlertWorkflowStatus =
  "open" | "acknowledged" | "in_progress" | "resolved" | "dismissed";

/**
 * Azure Monitor fired alert. Microsoft's monitor condition and alert state are kept apart
 * from the customer's workflow status (CloudLedger); neither changes the other.
 */
export interface MonitorAlert {
  id: string;
  clientId: string;
  subscriptionId: string;
  externalId: string;
  name: string | null;
  severity: string | null;
  signalType: string | null;
  monitorCondition: string | null;
  alertState: string | null;
  monitorService: string | null;
  targetResourceKey: string | null;
  targetResourceName: string | null;
  targetResourceType: string | null;
  targetResourceGroup: string | null;
  alertRule: string | null;
  description: string | null;
  startedAt: string | null;
  lastModifiedAt: string | null;
  conditionResolvedAt: string | null;
  lastModifiedBy: string | null;
  firstObservedAt: string;
  observedAt: string;
  notReturnedSince: string | null;
  status: AlertWorkflowStatus;
  assignedTo: string | null;
  statusChangedAt: string | null;
}

/** One Azure Activity Log event as stored (C1 collection, C2 presentation). */
export interface ActivityLogEntry {
  id: string;
  clientId: string;
  subscriptionId: string;
  resourceId: string | null;
  resourceExternalId: string | null;
  operationName: string;
  status: string | null;
  caller: string | null;
  level: string | null;
  category: string | null;
  correlationId: string | null;
  eventTime: string;
}

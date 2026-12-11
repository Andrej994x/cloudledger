import type {
  AppNotification,
  AuditEntry,
  Budget,
  BudgetAlert,
  Capability,
  CapabilityStatus,
  Change,
  ClassificationRule,
  Client,
  Connection,
  Environment,
  Finding,
  GovernancePolicy,
  HealthEvent,
  HistoryEntry,
  Invitation,
  MetricPoint,
  NotificationPreference,
  Organization,
  OrganizationSettings,
  Project,
  Recommendation,
  Relationship,
  ReportLogEntry,
  SavedView,
  SavedViewPage,
  Resource,
  Subscription,
  SyncJob,
} from "@/lib/domain/types";
import { CAPABILITIES } from "@/lib/domain/types";
import type { Database, Tables } from "@/types/database";

/** Database row → domain model mappers. Narrowing casts mirror the SQL check constraints. */

type Row<T extends keyof Database["public"]["Tables"]> = Tables<T>;

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const num = (v: number | string | null): number | null => (v == null ? null : Number(v));

export const DEFAULT_ORG_SETTINGS: OrganizationSettings = {
  sync_interval_hours: 24,
  stale_after_hours: 48,
  retention_days: { metrics: 30, changes: 180, sync_events: 30, notifications: 90 },
};

export function toOrganization(r: Row<"organizations">): Organization {
  const settings = obj(r.settings);
  return {
    id: r.id,
    name: r.name,
    type: r.type as Organization["type"],
    isDemo: r.is_demo,
    defaultCurrency: r.default_currency,
    timezone: r.timezone,
    settings: {
      ...DEFAULT_ORG_SETTINGS,
      ...(settings as Partial<OrganizationSettings>),
      retention_days: { ...DEFAULT_ORG_SETTINGS.retention_days, ...obj(settings.retention_days) },
    },
  };
}

export function toClient(r: Row<"clients">): Client {
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    industry: r.industry,
    color: r.color,
    contactName: r.contact_name,
    contactEmail: r.contact_email,
    contactPhone: r.contact_phone,
    website: r.website,
    tags: r.tags ?? [],
    notes: r.notes,
    archivedAt: r.archived_at,
    createdAt: r.created_at,
  };
}

export function toConnection(r: Row<"cloud_connections">): Connection {
  return {
    id: r.id,
    clientId: r.client_id,
    provider: r.provider as Connection["provider"],
    displayName: r.display_name,
    authMethod: r.auth_method as Connection["authMethod"],
    externalTenantId: r.external_tenant_id,
    externalTenantName: r.external_tenant_name,
    applicationId: r.application_id,
    status: r.status as Connection["status"],
    statusMessage: r.status_message,
    capabilities: obj(r.capabilities) as Partial<Record<Capability, CapabilityStatus>>,
    isSynthetic: r.is_synthetic,
    credentialExpiresAt: r.credential_expires_at,
    lastValidatedAt: r.last_validated_at,
    lastSyncAt: r.last_sync_at,
    lastSuccessfulSyncAt: r.last_successful_sync_at,
    createdAt: r.created_at,
  };
}

export function toSubscription(r: Row<"cloud_subscriptions">): Subscription {
  return {
    id: r.id,
    clientId: r.client_id,
    connectionId: r.connection_id,
    provider: r.provider as Subscription["provider"],
    externalId: r.external_id,
    displayName: r.display_name,
    state: r.state,
    isSelected: r.is_selected,
    lastSyncAt: r.last_sync_at,
    costHistoryFrom: r.cost_history_from,
    costCompleteAt: r.cost_complete_at,
  };
}

export function toEnvironment(r: Row<"environments">): Environment {
  return {
    id: r.id,
    name: r.name,
    kind: r.kind as Environment["kind"],
    color: r.color,
    sortOrder: r.sort_order,
  };
}

export function toProject(r: Row<"projects">): Project {
  return {
    id: r.id,
    clientId: r.client_id,
    name: r.name,
    description: r.description,
    ownerName: r.owner_name,
    color: r.color,
    archivedAt: r.archived_at,
  };
}

export function toResource(r: Partial<Row<"resources">> & Pick<Row<"resources">, "id">): Resource {
  return {
    id: r.id,
    clientId: r.client_id!,
    connectionId: r.connection_id!,
    subscriptionId: r.subscription_id!,
    provider: (r.provider ?? "azure") as Resource["provider"],
    externalId: r.external_id ?? "",
    name: r.name ?? "",
    providerType: r.provider_type ?? "",
    category: (r.category ?? "other") as Resource["category"],
    region: r.region ?? null,
    resourceGroup: r.resource_group ?? null,
    sku: r.sku ?? null,
    kind: r.kind ?? null,
    status: r.status ?? null,
    healthState: (r.health_state ?? "unknown") as Resource["healthState"],
    tags: (obj(r.tags) as Record<string, string>) ?? {},
    properties: obj(r.properties),
    projectId: r.project_id ?? null,
    projectSource: (r.project_source ?? "none") as Resource["projectSource"],
    environmentId: r.environment_id ?? null,
    environmentSource: (r.environment_source ?? "none") as Resource["environmentSource"],
    firstSeenAt: r.first_seen_at ?? "",
    lastSeenAt: r.last_seen_at ?? "",
    lastSyncedAt: r.last_synced_at ?? "",
    deletedAt: r.deleted_at ?? null,
  };
}

export function toRelationship(r: Row<"resource_relationships">): Relationship {
  return {
    id: r.id,
    clientId: r.client_id,
    sourceId: r.source_resource_id,
    targetId: r.target_resource_id,
    type: r.relation_type as Relationship["type"],
    origin: r.origin as Relationship["origin"],
    evidence: r.evidence,
  };
}

export function toBudget(r: Row<"budgets">): Budget {
  return {
    id: r.id,
    clientId: r.client_id,
    scopeType: r.scope_type as Budget["scopeType"],
    subscriptionId: r.subscription_id,
    projectId: r.project_id,
    environmentId: r.environment_id,
    name: r.name,
    amount: Number(r.amount),
    currency: r.currency,
    period: r.period as Budget["period"],
    thresholds: (r.thresholds ?? []).map(Number),
    active: r.active,
    createdAt: r.created_at,
  };
}

export function toBudgetAlert(r: Row<"budget_alerts">): BudgetAlert {
  return {
    id: r.id,
    budgetId: r.budget_id,
    periodStart: r.period_start,
    threshold: r.threshold,
    actualAmount: Number(r.actual_amount),
    forecastAmount: num(r.forecast_amount),
    currency: r.currency,
    triggeredAt: r.triggered_at,
  };
}

export function toFinding(r: Row<"security_findings">): Finding {
  return {
    id: r.id,
    clientId: r.client_id,
    subscriptionId: r.subscription_id,
    resourceId: r.resource_id,
    ruleId: r.rule_id,
    source: r.source as Finding["source"],
    title: r.title,
    severity: r.severity as Finding["severity"],
    description: r.description,
    evidence: obj(r.evidence),
    risk: r.risk,
    remediation: r.remediation,
    portalUrl: r.portal_url,
    status: r.status as Finding["status"],
    assignedTo: r.assigned_to,
    firstDetectedAt: r.first_detected_at,
    lastObservedAt: r.last_observed_at,
    resolvedAt: r.resolved_at,
  };
}

export function toHistory(
  r: Pick<
    Row<"security_finding_history">,
    "id" | "event_type" | "from_status" | "to_status" | "note" | "created_at"
  >,
  actorLabel: string | null,
): HistoryEntry {
  return {
    id: String(r.id),
    eventType: r.event_type as HistoryEntry["eventType"],
    fromStatus: r.from_status,
    toStatus: r.to_status,
    note: r.note,
    actorLabel,
    createdAt: r.created_at,
  };
}

export function toRecommendation(r: Row<"recommendations">): Recommendation {
  return {
    id: r.id,
    clientId: r.client_id,
    subscriptionId: r.subscription_id,
    resourceId: r.resource_id,
    ruleId: r.rule_id,
    category: r.category as Recommendation["category"],
    priority: r.priority as Recommendation["priority"],
    title: r.title,
    explanation: r.explanation,
    evidence: obj(r.evidence),
    recommendedAction: r.recommended_action,
    estimatedMonthlySavings: num(r.estimated_monthly_savings),
    savingsCurrency: r.savings_currency,
    confidence: r.confidence as Recommendation["confidence"],
    limitations: r.limitations,
    sources: r.sources ?? [],
    status: r.status as Recommendation["status"],
    assignedTo: r.assigned_to,
    firstDetectedAt: r.first_detected_at,
    lastEvaluatedAt: r.last_evaluated_at,
  };
}

export function toMetric(
  r: Pick<
    Row<"metric_records">,
    "resource_id" | "metric" | "granularity" | "bucket_start" | "value"
  >,
): MetricPoint {
  return {
    resourceId: r.resource_id,
    metric: r.metric as MetricPoint["metric"],
    granularity: r.granularity as MetricPoint["granularity"],
    t: r.bucket_start,
    value: Number(r.value),
  };
}

export function toHealthEvent(r: Row<"health_events">): HealthEvent {
  return {
    id: r.id,
    clientId: r.client_id,
    subscriptionId: r.subscription_id,
    resourceId: r.resource_id,
    source: r.source as HealthEvent["source"],
    healthState: r.health_state as HealthEvent["healthState"],
    title: r.title,
    summary: r.summary,
    impactedService: r.impacted_service,
    impactedRegion: r.impacted_region,
    startedAt: r.started_at,
    resolvedAt: r.resolved_at,
  };
}

export function toChange(r: Row<"resource_changes">): Change {
  return {
    id: r.id,
    clientId: r.client_id,
    resourceId: r.resource_id,
    resourceName: r.resource_name,
    resourceType: r.resource_type,
    changeType: r.change_type as Change["changeType"],
    summary: r.summary,
    diff: Array.isArray(r.diff) ? (r.diff as unknown as Change["diff"]) : [],
    detectedAt: r.detected_at,
    providerEventAt: r.provider_event_at,
    actor: r.actor,
    source: r.source as Change["source"],
  };
}

export function toSyncJob(r: Row<"sync_jobs">): SyncJob {
  return {
    id: r.id,
    clientId: r.client_id,
    connectionId: r.connection_id,
    kind: r.kind as SyncJob["kind"],
    trigger: r.trigger as SyncJob["trigger"],
    status: r.status as SyncJob["status"],
    attempts: r.attempts,
    progress: r.progress,
    stage: r.stage,
    capabilityResults: obj(r.capability_results) as SyncJob["capabilityResults"],
    stats: obj(r.stats) as SyncJob["stats"],
    errorSummary: r.error_summary,
    createdAt: r.created_at,
    runAfter: r.run_after,
    retryCapabilities: r.retry_capabilities
      ? r.retry_capabilities.filter((c): c is Capability =>
          (CAPABILITIES as readonly string[]).includes(c),
        )
      : null,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
  };
}

export function toPolicy(r: Row<"governance_policies">): GovernancePolicy {
  return {
    id: r.id,
    clientId: r.client_id,
    requiredTags: r.required_tags ?? [],
    requireEnvironment: r.require_environment,
    requireProject: r.require_project,
    requireBudget: r.require_budget,
    enabled: r.enabled,
  };
}

export function toRule(r: Row<"classification_rules">): ClassificationRule {
  return {
    id: r.id,
    clientId: r.client_id,
    name: r.name,
    matchType: r.match_type as ClassificationRule["matchType"],
    matchKey: r.match_key,
    matchValue: r.match_value,
    projectId: r.project_id,
    environmentId: r.environment_id,
    priority: r.priority,
    enabled: r.enabled,
    createdAt: r.created_at,
  };
}

export function toNotification(r: Row<"notifications">): AppNotification {
  return {
    id: String(r.id),
    clientId: r.client_id,
    category: r.category as AppNotification["category"],
    severity: r.severity as AppNotification["severity"],
    title: r.title,
    body: r.body,
    linkPath: r.link_path,
    readAt: r.read_at,
    createdAt: r.created_at,
  };
}

export function toPreference(r: Row<"notification_preferences">): NotificationPreference {
  return {
    category: r.category as NotificationPreference["category"],
    inApp: r.in_app,
    email: r.email,
  };
}

export function toAudit(r: Row<"audit_logs">): AuditEntry {
  return {
    id: String(r.id),
    actorLabel: r.actor_label,
    action: r.action,
    targetType: r.target_type,
    targetId: r.target_id,
    clientId: r.client_id,
    metadata: obj(r.metadata),
    createdAt: r.created_at,
  };
}

function reportScope(
  scope: unknown,
): Pick<ReportLogEntry, "subscriptionId" | "projectId" | "environmentId"> {
  const s = scope && typeof scope === "object" ? (scope as Record<string, unknown>) : {};
  const id = (v: unknown) => (typeof v === "string" && v ? v : null);
  return {
    subscriptionId: id(s.subscriptionId),
    projectId: id(s.projectId),
    environmentId: id(s.environmentId),
  };
}

export function toReport(r: Row<"reports">, generatedBy: string | null): ReportLogEntry {
  return {
    id: r.id,
    clientId: r.client_id,
    ...reportScope(r.scope),
    reportType: r.report_type as ReportLogEntry["reportType"],
    dateFrom: r.date_from,
    dateTo: r.date_to,
    format: r.format as ReportLogEntry["format"],
    generatedAt: r.generated_at,
    generatedBy,
  };
}

export function toInvitation(
  r: Pick<
    Row<"organization_invitations">,
    | "id"
    | "email"
    | "role"
    | "client_access"
    | "expires_at"
    | "accepted_at"
    | "revoked_at"
    | "created_at"
  >,
): Invitation {
  return {
    id: r.id,
    email: r.email,
    role: r.role as Invitation["role"],
    clientAccess: r.client_access as Invitation["clientAccess"],
    expiresAt: r.expires_at,
    acceptedAt: r.accepted_at,
    revokedAt: r.revoked_at,
    createdAt: r.created_at,
  };
}

export function toSavedView(r: Row<"saved_views">): SavedView {
  return {
    id: r.id,
    page: r.page as SavedViewPage,
    name: r.name,
    state: r.state,
    createdAt: r.created_at,
  };
}

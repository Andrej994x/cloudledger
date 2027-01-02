import { readableConnectionName } from "@/lib/domain/connection-name";
import { decodeHTMLStrict } from "entities";
import { serviceEnd } from "@/lib/domain/health-event";
import {
  isIdentityCapability,
  parsePermissionCheck,
  type CredentialAlert,
  type DirectoryCounts,
  type DirectoryObject,
} from "@/lib/domain/directory";
import type { DirectoryChange } from "@/lib/domain/directory-changes";
import type { NumberedJob } from "@/lib/domain/directory-read-numbers";
import type {
  DirectoryCheck,
  DirectoryChecks,
  DirectoryFinding,
} from "@/lib/domain/directory-findings";
import {
  APPLICATION_ORIGINS,
  type ApplicationHit,
  type ApplicationOrigin,
  type AzureIdentity,
  type FederatedCredential,
  type ObjectRead,
  type ObjectReads,
  type PermissionEntry,
  type RelatedObject,
  type RelationKind,
  type RelationRows,
} from "@/lib/domain/directory-relations";
import type { ImpactReason } from "@/lib/domain/high-impact-permissions";
import type {
  ActivityLogEntry,
  CapabilityStatus,
  GraphConnection,
  SourceCapability,
  ForecastPoint,
  MonitorAlert,
  ProviderRecord,
  AppNotification,
  AuditEntry,
  Budget,
  BudgetAlert,
  ActiveSyncJob,
  Capability,
  CapabilityRun,
  CapabilityRunResult,
  ConnectionSyncState,
  Change,
  ClassificationRule,
  Client,
  Connection,
  Environment,
  Finding,
  SecureScore,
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
  SyncStateOverview,
} from "@/lib/domain/types";
import { CAPABILITIES } from "@/lib/domain/types";
import type { Database, Json, Tables } from "@/types/database";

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

/** A Microsoft Graph connection; `listConnections` never returns one. */
export function toGraphConnection(r: Row<"cloud_connections">): GraphConnection {
  const capabilities: GraphConnection["capabilities"] = {};
  for (const [k, v] of Object.entries(obj(r.capabilities)))
    if (isIdentityCapability(k) && v) capabilities[k] = v as CapabilityStatus;
  const {
    provider: _p,
    authMethod,
    capabilities: _c,
    newSubscriptions: _n,
    ...common
  } = toConnection(r);
  return {
    ...common,
    provider: "microsoft_graph",
    authMethod: authMethod === "synthetic" ? "synthetic" : "service_principal",
    capabilities,
    permissionCheck: parsePermissionCheck(r.permission_check),
    disconnectedAt: r.disconnected_at,
  };
}

const list = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? (v as Record<string, unknown>[]) : [];

/** One row of `directory_search`. */
export function toDirectoryObject(r: Record<string, unknown>): DirectoryObject {
  return {
    id: String(r.id),
    clientId: String(r.client_id),
    connectionId: String(r.connection_id),
    tenantId: String(r.tenant_id),
    type: r.object_type as DirectoryObject["type"],
    objectId: String(r.object_id),
    displayName: str(r.display_name),
    userPrincipalName: str(r.user_principal_name),
    mail: str(r.mail),
    appId: str(r.app_id),
    subType: str(r.sub_type),
    properties: obj(r.properties as Json) as DirectoryObject["properties"],
    firstSeenAt: String(r.first_seen_at),
    lastSeenAt: String(r.last_seen_at),
    notReturnedSince: str(r.not_returned_since),
    credentials: list(r.credentials).map((c) => ({
      kind: c.kind === "certificate" ? "certificate" : "secret",
      keyId: str(c.key_id),
      displayName: str(c.display_name),
      usage: str(c.usage),
      startAt: str(c.start_at),
      endAt: str(c.end_at),
      renewedByMicrosoft: c.renewed_by_microsoft === true,
      notReturnedSince: str(c.not_returned_since),
    })),
    origin: toOrigin(r.origin),
    reads: toObjectReads(r.reads),
    highImpact: Array.isArray(r.high_impact) ? r.high_impact.map(String) : [],
  };
}

const toOrigin = (v: unknown): ApplicationOrigin | null =>
  APPLICATION_ORIGINS.find((o) => o === v) ?? null;

function toObjectReads(v: unknown): ObjectReads {
  const out: Record<string, ObjectRead> = {};
  for (const [relation, raw] of Object.entries(obj(v as Json))) {
    const r = raw as Record<string, unknown>;
    out[relation] = {
      state: r.state as ObjectRead["state"],
      reason: (r.reason as ObjectRead["reason"]) ?? null,
      links: typeof r.links === "number" ? r.links : 0,
      readAt: str(r.read_at),
      checkedAt: String(r.checked_at),
    };
  }
  return out;
}

const impact = (v: unknown): ImpactReason | null =>
  typeof v === "string" ? (v as ImpactReason) : null;

/** One row of `directory_relations`. */
export function toRelationRow<K extends RelationKind>(
  relation: K,
  r: Record<string, unknown>,
): RelationRows[K] {
  const type = str(r.object_type) as DirectoryObject["type"] | null;
  const row: RelatedObject | PermissionEntry | FederatedCredential =
    relation === "federated_credential"
      ? {
          id: String(r.id),
          name: str(r.name),
          issuer: str(r.issuer),
          subject: str(r.subject),
          audiences: Array.isArray(r.audiences) ? r.audiences.map(String) : null,
          firstSeenAt: String(r.first_seen_at),
        }
      : relation === "granted_permission" || relation === "requested_permission"
        ? {
            id: String(r.id),
            kind: r.kind === "scope" ? "scope" : "role",
            permissionId: String(r.permission_id),
            permission: str(r.permission),
            permissionName: str(r.permission_name),
            apiId: str(r.api_id),
            api: str(r.api),
            apiAppId: str(r.api_app_id),
            highImpact: impact(r.high_impact),
            grantedAt: str(r.granted_at),
            sourceId: String(r.source_id),
            sourceName: str(r.source_name),
            granted: typeof r.granted === "boolean" ? r.granted : null,
          }
        : {
            id: String(r.id),
            targetType: str(r.target_type),
            targetId: str(r.target_id),
            sourceType: r.source_type as RelatedObject["sourceType"],
            sourceId: String(r.source_id),
            firstSeenAt: String(r.first_seen_at),
            missingSince: str(r.missing_since),
            object: type && {
              type,
              objectId: String(r.object_id),
              displayName: str(r.display_name),
              userPrincipalName: str(r.user_principal_name),
              mail: str(r.mail),
              appId: str(r.app_id),
              subType: str(r.sub_type),
              notReturnedSince: str(r.not_returned_since),
            },
          };
  return row as RelationRows[K];
}

/** `directory_application_search` */
export const toApplicationHits = (v: Json): ApplicationHit[] =>
  list(v).map((r) => ({
    id: String(r.id),
    connectionId: String(r.connection_id),
    clientId: String(r.client_id),
    type: r.object_type === "service_principal" ? "service_principal" : "application",
    objectId: String(r.object_id),
    appId: str(r.app_id),
    displayName: str(r.display_name),
    origin: toOrigin(r.origin) ?? "unknown",
  }));

/** `directory_azure_identities` */
export const toAzureIdentities = (v: Json): AzureIdentity[] =>
  list(v).map((r) => ({
    resourceId: String(r.resource_id),
    connectionId: String(r.connection_id),
    tenantId: String(r.tenant_id),
    objectId: String(r.object_id),
    appId: str(r.app_id),
    displayName: str(r.display_name),
    lastSeenAt: String(r.last_seen_at),
    notReturnedSince: str(r.not_returned_since),
  }));

/** `directory_checks` */
export function toDirectoryChecks(v: Json): Map<string, DirectoryChecks> {
  const n = (x: unknown) => (typeof x === "number" ? x : 0);
  return new Map(
    Object.entries(obj(v)).map(([id, raw]) => {
      const c = raw as Record<string, unknown>;
      return [
        id,
        {
          applications: n(c.applications),
          ownersRead: n(c.owners_read),
          noOwner: n(c.no_owner),
          oneOwner: n(c.one_owner),
          federatedRead: n(c.federated_read),
          federated: n(c.federated),
          servicePrincipals: n(c.service_principals),
          originTenant: n(c.origin_tenant),
          originMicrosoft: n(c.origin_microsoft),
          originExternal: n(c.origin_external),
          originUnknown: n(c.origin_unknown),
          managedIdentities: n(c.managed_identities),
          grantsOf: n(c.grants_of),
          grantsRead: n(c.grants_read),
          highImpact: n(c.high_impact),
          highImpactMicrosoft: n(c.high_impact_microsoft),
          expired: n(c.expired),
          expiring: n(c.expiring),
          groups: n(c.groups),
          membersRead: n(c.members_read),
          membersPartial: n(c.members_partial),
        },
      ];
    }),
  );
}

/** One row of `directory_findings`. */
export const toDirectoryFinding = (
  check: DirectoryCheck,
  r: Record<string, unknown>,
): DirectoryFinding => ({
  id: String(r.id),
  check,
  clientId: String(r.client_id),
  connectionId: String(r.connection_id),
  type: r.object_type === "service_principal" ? "service_principal" : "application",
  objectId: String(r.object_id),
  appId: str(r.app_id),
  displayName: str(r.display_name),
  at: str(r.at),
  observedAt: str(r.observed_at),
  credentials: list(r.credentials).map((c) => ({
    kind: c.kind === "certificate" ? "certificate" : "secret",
    keyId: str(c.key_id),
    displayName: str(c.display_name),
    endAt: String(c.end_at),
  })),
  permissions: list(r.permissions).map((p) => ({
    permission: String(p.permission),
    reason: p.reason as ImpactReason,
    grantedAt: str(p.granted_at),
  })),
  lastOwnerRemovedAt: str(r.last_owner_removed_at),
});

/** One row of `directory_change_list`. */
export const toDirectoryChange = (r: Record<string, unknown>): DirectoryChange => ({
  id: String(r.id),
  clientId: String(r.client_id),
  connectionId: String(r.connection_id),
  area: r.area as DirectoryChange["area"],
  action: r.action as DirectoryChange["action"],
  objectType: r.object_type as DirectoryChange["objectType"],
  objectId: str(r.object_id),
  objectName: str(r.object_name),
  targetType: str(r.target_type),
  targetId: str(r.target_id),
  targetName: str(r.target_name),
  details: obj(r.details as Json) as DirectoryChange["details"],
  highImpact: r.high_impact === true,
  names: obj(r.names as Json) as DirectoryChange["names"],
  readFrom: String(r.read_from),
  detectedAt: String(r.detected_at),
});

/** `directory_credential_alerts`: one entry per application. */
export function toCredentialAlerts(v: Json): CredentialAlert[] {
  const appType = (t: unknown) =>
    t === "service_principal" ? ("service_principal" as const) : ("application" as const);
  return list(v).map((a) => ({
    connectionId: String(a.connection_id),
    clientId: String(a.client_id),
    appKey: String(a.app_key),
    appId: str(a.app_id),
    displayName: str(a.display_name),
    type: appType(a.object_type),
    objectId: String(a.object_id),
    firstEndAt: String(a.first_end_at),
    lastSeenAt: String(a.last_seen_at),
    lastSecretEndAt: str(a.last_secret_end_at),
    credentials: list(a.credentials).map((c) => ({
      type: appType(c.object_type),
      kind: c.kind === "certificate" ? ("certificate" as const) : ("secret" as const),
      keyId: str(c.key_id),
      displayName: str(c.display_name),
      endAt: String(c.end_at),
      confirmed: c.confirmed === true,
    })),
  }));
}

/** `directory_summary`: stored counts per Graph connection. */
export function toDirectoryCounts(v: Json): Map<string, DirectoryCounts> {
  const n = (x: unknown) => (typeof x === "number" ? x : 0);
  return new Map(
    Object.entries(obj(v)).map(([id, raw]) => {
      const c = raw as Record<string, unknown>;
      return [
        id,
        {
          user: n(c.users),
          group: n(c.groups),
          application: n(c.applications),
          service_principal: n(c.service_principals),
        },
      ];
    }),
  );
}

export function toConnection(r: Row<"cloud_connections">): Connection {
  const capabilities = { ...obj(r.capabilities) } as Connection["capabilities"];
  // Older checks stored rejected ARM tokens as permission failures.
  for (const [key, entry] of Object.entries(capabilities)) {
    if (
      entry?.status === "missing_permission" &&
      entry.message?.startsWith("Azure did not accept the connection's credential (HTTP 401")
    ) {
      capabilities[key as Capability] = {
        ...entry,
        status: "error",
        message:
          "Azure rejected the access token (HTTP 401). Check the connection's authentication settings.",
      };
    }
  }
  return {
    id: r.id,
    clientId: r.client_id,
    provider: r.provider as Connection["provider"],
    displayName: readableConnectionName(r.display_name),
    authMethod: r.auth_method as Connection["authMethod"],
    externalTenantId: r.external_tenant_id,
    externalTenantName: r.external_tenant_name,
    applicationId: r.application_id,
    status: r.status as Connection["status"],
    statusMessage: r.status_message,
    capabilities,
    newSubscriptions: r.new_subscriptions === "include" ? "include" : "ask",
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
    tenantId: r.tenant_id ?? null,
    isSelected: r.is_selected,
    choice:
      r.choice === "waiting" || r.choice === "automatic" || r.choice === "person"
        ? r.choice
        : "earlier",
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
    healthCheckedAt: r.health_checked_at ?? null,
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
    missingSince: r.missing_since ?? null,
    metricsStatus: (r.metrics_status ?? null) as Resource["metricsStatus"],
    metricsAttemptedAt: r.metrics_attempted_at ?? null,
    metricsCollectedAt: r.metrics_collected_at ?? null,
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
    severity: (r.severity ?? null) as Finding["severity"],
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
    providerStatus: (r.provider_status ?? null) as Finding["providerStatus"],
    providerStatusAt: r.provider_status_at,
    providerIdentity: r.provider_identity,
    isCurrent: r.is_current ?? false,
    retiredAt: r.retired_at,
    retiredReason: r.retired_reason,
  };
}

const numOrNull = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

export function toSecureScore(r: Row<"secure_scores">): SecureScore {
  const controls = Array.isArray(r.controls) ? (r.controls as Record<string, unknown>[]) : [];
  return {
    id: r.id,
    clientId: r.client_id,
    subscriptionId: r.subscription_id,
    externalId: r.external_id,
    scoreName: r.score_name,
    displayName: r.display_name,
    current: r.score_current == null ? null : Number(r.score_current),
    max: r.score_max == null ? null : Number(r.score_max),
    percentage: r.percentage == null ? null : Number(r.percentage),
    weight: r.weight == null ? null : Number(r.weight),
    controls: controls.map((c) => ({
      externalId: String(c.externalId ?? ""),
      name: typeof c.name === "string" ? c.name : null,
      displayName: typeof c.displayName === "string" ? c.displayName : null,
      current: numOrNull(c.current),
      max: numOrNull(c.max),
      percentage: numOrNull(c.percentage),
      weight: numOrNull(c.weight),
      healthy: numOrNull(c.healthy),
      unhealthy: numOrNull(c.unhealthy),
      notApplicable: numOrNull(c.notApplicable),
      observedAt: String(c.observedAt ?? r.observed_at),
    })),
    controlsComplete: r.controls_complete,
    observedAt: r.observed_at,
    notReturnedSince: r.not_returned_since,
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

/**
 * The savings columns as exact text: selected with `::text` (RECOMMENDATION_SELECT), never
 * through a JavaScript number (CBD-28a).
 */
export const RECOMMENDATION_SELECT =
  "*, advisor_savings_text:advisor_savings_amount::text, advisor_annual_savings_text:advisor_annual_savings_amount::text";

export function toRecommendation(
  r: Row<"recommendations"> & {
    advisor_savings_text?: string | null;
    advisor_annual_savings_text?: string | null;
  },
): Recommendation {
  const evidence = obj(r.evidence);
  // Archived records keep their earlier values; current records hold only Advisor's.
  const exact = (text: string | null | undefined) => (r.retired_at ? null : (text ?? null));
  const savings = exact(r.advisor_savings_text);
  const annual = exact(r.advisor_annual_savings_text);
  return {
    id: r.id,
    clientId: r.client_id,
    subscriptionId: r.subscription_id,
    resourceId: r.resource_id,
    ruleId: r.rule_id,
    category: r.category as Recommendation["category"],
    impact: r.priority as Recommendation["impact"],
    title: r.title,
    explanation: r.explanation,
    evidence,
    recommendedAction: r.recommended_action,
    advisorSavingsAmount: savings,
    advisorAnnualSavingsAmount: annual,
    savingsCurrency: savings !== null || annual !== null ? r.savings_currency : null,
    limitations: r.limitations,
    sources: r.sources ?? [],
    status: r.status as Recommendation["status"],
    assignedTo: r.assigned_to,
    firstDetectedAt: r.first_detected_at,
    lastEvaluatedAt: r.last_evaluated_at,
    externalId: r.external_id,
    providerStatus: r.provider_status,
    providerStatusAt: r.provider_status_at,
    providerIdentity: r.provider_identity,
    isCurrent: r.is_current ?? false,
    retiredAt: r.retired_at,
    retiredReason: r.retired_reason,
    notYetReread: evidence.migratedFromV0 === true,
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
    title: r.source === "service_health" ? decodeHTMLStrict(r.title) : r.title,
    // Decode once at read time, including existing rows. React renders only text.
    summary:
      r.source === "service_health" && r.summary
        ? decodeHTMLStrict(r.summary).replace(/\s+/g, " ").trim() || null
        : r.summary,
    impactedService: r.impacted_service,
    impactedRegion: r.impacted_region,
    startedAt: r.started_at,
    resolvedAt:
      r.source === "service_health" ? serviceEnd(r.started_at, r.resolved_at) : r.resolved_at,
    externalId: r.external_id,
    eventType: r.event_type,
    providerStatus: r.provider_status,
    impactEndAt: r.impact_end_at,
    providerUpdatedAt: r.provider_updated_at,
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
    retryCapabilities: r.retry_capabilities ? r.retry_capabilities.filter(isCapability) : null,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
  };
}

/** A finished job with the numbers the reader may see; they are not part of the job itself. */
export const toNumberedJob = (
  r: Pick<Row<"sync_jobs">, "id" | "finished_at" | "capability_results"> & {
    directory_read_results: Pick<Row<"directory_read_results">, "capability" | "returned">[];
  },
): NumberedJob => ({
  id: r.id,
  finishedAt: r.finished_at!,
  capabilityResults: obj(r.capability_results) as SyncJob["capabilityResults"],
  returned: new Map(
    r.directory_read_results.flatMap((n) =>
      n.returned === null ? [] : [[n.capability, n.returned] as const],
    ),
  ),
});

const isCapability = (c: unknown): c is SourceCapability =>
  (typeof c === "string" && (CAPABILITIES as readonly string[]).includes(c)) ||
  isIdentityCapability(c);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

function toCapabilityRun(v: unknown): CapabilityRun | undefined {
  const r = v as { job_id?: unknown; finished_at?: unknown; result?: unknown } | null;
  const result = r?.result as CapabilityRunResult | undefined;
  if (!str(r?.job_id) || !str(r?.finished_at) || typeof result?.status !== "string")
    return undefined;
  return { jobId: r!.job_id as string, finishedAt: r!.finished_at as string, result };
}

/** The database's per-connection synchronization state (connection_sync_states). */
export function toSyncStateOverview(v: Json): SyncStateOverview {
  const root = (v ?? {}) as { cursor?: unknown; connections?: unknown };
  const connections = Array.isArray(root.connections) ? root.connections : [];
  return {
    cursor: typeof root.cursor === "number" ? root.cursor : 0,
    connections: connections.map((raw) => {
      const c = raw as {
        connection_id: string;
        active?: Record<string, unknown>[];
        last_finished?: Record<string, unknown> | null;
        capabilities?: Record<string, Record<string, unknown>> | null;
      };
      const capabilities: ConnectionSyncState["capabilities"] = {};
      for (const [k, s] of Object.entries(c.capabilities ?? {})) {
        if (!isCapability(k) || !s) continue;
        const retry = s.retry as { job_id?: unknown; run_after?: unknown } | undefined;
        capabilities[k] = {
          lastRead: toCapabilityRun(s.last_read),
          skipped: toCapabilityRun(s.skipped),
          retry:
            str(retry?.job_id) && str(retry?.run_after)
              ? { jobId: retry!.job_id as string, runAfter: retry!.run_after as string }
              : undefined,
        };
      }
      const last = c.last_finished;
      return {
        connectionId: c.connection_id,
        active: (c.active ?? []).map((j) => ({
          id: j.id as string,
          kind: j.kind as ActiveSyncJob["kind"],
          trigger: j.trigger as ActiveSyncJob["trigger"],
          status: j.status as ActiveSyncJob["status"],
          runAfter: j.run_after as string,
          stage: str(j.stage),
          progress: typeof j.progress === "number" ? j.progress : 0,
          retryCapabilities: Array.isArray(j.retry_capabilities)
            ? j.retry_capabilities.filter(isCapability)
            : null,
        })),
        lastFinished:
          last && str(last.id) && str(last.finished_at)
            ? {
                id: last.id as string,
                kind: last.kind as SyncJob["kind"],
                status: last.status as SyncJob["status"],
                finishedAt: last.finished_at as string,
                errorSummary: str(last.error_summary),
              }
            : null,
        capabilities,
      };
    }),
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
    // An entry about a client's own record names the client as its target only.
    clientId: r.client_id ?? (r.target_type === "client" ? r.target_id : null),
    metadata: obj(r.metadata),
    createdAt: r.created_at,
  };
}

function reportScope(
  scope: unknown,
): Pick<ReportLogEntry, "subscriptionId" | "projectId" | "environmentId" | "connectionId"> {
  const s = scope && typeof scope === "object" ? (scope as Record<string, unknown>) : {};
  const id = (v: unknown) => (typeof v === "string" && v ? v : null);
  return {
    subscriptionId: id(s.subscriptionId),
    projectId: id(s.projectId),
    environmentId: id(s.environmentId),
    connectionId: id(s.connectionId),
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

// C2–C6 -----------------------------------------------------------------------------------------

export function toProviderRecord(r: Row<"provider_records">): ProviderRecord {
  return {
    id: r.id,
    clientId: r.client_id,
    subscriptionId: r.subscription_id,
    source: r.source as ProviderRecord["source"],
    externalId: r.external_id,
    resourceKey: r.resource_key,
    title: r.title,
    state: r.state,
    providerTime: r.provider_time,
    data: obj(r.data),
    firstObservedAt: r.first_observed_at,
    observedAt: r.observed_at,
    notReturnedSince: r.not_returned_since,
  };
}

export function toForecastPoint(r: Row<"cost_forecasts">): ForecastPoint {
  return {
    clientId: r.client_id,
    subscriptionId: r.subscription_id,
    usageDate: r.usage_date,
    cost: Number(r.cost),
    currency: r.currency,
    costStatus: r.cost_status,
    retrievedAt: r.retrieved_at,
  };
}

export function toMonitorAlert(r: Row<"monitor_alerts">): MonitorAlert {
  return {
    id: r.id,
    clientId: r.client_id,
    subscriptionId: r.subscription_id,
    externalId: r.external_id,
    name: r.name,
    severity: r.severity,
    signalType: r.signal_type,
    monitorCondition: r.monitor_condition,
    alertState: r.alert_state,
    monitorService: r.monitor_service,
    targetResourceKey: r.target_resource_key,
    targetResourceName: r.target_resource_name,
    targetResourceType: r.target_resource_type,
    targetResourceGroup: r.target_resource_group,
    alertRule: r.alert_rule,
    description: r.description,
    startedAt: r.started_at,
    lastModifiedAt: r.last_modified_at,
    conditionResolvedAt: r.condition_resolved_at,
    lastModifiedBy: r.last_modified_by,
    firstObservedAt: r.first_observed_at,
    observedAt: r.observed_at,
    notReturnedSince: r.not_returned_since,
    status: r.status as MonitorAlert["status"],
    assignedTo: r.assigned_to,
    statusChangedAt: r.status_changed_at,
  };
}

export function toActivityLogEntry(r: Row<"provider_activity_events">): ActivityLogEntry {
  return {
    id: r.id,
    clientId: r.client_id,
    subscriptionId: r.subscription_id,
    resourceId: r.resource_id,
    resourceExternalId: r.resource_external_id,
    operationName: r.operation_name,
    status: r.status,
    caller: r.caller,
    level: r.level,
    category: r.category,
    correlationId: r.correlation_id,
    eventTime: r.event_time,
  };
}

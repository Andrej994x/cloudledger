import type { SupabaseClient } from "@supabase/supabase-js";
import { METRIC_AGGREGATION } from "@/lib/domain/metrics";
import type { Database, Json, TablesInsert } from "@/types/database";
import type { DemoDataset } from "./generate";
import { stableUuid } from "./prng";

/**
 * Converts the synthetic demo dataset into database rows for an authenticated user's own
 * demo workspace (an organization with `is_demo = true`).
 *
 * - Every identifier is re-derived from the organization id, so several users' demo
 *   workspaces never collide and re-seeding the same organization is deterministic.
 * - The fictional colleagues of the public demo are not real accounts: they appear only as
 *   audit labels. Work assigned to the public demo user is assigned to the real owner.
 * - Connections are `synthetic`; the database refuses synthetic connections outside demo
 *   organizations and refuses credentials for synthetic connections.
 */

type Insert<T extends keyof Database["public"]["Tables"]> = TablesInsert<T>;

export interface DemoSeedRows {
  clients: Insert<"clients">[];
  connections: Insert<"cloud_connections">[];
  directoryObjects: Insert<"directory_objects">[];
  directoryCredentials: Insert<"directory_credentials">[];
  directoryLinks: Insert<"directory_links">[];
  directoryLinkReads: Insert<"directory_link_reads">[];
  directoryApiPermissions: Insert<"directory_api_permissions">[];
  directoryChanges: Insert<"directory_changes">[];
  subscriptions: Insert<"cloud_subscriptions">[];
  projects: Insert<"projects">[];
  /** Additional environments; the organization's default environments are reused by name. */
  environments: Insert<"environments">[];
  classificationRules: Insert<"classification_rules">[];
  resources: Insert<"resources">[];
  relationships: Insert<"resource_relationships">[];
  costs: Insert<"cost_records">[];
  budgets: Insert<"budgets">[];
  budgetAlerts: Insert<"budget_alerts">[];
  findings: Insert<"security_findings">[];
  secureScores: Insert<"secure_scores">[];
  findingHistory: Insert<"security_finding_history">[];
  recommendations: Insert<"recommendations">[];
  recommendationHistory: Insert<"recommendation_history">[];
  metrics: Insert<"metric_records">[];
  healthEvents: Insert<"health_events">[];
  changes: Insert<"resource_changes">[];
  syncJobs: Insert<"sync_jobs">[];
  /** Organization-wide policy is updated in place; client policies are inserted. */
  orgPolicy: Pick<
    Insert<"governance_policies">,
    "required_tags" | "require_environment" | "require_project" | "require_budget" | "enabled"
  > | null;
  clientPolicies: Insert<"governance_policies">[];
  notifications: Insert<"notifications">[];
  notificationPreferences: Insert<"notification_preferences">[];
  auditLogs: Insert<"audit_logs">[];
  reports: Insert<"reports">[];
  providerRecords: Insert<"provider_records">[];
  forecast: Insert<"cost_forecasts">[];
  monitorAlerts: Insert<"monitor_alerts">[];
  activityLog: Insert<"provider_activity_events">[];
}

export interface DemoSeedTarget {
  organizationId: string;
  ownerId: string;
  /** Existing environments of the organization (created by `create_organization`). */
  environments: { id: string; name: string }[];
}

const json = (v: unknown) => (v ?? {}) as NonNullable<Json>;

export function buildDemoSeedRows(data: DemoDataset, target: DemoSeedTarget): DemoSeedRows {
  const org = target.organizationId;
  const id = (source: string) => stableUuid(`${org}:${source}`);
  const opt = (source: string | null) => (source ? id(source) : null);
  const user = (userId: string | null) => (userId === data.currentUserId ? target.ownerId : null);

  const subExternal = new Map(data.subscriptions.map((x) => [x.id, x.externalId]));
  const envByName = new Map(target.environments.map((e) => [e.name.toLowerCase(), e.id]));
  const environments: Insert<"environments">[] = [];
  const envId = new Map<string, string>();
  for (const e of data.environments) {
    const existing = envByName.get(e.name.toLowerCase());
    if (existing) {
      envId.set(e.id, existing);
    } else {
      const newId = id(e.id);
      envId.set(e.id, newId);
      environments.push({
        id: newId,
        organization_id: org,
        name: e.name,
        kind: e.kind,
        color: e.color,
        sort_order: e.sortOrder,
      });
    }
  }
  const env = (source: string | null) => (source ? (envId.get(source) ?? null) : null);

  const resourceExternal = new Map(data.resources.map((r) => [r.id, r.externalId]));
  const orgPolicySource = data.policies.find((p) => p.clientId === null) ?? null;

  return {
    clients: data.clients.map((c) => ({
      id: id(c.id),
      organization_id: org,
      name: c.name,
      description: c.description,
      industry: c.industry,
      color: c.color,
      contact_name: c.contactName,
      contact_email: c.contactEmail,
      contact_phone: c.contactPhone,
      website: c.website,
      tags: c.tags,
      notes: c.notes,
      archived_at: c.archivedAt,
      created_at: c.createdAt,
      created_by: target.ownerId,
    })),
    connections: [...data.connections, ...data.graphConnections].map((c) => ({
      id: id(c.id),
      organization_id: org,
      client_id: id(c.clientId),
      provider: c.provider,
      display_name: c.displayName,
      auth_method: "synthetic",
      is_synthetic: true,
      external_tenant_id: c.externalTenantId,
      external_tenant_name: c.externalTenantName,
      application_id: c.applicationId,
      status: c.status,
      status_message: c.statusMessage,
      capabilities: json(c.capabilities),
      credential_expires_at: c.credentialExpiresAt,
      last_validated_at: c.lastValidatedAt,
      last_sync_at: c.lastSyncAt,
      last_successful_sync_at: c.lastSuccessfulSyncAt,
      created_at: c.createdAt,
      created_by: target.ownerId,
      permission_check: "permissionCheck" in c ? json(c.permissionCheck) : null,
      disconnected_at: null,
    })),
    directoryObjects: data.directoryObjects.map((o) => ({
      id: id(o.id),
      organization_id: org,
      client_id: id(o.clientId),
      connection_id: id(o.connectionId),
      tenant_id: o.tenantId,
      object_type: o.type,
      object_id: o.objectId,
      display_name: o.displayName,
      user_principal_name: o.userPrincipalName,
      mail: o.mail,
      app_id: o.appId,
      sub_type: o.subType,
      properties: json(o.properties),
      first_seen_at: o.firstSeenAt,
      last_seen_at: o.lastSeenAt,
      not_returned_since: o.notReturnedSince,
      created_at: o.firstSeenAt,
      updated_at: o.lastSeenAt,
    })),
    directoryCredentials: data.directoryObjects.flatMap((o) =>
      o.credentials.map((c) => ({
        id: id(`credential:${o.id}:${c.keyId}`),
        organization_id: org,
        client_id: id(o.clientId),
        connection_id: id(o.connectionId),
        object_type: o.type,
        object_id: o.objectId,
        credential_key: c.keyId!,
        key_id: c.keyId,
        kind: c.kind,
        usage: c.usage,
        display_name: c.displayName,
        start_at: c.startAt,
        end_at: c.endAt,
        renewed_by_microsoft: c.renewedByMicrosoft,
        first_seen_at: o.firstSeenAt,
        last_seen_at: o.lastSeenAt,
        not_returned_since: c.notReturnedSince,
        created_at: o.firstSeenAt,
        updated_at: o.lastSeenAt,
      })),
    ),
    directoryLinks: data.directoryLinks.map((l) => ({
      id: id(l.id),
      organization_id: org,
      client_id: id(l.clientId),
      connection_id: id(l.connectionId),
      relation: l.relation,
      object_type: l.objectType,
      object_id: l.objectId,
      link_key: l.key,
      target_type: l.targetType,
      target_id: l.targetId,
      details: json(l.details),
      first_seen_at: l.firstSeenAt,
    })),
    directoryLinkReads: data.directoryObjects.flatMap((o) =>
      Object.entries(o.reads).map(([relation, r]) => ({
        organization_id: org,
        client_id: id(o.clientId),
        connection_id: id(o.connectionId),
        relation,
        object_type: o.type,
        object_id: o.objectId,
        state: r.state,
        reason: r.reason,
        links: r.links,
        read_at: r.readAt,
        listed_at:
          r.reason === "hidden_membership" || r.reason === "visibility_unknown" ? null : r.readAt,
        complete_at: r.state === "complete" ? r.readAt : null,
        checked_at: r.checkedAt,
      })),
    ),
    directoryApiPermissions: data.directoryApiPermissions.map((p) => ({
      organization_id: org,
      client_id: id(p.clientId),
      connection_id: id(p.connectionId),
      resource_id: p.resourceId,
      resource_app_id: p.resourceAppId,
      permission_id: p.permissionId,
      kind: p.kind,
      value: p.value,
      display_name: p.displayName,
      read_at: p.readAt,
    })),
    directoryChanges: data.directoryChanges.map((c) => ({
      id: id(c.id),
      organization_id: org,
      client_id: id(c.clientId),
      connection_id: id(c.connectionId),
      tenant_id: data.graphConnections.find((g) => g.id === c.connectionId)!.externalTenantId!,
      area: c.area,
      action: c.action,
      object_type: c.objectType,
      object_id: c.objectId,
      object_name: c.objectType === "user" ? null : c.objectName,
      target_type: c.targetType,
      target_id: c.targetId,
      details: json(c.details),
      high_impact: c.highImpact,
      read_from: c.readFrom,
      detected_at: c.detectedAt,
      announced_at: c.detectedAt,
    })),
    subscriptions: data.subscriptions.map((s) => ({
      id: id(s.id),
      organization_id: org,
      client_id: id(s.clientId),
      connection_id: id(s.connectionId),
      provider: s.provider,
      external_id: s.externalId,
      display_name: s.displayName,
      state: s.state,
      tenant_id: s.tenantId,
      is_selected: s.isSelected,
      choice: s.choice,
      last_sync_at: s.lastSyncAt,
      cost_history_from: s.costHistoryFrom,
      cost_complete_at: s.costCompleteAt,
    })),
    projects: data.projects.map((p) => ({
      id: id(p.id),
      organization_id: org,
      client_id: id(p.clientId),
      name: p.name,
      description: p.description,
      owner_name: p.ownerName,
      color: p.color,
      archived_at: p.archivedAt,
    })),
    environments,
    classificationRules: data.classificationRules.map((r) => ({
      id: id(r.id),
      organization_id: org,
      client_id: opt(r.clientId),
      name: r.name,
      match_type: r.matchType,
      match_key: r.matchKey,
      match_value: r.matchValue,
      project_id: opt(r.projectId),
      environment_id: env(r.environmentId),
      priority: r.priority,
      enabled: r.enabled,
      created_at: r.createdAt,
    })),
    resources: data.resources.map((r) => ({
      id: id(r.id),
      organization_id: org,
      client_id: id(r.clientId),
      connection_id: id(r.connectionId),
      subscription_id: id(r.subscriptionId),
      provider: r.provider,
      external_id: r.externalId,
      name: r.name,
      provider_type: r.providerType,
      category: r.category,
      region: r.region,
      resource_group: r.resourceGroup,
      sku: r.sku,
      kind: r.kind,
      status: r.status,
      health_state: r.healthState,
      health_checked_at: r.healthCheckedAt ?? null,
      tags: json(r.tags),
      properties: json(r.properties),
      project_id: opt(r.projectId),
      project_source: r.projectSource,
      environment_id: env(r.environmentId),
      environment_source: r.environmentSource,
      first_seen_at: r.firstSeenAt,
      last_seen_at: r.lastSeenAt,
      last_synced_at: r.lastSyncedAt,
      deleted_at: r.deletedAt,
    })),
    relationships: data.relationships.map((r) => ({
      id: id(r.id),
      organization_id: org,
      client_id: id(r.clientId),
      source_resource_id: id(r.sourceId),
      target_resource_id: id(r.targetId),
      relation_type: r.type,
      origin: r.origin,
      evidence: r.evidence,
    })),
    costs: data.costs.map((c, i) => ({
      organization_id: org,
      client_id: id(c.clientId),
      subscription_id: id(c.subscriptionId),
      resource_id: opt(c.resourceId),
      resource_external_id: c.resourceId ? (resourceExternal.get(c.resourceId) ?? null) : null,
      usage_date: c.usageDate,
      service_name: c.serviceName,
      resource_group: c.resourceGroup,
      region: c.region,
      charge_type: c.chargeType,
      cost: c.cost,
      currency: c.currency,
      source: "synthetic",
      dedupe_key: `demo:${i}`,
    })),
    budgets: data.budgets.map((b) => ({
      id: id(b.id),
      organization_id: org,
      client_id: opt(b.clientId),
      scope_type: b.scopeType,
      subscription_id: opt(b.subscriptionId),
      project_id: opt(b.projectId),
      environment_id: env(b.environmentId),
      name: b.name,
      amount: b.amount,
      currency: b.currency,
      period: b.period,
      thresholds: [...b.thresholds],
      active: b.active,
      created_at: b.createdAt,
      created_by: target.ownerId,
    })),
    budgetAlerts: data.budgetAlerts.map((a) => ({
      id: id(a.id),
      organization_id: org,
      budget_id: id(a.budgetId),
      period_start: a.periodStart,
      threshold: a.threshold,
      actual_amount: a.actualAmount,
      forecast_amount: a.forecastAmount,
      currency: a.currency,
      triggered_at: a.triggeredAt,
    })),
    findings: data.findings.map((f) => ({
      id: id(f.id),
      organization_id: org,
      client_id: id(f.clientId),
      subscription_id: opt(f.subscriptionId),
      resource_id: opt(f.resourceId),
      rule_id: f.ruleId,
      source: f.source,
      title: f.title,
      severity: f.severity,
      description: f.description,
      evidence: json(f.evidence),
      risk: f.risk,
      remediation: f.remediation,
      portal_url: f.portalUrl,
      status: f.status,
      assigned_to: user(f.assignedTo),
      first_detected_at: f.firstDetectedAt,
      last_observed_at: f.lastObservedAt,
      resolved_at: f.resolvedAt,
      dedupe_key: `demo:${f.id}`,
      provider_status: f.providerStatus,
      provider_status_at: f.providerStatusAt,
      provider_identity: f.providerIdentity,
      retired_at: f.retiredAt,
      retired_reason: f.retiredReason,
    })),
    secureScores: data.secureScores.map((x) => ({
      id: id(x.id),
      organization_id: org,
      client_id: id(x.clientId),
      subscription_id: id(x.subscriptionId),
      external_id: x.externalId,
      score_name: x.scoreName,
      display_name: x.displayName,
      score_current: x.current,
      score_max: x.max,
      percentage: x.percentage,
      weight: x.weight,
      controls: json(x.controls),
      controls_complete: x.controlsComplete,
      observed_at: x.observedAt,
      not_returned_since: x.notReturnedSince,
    })),
    findingHistory: data.findings.flatMap((f) =>
      (data.findingHistory[f.id] ?? []).map((h) => ({
        id: id(h.id),
        organization_id: org,
        client_id: id(f.clientId),
        finding_id: id(f.id),
        event_type: h.eventType,
        from_status: h.fromStatus,
        to_status: h.toStatus,
        note: h.note,
        actor_id: null,
        created_at: h.createdAt,
      })),
    ),
    recommendations: data.recommendations.map((r) => ({
      id: id(r.id),
      organization_id: org,
      client_id: id(r.clientId),
      subscription_id: opt(r.subscriptionId),
      resource_id: opt(r.resourceId),
      rule_id: r.ruleId,
      category: r.category,
      priority: r.impact,
      title: r.title,
      explanation: r.explanation,
      evidence: json(r.evidence),
      recommended_action: r.recommendedAction,
      // Exact decimal text; PostgreSQL stores it as numeric without loss (CBD-28a).
      advisor_savings_amount: r.advisorSavingsAmount as unknown as number | null,
      advisor_annual_savings_amount: r.advisorAnnualSavingsAmount as unknown as number | null,
      savings_currency: r.savingsCurrency,
      limitations: r.limitations,
      external_id: r.externalId,
      provider_status: r.providerStatus,
      provider_status_at: r.providerStatusAt,
      provider_identity: r.providerIdentity,
      retired_at: r.retiredAt,
      retired_reason: r.retiredReason,
      sources: [...r.sources],
      status: r.status,
      assigned_to: user(r.assignedTo),
      first_detected_at: r.firstDetectedAt,
      last_evaluated_at: r.lastEvaluatedAt,
      dedupe_key: `demo:${r.id}`,
    })),
    recommendationHistory: data.recommendations.flatMap((r) =>
      (data.recommendationHistory[r.id] ?? []).map((h) => ({
        id: id(h.id),
        organization_id: org,
        client_id: id(r.clientId),
        recommendation_id: id(r.id),
        event_type: h.eventType,
        from_status: h.fromStatus,
        to_status: h.toStatus,
        note: h.note,
        actor_id: null,
        created_at: h.createdAt,
      })),
    ),
    metrics: (() => {
      const clientOf = new Map(data.resources.map((r) => [r.id, r.clientId]));
      return data.metrics.map((m) => ({
        organization_id: org,
        client_id: id(clientOf.get(m.resourceId)!),
        resource_id: id(m.resourceId),
        metric: m.metric,
        granularity: m.granularity,
        aggregation: METRIC_AGGREGATION[m.metric],
        bucket_start: m.t,
        value: m.value,
      }));
    })(),
    healthEvents: data.healthEvents.map((h) => ({
      id: id(h.id),
      organization_id: org,
      client_id: id(h.clientId),
      subscription_id: opt(h.subscriptionId),
      resource_id: opt(h.resourceId),
      source: h.source,
      external_id: h.externalId ?? `demo:${h.id}`,
      health_state: h.healthState,
      title: h.title,
      summary: h.summary,
      impacted_service: h.impactedService,
      impacted_region: h.impactedRegion,
      started_at: h.startedAt,
      last_observed_at: h.resolvedAt ?? data.generatedAt,
      resolved_at: h.resolvedAt,
      event_type: h.eventType ?? null,
      provider_status: h.providerStatus ?? null,
      impact_end_at: h.impactEndAt ?? null,
      provider_updated_at: h.providerUpdatedAt ?? null,
    })),
    changes: data.changes.map((c) => ({
      id: id(c.id),
      organization_id: org,
      client_id: id(c.clientId),
      resource_id: opt(c.resourceId),
      resource_name: c.resourceName,
      resource_type: c.resourceType,
      change_type: c.changeType,
      summary: c.summary,
      diff: json(c.diff),
      detected_at: c.detectedAt,
      provider_event_at: c.providerEventAt,
      actor: c.actor,
      source: c.source,
    })),
    syncJobs: data.syncJobs.map((j) => ({
      id: id(j.id),
      organization_id: org,
      client_id: id(j.clientId),
      connection_id: id(j.connectionId),
      kind: j.kind,
      trigger: j.trigger,
      status: j.status,
      attempts: j.attempts,
      progress: j.progress,
      stage: j.stage,
      capability_results: json(j.capabilityResults),
      stats: json(j.stats),
      error_summary: j.errorSummary,
      created_at: j.createdAt,
      run_after: j.createdAt,
      started_at: j.startedAt,
      finished_at: j.finishedAt,
    })),
    orgPolicy: orgPolicySource && {
      required_tags: [...orgPolicySource.requiredTags],
      require_environment: orgPolicySource.requireEnvironment,
      require_project: orgPolicySource.requireProject,
      require_budget: orgPolicySource.requireBudget,
      enabled: orgPolicySource.enabled,
    },
    clientPolicies: data.policies
      .filter((p) => p.clientId !== null)
      .map((p) => ({
        id: id(p.id),
        organization_id: org,
        client_id: id(p.clientId!),
        required_tags: [...p.requiredTags],
        require_environment: p.requireEnvironment,
        require_project: p.requireProject,
        require_budget: p.requireBudget,
        enabled: p.enabled,
        updated_by: target.ownerId,
      })),
    notifications: data.notifications.map((n) => ({
      id: id(n.id),
      organization_id: org,
      user_id: target.ownerId,
      client_id: opt(n.clientId),
      category: n.category,
      severity: n.severity,
      title: n.title,
      body: n.body,
      link_path: n.linkPath,
      read_at: n.readAt,
      created_at: n.createdAt,
      dedupe_key: `demo:${n.id}`,
    })),
    notificationPreferences: data.notificationPreferences.map((p) => ({
      organization_id: org,
      user_id: target.ownerId,
      category: p.category,
      in_app: p.inApp,
      email: p.email,
    })),
    auditLogs: data.auditLogs
      // The reports trigger writes its own audit entry for every seeded report.
      .filter((a) => a.action !== "report.generated")
      .map((a) => ({
        organization_id: org,
        actor_id: null,
        actor_label: `${a.actorLabel} (demo data)`,
        action: a.action,
        target_type: a.targetType,
        target_id: a.targetId,
        client_id: opt(a.clientId),
        metadata: json({ ...a.metadata, demo: true }),
        created_at: a.createdAt,
      })),
    providerRecords: data.providerRecords.map((r) => ({
      id: id(r.id),
      organization_id: org,
      client_id: id(r.clientId),
      subscription_id: id(r.subscriptionId),
      source: r.source,
      external_id: r.externalId,
      // Same keys as the provider parsers: an assignment is listed per subscription.
      external_key:
        r.source === "policy_assignment"
          ? `${subExternal.get(r.subscriptionId)}|${r.externalId}`.toLowerCase()
          : r.externalId.toLowerCase(),
      resource_key: r.resourceKey,
      title: r.title,
      state: r.state,
      provider_time: r.providerTime,
      data: json(r.data),
      first_observed_at: r.firstObservedAt,
      observed_at: r.observedAt,
      not_returned_since: r.notReturnedSince,
    })),
    forecast: data.forecast.map((f) => ({
      organization_id: org,
      client_id: id(f.clientId),
      subscription_id: id(f.subscriptionId),
      usage_date: f.usageDate,
      cost: f.cost,
      currency: f.currency,
      cost_status: f.costStatus,
      retrieved_at: f.retrievedAt,
    })),
    monitorAlerts: data.monitorAlerts.map((a) => ({
      id: id(a.id),
      organization_id: org,
      client_id: id(a.clientId),
      subscription_id: id(a.subscriptionId),
      external_id: a.externalId,
      external_key: a.externalId.toLowerCase(),
      name: a.name,
      severity: a.severity,
      signal_type: a.signalType,
      monitor_condition: a.monitorCondition,
      alert_state: a.alertState,
      monitor_service: a.monitorService,
      target_resource_key: a.targetResourceKey,
      target_resource_name: a.targetResourceName,
      target_resource_type: a.targetResourceType,
      target_resource_group: a.targetResourceGroup,
      alert_rule: a.alertRule,
      description: a.description,
      started_at: a.startedAt,
      last_modified_at: a.lastModifiedAt,
      condition_resolved_at: a.conditionResolvedAt,
      last_modified_by: a.lastModifiedBy,
      first_observed_at: a.firstObservedAt,
      observed_at: a.observedAt,
      not_returned_since: a.notReturnedSince,
      status: a.status,
      status_changed_at: a.statusChangedAt,
    })),
    activityLog: data.activityLog.map((e) => {
      const sub = data.subscriptions.find((x) => x.id === e.subscriptionId)!;
      return {
        id: id(e.id),
        organization_id: org,
        client_id: id(e.clientId),
        connection_id: id(sub.connectionId),
        subscription_id: id(e.subscriptionId),
        resource_id: opt(e.resourceId),
        resource_external_id: e.resourceExternalId,
        external_event_id: `demo:${e.id}`,
        operation_name: e.operationName,
        status: e.status,
        caller: e.caller,
        level: e.level,
        category: e.category,
        correlation_id: e.correlationId,
        event_time: e.eventTime,
      };
    }),
    reports: data.reports.map((r) => ({
      id: id(r.id),
      organization_id: org,
      client_id: opt(r.clientId),
      report_type: r.reportType,
      date_from: r.dateFrom,
      date_to: r.dateTo,
      format: r.format,
      generated_at: r.generatedAt,
      generated_by: target.ownerId,
    })),
  };
}

type Db = SupabaseClient<Database>;

/** Payload of `seed_demo_workspace`: rows keyed by table name, in the shape of the tables. */
export function demoSeedPayload(seed: DemoSeedRows) {
  return {
    clients: seed.clients,
    environments: seed.environments,
    cloud_connections: seed.connections,
    directory_objects: seed.directoryObjects,
    directory_credentials: seed.directoryCredentials,
    directory_links: seed.directoryLinks,
    directory_link_reads: seed.directoryLinkReads,
    directory_api_permissions: seed.directoryApiPermissions,
    directory_changes: seed.directoryChanges,
    cloud_subscriptions: seed.subscriptions,
    projects: seed.projects,
    classification_rules: seed.classificationRules,
    resources: seed.resources,
    resource_relationships: seed.relationships,
    cost_records: seed.costs,
    budgets: seed.budgets,
    budget_alerts: seed.budgetAlerts,
    security_findings: seed.findings,
    security_finding_history: seed.findingHistory,
    secure_scores: seed.secureScores,
    recommendations: seed.recommendations,
    recommendation_history: seed.recommendationHistory,
    metric_records: seed.metrics,
    health_events: seed.healthEvents,
    sync_jobs: seed.syncJobs,
    resource_changes: seed.changes,
    provider_activity_events: seed.activityLog,
    provider_records: seed.providerRecords,
    cost_forecasts: seed.forecast,
    monitor_alerts: seed.monitorAlerts,
    org_policy: seed.orgPolicy,
    governance_policies: seed.clientPolicies,
    notifications: seed.notifications,
    notification_preferences: seed.notificationPreferences,
    audit_logs: seed.auditLogs,
    reports: seed.reports,
  };
}

/**
 * Writes the synthetic estate in ONE database transaction (`seed_demo_workspace`): either
 * every row is written or none is, so a failure never leaves a half-seeded workspace. Must be
 * called with the privileged client: the synthetic estate represents provider data that
 * users can never write themselves. The function re-checks that `organizationId` is a demo
 * organization owned by `ownerId`.
 */
export async function insertDemoSeed(
  db: Db,
  seed: DemoSeedRows,
  organizationId: string,
  ownerId: string,
) {
  const { error } = await db.rpc("seed_demo_workspace", {
    p_org: organizationId,
    p_owner: ownerId,
    p_seed: demoSeedPayload(seed) as unknown as Json,
  });
  if (error) throw new Error(`Seeding the demo workspace failed (${error.code ?? "unknown"})`);
}

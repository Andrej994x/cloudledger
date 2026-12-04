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
    connections: data.connections.map((c) => ({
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
      is_selected: s.isSelected,
      last_sync_at: s.lastSyncAt,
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
      priority: r.priority,
      title: r.title,
      explanation: r.explanation,
      evidence: json(r.evidence),
      recommended_action: r.recommendedAction,
      estimated_monthly_savings: r.estimatedMonthlySavings,
      savings_currency: r.savingsCurrency,
      confidence: r.confidence,
      limitations: r.limitations,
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
      external_id: `demo:${h.id}`,
      health_state: h.healthState,
      title: h.title,
      summary: h.summary,
      impacted_service: h.impactedService,
      impacted_region: h.impactedRegion,
      started_at: h.startedAt,
      last_observed_at: h.resolvedAt ?? data.generatedAt,
      resolved_at: h.resolvedAt,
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

async function insertAll<T extends keyof Database["public"]["Tables"]>(
  db: Db,
  table: T,
  rows: Insert<T>[],
  batch = 1000,
) {
  for (let i = 0; i < rows.length; i += batch) {
    const { error } = await db.from(table).insert(rows.slice(i, i + batch) as never);
    if (error) throw new Error(`Seeding ${table} failed: ${error.message}`);
  }
}

/**
 * Inserts the rows in dependency order. Must be called with the privileged client: the
 * synthetic estate represents provider data that users can never write themselves. The
 * caller is responsible for verifying that `organizationId` is a demo organization owned
 * by `ownerId` (see `src/server/demo-workspace.ts`).
 */
export async function insertDemoSeed(db: Db, seed: DemoSeedRows, organizationId: string) {
  await insertAll(db, "clients", seed.clients);
  await insertAll(db, "environments", seed.environments);
  await insertAll(db, "cloud_connections", seed.connections);
  await insertAll(db, "cloud_subscriptions", seed.subscriptions);
  await insertAll(db, "projects", seed.projects);
  await insertAll(db, "classification_rules", seed.classificationRules);
  await insertAll(db, "resources", seed.resources, 200);
  await insertAll(db, "resource_relationships", seed.relationships);
  await insertAll(db, "cost_records", seed.costs);
  await insertAll(db, "budgets", seed.budgets);
  await insertAll(db, "budget_alerts", seed.budgetAlerts);
  await insertAll(db, "security_findings", seed.findings);
  await insertAll(db, "security_finding_history", seed.findingHistory);
  await insertAll(db, "recommendations", seed.recommendations);
  await insertAll(db, "recommendation_history", seed.recommendationHistory);
  await insertAll(db, "metric_records", seed.metrics);
  await insertAll(db, "health_events", seed.healthEvents);
  await insertAll(db, "sync_jobs", seed.syncJobs);
  await insertAll(db, "resource_changes", seed.changes);
  if (seed.orgPolicy) {
    const { error } = await db
      .from("governance_policies")
      .update(seed.orgPolicy)
      .eq("organization_id", organizationId)
      .is("client_id", null);
    if (error) throw new Error(`Seeding governance_policies failed: ${error.message}`);
  }
  await insertAll(db, "governance_policies", seed.clientPolicies);
  await insertAll(db, "notifications", seed.notifications);
  await insertAll(db, "notification_preferences", seed.notificationPreferences);
  await insertAll(db, "audit_logs", seed.auditLogs);
  await insertAll(db, "reports", seed.reports);
}

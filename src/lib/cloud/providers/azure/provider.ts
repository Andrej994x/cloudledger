import type {
  AdvisorSignal,
  CloudProvider,
  DefenderClosedSignal,
  DefenderSignal,
  SecureScoreSignal,
  DiscoveredSubscription,
  HealthSignal,
  InventoryRead,
  MetricQuery,
  MonitorAlertSignal,
  ProviderRecordSignal,
  ReadResult,
  RecordCapability,
  RecordRead,
  ServiceHealthSignal,
} from "@/lib/cloud/contract";
import {
  armKey,
  extractAzureRelationships,
  normalizeAzureResource,
  type ArmResource,
  type NormalizedResource,
  type RelationshipRef,
} from "@/lib/cloud/normalization/azure";
import { CAPABILITIES } from "@/lib/domain/types";
import { RG_QUERIES, type AzureReader } from "./client";
import {
  metricSpecsFor,
  parseAdvisorRow,
  parseDefenderClosedRow,
  parseDefenderRow,
  parseHealthRow,
  parseSecureScoreRow,
  parseServiceHealthRow,
} from "./signals";
import {
  SOURCE_API_VERSIONS,
  SOURCE_QUERIES,
  parseAlertRow,
  parseAll,
  parseBackupItemRow,
  parseBackupJobRow,
  parseChangeRow,
  parseImpactedResourceRow,
  parseLockRow,
  parseMaintenanceUpdateRow,
  parsePatchAssessmentRow,
  parsePolicyStateRow,
  parsePricingRow,
  parseRoleAssignmentRow,
  parseRoleDefinitionRow,
  policyAssignmentRecords,
} from "./sources";

type Row = Record<string, unknown>;

/** Joins reads: complete only when every part is complete (the first reason is kept). */
function joinReads(
  parts: readonly { complete: boolean; reason?: ReadResult<unknown>["reason"] }[],
) {
  const incomplete = parts.find((p) => !p.complete);
  return incomplete
    ? { complete: false as const, reason: incomplete.reason }
    : { complete: true as const };
}

/** Resource Graph record capabilities: query and row parser. */
const GRAPH_RECORDS: Partial<
  Record<RecordCapability, [string, (r: Row) => ProviderRecordSignal | null]>
> = {
  change_history: [SOURCE_QUERIES.changes, parseChangeRow],
  backup_items: [SOURCE_QUERIES.backupItems, parseBackupItemRow],
  backup_jobs: [SOURCE_QUERIES.backupJobs, parseBackupJobRow],
  patch_assessment: [SOURCE_QUERIES.patchAssessment, parsePatchAssessmentRow],
  impacted_resources: [SOURCE_QUERIES.impactedResources, parseImpactedResourceRow],
  maintenance: [SOURCE_QUERIES.maintenance, parseMaintenanceUpdateRow],
};

/** Rows of a Resource Graph read mapped by `parse`; unparseable rows are skipped. */
function mapRows<R, T>(read: ReadResult<R>, parse: (row: R) => T | null): ReadResult<T> {
  const rows: T[] = [];
  for (const row of read.rows) {
    const out = parse(row);
    if (out) rows.push(out);
  }
  return read.complete ? { rows, complete: true } : { rows, complete: false, reason: read.reason };
}

/**
 * Azure adapter of the provider contract (G-04). All Azure specifics live here and in the
 * modules it uses: Resource Graph queries, ARM paths and API versions, Azure resource id
 * syntax, and the mapping of Azure responses (Resource Health, Service Health, Defender for
 * Cloud, Advisor, Azure Monitor) to normalized records. Every request goes through the
 * read-only `ArmTransport` behind `AzureReader`.
 */
export class AzureProvider implements CloudProvider {
  readonly id = "azure" as const;
  readonly capabilities = CAPABILITIES;

  constructor(private readonly reader: AzureReader) {}

  get requestCount() {
    return this.reader.requestCount;
  }

  resourceKey(externalId: string): string {
    return armKey(externalId);
  }

  /** ARM: `/subscriptions/…/providers/{namespace}/{type}/{name}` is the top-level resource. */
  topLevelKey(key: string): string {
    const parts = key.split("/");
    const i = parts.indexOf("providers");
    return i < 0 ? key : parts.slice(0, i + 4).join("/");
  }

  subscriptionOf(externalId: string): string | null {
    return /^\/subscriptions\/([0-9a-f-]{36})/i.exec(externalId)?.[1]?.toLowerCase() ?? null;
  }

  containerOf(externalId: string): string | null {
    return /\/resourcegroups\/([^/]+)/i.exec(externalId)?.[1] ?? null;
  }

  async discoverSubscriptions(): Promise<DiscoveredSubscription[]> {
    const subs = await this.reader.listSubscriptions();
    return subs.map((s) => ({
      externalId: s.subscriptionId,
      displayName: s.displayName,
      state: s.state,
      offerType: s.offerType,
      tenantId: s.tenantId,
    }));
  }

  async readInventory(subscriptionIds: readonly string[]): Promise<InventoryRead> {
    const graph = await this.reader.resourceGraph<ArmResource>(
      RG_QUERIES.resources,
      subscriptionIds,
    );
    const resources: NormalizedResource[] = [];
    const relationships: RelationshipRef[] = [];
    for (const d of graph.rows) {
      if (!d?.id || !d.type) continue;
      resources.push(...normalizeAzureResource(d));
      relationships.push(...extractAzureRelationships(d));
    }
    return graph.complete
      ? { rows: resources, relationships, complete: true }
      : { rows: resources, relationships, complete: false, reason: graph.reason };
  }

  listContainerResourceKeys(subscriptionId: string, container: string) {
    return this.reader.resourceGroupResourceIds(subscriptionId, container);
  }

  async readResourceHealth(subscriptionIds: readonly string[]): Promise<ReadResult<HealthSignal>> {
    const graph = await this.reader.resourceGraph<{ id?: unknown; properties?: unknown }>(
      RG_QUERIES.health,
      subscriptionIds,
    );
    return mapRows(graph, parseHealthRow);
  }

  async readServiceHealth(
    subscriptionIds: readonly string[],
  ): Promise<ReadResult<ServiceHealthSignal>> {
    const graph = await this.reader.resourceGraph<Record<string, unknown>>(
      RG_QUERIES.serviceHealth,
      subscriptionIds,
    );
    return mapRows(graph, parseServiceHealthRow);
  }

  async readSecurityAssessments(
    subscriptionIds: readonly string[],
  ): Promise<ReadResult<DefenderSignal>> {
    const graph = await this.reader.resourceGraph<{ id?: unknown; properties?: unknown }>(
      RG_QUERIES.defender,
      subscriptionIds,
    );
    return mapRows(graph, parseDefenderRow);
  }

  async readClosedSecurityAssessments(
    subscriptionIds: readonly string[],
  ): Promise<ReadResult<DefenderClosedSignal>> {
    const graph = await this.reader.resourceGraph<{ id?: unknown; code?: unknown }>(
      RG_QUERIES.defenderClosed,
      subscriptionIds,
    );
    return mapRows(graph, parseDefenderClosedRow);
  }

  async readRecommendations(
    subscriptionIds: readonly string[],
  ): Promise<ReadResult<AdvisorSignal>> {
    const graph = await this.reader.resourceGraph<{ id?: unknown; properties?: unknown }>(
      RG_QUERIES.advisor,
      subscriptionIds,
      undefined,
      undefined,
      // CBD-28a: savings estimates keep the exact text Microsoft returned.
      { exactNumberKeys: ["savingsAmount", "annualSavingsAmount"] },
    );
    return mapRows(graph, parseAdvisorRow);
  }

  async readSecureScores(
    subscriptionIds: readonly string[],
  ): Promise<ReadResult<SecureScoreSignal>> {
    const graph = await this.reader.resourceGraph<Record<string, unknown>>(
      RG_QUERIES.secureScores,
      subscriptionIds,
    );
    return mapRows(graph, parseSecureScoreRow);
  }

  readDailyCosts(subscriptionId: string, from: string, to: string) {
    return this.reader.dailyCosts(subscriptionId, from, to);
  }

  metricSpecs(providerType: string, properties?: Record<string, unknown> | null) {
    return metricSpecsFor(providerType, properties);
  }

  readMetrics(resourceExternalId: string, names: readonly string[], query: MetricQuery) {
    return this.reader.metrics(resourceExternalId, names, query);
  }

  readActivity(subscriptionId: string, from: string, to: string) {
    return this.reader.activityLog(subscriptionId, from, to);
  }

  recordReadScope(capability: RecordCapability): "batch" | "subscription" {
    return capability === "locks" || capability === "rbac" || capability === "defender_plans"
      ? "subscription"
      : "batch";
  }

  async readProviderRecords(
    capability: RecordCapability,
    subscriptionIds: readonly string[],
  ): Promise<RecordRead> {
    const graph = GRAPH_RECORDS[capability];
    if (graph) {
      const read = await this.reader.resourceGraph<Row>(graph[0], subscriptionIds);
      const parsed = parseAll(read.rows, graph[1]);
      return { ...joinReads([read]), rows: parsed.rows, skipped: parsed.skipped };
    }
    if (capability === "policy") {
      const assignments = await this.reader.resourceGraph<Row>(
        SOURCE_QUERIES.policyAssignments,
        subscriptionIds,
      );
      const summary = await this.reader.resourceGraph<Row>(
        SOURCE_QUERIES.policySummary,
        subscriptionIds,
      );
      const states = await this.reader.resourceGraph<Row>(
        SOURCE_QUERIES.policyStates,
        subscriptionIds,
      );
      const parsed = parseAll(states.rows, parsePolicyStateRow);
      return {
        ...joinReads([assignments, summary, states]),
        rows: [...policyAssignmentRecords(assignments.rows, summary.rows), ...parsed.rows],
        skipped: parsed.skipped,
      };
    }
    // ARM lists: one subscription per call (recordReadScope "subscription").
    if (subscriptionIds.length !== 1)
      throw new Error(`${capability} is read one subscription at a time`);
    const sub = subscriptionIds[0]!;
    const root = `/subscriptions/${sub}`;
    if (capability === "locks") {
      const read = await this.reader.armList<Row>(
        `${root}/providers/Microsoft.Authorization/locks`,
        SOURCE_API_VERSIONS.locks,
        "management locks",
      );
      const parsed = parseAll(read.rows, (r) => parseLockRow(r, sub));
      return { ...joinReads([read]), rows: parsed.rows, skipped: parsed.skipped };
    }
    if (capability === "defender_plans") {
      const read = await this.reader.armList<Row>(
        `${root}/providers/Microsoft.Security/pricings`,
        SOURCE_API_VERSIONS.pricings,
        "Defender plans",
      );
      const parsed = parseAll(read.rows, (r) => parsePricingRow(r, sub));
      return { ...joinReads([read]), rows: parsed.rows, skipped: parsed.skipped };
    }
    // rbac: role assignments, and the definitions of the roles they reference (built-in and
    // custom). Principals stay ids and types: no directory (Microsoft Graph) lookup (OD-AZ-03).
    const assignments = await this.reader.armList<Row>(
      `${root}/providers/Microsoft.Authorization/roleAssignments`,
      SOURCE_API_VERSIONS.authorization,
      "role assignments",
    );
    const a = parseAll(assignments.rows, (r) => parseRoleAssignmentRow(r, sub));
    const referenced = new Set(
      a.rows.map((r) => (r.data.roleDefinitionName as string | null) ?? "").filter(Boolean),
    );
    const definitions = await this.reader.armList<Row>(
      `${root}/providers/Microsoft.Authorization/roleDefinitions`,
      SOURCE_API_VERSIONS.authorization,
      "role definitions",
    );
    const d = parseAll(
      definitions.rows.filter(
        (r) => typeof r.name === "string" && referenced.has(r.name.toLowerCase()),
      ),
      (r) => parseRoleDefinitionRow(r, sub),
    );
    return {
      ...joinReads([assignments, definitions]),
      rows: [...a.rows, ...d.rows],
      skipped: a.skipped + d.skipped,
    };
  }

  async readMonitorAlerts(
    subscriptionIds: readonly string[],
  ): Promise<ReadResult<MonitorAlertSignal> & { skipped: number }> {
    const read = await this.reader.resourceGraph<Row>(SOURCE_QUERIES.alerts, subscriptionIds);
    const parsed = parseAll(read.rows, parseAlertRow);
    return { ...joinReads([read]), rows: parsed.rows, skipped: parsed.skipped };
  }

  readCostForecast(subscriptionId: string, from: string, to: string) {
    return this.reader.costForecast(subscriptionId, from, to);
  }
}

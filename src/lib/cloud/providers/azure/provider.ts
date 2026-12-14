import type {
  AdvisorSignal,
  CloudProvider,
  DefenderClosedSignal,
  DefenderSignal,
  SecureScoreSignal,
  DiscoveredSubscription,
  HealthSignal,
  InventoryRead,
  MetricSpec,
  MetricQuery,
  ReadResult,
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
  METRIC_SPECS,
  parseAdvisorRow,
  parseDefenderClosedRow,
  parseDefenderRow,
  parseHealthRow,
  parseSecureScoreRow,
  parseServiceHealthRow,
} from "./signals";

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

  metricSpecs(providerType: string) {
    return (
      (METRIC_SPECS as Record<string, readonly MetricSpec[] | undefined>)[
        providerType.toLowerCase()
      ] ?? []
    );
  }

  readMetrics(resourceExternalId: string, names: readonly string[], query: MetricQuery) {
    return this.reader.metrics(resourceExternalId, names, query);
  }

  readActivity(subscriptionId: string, from: string, to: string) {
    return this.reader.activityLog(subscriptionId, from, to);
  }
}

import { expectsMetrics } from "./health";
import { isTaggable } from "./resource-types";
import { getPath } from "./security-rules";
import type {
  Budget,
  Client,
  Connection,
  GovernancePolicy,
  MetricPoint,
  Priority,
  Recommendation,
  RecommendationCategory,
  Relationship,
  Resource,
} from "./types";

/**
 * CloudLedger recommendation rules (cost, governance, operational) plus normalization and
 * deduplication of provider recommendations (Azure Advisor).
 *
 * Underutilization is only reported when enough metric history exists to support it; when it
 * does not, no recommendation is produced (the absence of data is never treated as idleness).
 */

export interface RecommendationDraft {
  dedupeKey: string;
  ruleId: string;
  concern: string;
  clientId: string;
  subscriptionId: string | null;
  resourceId: string | null;
  category: RecommendationCategory;
  priority: Priority;
  title: string;
  explanation: string;
  evidence: Record<string, unknown>;
  recommendedAction: string;
  estimatedMonthlySavings: number | null;
  savingsCurrency: string | null;
  confidence: "high" | "medium" | "low";
  limitations: string | null;
  sources: string[];
  externalId?: string | null;
}

export interface RecommendationInputs {
  today: string;
  clients: readonly Client[];
  connections: readonly Connection[];
  resources: readonly Resource[];
  relationships: readonly Relationship[];
  budgets: readonly Budget[];
  policies: readonly GovernancePolicy[];
  /** Daily metric points for the last 14 days (P1D granularity). */
  metrics: readonly MetricPoint[];
  /** Trailing-30-day cost per resource id, in the resource's billing currency. */
  resourceMonthlyCost: ReadonlyMap<string, { amount: number; currency: string }>;
  staleAfterHours: number;
}

const MIN_METRIC_DAYS = 7;

function percentile(values: number[], p: number): number {
  const s = [...values].sort((a, b) => a - b);
  if (s.length === 0) return 0;
  const idx = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return s[idx]!;
}

/** Rule ids produced by `evaluateRecommendations`, by the data each one needs. */
export const RECOMMENDATION_RULES = {
  inventory: [
    "cost.unattached_disk",
    "cost.unused_public_ip",
    "cost.stopped_not_deallocated",
    "governance.missing_required_tag",
    "governance.unclassified_environment",
    "governance.missing_budget",
    "operational.stale_connection",
  ],
  metrics: ["cost.underutilized_vm", "cost.oversized_plan", "operational.no_monitoring_data"],
} as const;

export function recommendationKey(concern: string, scopeId: string): string {
  return `${concern}:${scopeId.toLowerCase()}`.slice(0, 300);
}

function round2(n: number) {
  return Math.round(n * 100) / 100;
}

export function evaluateRecommendations(input: RecommendationInputs): RecommendationDraft[] {
  const drafts: RecommendationDraft[] = [];
  const active = input.resources.filter((r) => !r.deletedAt);
  const metricsByResource = new Map<string, MetricPoint[]>();
  for (const m of input.metrics) {
    const list = metricsByResource.get(m.resourceId);
    if (list) list.push(m);
    else metricsByResource.set(m.resourceId, [m]);
  }
  const attachedTargets = new Map<string, number>();
  for (const rel of input.relationships) {
    if (rel.type === "attached_to")
      attachedTargets.set(rel.sourceId, (attachedTargets.get(rel.sourceId) ?? 0) + 1);
  }
  const cost = (r: Resource) => input.resourceMonthlyCost.get(r.id);

  for (const r of active) {
    const type = r.providerType.toLowerCase();
    const c = cost(r);

    if (type === "microsoft.compute/disks") {
      const state = String(getPath(r.properties, "diskState") ?? "").toLowerCase();
      if (state === "unattached") {
        drafts.push({
          dedupeKey: recommendationKey("cost.unattached_disk", r.externalId),
          ruleId: "cost.unattached_disk",
          concern: "cost.unattached_disk",
          clientId: r.clientId,
          subscriptionId: r.subscriptionId,
          resourceId: r.id,
          category: "cost",
          priority: c && c.amount > 50 ? "high" : "medium",
          title: `Unattached managed disk ${r.name}`,
          explanation:
            "The disk is not attached to any virtual machine but is still billed for its provisioned capacity.",
          evidence: {
            diskState: "Unattached",
            sizeGb: getPath(r.properties, "diskSizeGB") ?? null,
            sku: r.sku,
          },
          recommendedAction:
            "Confirm the data is not needed (or snapshot it), then delete the disk in the Azure portal.",
          estimatedMonthlySavings: c ? round2(c.amount) : null,
          savingsCurrency: c ? c.currency : null,
          confidence: "high",
          limitations: c
            ? null
            : "No cost data attributed to this disk; savings could not be estimated.",
          sources: ["cloudledger"],
        });
      }
    }

    if (type === "microsoft.network/publicipaddresses") {
      // F-07: Azure omits the association properties of an unassociated address. Their
      // absence is only taken as "unassociated" when the address's own property set was
      // returned (allocation method and provisioning state present); otherwise it is unknown
      // and nothing is recommended.
      const associated =
        getPath(r.properties, "ipConfiguration") != null ||
        getPath(r.properties, "natGateway") != null;
      const propertiesReturned =
        getPath(r.properties, "publicIPAllocationMethod") != null &&
        getPath(r.properties, "provisioningState") != null;
      if (!associated && propertiesReturned) {
        drafts.push({
          dedupeKey: recommendationKey("cost.unused_public_ip", r.externalId),
          ruleId: "cost.unused_public_ip",
          concern: "cost.unused_public_ip",
          clientId: r.clientId,
          subscriptionId: r.subscriptionId,
          resourceId: r.id,
          category: "cost",
          priority: "low",
          title: `Unassociated public IP address ${r.name}`,
          explanation:
            "The public IP address is not associated with any network interface, load balancer or gateway. Static and Standard SKU addresses are billed while allocated.",
          evidence: {
            associated: false,
            allocation: getPath(r.properties, "publicIPAllocationMethod") ?? null,
            sku: r.sku,
          },
          recommendedAction:
            "Release the address if it is not reserved for a planned workload or DNS record.",
          estimatedMonthlySavings: c ? round2(c.amount) : null,
          savingsCurrency: c ? c.currency : null,
          confidence: "medium",
          limitations:
            "Inferred from Azure returning the address without an IP configuration or NAT gateway; confirm in the Azure portal before releasing it.",
          sources: ["cloudledger"],
        });
      }
    }

    if (type === "microsoft.compute/virtualmachines") {
      const power = String(
        getPath(r.properties, "extended.instanceView.powerState.code") ?? r.status ?? "",
      ).toLowerCase();
      if (power.includes("stopped") && !power.includes("deallocated")) {
        drafts.push({
          dedupeKey: recommendationKey("cost.stopped_not_deallocated", r.externalId),
          ruleId: "cost.stopped_not_deallocated",
          concern: "cost.stopped_not_deallocated",
          clientId: r.clientId,
          subscriptionId: r.subscriptionId,
          resourceId: r.id,
          category: "cost",
          priority: "high",
          title: `${r.name} is stopped but still allocated`,
          explanation:
            "A VM stopped from inside the operating system keeps its compute allocation and continues to incur compute charges.",
          evidence: { powerState: power },
          recommendedAction:
            "Stop (deallocate) the VM from the Azure portal or CLI if it is not needed.",
          estimatedMonthlySavings: c ? round2(c.amount * 0.9) : null,
          savingsCurrency: c ? c.currency : null,
          confidence: "high",
          limitations:
            "Estimate assumes compute is ~90% of the VM's attributed cost; disks remain billed.",
          sources: ["cloudledger"],
        });
      }
      const cpu = (metricsByResource.get(r.id) ?? []).filter(
        (m) => m.metric === "cpu_percent" && m.granularity === "P1D",
      );
      if (
        cpu.length >= MIN_METRIC_DAYS &&
        !power.includes("stopped") &&
        !power.includes("deallocated")
      ) {
        const values = cpu.map((m) => m.value);
        const p95 = percentile(values, 95);
        const avg = values.reduce((s, v) => s + v, 0) / values.length;
        if (p95 < 10 && avg < 5) {
          drafts.push({
            dedupeKey: recommendationKey("cost.rightsize_vm", r.externalId),
            ruleId: "cost.underutilized_vm",
            concern: "cost.rightsize_vm",
            clientId: r.clientId,
            subscriptionId: r.subscriptionId,
            resourceId: r.id,
            category: "cost",
            priority: "medium",
            title: `Underutilized virtual machine ${r.name}`,
            explanation: `Average CPU was ${avg.toFixed(1)}% and the 95th percentile ${p95.toFixed(1)}% over ${values.length} days.`,
            evidence: {
              days: values.length,
              avgCpu: round2(avg),
              p95Cpu: round2(p95),
              size: r.sku,
            },
            recommendedAction:
              "Resize to a smaller VM size or a burstable (B-series) size after checking memory and peak requirements.",
            estimatedMonthlySavings: c ? round2(c.amount * 0.4) : null,
            savingsCurrency: c ? c.currency : null,
            confidence: values.length >= 14 ? "medium" : "low",
            limitations:
              "Based on CPU only; memory metrics require the Azure Monitor agent and were not evaluated. Savings assume a ~40% cheaper size.",
            sources: ["cloudledger"],
          });
        }
      }
    }

    if (type === "microsoft.web/serverfarms") {
      const cpu = (metricsByResource.get(r.id) ?? []).filter(
        (m) => m.metric === "cpu_percent" && m.granularity === "P1D",
      );
      const tier = String(getPath(r.properties, "sku.tier") ?? r.sku ?? "").toLowerCase();
      if (cpu.length >= MIN_METRIC_DAYS && /premium|isolated|standard/.test(tier)) {
        const values = cpu.map((m) => m.value);
        const p95 = percentile(values, 95);
        if (p95 < 15) {
          drafts.push({
            dedupeKey: recommendationKey("cost.rightsize_plan", r.externalId),
            ruleId: "cost.oversized_plan",
            concern: "cost.rightsize_plan",
            clientId: r.clientId,
            subscriptionId: r.subscriptionId,
            resourceId: r.id,
            category: "cost",
            priority: "low",
            title: `Potentially oversized App Service plan ${r.name}`,
            explanation: `CPU 95th percentile was ${p95.toFixed(1)}% over ${values.length} days on a ${r.sku ?? tier} plan.`,
            evidence: { days: values.length, p95Cpu: round2(p95), sku: r.sku },
            recommendedAction:
              "Consider a smaller instance size or fewer instances; check memory and scale-out rules first.",
            estimatedMonthlySavings: c ? round2(c.amount * 0.3) : null,
            savingsCurrency: c ? c.currency : null,
            confidence: "low",
            limitations:
              "Plans can be sized for memory or peak events not visible in daily CPU averages.",
            sources: ["cloudledger"],
          });
        }
      }
    }
  }

  // Client-level governance recommendations (aggregated to avoid one item per resource).
  const policyFor = (clientId: string) =>
    input.policies.find((p) => p.clientId === clientId && p.enabled) ??
    input.policies.find((p) => p.clientId === null && p.enabled);
  for (const client of input.clients) {
    if (client.archivedAt) continue;
    const res = active.filter((r) => r.clientId === client.id && isTaggable(r.providerType));
    if (res.length === 0) continue;
    const policy = policyFor(client.id);
    if (policy?.requiredTags.length) {
      const ownerTag =
        policy.requiredTags.find((t) => t.toLowerCase() === "owner") ?? policy.requiredTags[0]!;
      const missing = res.filter(
        (r) =>
          !Object.entries(r.tags).some(
            ([k, v]) => k.toLowerCase() === ownerTag.toLowerCase() && v.trim() !== "",
          ),
      );
      if (missing.length > 0) {
        drafts.push({
          dedupeKey: recommendationKey(
            `governance.missing_tag.${ownerTag.toLowerCase()}`,
            client.id,
          ),
          ruleId: "governance.missing_required_tag",
          concern: `governance.missing_tag.${ownerTag.toLowerCase()}`,
          clientId: client.id,
          subscriptionId: null,
          resourceId: null,
          category: "governance",
          priority: missing.length / res.length > 0.3 ? "medium" : "low",
          title: `${missing.length} resources missing the ${ownerTag} tag`,
          explanation: `${Math.round((missing.length / res.length) * 100)}% of ${client.name}'s resources have no ${ownerTag} tag, which makes ownership and cost accountability unclear.`,
          evidence: {
            missing: missing.length,
            total: res.length,
            examples: missing.slice(0, 5).map((r) => r.name),
          },
          recommendedAction: `Add the ${ownerTag} tag in the cloud provider (CloudLedger never modifies tags), for example through Azure Policy 'Require a tag' or your IaC templates.`,
          estimatedMonthlySavings: null,
          savingsCurrency: null,
          confidence: "high",
          limitations: null,
          sources: ["cloudledger"],
        });
      }
    }
    if (policy?.requireEnvironment) {
      const unclassified = res.filter((r) => !r.environmentId);
      if (unclassified.length > 0) {
        drafts.push({
          dedupeKey: recommendationKey("governance.unclassified_environment", client.id),
          ruleId: "governance.unclassified_environment",
          concern: "governance.unclassified_environment",
          clientId: client.id,
          subscriptionId: null,
          resourceId: null,
          category: "governance",
          priority: "low",
          title: `${unclassified.length} resources without an environment`,
          explanation:
            "Resources without an environment are excluded from environment cost and risk reporting.",
          evidence: { unclassified: unclassified.length, total: res.length },
          recommendedAction:
            "Create a classification rule (tag, resource group, subscription or naming) or assign environments manually in CloudLedger.",
          estimatedMonthlySavings: null,
          savingsCurrency: null,
          confidence: "high",
          limitations: null,
          sources: ["cloudledger"],
        });
      }
    }
    if (policy?.requireBudget && !input.budgets.some((b) => b.active && b.clientId === client.id)) {
      drafts.push({
        dedupeKey: recommendationKey("governance.no_budget", client.id),
        ruleId: "governance.missing_budget",
        concern: "governance.no_budget",
        clientId: client.id,
        subscriptionId: null,
        resourceId: null,
        category: "governance",
        priority: "medium",
        title: `No budget configured for ${client.name}`,
        explanation: "Without a budget, CloudLedger cannot alert on overspending for this client.",
        evidence: { budgets: 0 },
        recommendedAction: "Create a monthly CloudLedger budget for the client in Cost Management.",
        estimatedMonthlySavings: null,
        savingsCurrency: null,
        confidence: "high",
        limitations: null,
        sources: ["cloudledger"],
      });
    }
    const monitored = active.filter((r) => r.clientId === client.id && expectsMetrics(r));
    const unmonitored = monitored.filter((r) => !metricsByResource.has(r.id));
    if (monitored.length > 0 && unmonitored.length > 0) {
      drafts.push({
        dedupeKey: recommendationKey("operational.no_monitoring", client.id),
        ruleId: "operational.no_monitoring_data",
        concern: "operational.no_monitoring",
        clientId: client.id,
        subscriptionId: null,
        resourceId: null,
        category: "operational",
        priority: "low",
        title: `${unmonitored.length} workloads without monitoring data`,
        explanation:
          "No platform metrics were returned for these resources in the last 14 days. They may be stopped, newly created, or metrics may be inaccessible to the CloudLedger identity.",
        evidence: {
          resources: unmonitored.slice(0, 10).map((r) => r.name),
          count: unmonitored.length,
        },
        recommendedAction:
          "Check that the resources are running and that the connection has the Monitoring Reader role.",
        estimatedMonthlySavings: null,
        savingsCurrency: null,
        confidence: "medium",
        limitations: null,
        sources: ["cloudledger"],
      });
    }
  }

  // Stale connections.
  const now = new Date(`${input.today}T12:00:00Z`).getTime();
  for (const conn of input.connections) {
    if (conn.status === "disabled") continue;
    const last = conn.lastSuccessfulSyncAt ? new Date(conn.lastSuccessfulSyncAt).getTime() : null;
    const ageHours = last == null ? Number.POSITIVE_INFINITY : (now - last) / 3_600_000;
    if (ageHours > input.staleAfterHours) {
      drafts.push({
        dedupeKey: recommendationKey("operational.stale_connection", conn.id),
        ruleId: "operational.stale_connection",
        concern: "operational.stale_connection",
        clientId: conn.clientId,
        subscriptionId: null,
        resourceId: null,
        category: "operational",
        priority: "high",
        title: `Cloud connection "${conn.displayName}" has stale data`,
        explanation:
          last == null
            ? "The connection has never synchronized successfully."
            : `The last successful synchronization was ${Math.round(ageHours)} hours ago.`,
        evidence: { lastSuccessfulSyncAt: conn.lastSuccessfulSyncAt, status: conn.status },
        recommendedAction:
          "Open the connection, review the last synchronization errors and validate credentials and role assignments.",
        estimatedMonthlySavings: null,
        savingsCurrency: null,
        confidence: "high",
        limitations: null,
        sources: ["cloudledger"],
      });
    }
  }
  return drafts;
}

/** Maps Azure Advisor recommendation fields to a CloudLedger concern for deduplication. */
export function advisorConcern(input: {
  category: string;
  impactedField: string;
  problem: string;
}): string {
  const problem = input.problem.toLowerCase();
  const field = input.impactedField.toLowerCase();
  if (
    field === "microsoft.compute/virtualmachines" &&
    /(resize|shut down|underutilized|right-size)/.test(problem)
  )
    return "cost.rightsize_vm";
  if (field === "microsoft.compute/disks" && /unattached/.test(problem))
    return "cost.unattached_disk";
  if (field === "microsoft.network/publicipaddresses" && /(unassociated|idle|unused)/.test(problem))
    return "cost.unused_public_ip";
  if (
    field === "microsoft.web/serverfarms" &&
    /(right-size|underutilized|scale down)/.test(problem)
  )
    return "cost.rightsize_plan";
  return `advisor.${input.category.toLowerCase()}.${problem.replace(/[^a-z0-9]+/g, "_").slice(0, 80)}`;
}

export function advisorCategory(category: string): RecommendationCategory {
  switch (category.toLowerCase()) {
    case "cost":
      return "cost";
    case "security":
      return "security";
    case "highavailability":
      return "reliability";
    case "performance":
      return "performance";
    default:
      return "operational";
  }
}

const PRIORITY_RANK: Record<Priority, number> = { critical: 4, high: 3, medium: 2, low: 1 };
const CONFIDENCE_RANK = { high: 3, medium: 2, low: 1 } as const;

/**
 * Merges drafts that describe the same concern on the same scope (e.g. Advisor's
 * "Right-size or shutdown underutilized virtual machines" and CloudLedger's CPU-based rule).
 * The merged item keeps the highest priority and confidence, the larger savings estimate
 * (same currency only), all sources and both pieces of evidence.
 */
export function dedupeRecommendations(
  drafts: readonly RecommendationDraft[],
): RecommendationDraft[] {
  const merged = new Map<string, RecommendationDraft>();
  for (const d of drafts) {
    const scope = d.resourceId ?? d.subscriptionId ?? d.clientId;
    const key = `${d.concern}|${scope}`;
    const prev = merged.get(key);
    if (!prev) {
      merged.set(key, { ...d, sources: [...new Set(d.sources)] });
      continue;
    }
    const sameCurrency =
      prev.savingsCurrency === d.savingsCurrency ||
      prev.savingsCurrency == null ||
      d.savingsCurrency == null;
    const savings =
      sameCurrency && (prev.estimatedMonthlySavings != null || d.estimatedMonthlySavings != null)
        ? Math.max(prev.estimatedMonthlySavings ?? 0, d.estimatedMonthlySavings ?? 0)
        : prev.estimatedMonthlySavings;
    merged.set(key, {
      ...prev,
      priority:
        PRIORITY_RANK[d.priority] > PRIORITY_RANK[prev.priority] ? d.priority : prev.priority,
      confidence:
        CONFIDENCE_RANK[d.confidence] > CONFIDENCE_RANK[prev.confidence]
          ? d.confidence
          : prev.confidence,
      estimatedMonthlySavings: savings,
      savingsCurrency: prev.savingsCurrency ?? d.savingsCurrency,
      sources: [...new Set([...prev.sources, ...d.sources])].sort(),
      evidence: {
        ...prev.evidence,
        ...Object.fromEntries(
          Object.entries(d.evidence).map(([k, v]) => [`${d.sources[0]}.${k}`, v]),
        ),
      },
      externalId: prev.externalId ?? d.externalId ?? null,
    });
  }
  return [...merged.values()];
}

/** Which existing recommendations should be marked completed because the condition cleared. */
export function staleRecommendationIds(
  existing: readonly (Pick<Recommendation, "id" | "status"> & {
    dedupeKey: string;
    ruleId: string;
  })[],
  currentKeys: ReadonlySet<string>,
  evaluatedRuleIds: ReadonlySet<string>,
): string[] {
  return existing
    .filter(
      (r) =>
        ["open", "acknowledged", "in_progress"].includes(r.status) &&
        evaluatedRuleIds.has(r.ruleId) &&
        !currentKeys.has(r.dedupeKey),
    )
    .map((r) => r.id);
}

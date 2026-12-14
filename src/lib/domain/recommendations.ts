import { AZURE_ROLES, nonReadDisclosure } from "./azure-roles";
import { expectsMetrics } from "./health";
import { connectionFreshness, formatAge, listCapabilities } from "./freshness";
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

/**
 * Trailing-30-day cost of one resource in one billing currency, split by Azure service name.
 * A resource billed in several currencies has one entry per currency (F-506).
 */
export interface ResourceCost {
  currency: string;
  amount: number;
  byService: Readonly<Record<string, number>>;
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
  /**
   * Resources whose last metric read succeeded and returned no usable data (CB-46). When
   * given, "workloads without monitoring data" counts only these: a resource whose metrics
   * were never read, or whose read failed, is not evidence of missing monitoring data.
   */
  metricsWithoutData?: ReadonlySet<string>;
  /** Trailing-30-day cost per resource id, one entry per billing currency (F-506). */
  resourceMonthlyCost: ReadonlyMap<string, readonly ResourceCost[]>;
  staleAfterHours: number;
  /**
   * The evaluation instant for time-based rules (C1-13). Defaults to noon UTC of `today`,
   * which only suits deterministic fixtures; the sync engine passes the actual time.
   */
  now?: Date;
}

export const MIN_METRIC_DAYS = 7;
const DAY_MS = 86_400_000;

/**
 * Daily values of one metric: at most one per UTC day, and only buckets that start at
 * midnight UTC (F-510). Overlapping or misaligned points never count as extra days.
 */
export function dailyValues(points: readonly MetricPoint[], metric: MetricPoint["metric"]) {
  const byDay = new Map<string, number>();
  for (const p of points) {
    if (p.metric !== metric || p.granularity !== "P1D") continue;
    const ms = Date.parse(p.t);
    if (!Number.isFinite(ms) || ms % DAY_MS !== 0) continue;
    byDay.set(new Date(ms).toISOString().slice(0, 10), p.value);
  }
  return [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, v]) => v);
}

/**
 * Resources whose daily CPU history is sufficient (at least MIN_METRIC_DAYS distinct days)
 * for the CPU-based rules to decide either way. Only for these can the absence of a
 * rightsizing recommendation mean that the condition cleared (F-153).
 */
export function cpuEvidenceResources(metrics: readonly MetricPoint[]): Set<string> {
  const byResource = new Map<string, MetricPoint[]>();
  for (const m of metrics) {
    const list = byResource.get(m.resourceId);
    if (list) list.push(m);
    else byResource.set(m.resourceId, [m]);
  }
  const out = new Set<string>();
  for (const [id, points] of byResource)
    if (dailyValues(points, "cpu_percent").length >= MIN_METRIC_DAYS) out.add(id);
  return out;
}

/** Rules whose recommendations need per-resource metric evidence to be retired (F-153). */
export const CPU_EVIDENCE_RULES: ReadonlySet<string> = new Set([
  "cost.underutilized_vm",
  "cost.oversized_plan",
]);

interface Estimate {
  savings: number | null;
  currency: string | null;
  /** Why no amount is given, when it is not. */
  note: string | null;
}

/** Cost evidence as `{ EUR: 12.3, USD: 4 }`; currencies are never combined. */
function costByCurrency(costs: readonly ResourceCost[] | undefined) {
  return costs?.length
    ? Object.fromEntries(costs.map((c) => [c.currency, round2(c.amount)]))
    : null;
}

/** The single-currency amount `pick` selects, or why there is none (F-506). */
function estimate(
  costs: readonly ResourceCost[] | undefined,
  what: string,
  pick: (c: ResourceCost) => number | null = (c) => c.amount,
): Estimate {
  if (!costs?.length)
    return {
      savings: null,
      currency: null,
      note: `No cost data is attributed to this ${what}; savings could not be estimated.`,
    };
  if (costs.length > 1)
    return {
      savings: null,
      currency: null,
      note: `Its cost is billed in several currencies (${costs.map((c) => c.currency).join(", ")}); amounts in different currencies are never combined, so no single savings estimate is given.`,
    };
  const amount = pick(costs[0]!);
  return amount == null
    ? { savings: null, currency: null, note: null }
    : { savings: round2(amount), currency: costs[0]!.currency, note: null };
}

/** Azure Cost Management service name of virtual machine compute charges. */
const VM_SERVICE = "Virtual Machines";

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

/**
 * Client-wide rules computed over the client's set of resources: absence of their item proves
 * nothing while that set is not complete and current (CX-R3-02).
 */
export const RESOURCE_SET_RULES: ReadonlySet<string> = new Set(["operational.no_monitoring_data"]);

/** Governance items apply the organization's own policy, not a Microsoft rule (F-08 addendum). */
const POLICY_LIMITATION =
  "Organization policy defined in CloudLedger (Governance page), not an Azure or Microsoft requirement.";

function policyOrigin(policy: { id: string; clientId: string | null }) {
  return {
    kind: "organization_policy",
    id: policy.id,
    scope: policy.clientId ? "client" : "organization",
  };
}

/**
 * Who a recommendation comes from, in words (F-08 addendum): CloudLedger's own rules, the
 * organization's governance policy applied by CloudLedger, or Azure Advisor. Demo data is
 * synthetic even where it imitates a provider, and says so.
 */
export function recommendationOrigin(
  rec: { ruleId: string; sources: readonly string[] },
  opts: { demo?: boolean } = {},
): string {
  const labels = (rec.sources.length ? rec.sources : ["cloudledger"]).map((s) =>
    s === "advisor"
      ? "Azure Advisor"
      : s === "cloudledger"
        ? rec.ruleId.startsWith("governance.")
          ? "Your organization's governance policy (applied by CloudLedger)"
          : "CloudLedger rule"
        : s,
  );
  const text = labels.join(", ");
  return opts.demo ? `${text} — synthetic demo data, not from a live Azure tenant` : text;
}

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
    const costs = cost(r);

    if (type === "microsoft.compute/disks") {
      const state = String(getPath(r.properties, "diskState") ?? "").toLowerCase();
      if (state === "unattached") {
        // Deleting the disk ends all charges billed to it (F-06: the attributed cost, not a
        // multiplier).
        const e = estimate(costs, "disk");
        drafts.push({
          dedupeKey: recommendationKey("cost.unattached_disk", r.externalId),
          ruleId: "cost.unattached_disk",
          concern: "cost.unattached_disk",
          clientId: r.clientId,
          subscriptionId: r.subscriptionId,
          resourceId: r.id,
          category: "cost",
          priority: e.savings != null && e.savings > 50 ? "high" : "medium",
          title: `Unattached managed disk ${r.name}`,
          explanation:
            "The disk is not attached to any virtual machine but is still billed for its provisioned capacity. Azure Site Recovery replica disks are unattached by design; Azure Advisor excludes them from this recommendation.",
          evidence: {
            diskState: "Unattached",
            sizeGb: getPath(r.properties, "diskSizeGB") ?? null,
            sku: r.sku,
            monthlyCost: costByCurrency(costs),
          },
          recommendedAction:
            "Confirm the disk is not an Azure Site Recovery replica and that its data is not needed (or snapshot it), then delete it in the Azure portal. Deletion is irreversible.",
          estimatedMonthlySavings: e.savings,
          savingsCurrency: e.currency,
          // Medium: CloudLedger cannot tell a Site Recovery replica from an abandoned disk.
          confidence: "medium",
          limitations: `${
            e.note ??
            "Estimated from the charges billed to this disk over the last 30 days; snapshots are billed separately."
          } CloudLedger does not identify Azure Site Recovery replica disks, which must be kept.`,
          sources: ["cloudledger"],
        });
      }
    }

    if (type === "microsoft.network/publicipaddresses") {
      // F-07: Azure omits the association properties of an unassociated address. Their
      // absence is only taken as "unassociated" when the address's own property set was
      // returned (allocation method and provisioning state present); otherwise it is unknown
      // and nothing is recommended.
      // A network interface that lists this address as its public IP is an association even
      // when the address's own document omits it (CX-VREM-R-02: both documents must agree).
      const associated =
        getPath(r.properties, "ipConfiguration") != null ||
        getPath(r.properties, "natGateway") != null ||
        attachedTargets.has(r.id);
      const propertiesReturned =
        ["static", "dynamic"].includes(
          String(getPath(r.properties, "publicIPAllocationMethod") ?? "").toLowerCase(),
        ) && typeof getPath(r.properties, "provisioningState") === "string";
      if (!associated && propertiesReturned) {
        const e = estimate(costs, "address");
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
            monthlyCost: costByCurrency(costs),
          },
          recommendedAction:
            "Release the address if it is not reserved for a planned workload or DNS record.",
          estimatedMonthlySavings: e.savings,
          savingsCurrency: e.currency,
          confidence: "medium",
          limitations: [
            "Inferred from Azure returning the address without an IP configuration or NAT gateway; confirm in the Azure portal before releasing it.",
            e.note ?? "Savings are the charges billed to this address over the last 30 days.",
          ].join(" "),
          sources: ["cloudledger"],
        });
      }
    }

    if (type === "microsoft.compute/virtualmachines") {
      const power = String(
        getPath(r.properties, "extended.instanceView.powerState.code") ?? r.status ?? "",
      ).toLowerCase();
      if (power.includes("stopped") && !power.includes("deallocated")) {
        // F-06: a deallocated VM is not billed for compute; disks and networking continue
        // (Microsoft, "States and billing status of Azure Virtual Machines"). The estimate is
        // the VM's own "Virtual Machines" charges, not a share of its total cost.
        const e = estimate(costs, "VM", (c) => c.byService[VM_SERVICE] ?? null);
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
          evidence: {
            powerState: power,
            computeMonthlyCost: costs?.length
              ? Object.fromEntries(
                  costs.map((c) => [c.currency, round2(c.byService[VM_SERVICE] ?? 0)]),
                )
              : null,
          },
          recommendedAction:
            "Stop (deallocate) the VM from the Azure portal or CLI if it is not needed.",
          estimatedMonthlySavings: e.savings,
          savingsCurrency: e.currency,
          confidence: "high",
          limitations:
            e.note ??
            (e.savings == null
              ? "No Virtual Machines charges are attributed to this VM; savings could not be estimated."
              : "Estimated from the Virtual Machines (compute) charges billed to this VM over the last 30 days; reservations or savings plans may already cover them. Disks and networking are billed separately and continue after deallocation."),
          sources: ["cloudledger"],
        });
      }
      const values = dailyValues(metricsByResource.get(r.id) ?? [], "cpu_percent");
      if (
        values.length >= MIN_METRIC_DAYS &&
        !power.includes("stopped") &&
        !power.includes("deallocated")
      ) {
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
              monthlyCost: costByCurrency(costs),
            },
            recommendedAction:
              "Resize to a smaller VM size or a burstable (B-series) size after checking memory and peak requirements.",
            // F-06: no priced target size, so no amount is claimed.
            estimatedMonthlySavings: null,
            savingsCurrency: null,
            confidence: values.length >= 14 ? "medium" : "low",
            limitations:
              "Based on CPU only; memory metrics require the Azure Monitor agent and were not evaluated. Savings depend on the size chosen and are not estimated by CloudLedger; the VM's cost over the last 30 days is in the evidence.",
            sources: ["cloudledger"],
          });
        }
      }
    }

    if (type === "microsoft.web/serverfarms") {
      const values = dailyValues(metricsByResource.get(r.id) ?? [], "cpu_percent");
      const tier = String(getPath(r.properties, "sku.tier") ?? r.sku ?? "").toLowerCase();
      if (values.length >= MIN_METRIC_DAYS && /premium|isolated|standard/.test(tier)) {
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
            evidence: {
              days: values.length,
              p95Cpu: round2(p95),
              sku: r.sku,
              monthlyCost: costByCurrency(costs),
            },
            recommendedAction:
              "Consider a smaller instance size or fewer instances; check memory and scale-out rules first.",
            estimatedMonthlySavings: null,
            savingsCurrency: null,
            confidence: "low",
            limitations:
              "Plans can be sized for memory or peak events not visible in daily CPU averages. Savings depend on the size chosen and are not estimated by CloudLedger; the plan's cost over the last 30 days is in the evidence.",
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
          explanation: `${Math.round((missing.length / res.length) * 100)}% of ${client.name}'s resources have no ${ownerTag} tag, which your organization's governance policy requires.${
            ownerTag.toLowerCase() === "owner"
              ? " Without it, ownership and cost accountability are unclear."
              : ""
          }`,
          evidence: {
            missing: missing.length,
            total: res.length,
            examples: missing.slice(0, 5).map((r) => r.name),
            policy: policyOrigin(policy),
          },
          recommendedAction: `Add the ${ownerTag} tag in the cloud provider (CloudLedger never modifies tags), for example through Azure Policy 'Require a tag' or your IaC templates.`,
          estimatedMonthlySavings: null,
          savingsCurrency: null,
          confidence: "high",
          limitations: POLICY_LIMITATION,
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
          evidence: {
            unclassified: unclassified.length,
            total: res.length,
            policy: policyOrigin(policy),
          },
          recommendedAction:
            "Create a classification rule (tag, resource group, subscription or naming) or assign environments manually in CloudLedger.",
          estimatedMonthlySavings: null,
          savingsCurrency: null,
          confidence: "high",
          limitations: POLICY_LIMITATION,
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
        explanation:
          "Your organization's governance policy requires a budget for each client. Without one, CloudLedger cannot alert on overspending for this client.",
        evidence: { budgets: 0, policy: policyOrigin(policy) },
        recommendedAction: "Create a monthly CloudLedger budget for the client in Cost Management.",
        estimatedMonthlySavings: null,
        savingsCurrency: null,
        confidence: "high",
        limitations: POLICY_LIMITATION,
        sources: ["cloudledger"],
      });
    }
    const monitored = active.filter((r) => r.clientId === client.id && expectsMetrics(r));
    const unmonitored = monitored.filter(
      (r) =>
        !metricsByResource.has(r.id) &&
        (!input.metricsWithoutData || input.metricsWithoutData.has(r.id)),
    );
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
          "No platform metrics were returned for these resources in the last 14 days. They may be stopped or deallocated, newly created, not emitting metrics for this period, or their metrics may be unreadable by the CloudLedger identity.",
        evidence: {
          resources: unmonitored.slice(0, 10).map((r) => r.name),
          count: unmonitored.length,
        },
        recommendedAction: `Check that the resources are running. Reading platform metrics needs Microsoft.Insights/metrics/read, which the ${AZURE_ROLES.reader.role} role (*/read) already grants: confirm ${AZURE_ROLES.reader.role} is assigned on the subscription. A broader monitoring role is not needed for this — ${nonReadDisclosure(AZURE_ROLES.monitoringReader)}`,
        estimatedMonthlySavings: null,
        savingsCurrency: null,
        confidence: "medium",
        limitations: null,
        sources: ["cloudledger"],
      });
    }
  }

  // Stale connections (C1-13): the freshness contract, at the actual evaluation time. A
  // capability is stale when its last complete result is older than the organization's
  // threshold; one that never completed is "not yet collected", not stale.
  const now = input.now ?? new Date(`${input.today}T12:00:00Z`);
  for (const conn of input.connections) {
    if (conn.status === "disabled") continue;
    const fresh = connectionFreshness(conn, now, input.staleAfterHours);
    if (fresh.state === "stale") {
      const oldest = fresh.stale[0]!;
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
        explanation: `The last complete ${listCapabilities(fresh.stale.map((f) => f.capability))} data is older than ${input.staleAfterHours} hours; the oldest is ${formatAge(oldest.ageHours!)} old.`,
        evidence: {
          staleCapabilities: fresh.stale.map((f) => ({
            capability: f.capability,
            lastCompleteAt: f.lastCompleteAt,
          })),
          staleAfterHours: input.staleAfterHours,
          status: conn.status,
        },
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

const SOURCE_LABEL: Record<string, string> = {
  cloudledger: "CloudLedger",
  advisor: "Azure Advisor",
};
const sourceLabel = (s: string | undefined) => (s ? (SOURCE_LABEL[s] ?? s) : "");

const unique = (values: readonly (string | null | undefined)[]) => [
  ...new Set(values.filter((v): v is string => !!v)),
];

/**
 * Merges drafts that describe the same concern on the same scope (e.g. Advisor's
 * "Right-size or shutdown underutilized virtual machines" and CloudLedger's CPU-based rule).
 * The merged item keeps the highest priority and confidence, all sources, every piece of
 * evidence and every distinct action (labelled by source when they differ). The savings
 * estimate is the largest of the same-currency estimates, and the item records which source
 * it came from (`evidence.savingsSource`) and keeps that source's limitations, so the amount
 * is never explained by another source's assumptions (F-170).
 */
export function dedupeRecommendations(
  drafts: readonly RecommendationDraft[],
): RecommendationDraft[] {
  const groups = new Map<string, RecommendationDraft[]>();
  for (const d of drafts) {
    // An Advisor recommendation on a resource CloudLedger does not hold has no resource id; its
    // key (concern and Advisor's resource) keeps it apart from other such resources (CX-R2-04).
    const key = d.resourceId
      ? `${d.concern}|${d.resourceId}`
      : d.sources.includes("advisor")
        ? `key|${d.dedupeKey}`
        : `${d.concern}|${d.subscriptionId ?? d.clientId}`;
    const list = groups.get(key);
    if (list) list.push(d);
    else groups.set(key, [d]);
  }
  return [...groups.values()].map((group) => {
    const first = group[0]!;
    if (group.length === 1) return { ...first, sources: [...new Set(first.sources)] };
    // Savings: the largest estimate in the first estimate's currency (never across currencies).
    const priced = group.filter((d) => d.estimatedMonthlySavings != null && d.savingsCurrency);
    const currency = priced[0]?.savingsCurrency ?? null;
    const basis = priced
      .filter((d) => d.savingsCurrency === currency)
      .reduce<RecommendationDraft | null>(
        (best, d) =>
          !best || d.estimatedMonthlySavings! > best.estimatedMonthlySavings! ? d : best,
        null,
      );
    const actions = unique(group.map((d) => d.recommendedAction));
    const otherCurrencies = unique(priced.map((d) => d.savingsCurrency)).filter(
      (c) => c !== currency,
    );
    const limitations = unique([
      ...(basis ? [basis.limitations] : []),
      ...group.filter((d) => d !== basis).map((d) => d.limitations),
      otherCurrencies.length
        ? `Another source estimated savings in ${otherCurrencies.join(", ")}; currencies are never combined.`
        : null,
    ]).join(" ");
    const evidence: Record<string, unknown> = { ...first.evidence };
    for (const d of group.slice(1))
      for (const [k, v] of Object.entries(d.evidence)) evidence[`${d.sources[0]}.${k}`] = v;
    if (basis) evidence.savingsSource = basis.sources[0] ?? null;
    return {
      ...first,
      priority: group.reduce<Priority>(
        (p, d) => (PRIORITY_RANK[d.priority] > PRIORITY_RANK[p] ? d.priority : p),
        first.priority,
      ),
      confidence: group.reduce<RecommendationDraft["confidence"]>(
        (c, d) => (CONFIDENCE_RANK[d.confidence] > CONFIDENCE_RANK[c] ? d.confidence : c),
        first.confidence,
      ),
      recommendedAction:
        actions.length === 1
          ? actions[0]!
          : group
              .filter(
                (d, i) => group.findIndex((x) => x.recommendedAction === d.recommendedAction) === i,
              )
              .map((d) => `${sourceLabel(d.sources[0])}: ${d.recommendedAction}`)
              .join("\n"),
      explanation: unique(group.map((d) => d.explanation)).join(" "),
      estimatedMonthlySavings: basis?.estimatedMonthlySavings ?? null,
      savingsCurrency: basis?.savingsCurrency ?? null,
      limitations: limitations ? limitations.slice(0, 2000) : null,
      sources: [...new Set(group.flatMap((d) => d.sources))].sort(),
      evidence,
      externalId: group.find((d) => d.externalId)?.externalId ?? null,
    };
  });
}

/** Which existing recommendations should be marked completed because the condition cleared. */
export function staleRecommendationIds(
  existing: readonly (Pick<Recommendation, "id" | "status"> & {
    dedupeKey: string;
    ruleId: string;
    resourceId?: string | null;
  })[],
  currentKeys: ReadonlySet<string>,
  evaluatedRuleIds: ReadonlySet<string>,
  /**
   * Whether the evaluation had enough evidence for this item's scope to conclude that the
   * condition cleared (F-153); defaults to yes. Metric rules pass `cpuEvidenceResources`.
   */
  hasEvidence: (r: { ruleId: string; resourceId?: string | null }) => boolean = () => true,
): string[] {
  return existing
    .filter(
      (r) =>
        ["open", "acknowledged", "in_progress"].includes(r.status) &&
        evaluatedRuleIds.has(r.ruleId) &&
        !currentKeys.has(r.dedupeKey) &&
        hasEvidence(r),
    )
    .map((r) => r.id);
}

/**
 * Estimated monthly savings per currency for a set of recommendations, never adding estimates
 * that may overlap (F-06, CX-VREM3-02). Estimates form a tree per client and currency: client →
 * subscription → resource. Open items on the same resource are alternatives (deallocating and
 * resizing one VM cannot both be saved), so the largest counts. An estimate for a whole
 * subscription (for example a reservation) may cover the same usage as the resource estimates
 * under it, so the larger of the two — the subscription estimate or the sum below it — counts;
 * a client-level estimate is weighed the same way against its subscriptions. A resource
 * estimate whose subscription is not recorded may belong to any of the client's subscriptions,
 * so those estimates together are weighed against the subscriptions as one alternative
 * (CX-VREM-R-04). The result is a conservative total: estimates that may overlap are never
 * summed. `overlapping` counts the estimates left
 * out; currencies are never combined.
 */
export function savingsSummary(
  recs: readonly Pick<
    Recommendation,
    "estimatedMonthlySavings" | "savingsCurrency" | "resourceId" | "subscriptionId" | "clientId"
  >[],
): { totals: Record<string, number>; overlapping: number } {
  interface Scope {
    own: number | null;
    children: Map<string, Scope>;
  }
  const scope = (): Scope => ({ own: null, children: new Map() });
  const roots = new Map<string, { currency: string; root: Scope }>();
  let estimates = 0;
  for (const r of recs) {
    if (r.estimatedMonthlySavings == null || !r.savingsCurrency) continue;
    estimates++;
    const rootKey = `${r.clientId}|${r.savingsCurrency}`;
    let entry = roots.get(rootKey);
    if (!entry) roots.set(rootKey, (entry = { currency: r.savingsCurrency, root: scope() }));
    let node = entry.root;
    const path = [
      // A resource without a recorded subscription is "unplaced" (CX-VREM-R-04).
      r.subscriptionId ? `s:${r.subscriptionId}` : r.resourceId ? "u:" : null,
      r.resourceId ? `r:${r.resourceId}` : null,
    ];
    for (const key of path) {
      if (!key) continue;
      let child = node.children.get(key);
      if (!child) node.children.set(key, (child = scope()));
      node = child;
    }
    node.own = Math.max(node.own ?? r.estimatedMonthlySavings, r.estimatedMonthlySavings);
  }
  // The counted amount of a scope and how many estimates it counts.
  const value = (s: Scope): { amount: number; counted: number } => {
    let amount = 0;
    let counted = 0;
    let unplaced: { amount: number; counted: number } | null = null;
    for (const [key, c] of s.children) {
      const v = value(c);
      if (key === "u:") {
        unplaced = v;
        continue;
      }
      amount += v.amount;
      counted += v.counted;
    }
    // Unplaced resource estimates may overlap any subscription: the larger alternative counts.
    if (unplaced && (counted === 0 || unplaced.amount > amount)) ({ amount, counted } = unplaced);
    if (s.own != null && (counted === 0 || s.own >= amount)) return { amount: s.own, counted: 1 };
    return { amount, counted };
  };
  const totals: Record<string, number> = {};
  let counted = 0;
  for (const { currency, root } of roots.values()) {
    const v = value(root);
    totals[currency] = round2((totals[currency] ?? 0) + v.amount);
    counted += v.counted;
  }
  return { totals, overlapping: estimates - counted };
}

/** The sentence shown with savings totals that left overlapping estimates out. */
export function overlapNote(overlapping: number): string | null {
  return overlapping > 0
    ? `${overlapping} overlapping estimate${overlapping === 1 ? "" : "s"} ${overlapping === 1 ? "is" : "are"} not added: alternatives for the same resource, or a subscription-wide estimate and the resource estimates it may cover, count once (the larger).`
    : null;
}

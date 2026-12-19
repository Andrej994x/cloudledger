import { isTaggable } from "./resource-types";
import type { Budget, Client, GovernancePolicy, Resource } from "./types";

export interface TagCoverage {
  tag: string;
  covered: number;
  total: number;
  ratio: number;
}

/**
 * Factual coverage of the organization's own requirements (V1 product contract PC-1): each
 * figure is a share of resources or clients; there is no composite score.
 */
export interface GovernanceSummary {
  totalResources: number;
  tagCoverage: TagCoverage[];
  fullyTagged: number;
  missingTagResources: { resource: Resource; missing: string[] }[];
  environmentClassified: number;
  projectClassified: number;
  owners: { owner: string; count: number }[];
  unowned: number;
  clientsWithBudget: number;
  totalClients: number;
  /** An enabled policy in scope requires at least one tag (UI-3). */
  requiredTagsConfigured: boolean;
}

export function effectivePolicy(
  policies: readonly GovernancePolicy[],
  clientId: string | null,
): GovernancePolicy | null {
  return (
    (clientId ? policies.find((p) => p.clientId === clientId && p.enabled) : undefined) ??
    policies.find((p) => p.clientId === null && p.enabled) ??
    null
  );
}

function hasTag(r: Resource, tag: string): boolean {
  const key = Object.keys(r.tags).find((k) => k.toLowerCase() === tag.toLowerCase());
  return key !== undefined && r.tags[key]!.trim() !== "";
}

export function summarizeGovernance(input: {
  resources: readonly Resource[];
  policies: readonly GovernancePolicy[];
  clients: readonly Client[];
  budgets: readonly Budget[];
}): GovernanceSummary {
  // Subnets and other untaggable child resources are governed through their parent.
  const resources = input.resources.filter((r) => !r.deletedAt && isTaggable(r.providerType));
  const tags = new Map<string, { covered: number; total: number }>();
  const missingTagResources: GovernanceSummary["missingTagResources"] = [];
  let fullyTagged = 0;
  for (const r of resources) {
    const policy = effectivePolicy(input.policies, r.clientId);
    const required = policy?.requiredTags ?? [];
    const missing: string[] = [];
    for (const t of required) {
      const entry = tags.get(t) ?? { covered: 0, total: 0 };
      entry.total++;
      if (hasTag(r, t)) entry.covered++;
      else missing.push(t);
      tags.set(t, entry);
    }
    if (missing.length === 0) fullyTagged++;
    else missingTagResources.push({ resource: r, missing });
  }
  const ownerCounts = new Map<string, number>();
  let unowned = 0;
  for (const r of resources) {
    const key = Object.keys(r.tags).find((k) => k.toLowerCase() === "owner");
    const owner = key ? r.tags[key]!.trim() : "";
    if (!owner) unowned++;
    else ownerCounts.set(owner, (ownerCounts.get(owner) ?? 0) + 1);
  }
  const activeClients = input.clients.filter((c) => !c.archivedAt);
  const clientsWithBudget = activeClients.filter((c) =>
    input.budgets.some((b) => b.active && b.clientId === c.id),
  ).length;
  const environmentClassified = resources.filter((r) => r.environmentId).length;
  const projectClassified = resources.filter((r) => r.projectId).length;
  // UI-3: whether tags are required does not depend on resources having been discovered.
  const requiredTagsConfigured = (
    activeClients.length ? activeClients.map((c) => c.id) : [null]
  ).some((id) => (effectivePolicy(input.policies, id)?.requiredTags.length ?? 0) > 0);
  const tagCoverage = [...tags.entries()].map(([tag, v]) => ({
    tag,
    ...v,
    ratio: v.total ? v.covered / v.total : 0,
  }));
  return {
    totalResources: resources.length,
    tagCoverage,
    fullyTagged,
    missingTagResources,
    environmentClassified,
    projectClassified,
    owners: [...ownerCounts.entries()]
      .map(([owner, count]) => ({ owner, count }))
      .sort((a, b) => b.count - a.count),
    unowned,
    clientsWithBudget,
    totalClients: activeClients.length,
    requiredTagsConfigured,
  };
}

/**
 * Why required tag coverage has no rows (UI-3): required tags configured but no taggable
 * resource discovered yet is not the same as no required tags.
 */
export function tagCoverageEmptyLabel(
  s: Pick<GovernanceSummary, "totalResources" | "requiredTagsConfigured">,
): string {
  if (!s.requiredTagsConfigured) return "No required tags configured.";
  return s.totalResources === 0
    ? "Required tags are configured; no taggable resources have been discovered yet."
    : "No resource in scope falls under a policy with required tags.";
}

/** Empty state of the missing-tags list: with no resources there is nothing compliant. */
export function missingTagsEmptyLabel(s: Pick<GovernanceSummary, "totalResources">): string {
  return s.totalResources === 0
    ? "No taggable resources have been discovered yet."
    : "Every taggable resource has its required tags.";
}

import type { ClassificationRule, ClassificationSource, Resource, Subscription } from "./types";

/**
 * Deterministic classification of resources into projects and environments.
 *
 * Precedence (highest first):
 *   1. Manual assignment (never overridden by rules)
 *   2. Tag rules
 *   3. Resource-group rules
 *   4. Subscription rules
 *   5. Name-pattern rules
 * Within the same match type: lower `priority` wins, then the older rule wins.
 * Client-scoped rules only apply to that client's resources.
 *
 * Patterns are simple globs (`*`, `?`), case-insensitive. Regular expressions are not
 * accepted from users, which removes any ReDoS risk.
 */
const MATCH_TYPE_RANK: Record<ClassificationRule["matchType"], number> = {
  tag: 1,
  resource_group: 2,
  subscription: 3,
  name_pattern: 4,
};

export function globToRegExp(pattern: string): RegExp {
  const escaped = pattern
    .trim()
    .slice(0, 256)
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`, "i");
}

export function globMatch(pattern: string, value: string | null | undefined): boolean {
  if (value == null) return false;
  return globToRegExp(pattern).test(value);
}

export function ruleMatches(
  rule: ClassificationRule,
  resource: Pick<Resource, "clientId" | "name" | "resourceGroup" | "subscriptionId" | "tags">,
  subscription?: Pick<Subscription, "id" | "externalId" | "displayName">,
): boolean {
  if (!rule.enabled) return false;
  if (rule.clientId && rule.clientId !== resource.clientId) return false;
  switch (rule.matchType) {
    case "tag": {
      if (!rule.matchKey) return false;
      const key = Object.keys(resource.tags).find(
        (k) => k.toLowerCase() === rule.matchKey!.toLowerCase(),
      );
      return key !== undefined && globMatch(rule.matchValue, resource.tags[key]);
    }
    case "resource_group":
      return globMatch(rule.matchValue, resource.resourceGroup);
    case "subscription":
      return (
        rule.matchValue === resource.subscriptionId ||
        (!!subscription &&
          (globMatch(rule.matchValue, subscription.externalId) ||
            globMatch(rule.matchValue, subscription.displayName)))
      );
    case "name_pattern":
      return globMatch(rule.matchValue, resource.name);
  }
}

export function sortRules(rules: readonly ClassificationRule[]): ClassificationRule[] {
  return [...rules].sort(
    (a, b) =>
      MATCH_TYPE_RANK[a.matchType] - MATCH_TYPE_RANK[b.matchType] ||
      a.priority - b.priority ||
      a.createdAt.localeCompare(b.createdAt) ||
      a.id.localeCompare(b.id),
  );
}

export interface ClassificationResult {
  projectId: string | null;
  projectSource: ClassificationSource;
  projectRuleId: string | null;
  environmentId: string | null;
  environmentSource: ClassificationSource;
  environmentRuleId: string | null;
}

export function classifyResource(
  resource: Pick<
    Resource,
    | "clientId"
    | "name"
    | "resourceGroup"
    | "subscriptionId"
    | "tags"
    | "projectId"
    | "projectSource"
    | "environmentId"
    | "environmentSource"
  >,
  sortedRules: readonly ClassificationRule[],
  subscription?: Pick<Subscription, "id" | "externalId" | "displayName">,
): ClassificationResult {
  const result: ClassificationResult = {
    projectId: null,
    projectSource: "none",
    projectRuleId: null,
    environmentId: null,
    environmentSource: "none",
    environmentRuleId: null,
  };
  if (resource.projectSource === "manual") {
    result.projectId = resource.projectId;
    result.projectSource = "manual";
  }
  if (resource.environmentSource === "manual") {
    result.environmentId = resource.environmentId;
    result.environmentSource = "manual";
  }
  for (const rule of sortedRules) {
    if (result.projectSource !== "none" && result.environmentSource !== "none") break;
    if (!ruleMatches(rule, resource, subscription)) continue;
    // Project rules must be scoped to the resource's client (enforced in the database too).
    if (rule.projectId && result.projectSource === "none" && rule.clientId === resource.clientId) {
      result.projectId = rule.projectId;
      result.projectSource = "rule";
      result.projectRuleId = rule.id;
    }
    if (rule.environmentId && result.environmentSource === "none") {
      result.environmentId = rule.environmentId;
      result.environmentSource = "rule";
      result.environmentRuleId = rule.id;
    }
  }
  return result;
}

/** Classifies a set of resources and returns only those whose assignment changes. */
export function planClassification(
  resources: readonly Resource[],
  rules: readonly ClassificationRule[],
  subscriptions: readonly Subscription[],
): { id: string; project_id: string | null; environment_id: string | null }[] {
  const sorted = sortRules(rules);
  const subs = new Map(subscriptions.map((s) => [s.id, s]));
  const changes: { id: string; project_id: string | null; environment_id: string | null }[] = [];
  for (const r of resources) {
    const c = classifyResource(r, sorted, subs.get(r.subscriptionId));
    if (c.projectId !== r.projectId || c.environmentId !== r.environmentId) {
      changes.push({ id: r.id, project_id: c.projectId, environment_id: c.environmentId });
    }
  }
  return changes;
}

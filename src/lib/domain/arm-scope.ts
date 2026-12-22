/**
 * The level of an Azure Resource Manager scope, read from its id. Subscriptions and resource
 * groups are containers, not inventory rows: they are never "missing from the inventory".
 */
export type ArmScopeLevel =
  "root" | "management_group" | "subscription" | "resource_group" | "resource" | "unknown";

export function armScopeLevel(scope: string | null | undefined): ArmScopeLevel {
  if (!scope) return "unknown";
  if (scope === "/") return "root";
  if (/^\/providers\/microsoft\.management\/managementgroups\/[^/]+\/?$/i.test(scope))
    return "management_group";
  if (/^\/subscriptions\/[^/]+\/?$/i.test(scope)) return "subscription";
  if (/^\/subscriptions\/[^/]+\/resourcegroups\/[^/]+\/?$/i.test(scope)) return "resource_group";
  // A resource in a resource group, or one deployed at subscription level.
  if (/^\/subscriptions\/[^/]+(\/resourcegroups\/[^/]+)?\/providers\/[^/]+\/./i.test(scope))
    return "resource";
  return "unknown";
}

export const ARM_SCOPE_LABEL: Record<ArmScopeLevel, string> = {
  root: "Root (/)",
  management_group: "Management group",
  subscription: "Subscription",
  resource_group: "Resource group",
  resource: "Resource",
  unknown: "Scope type not recognized",
};

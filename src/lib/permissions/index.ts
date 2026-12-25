/**
 * CloudLedger permission matrix.
 *
 * The database (`private.role_permissions` in supabase/migrations) is the enforcement point;
 * this module mirrors it so the UI can adapt navigation and controls. An integration test
 * (tests/integration/permissions.test.ts) proves both matrices are identical.
 * UI visibility is never treated as authorization.
 */
export const ROLES = [
  "owner",
  "admin",
  "cloud_engineer",
  "finance",
  "security_analyst",
  "viewer",
] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  "org.view",
  "org.manage",
  "members.manage",
  "clients.view",
  "clients.manage",
  "connections.view",
  "connections.manage",
  "sync.trigger",
  "inventory.view",
  "classification.manage",
  "projects.manage",
  "costs.view",
  "budgets.manage",
  "security.view",
  "security.manage",
  "monitoring.view",
  "monitoring.manage",
  "changes.view",
  "recommendations.view",
  "recommendations.manage",
  "governance.view",
  "governance.manage",
  "reports.generate",
  "audit.view",
  "notifications.view",
  "identity.view",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const VIEW_BASE: Permission[] = [
  "org.view",
  "clients.view",
  "connections.view",
  "inventory.view",
  "notifications.view",
];

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  owner: PERMISSIONS,
  admin: PERMISSIONS.filter((p) => p !== "members.manage"),
  cloud_engineer: [
    ...VIEW_BASE,
    "sync.trigger",
    "classification.manage",
    "costs.view",
    "security.view",
    "security.manage",
    "monitoring.view",
    "monitoring.manage",
    "changes.view",
    "recommendations.view",
    "recommendations.manage",
    "governance.view",
    "reports.generate",
    "identity.view",
  ],
  finance: [
    ...VIEW_BASE,
    "costs.view",
    "budgets.manage",
    "recommendations.view",
    "governance.view",
    "reports.generate",
  ],
  security_analyst: [
    ...VIEW_BASE,
    "security.view",
    "security.manage",
    "monitoring.view",
    "monitoring.manage",
    "changes.view",
    "recommendations.view",
    "governance.view",
    "reports.generate",
    "identity.view",
  ],
  viewer: [
    ...VIEW_BASE,
    "costs.view",
    "security.view",
    "monitoring.view",
    "changes.view",
    "recommendations.view",
    "governance.view",
    "reports.generate",
  ],
};

export const ROLE_LABELS: Record<Role, string> = {
  owner: "Owner",
  admin: "Administrator",
  cloud_engineer: "Cloud Engineer",
  finance: "Finance",
  security_analyst: "Security Analyst",
  viewer: "Viewer",
};

export const ROLE_DESCRIPTIONS: Record<Role, string> = {
  owner: "Full administration, including members, roles and credentials.",
  admin: "Manages clients, connections, projects, environments and settings.",
  cloud_engineer:
    "Investigates infrastructure, triggers syncs, manages findings and classifications.",
  finance:
    "Views costs and financial reports, manages budgets. No access to credentials or security data.",
  security_analyst: "Investigates and triages security findings; access to security reports.",
  viewer: "Read-only access to permitted dashboards and resources.",
};

export function permissionsFor(role: Role | null | undefined): ReadonlySet<Permission> {
  return new Set(role ? ROLE_PERMISSIONS[role] : []);
}

export function can(
  permissions: ReadonlySet<string> | readonly string[],
  permission: Permission,
): boolean {
  return Array.isArray(permissions)
    ? permissions.includes(permission)
    : (permissions as ReadonlySet<string>).has(permission);
}

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

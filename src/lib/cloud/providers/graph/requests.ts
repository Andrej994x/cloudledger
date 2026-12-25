import type { DirectoryObjectType } from "@/lib/domain/directory";

/**
 * Every request CloudLedger can send to Microsoft Graph (docs/progress/MICROSOFT_GRAPH_CORE_PLAN.md,
 * 4.1). There is no other: the transport accepts only a `GraphRequest`, and `assertGraphRead`
 * checks each URL again before it is sent, Microsoft's paging links included.
 */

export const GRAPH_ORIGIN = "https://graph.microsoft.com";

export interface GraphRequest {
  /** Path below the origin; one of the five allowed. */
  readonly path: string;
  readonly select: string;
  readonly top: number | null;
  /** Used in messages; never contains data. */
  readonly operation: string;
}

export type GraphSource = DirectoryObjectType;

/** The three application permissions CloudLedger asks for, and nothing more (GR-02). */
export const REQUIRED_PERMISSIONS = [
  "User.ReadBasic.All",
  "Group.ReadBasic.All",
  "Application.Read.All",
] as const;
export type RequiredPermission = (typeof REQUIRED_PERMISSIONS)[number];

export const SOURCE_PERMISSION: Record<GraphSource, RequiredPermission> = {
  user: "User.ReadBasic.All",
  group: "Group.ReadBasic.All",
  application: "Application.Read.All",
  service_principal: "Application.Read.All",
};

export const SOURCE_REQUESTS: Record<GraphSource, GraphRequest> = {
  user: {
    path: "/v1.0/users",
    select: "id,displayName,givenName,surname,userPrincipalName,mail",
    top: 999,
    operation: "user list",
  },
  group: {
    path: "/v1.0/groups",
    select: "id,displayName,description,mail,groupTypes,securityEnabled,mailEnabled",
    top: 999,
    operation: "group list",
  },
  application: {
    path: "/v1.0/applications",
    select:
      "id,appId,displayName,createdDateTime,signInAudience,keyCredentials,passwordCredentials",
    top: 999,
    operation: "app registration list",
  },
  service_principal: {
    path: "/v1.0/servicePrincipals",
    select:
      "id,appId,displayName,servicePrincipalType,accountEnabled,appOwnerOrganizationId,keyCredentials,passwordCredentials",
    top: 100,
    operation: "enterprise application list",
  },
};

const GUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

/** The connected application's own permissions; readable with Application.Read.All. */
export function ownPermissionsRequest(applicationId: string): GraphRequest {
  const id = applicationId.toLowerCase();
  if (!new RegExp(`^${GUID}$`).test(id)) throw new Error("Invalid application id");
  return {
    path: `/v1.0/servicePrincipals(appId='${id}')/appRoleAssignments`,
    select: "appRoleId,resourceId,resourceDisplayName",
    top: null,
    operation: "permission list",
  };
}

const ALLOWED_PATHS: readonly RegExp[] = [
  /^\/v1\.0\/users$/,
  /^\/v1\.0\/groups$/,
  /^\/v1\.0\/applications$/,
  /^\/v1\.0\/servicePrincipals$/,
  new RegExp(`^/v1\\.0/servicePrincipals\\(appId='${GUID}'\\)/appRoleAssignments$`),
];

export function isAllowedGraphPath(path: string): boolean {
  return ALLOWED_PATHS.some((re) => re.test(path));
}

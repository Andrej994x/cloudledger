import type { DirectoryObjectType, DirectoryRelation } from "@/lib/domain/directory";

/**
 * Every request CloudLedger can send to Microsoft Graph (docs/AZURE_PROVIDER_CONTRACTS.md, Microsoft
 * Graph). All of them are v1.0 and need only the three permissions below. There is no other: the transport accepts only a `GraphRequest`, and `assertGraphRead`
 * checks each URL again before it is sent, Microsoft's paging links included.
 */

export const GRAPH_ORIGIN = "https://graph.microsoft.com";

export interface GraphRequest {
  /** Path below the origin; one of the allowed ones (`ALLOWED_PATHS`). */
  readonly path: string;
  readonly select: string;
  /** The one relationship that comes with each row, with its own selection. */
  readonly expand?: string;
  /** One object instead of a list. */
  readonly single?: true;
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
      "id,appId,displayName,createdDateTime,signInAudience,keyCredentials,passwordCredentials,requiredResourceAccess",
    top: 999,
    operation: "app registration list",
  },
  service_principal: {
    path: "/v1.0/servicePrincipals",
    select:
      "id,appId,displayName,servicePrincipalType,accountEnabled,appOwnerOrganizationId,alternativeNames,keyCredentials,passwordCredentials",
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

/**
 * A relation of every object of a list, many objects per request. Microsoft returns at most about 20
 * related items per object this way and does not say when there are more, so an answer of
 * `EXPAND_LIMIT` items or more is read again for that object alone.
 */
export const EXPAND_LIMIT = 20;

/**
 * Read permissions with which groups and their members are asked for in one request. Microsoft
 * documents them, like `Group.ReadBasic.All`, for the list of groups and for the members of one
 * group, and says nothing about the two together. With `Group.ReadBasic.All` alone the combined
 * request was refused (HTTP 403) in every directory read so far, also in one without a single
 * group, so it is not sent. CloudLedger asks for none of these three; an application that holds
 * one anyway tries the combined request, which needs fewer calls, and falls back when refused.
 */
export const GROUP_MEMBERS_TOGETHER: readonly string[] = [
  "Directory.Read.All",
  "Group.Read.All",
  "GroupMember.Read.All",
];

export const RELATION_REQUESTS: Record<DirectoryRelation, GraphRequest> = {
  application_owner: {
    path: "/v1.0/applications",
    select: "id",
    expand: "owners($select=id)",
    top: 100,
    operation: "owner list of app registrations",
  },
  service_principal_owner: {
    path: "/v1.0/servicePrincipals",
    select: "id",
    expand: "owners($select=id)",
    top: 100,
    operation: "owner list of enterprise applications",
  },
  granted_permission: {
    path: "/v1.0/servicePrincipals",
    select: "id",
    expand: "appRoleAssignments",
    top: 100,
    operation: "list of granted permissions",
  },
  federated_credential: {
    path: "/v1.0/applications",
    select: "id",
    expand: "federatedIdentityCredentials",
    top: 100,
    operation: "list of federated credentials",
  },
  group_member: {
    path: "/v1.0/groups",
    // Whether the members are hidden: hidden ones cannot be read, and are never shown as "none".
    select: "id,visibility",
    expand: "members($select=id)",
    top: 100,
    operation: "member list of groups",
  },
};

/** The name of the expanded relationship in Microsoft's answer. */
export const RELATION_PROPERTY: Record<DirectoryRelation, string> = {
  application_owner: "owners",
  service_principal_owner: "owners",
  granted_permission: "appRoleAssignments",
  federated_credential: "federatedIdentityCredentials",
  group_member: "members",
};

/** The same relation of one object, read to its last page. */
export function relationRequest(relation: DirectoryRelation, objectId: string): GraphRequest {
  const id = objectId.toLowerCase();
  if (!new RegExp(`^${GUID}$`).test(id)) throw new Error("Invalid object id");
  const { operation } = RELATION_REQUESTS[relation];
  switch (relation) {
    case "application_owner":
      return { path: `/v1.0/applications/${id}/owners`, select: "id", top: 999, operation };
    case "service_principal_owner":
      return { path: `/v1.0/servicePrincipals/${id}/owners`, select: "id", top: 999, operation };
    case "group_member":
      return { path: `/v1.0/groups/${id}/members`, select: "id", top: 999, operation };
    case "granted_permission":
      return {
        path: `/v1.0/servicePrincipals/${id}/appRoleAssignments`,
        select: "id,appRoleId,createdDateTime,resourceId,resourceDisplayName",
        top: 999,
        operation,
      };
    case "federated_credential":
      return {
        path: `/v1.0/applications/${id}/federatedIdentityCredentials`,
        select: "id,name,issuer,subject,audiences",
        top: null,
        operation,
      };
  }
}

/** The permissions one API publishes, for the names of the permissions that were granted. */
export function apiDefinitionRequest(api: { id: string } | { appId: string }): GraphRequest {
  const id = ("id" in api ? api.id : api.appId).toLowerCase();
  if (!new RegExp(`^${GUID}$`).test(id)) throw new Error("Invalid object id");
  return {
    path: "id" in api ? `/v1.0/servicePrincipals/${id}` : `/v1.0/servicePrincipals(appId='${id}')`,
    select: "id,appId,appRoles,oauth2PermissionScopes",
    single: true,
    top: null,
    operation: "permission names of an API",
  };
}

const ALLOWED_PATHS: readonly RegExp[] = [
  /^\/v1\.0\/users$/,
  /^\/v1\.0\/groups$/,
  /^\/v1\.0\/applications$/,
  /^\/v1\.0\/servicePrincipals$/,
  new RegExp(`^/v1\\.0/servicePrincipals\\(appId='${GUID}'\\)(/appRoleAssignments)?$`),
  new RegExp(`^/v1\\.0/applications/${GUID}/(owners|federatedIdentityCredentials)$`),
  new RegExp(`^/v1\\.0/servicePrincipals/${GUID}(/owners|/appRoleAssignments)?$`),
  new RegExp(`^/v1\\.0/groups/${GUID}/members$`),
];

export function isAllowedGraphPath(path: string): boolean {
  return ALLOWED_PATHS.some((re) => re.test(path));
}

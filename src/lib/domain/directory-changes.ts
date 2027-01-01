import {
  groupTypeText,
  servicePrincipalTypeText,
  signInAudienceText,
  type DirectoryObjectType,
} from "./directory";
import { formatDate, formatNumber, pluralize } from "./format";

/**
 * Differences between two complete reads of a directory (F-01). A change happened at some time
 * between the two; who made it is not known, and an object that is no longer returned is not
 * called deleted.
 */
/** How long the history is kept where the organization chose nothing. */
export const DEFAULT_IDENTITY_HISTORY_DAYS = 90;

export const DIRECTORY_CHANGE_AREAS = [
  "object",
  "owner",
  "member",
  "granted_permission",
  "requested_permission",
  "credential",
  "federated_credential",
] as const;
export type DirectoryChangeArea = (typeof DIRECTORY_CHANGE_AREAS)[number];

export const CHANGE_AREA_LABEL: Record<DirectoryChangeArea, string> = {
  object: "Users, groups and applications",
  owner: "Owners",
  member: "Group members",
  granted_permission: "Granted permissions",
  requested_permission: "Requested permissions",
  credential: "Secrets and certificates",
  federated_credential: "Federated credentials",
};

export const DIRECTORY_CHANGE_ACTIONS = [
  "added",
  "changed",
  "removed",
  "not_returned",
  "returned_again",
] as const;
export type DirectoryChangeAction = (typeof DIRECTORY_CHANGE_ACTIONS)[number];

export const CHANGE_ACTION_LABEL: Record<DirectoryChangeAction, string> = {
  added: "Added",
  changed: "Changed",
  removed: "Removed",
  not_returned: "No longer returned",
  returned_again: "Returned again",
};

export interface DirectoryChange {
  id: string;
  clientId: string;
  connectionId: string;
  area: DirectoryChangeArea;
  action: DirectoryChangeAction;
  objectType: DirectoryObjectType;
  /** Null for a summary of very many changes of one kind. */
  objectId: string | null;
  objectName: string | null;
  targetType: string | null;
  targetId: string | null;
  targetName: string | null;
  details: {
    count?: number;
    /** Property → [before, after], or null where only the fact is kept (people). */
    fields?: Record<string, [unknown, unknown] | null>;
    added?: number;
    removed?: number;
    /** "user:<id>" */
    addedIds?: string[];
    removedIds?: string[];
    left?: number;
    permission?: string | null;
    permissionId?: string | null;
    api?: string | null;
    apiId?: string | null;
    kind?: string | null;
    keyId?: string | null;
    name?: string | null;
    startAt?: string | null;
    endAt?: string | null;
    issuer?: string | null;
    subject?: string | null;
    audiences?: string[] | null;
    grantedAt?: string | null;
  };
  highImpact: boolean;
  /** Names of the members in `addedIds` and `removedIds`, while the directory still has them. */
  names: Record<string, string>;
  /** The earlier of the two reads. */
  readFrom: string;
  detectedAt: string;
}

export interface DirectoryChangeQuery {
  clientId?: string | null;
  connectionId?: string | null;
  area?: DirectoryChangeArea | null;
  action?: DirectoryChangeAction | null;
  objectId?: string | null;
  highImpact?: boolean;
  /** Dates (UTC), both included. */
  from?: string | null;
  to?: string | null;
  search?: string;
  page?: number;
  pageSize?: number;
}

const OBJECT: Record<DirectoryObjectType, [one: string, many: string]> = {
  user: ["User", "users"],
  group: ["Group", "groups"],
  application: ["App registration", "app registrations"],
  service_principal: ["Enterprise application", "enterprise applications"],
};
export const objectTypeLabel = (t: DirectoryObjectType): string => OBJECT[t][0];

const FIELD_LABEL: Record<string, string> = {
  displayName: "Name",
  userPrincipalName: "User principal name",
  mail: "Email",
  givenName: "First name",
  surname: "Last name",
  description: "Description",
  groupTypes: "Group type",
  securityEnabled: "Security group",
  mailEnabled: "Mail-enabled",
  signInAudience: "Supported accounts",
  accountEnabled: "Enabled for sign-in",
  appOwnerOrganizationId: "Organization that registered it",
  servicePrincipalType: "Type",
};
export const fieldLabel = (name: string): string => FIELD_LABEL[name] ?? name;

/** Microsoft's own value, where `fieldValue` says it in other words; null where it does not. */
export function originalValue(name: string, v: unknown): string | null {
  // An empty list of group types is an answer of Microsoft too.
  if (name === "groupTypes" && Array.isArray(v) && !v.length) return "[]";
  const original = Array.isArray(v) ? v.join(", ") : typeof v === "string" ? v : "";
  return original && original !== fieldValue(name, v) ? original : null;
}

export function fieldValue(name: string, v: unknown): string {
  if (v === null || v === undefined || v === "") return "Empty";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (name === "groupTypes" && Array.isArray(v))
    return v.length
      ? v.map((x) => groupTypeText(String(x))).join(", ")
      : "Neither Microsoft 365 nor dynamic";
  if (name === "signInAudience") return signInAudienceText(String(v));
  if (name === "servicePrincipalType") return servicePrincipalTypeText(String(v));
  return Array.isArray(v) ? v.join(", ") : String(v);
}

const NOUN: Record<Exclude<DirectoryChangeArea, "object" | "member" | "credential">, string> = {
  owner: "Owner",
  granted_permission: "Permission",
  requested_permission: "Requested permission",
  federated_credential: "Federated credential",
};

/** What changed, in one line. */
export function directoryChangeText(c: DirectoryChange): string {
  const d = c.details;
  if (!c.objectId)
    return `${formatNumber(d.count ?? 0)} ${OBJECT[c.objectType][1]}: ${CHANGE_AREA_LABEL[c.area].toLowerCase()} ${CHANGE_ACTION_LABEL[c.action].toLowerCase()}`;
  switch (c.area) {
    case "object": {
      if (c.action !== "changed")
        return `${OBJECT[c.objectType][0]} ${{ added: "added", removed: "removed", not_returned: "no longer returned by Microsoft", returned_again: "returned again by Microsoft" }[c.action]}`;
      const names = Object.keys(d.fields ?? {});
      return names.length === 1
        ? `${fieldLabel(names[0]!)} changed`
        : `${names.length} properties changed: ${names.map((n) => fieldLabel(n).toLowerCase()).join(", ")}`;
    }
    case "member": {
      const parts = [
        d.added ? `${pluralize(d.added, "member")} added` : null,
        d.removed ? `${pluralize(d.removed, "member")} removed` : null,
      ].filter(Boolean);
      return parts.join(", ") || "Members changed";
    }
    case "owner":
      return `Owner ${c.action}: ${c.targetName ?? "name not known"}${
        c.action === "removed" && d.left === 0 ? ". No owner left" : ""
      }`;
    case "granted_permission":
      return `Permission ${c.action === "removed" ? "no longer granted" : "granted"}: ${d.permission ?? d.permissionId ?? "name not known"}${d.api ? ` (${d.api})` : ""}`;
    case "requested_permission":
      return `${d.kind === "scope" ? "Delegated permission" : "Application permission"} ${c.action === "removed" ? "no longer requested" : "requested"}: ${d.permission ?? d.permissionId ?? "name not known"}`;
    case "credential":
      return `${d.kind === "certificate" ? "Certificate" : "Client secret"} ${c.action}${d.name ? `: ${d.name}` : ""}${
        d.endAt ? `, end date ${formatDate(d.endAt)}` : ""
      }`;
    default:
      return `${NOUN[c.area]} ${c.action}${d.name ? `: ${d.name}` : ""}`;
  }
}

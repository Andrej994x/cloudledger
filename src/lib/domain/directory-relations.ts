import {
  credentialTiming,
  DIRECTORY_PERMISSION,
  DIRECTORY_RELATIONS,
  RELATION_SHORT,
  CAPABILITY_OF_RELATION,
  TYPE_OF_RELATION,
  type CredentialTiming,
  type DirectoryObject,
  type DirectoryObjectType,
  type DirectoryRelation,
} from "./directory";
import type { ReadableConnection } from "./directory-read";
import { formatDate, formatNumber } from "./format";
import type { ImpactReason } from "./high-impact-permissions";
import { connectionRead } from "./read-coverage";
import type { SourceReadState } from "./read-status";
import type { CapabilityStatus } from "./types";

/**
 * Owners, members, permissions and federated credentials of a directory's objects. Every object
 * says for itself how far it was read, and nothing is called "none" without a complete answer.
 */

// ------------------------------------------------------------------ origin (F-05)
/**
 * Where an enterprise application comes from: by Microsoft's `appOwnerOrganizationId`, or by an
 * application ID Microsoft publishes as its own (`application-origin.ts`). `external` is another
 * organization than this directory, which says nothing about its safety.
 */
export const APPLICATION_ORIGINS = ["tenant", "microsoft", "external", "unknown"] as const;
export type ApplicationOrigin = (typeof APPLICATION_ORIGINS)[number];

export const ORIGIN_LABEL: Record<ApplicationOrigin, string> = {
  tenant: "This directory",
  microsoft: "Microsoft",
  external: "Another organization",
  unknown: "Not known",
};

const ORIGIN_TEXT: Record<ApplicationOrigin, string> = {
  tenant: "Registered in this directory.",
  microsoft: "Registered in one of Microsoft's own directories. Only Microsoft can change it.",
  external:
    "Registered in another organization's directory, as applications of a vendor or partner are. That alone is no risk.",
  unknown: "Microsoft did not return the organization that registered it.",
};

/** The directories Microsoft names as its own for first-party applications. */
export const MICROSOFT_TENANTS: readonly string[] = [
  "f8cdef31-a31e-4b4a-93e4-5f571e91255a",
  "72f988bf-86f1-41af-91ab-2d7cd011db47",
];

/**
 * What the origin of an application means. Where it is Microsoft's by its application ID only, the
 * organization Microsoft returned is not one of the two above, and that is said.
 */
export function originText(
  o: Pick<DirectoryObject, "properties"> & { origin: ApplicationOrigin },
): string {
  const owner = o.properties.appOwnerOrganizationId?.toLowerCase();
  if (o.origin !== "microsoft" || (owner && MICROSOFT_TENANTS.includes(owner)))
    return ORIGIN_TEXT[o.origin];
  return `Microsoft publishes this application ID as one of its own applications. ${
    owner
      ? "The organization it returned as the owner is not one of the two it documents as its own."
      : "It did not return the organization that registered it."
  }`;
}

// ------------------------------------------------------------------ what was read of one object
/** Why something can be missing for one object, although the list itself was read. */
export type LinkReason =
  | "service_principals_not_listed"
  | "hidden_membership"
  | "visibility_unknown"
  | "too_many"
  | "refused"
  | "failed"
  | "limit";

/** A relation of one object; what an app registration asks for comes with the registration. */
export type RelationKind = DirectoryRelation | "requested_permission";

export interface ObjectRead {
  state: "complete" | "partial" | "not_read";
  reason: LinkReason | null;
  /** Stored entries. The whole number only when `state` is complete. */
  links: number;
  /** When what is stored was read; null when nothing ever was. */
  readAt: string | null;
  checkedAt: string;
}
export type ObjectReads = Partial<Record<RelationKind, ObjectRead>>;

const LIMIT_TEXT: Record<LinkReason, string> = {
  service_principals_not_listed:
    "Microsoft's list for larger groups leaves out service principals, so some of them can be missing here.",
  hidden_membership:
    "This group hides its members. Reading them needs another permission, which CloudLedger does not ask for.",
  visibility_unknown:
    "Microsoft did not say whether this group hides its members, so some can be missing here.",
  too_many: "More than 50,000 members. A group of this size is not collected.",
  refused: "Microsoft refused to list them for this entry.",
  failed: "Microsoft gave no answer for this entry in the latest synchronization.",
  limit: "Not read yet: one synchronization reads a limited number of entries one by one.",
};

/** What can be missing, in one sentence; null for a complete answer. */
export function objectReadText(r: ObjectRead | undefined): string | null {
  if (!r) return "Not read yet.";
  if (r.state === "complete") return null;
  const text = r.reason ? LIMIT_TEXT[r.reason] : "The answer was not complete.";
  return r.state === "not_read" && r.readAt
    ? `${text} Showing data of ${formatDate(r.readAt, { time: true })} UTC.`
    : text;
}

/** "3", "At least 40", "Hidden" or "Unknown": never a zero that was not read. */
export function linkCountText(r: ObjectRead | undefined): string {
  if (!r?.readAt) return r?.reason === "too_many" ? "More than 50,000" : "Unknown";
  if (r.reason === "hidden_membership")
    return r.links ? `At least ${formatNumber(r.links)}` : "Hidden";
  if (r.state === "complete" || r.state === "not_read") return formatNumber(r.links);
  return r.links ? `At least ${formatNumber(r.links)}` : "Unknown";
}

/** "No owner" only after a complete answer for this very object. */
export const confirmedNone = (r: ObjectRead | undefined): boolean =>
  r?.state === "complete" && r.links === 0;

// ------------------------------------------------------------------ a relation of a whole directory
/**
 * Why entries of a whole directory can be missing although Microsoft answered for every object. All
 * documented reasons together: which of them applies says something about single groups (that one
 * hides its members, or is very large), and a connection is also seen without access to identity
 * data. Identity names the reason of each group.
 */
export const relationLimitText = (relation: DirectoryRelation): string =>
  relation === "group_member"
    ? "Members can be missing: Microsoft leaves service principals out of the list of one group and does not return hidden members, and a list of more than 50,000 is not collected."
    : "Entries can be missing: a list of more than 50,000 is not collected.";

/** The last read that covered every object had such a limit, and no complete one is newer. */
export const hasLimits = (s: CapabilityStatus | undefined): boolean =>
  !!s?.limitedAt && Date.parse(s.limitedAt) >= (Date.parse(s.lastCompleteAt ?? "") || 0);

export interface RelationRead {
  relation: DirectoryRelation;
  state: SourceReadState;
  /** In one sentence; null when the last read is complete and current. */
  text: string | null;
  message: string | null;
  lastCompleteAt: string | null;
  lastAttemptAt: string | null;
  /** The last read that covered every object, complete or with limits. */
  lastReadAt: string | null;
  /** The same where it had limits; null where the last one was complete. */
  limitedAt: string | null;
}

/**
 * A relation that was read as far as it can be, for questions about its age: the read counts like a
 * complete one, and what it lacks is said by its limits. Everything else is returned unchanged.
 */
export function readWithLimits(status: CapabilityStatus | undefined): CapabilityStatus | undefined {
  if (!status || !hasLimits(status)) return status;
  return {
    ...status,
    lastCompleteAt: status.limitedAt,
    status: status.status === "partial" && !status.message ? "available" : status.status,
  };
}

/** State of owners, permissions, federated credentials or members, independent of the lists. */
export function relationRead(
  c: ReadableConnection,
  relation: DirectoryRelation,
  now: Date,
  staleAfterHours: number,
): RelationRead {
  const status = c.capabilities[CAPABILITY_OF_RELATION[relation]];
  const asRead = readWithLimits(status);
  const limits = hasLimits(status) ? relationLimitText(relation) : null;
  const read = connectionRead(asRead, now, staleAfterHours);
  const failed = !!asRead && asRead.status !== "available" && asRead.status !== "unknown";
  // A partial answer replaced what was stored, so an earlier complete read says nothing about it.
  const partial = asRead?.status === "partial";
  const state: SourceReadState = partial
    ? "partial"
    : read.outcome === "complete"
      ? read.stale
        ? "stale"
        : read.latestIncomplete
          ? "outdated"
          : limits
            ? "limited"
            : "complete"
      : failed
        ? "unavailable"
        : "not_read";
  const when = read.completeAt ? `${formatDate(read.completeAt, { time: true })} UTC` : null;
  const said =
    state === "complete" || state === "limited"
      ? null
      : !status
        ? `Read with the next synchronization. No new permission is needed.`
        : status.status === "missing_permission"
          ? `Microsoft refused access. Needed: ${DIRECTORY_PERMISSION[TYPE_OF_RELATION[relation]]}.`
          : partial
            ? `${
                now.getTime() - Date.parse(status.checkedAt ?? "") > staleAfterHours * 3_600_000
                  ? `Last read ${formatDate(status.checkedAt!, { time: true })} UTC. `
                  : ""
              }${status.message ?? "The last read was incomplete"}.`
            : state === "stale"
              ? `Last ${limits ? "" : "complete "}read ${when}.`
              : `The last read of ${RELATION_SHORT[relation]} failed.${when ? ` Showing data of ${when}.` : ""}`;
  return {
    relation,
    state,
    text: [said, limits].filter(Boolean).join(" ") || null,
    message: failed ? (status?.message ?? null) : null,
    lastCompleteAt: limits ? (status?.lastCompleteAt ?? null) : read.completeAt,
    lastAttemptAt: status?.checkedAt ?? null,
    lastReadAt: read.completeAt,
    limitedAt: limits ? read.completeAt : null,
  };
}

/** The same for all of them. */
export const relationReads = (
  c: ReadableConnection,
  now: Date,
  staleAfterHours: number,
): RelationRead[] => DIRECTORY_RELATIONS.map((r) => relationRead(c, r, now, staleAfterHours));

// ------------------------------------------------------------------ rows
/** An owner, a member, or (asked the other way round) what an object owns or belongs to. */
export interface RelatedObject {
  id: string;
  /** Microsoft's type of the related object, for example "device". */
  targetType: string | null;
  targetId: string | null;
  sourceType: DirectoryObjectType;
  sourceId: string;
  firstSeenAt: string;
  /** Missing from one of two complete reads; not yet counted as gone. */
  missingSince: string | null;
  /** The object as stored; null when it is not part of the lists CloudLedger reads. */
  object: {
    type: DirectoryObjectType;
    objectId: string;
    displayName: string | null;
    userPrincipalName: string | null;
    mail: string | null;
    appId: string | null;
    subType: string | null;
    notReturnedSince: string | null;
  } | null;
}

export interface PermissionEntry {
  id: string;
  /** role: an application permission; scope: a delegated one. */
  kind: "role" | "scope";
  permissionId: string;
  /** As the API publishes it, for example "User.Read.All"; null when the name is not known. */
  permission: string | null;
  permissionName: string | null;
  apiId: string | null;
  api: string | null;
  apiAppId: string | null;
  highImpact: ImpactReason | null;
  /** Only for granted permissions. */
  grantedAt: string | null;
  /** The application that holds it, when an API was asked about. */
  sourceId: string;
  sourceName: string | null;
  /** Requested application permissions: whether the same one is granted; null when not known. */
  granted: boolean | null;
}

export interface FederatedCredential {
  id: string;
  name: string | null;
  issuer: string | null;
  subject: string | null;
  audiences: string[] | null;
  firstSeenAt: string;
}

export interface RelationRows {
  application_owner: RelatedObject;
  service_principal_owner: RelatedObject;
  group_member: RelatedObject;
  granted_permission: PermissionEntry;
  requested_permission: PermissionEntry;
  federated_credential: FederatedCredential;
}

export interface RelationQuery<K extends RelationKind = RelationKind> {
  connectionId: string;
  relation: K;
  /** What belongs to this object… */
  objectId?: string;
  /** …or the objects that name this one. */
  targetId?: string;
  search?: string;
  page?: number;
  pageSize?: number;
}

const TARGET_LABEL: Record<string, string> = {
  user: "User",
  group: "Group",
  serviceprincipal: "Enterprise application",
  device: "Device",
  orgcontact: "Contact",
};
/** The kind of a related object in words; Microsoft's own word when CloudLedger has none. */
export function relatedKind(r: Pick<RelatedObject, "targetType" | "object">): string {
  if (r.object?.subType === "ManagedIdentity") return "Managed identity";
  const type = r.targetType?.replace(/^#?microsoft\.graph\./, "");
  if (!type || type === "unknown") return "Type not returned";
  return TARGET_LABEL[type.toLowerCase()] ?? type;
}

/** An application found by the global search (F-09). */
export interface ApplicationHit {
  id: string;
  connectionId: string;
  clientId: string;
  type: "application" | "service_principal";
  objectId: string;
  appId: string | null;
  displayName: string | null;
  origin: ApplicationOrigin;
}

/** The service principal of a managed identity, by the Azure resource Microsoft names for it. */
export interface AzureIdentity {
  /** Azure resource id, lower-cased. */
  resourceId: string;
  connectionId: string;
  tenantId: string;
  objectId: string;
  appId: string | null;
  displayName: string | null;
  lastSeenAt: string;
  notReturnedSince: string | null;
}

const USER_ASSIGNED = /\/providers\/microsoft\.managedidentity\/userassignedidentities\//i;
/**
 * Which kind of managed identity it is, by the type of its Azure resource: a user-assigned one is
 * a resource of its own, a system-assigned one belongs to another resource.
 */
export function managedIdentityKind(
  o: Pick<DirectoryObject, "subType" | "properties">,
): "user-assigned" | "system-assigned" | null {
  const id = o.properties.azureResourceId;
  if (o.subType !== "ManagedIdentity" || !id) return null;
  return USER_ASSIGNED.test(id) ? "user-assigned" : "system-assigned";
}

// ------------------------------------------------------------------ credential health (F-02)
/**
 * What the dates of an application's secrets and certificates say, taken together. It is a
 * comparison of dates: a valid credential does not mean that the application works, and an
 * application without one is not broken.
 */
export type CredentialHealth =
  | "none_valid"
  | "expired"
  | "expiring"
  | "not_yet_valid"
  | "valid"
  | "no_end_date"
  | "managed"
  | "none"
  | "unknown";

export const HEALTH_LABEL: Record<CredentialHealth, string> = {
  none_valid: "None valid by date",
  expired: "One expired",
  expiring: "Expiring",
  not_yet_valid: "Not yet valid",
  valid: "Valid by date",
  no_end_date: "No expiry date returned",
  managed: "Renewed by Microsoft",
  none: "No credentials",
  unknown: "Not returned",
};

export const HEALTH_TEXT: Record<CredentialHealth, string> = {
  none_valid:
    "Every secret and certificate has ended or has not started. The application may still sign in with a federated credential.",
  expired:
    "At least one credential has ended and another one is valid by its dates. Which of them the application uses is not known.",
  expiring: "A credential ends soon. Which one the application uses is not known.",
  not_yet_valid: "A credential starts later; the others are valid by their dates.",
  valid: "Valid by its dates. Whether the application works is not known.",
  no_end_date: "Microsoft returned no expiry date, so nothing can be said about its validity.",
  managed: "Microsoft renews the certificate of a managed identity itself.",
  none: "No secret or certificate. That is normal for applications that only sign users in or use a federated credential.",
  unknown: "Microsoft left the credentials out of its answer.",
};

export function credentialHealth(
  o: Pick<DirectoryObject, "credentials" | "properties">,
  now: Date,
  alertDays: number,
): CredentialHealth {
  const returned = !!o.properties.secretsReturned && !!o.properties.certificatesReturned;
  if (!o.credentials.length) return returned ? "none" : "unknown";
  if (o.credentials.every((c) => c.renewedByMicrosoft)) return "managed";
  const times = o.credentials.map((c) => credentialTiming(c, now, alertDays));
  const is = (...t: CredentialTiming[]) => times.some((x) => t.includes(x));
  const usable = is("week", "soon", "later", "managed");
  // Without both lists there can be a valid credential that Microsoft did not name.
  if (returned && !usable && !is("no_end_date")) return "none_valid";
  if (is("expired")) return "expired";
  if (is("week", "soon")) return "expiring";
  if (is("not_yet_valid")) return "not_yet_valid";
  return is("later") ? "valid" : "no_end_date";
}

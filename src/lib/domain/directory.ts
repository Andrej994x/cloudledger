import type { ApplicationOrigin, ObjectReads } from "./directory-relations";
import type { CapabilityStatus } from "./types";

/**
 * Microsoft Entra directory data read through Microsoft Graph (Microsoft Graph Core, phase 1):
 * what is stored, what each source is called, and what may be said about it. Everything shown is
 * Microsoft's own value or a date comparison; there is no CloudLedger judgement here (PC-15).
 */

export const DIRECTORY_OBJECT_TYPES = [
  "user",
  "group",
  "application",
  "service_principal",
] as const;
export type DirectoryObjectType = (typeof DIRECTORY_OBJECT_TYPES)[number];

/** The four sources of a Graph connection; each has its own permission, result and date. */
export const DIRECTORY_CAPABILITIES = [
  "directory_users",
  "directory_groups",
  "directory_applications",
  "directory_service_principals",
] as const;
export type DirectoryCapability = (typeof DIRECTORY_CAPABILITIES)[number];

/** The two lists that hold application credentials. */
export const APPLICATION_LISTS = ["application", "service_principal"] as const;
export type ApplicationList = (typeof APPLICATION_LISTS)[number];

export const CAPABILITY_OF_TYPE: Record<DirectoryObjectType, DirectoryCapability> = {
  user: "directory_users",
  group: "directory_groups",
  application: "directory_applications",
  service_principal: "directory_service_principals",
};

export const TYPE_OF_CAPABILITY: Record<DirectoryCapability, DirectoryObjectType> = {
  directory_users: "user",
  directory_groups: "group",
  directory_applications: "application",
  directory_service_principals: "service_principal",
};

export function isDirectoryCapability(v: unknown): v is DirectoryCapability {
  return typeof v === "string" && (DIRECTORY_CAPABILITIES as readonly string[]).includes(v);
}

/**
 * What is read about the objects of those lists afterwards, with the same three permissions. Each
 * has its own result and date, so that one that fails says nothing about the lists or the others.
 */
export const DIRECTORY_RELATIONS = [
  "application_owner",
  "service_principal_owner",
  "granted_permission",
  "federated_credential",
  "group_member",
] as const;
export type DirectoryRelation = (typeof DIRECTORY_RELATIONS)[number];

export const RELATION_CAPABILITIES = [
  "directory_application_owners",
  "directory_service_principal_owners",
  "directory_granted_permissions",
  "directory_federated_credentials",
  "directory_group_members",
] as const;
export type RelationCapability = (typeof RELATION_CAPABILITIES)[number];

export const CAPABILITY_OF_RELATION: Record<DirectoryRelation, RelationCapability> = {
  application_owner: "directory_application_owners",
  service_principal_owner: "directory_service_principal_owners",
  granted_permission: "directory_granted_permissions",
  federated_credential: "directory_federated_credentials",
  group_member: "directory_group_members",
};

export const RELATION_OF_CAPABILITY = Object.fromEntries(
  DIRECTORY_RELATIONS.map((r) => [CAPABILITY_OF_RELATION[r], r]),
) as Record<RelationCapability, DirectoryRelation>;

/** The list whose objects a relation belongs to. */
export const TYPE_OF_RELATION: Record<DirectoryRelation, DirectoryObjectType> = {
  application_owner: "application",
  service_principal_owner: "service_principal",
  granted_permission: "service_principal",
  federated_credential: "application",
  group_member: "group",
};

export const RELATION_LABEL: Record<DirectoryRelation, string> = {
  application_owner: "Owners of app registrations",
  service_principal_owner: "Owners of enterprise applications",
  granted_permission: "Granted API permissions",
  federated_credential: "Federated credentials",
  group_member: "Group members",
};

/** The same names inside a sentence. */
export const RELATION_SHORT: Record<DirectoryRelation, string> = {
  application_owner: "owners of app registrations",
  service_principal_owner: "owners of enterprise applications",
  granted_permission: "granted API permissions",
  federated_credential: "federated credentials",
  group_member: "group members",
};

export function isRelationCapability(v: unknown): v is RelationCapability {
  return typeof v === "string" && (RELATION_CAPABILITIES as readonly string[]).includes(v);
}

export type IdentityCapability = DirectoryCapability | RelationCapability;

/** Every source of a directory connection: the lists first, then what is read about their objects. */
export const IDENTITY_CAPABILITIES: readonly IdentityCapability[] = [
  ...DIRECTORY_CAPABILITIES,
  ...RELATION_CAPABILITIES,
];

export const isIdentityCapability = (v: unknown): v is IdentityCapability =>
  isDirectoryCapability(v) || isRelationCapability(v);

/** Microsoft's names of the lists, as the Microsoft Entra admin center shows them. */
export const DIRECTORY_LABEL: Record<DirectoryObjectType, string> = {
  user: "Users",
  group: "Groups",
  application: "App registrations",
  service_principal: "Enterprise applications",
};

/** The same names inside a sentence. */
export const DIRECTORY_SHORT: Record<DirectoryObjectType, string> = {
  user: "users",
  group: "groups",
  application: "app registrations",
  service_principal: "enterprise applications",
};

/** What a source of a directory connection is called inside a sentence. */
export function identityCapabilityText(c: IdentityCapability): string {
  return isDirectoryCapability(c)
    ? DIRECTORY_SHORT[TYPE_OF_CAPABILITY[c]]
    : RELATION_SHORT[RELATION_OF_CAPABILITY[c]];
}

/** The Microsoft Graph application permission each list needs. */
export const DIRECTORY_PERMISSION: Record<DirectoryObjectType, string> = {
  user: "User.ReadBasic.All",
  group: "Group.ReadBasic.All",
  application: "Application.Read.All",
  service_principal: "Application.Read.All",
};

/** The roles Microsoft names for granting tenant-wide consent to Graph application permissions. */
export const CONSENT_ROLES = "Privileged Role Administrator or Global Administrator";

export type DirectoryCapabilities = Partial<Record<IdentityCapability, CapabilityStatus>>;

/**
 * What the last check of the connected application's own permissions established (GR-10).
 * read_only: every permission it holds only reads, by Microsoft's published names;
 * unclear: at least one could not be classified; write: at least one allows changes or actions;
 * not_checked: the list of its permissions could not be read.
 */
export type PermissionResult = "read_only" | "unclear" | "write" | "not_checked";

export interface PermissionCheck {
  result: PermissionResult;
  checkedAt: string;
  /** Permissions that allow changes or actions; the connection is refused or stopped. */
  write: string[];
  /** Read permissions CloudLedger does not need. */
  extraRead: string[];
  /** Permissions whose effect cannot be told from Microsoft's published name. */
  unclear: string[];
  /** Required permissions the application does not hold. */
  missing: string[];
}

export function parsePermissionCheck(v: unknown): PermissionCheck | null {
  if (!v || typeof v !== "object") return null;
  const r = v as Record<string, unknown>;
  const results: readonly unknown[] = ["read_only", "unclear", "write", "not_checked"];
  if (!results.includes(r.result) || typeof r.checkedAt !== "string") return null;
  const list = (x: unknown) =>
    Array.isArray(x) ? x.filter((s): s is string => typeof s === "string") : [];
  return {
    result: r.result as PermissionResult,
    checkedAt: r.checkedAt,
    write: list(r.write),
    extraRead: list(r.extraRead),
    unclear: list(r.unclear),
    missing: list(r.missing),
  };
}

/** What the check cannot see, whatever its result. Always shown next to it. */
export const PERMISSION_CHECK_LIMIT =
  "The check covers Microsoft API permissions granted to the application itself. Microsoft Entra roles, Azure roles and ownership given to the application are not visible to it.";

/** Added to a write permission when it is not certain that it is one of Microsoft Graph's. */
export const POSSIBLY_ANOTHER_API = "(possibly of another API that is also named Microsoft Graph)";

/** True when the check could not tell whose the write permissions are. Refused all the same. */
export function writeUncertain(names: readonly string[]): boolean {
  return names.some((n) => n.endsWith(POSSIBLY_ANOTHER_API));
}

export function writePermissionMessage(names: readonly string[]): string {
  return writeUncertain(names)
    ? `The connected application may have permissions that allow changes or actions: ${nameSome(names)}. This cannot be ruled out, so CloudLedger does not read with it. Remove them in Microsoft Entra and try again.`
    : `The connected application has permissions that allow changes or actions: ${nameSome(names)}. CloudLedger does not read with it. Remove them in Microsoft Entra and try again.`;
}

/** Why a list was not read with such an application. */
export function writeUnreadMessage(names: readonly string[]): string {
  return `Not read: the application ${writeUncertain(names) ? "may have" : "has"} permissions that allow changes.`;
}

function nameSome(names: readonly string[]): string {
  return names.length <= 5
    ? joinNames(names)
    : `${names.slice(0, 5).join(", ")} and ${names.length - 5} more`;
}

export function joinNames(names: readonly string[]): string {
  return names.length <= 1
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export interface DirectorySummary {
  /** active: every source read by a synchronization is complete; error: none could be read. */
  status: "active" | "degraded" | "error";
  message: string | null;
  unavailable: DirectoryObjectType[];
  /** Sources with a synchronization result. */
  collected: number;
}

/**
 * A Graph connection's state from the persisted state of its four sources (the rule of
 * `capabilitySummary`, S-3). A directory source is read completely or not at all, so there is no
 * partial state. "error" stops the schedule and every follow-up until a person acts, so it is
 * kept for the case only a person can end: Microsoft refuses every list. Failed reads of all four
 * lists, for example while Microsoft Graph is unavailable, stay "degraded" and are tried again.
 */
export function directorySummary(
  capabilities: DirectoryCapabilities | null | undefined,
): DirectorySummary {
  const unavailable: DirectoryObjectType[] = [];
  const denied: DirectoryObjectType[] = [];
  let collected = 0;
  for (const type of DIRECTORY_OBJECT_TYPES) {
    const s = capabilities?.[CAPABILITY_OF_TYPE[type]];
    if (!s || s.source === "connection_check" || s.status === "unknown") continue;
    collected++;
    if (s.status === "available") continue;
    unavailable.push(type);
    if (s.status === "missing_permission") denied.push(type);
  }
  const failed = unavailable.filter((t) => !denied.includes(t));
  const parts = [
    denied.length ? `No permission: ${joinNames(denied.map((t) => DIRECTORY_SHORT[t]))}` : null,
    failed.length
      ? `${denied.length ? "latest" : "Latest"} read failed: ${joinNames(failed.map((t) => DIRECTORY_SHORT[t]))}`
      : null,
  ].filter((p): p is string => p !== null);
  return {
    status:
      collected > 0 && denied.length === collected
        ? "error"
        : unavailable.length
          ? "degraded"
          : "active",
    message: parts.length ? parts.join("; ") : null,
    unavailable,
    collected,
  };
}

/** One stored secret or certificate: an id, a name and dates. There is never a value. */
export interface DirectoryCredential {
  kind: "secret" | "certificate";
  keyId: string | null;
  displayName: string | null;
  /** Microsoft's usage values of a certificate, for example "Sign, Verify". */
  usage: string | null;
  startAt: string | null;
  endAt: string | null;
  renewedByMicrosoft: boolean;
  notReturnedSince: string | null;
}

export interface DirectoryObject {
  id: string;
  clientId: string;
  connectionId: string;
  tenantId: string;
  type: DirectoryObjectType;
  objectId: string;
  displayName: string | null;
  userPrincipalName: string | null;
  mail: string | null;
  appId: string | null;
  subType: string | null;
  properties: DirectoryProperties;
  firstSeenAt: string;
  lastSeenAt: string;
  notReturnedSince: string | null;
  credentials: DirectoryCredential[];
  /** Who registered an application; null for users and groups. */
  origin: ApplicationOrigin | null;
  /** How far the object's owners, members, permissions and federated credentials were read. */
  reads: ObjectReads;
  /** Granted application permissions with a high impact, by name. */
  highImpact: string[];
}

/** Microsoft's values as returned; the database accepts no other keys. */
export interface DirectoryProperties {
  givenName?: string | null;
  surname?: string | null;
  description?: string | null;
  groupTypes?: string[] | null;
  securityEnabled?: boolean | null;
  mailEnabled?: boolean | null;
  createdDateTime?: string | null;
  signInAudience?: string | null;
  accountEnabled?: boolean | null;
  appOwnerOrganizationId?: string | null;
  /** Microsoft's type of a special object (for example an agent identity), when it sent one. */
  odataType?: string | null;
  secretsReturned?: boolean;
  certificatesReturned?: boolean;
  /** Whether Microsoft returned the permissions an app registration asks for. */
  requestedReturned?: boolean;
  /** The Azure resource of a managed identity, lower-cased. */
  azureResourceId?: string;
  /** Requested properties Microsoft left out of its answer. */
  notReturned?: string[];
}

export const DIRECTORY_FILTERS = [
  "returned",
  "not_returned",
  "missing",
  "expired",
  "expiring",
  "not_yet_valid",
  "no_valid_credential",
  "no_end_date",
  "no_credentials",
  "credentials_not_returned",
  "federated",
  "no_owner",
  "one_owner",
  "several_owners",
  "owners_unknown",
  "high_impact",
  "other_organizations",
  "sign_in_disabled",
  "security",
  "microsoft365",
  "mail_enabled",
  "dynamic",
  "no_members",
  "members_incomplete",
  "managed_identity",
  "registered_here",
  "origin_microsoft",
  "origin_external",
  "origin_unknown",
] as const;
export type DirectoryFilter = (typeof DIRECTORY_FILTERS)[number];

/** The filters that mean something for each list. */
export const FILTERS_OF_TYPE: Record<DirectoryObjectType, readonly DirectoryFilter[]> = {
  user: ["returned", "missing", "not_returned"],
  group: [
    "returned",
    "security",
    "microsoft365",
    "mail_enabled",
    "dynamic",
    "no_members",
    "members_incomplete",
    "missing",
    "not_returned",
  ],
  application: [
    "returned",
    "no_owner",
    "one_owner",
    "several_owners",
    "owners_unknown",
    "expired",
    "expiring",
    "not_yet_valid",
    "no_valid_credential",
    "no_end_date",
    "no_credentials",
    "credentials_not_returned",
    "federated",
    "other_organizations",
    "missing",
    "not_returned",
  ],
  service_principal: [
    "returned",
    "registered_here",
    "origin_external",
    "origin_microsoft",
    "origin_unknown",
    "managed_identity",
    "high_impact",
    "no_owner",
    "owners_unknown",
    "sign_in_disabled",
    "expired",
    "expiring",
    "no_valid_credential",
    "no_end_date",
    "no_credentials",
    "credentials_not_returned",
    "missing",
    "not_returned",
  ],
};

/** The filters of one list by what they are about, for a menu that can be read at a glance. */
export const FILTER_GROUPS: readonly { label: string; filters: readonly DirectoryFilter[] }[] = [
  { label: "", filters: ["returned"] },
  {
    label: "Registered by",
    filters: ["registered_here", "origin_external", "origin_microsoft", "origin_unknown"],
  },
  {
    label: "Type",
    filters: ["security", "microsoft365", "mail_enabled", "dynamic", "managed_identity"],
  },
  { label: "Members", filters: ["no_members", "members_incomplete"] },
  { label: "Owners", filters: ["no_owner", "one_owner", "several_owners", "owners_unknown"] },
  { label: "Access", filters: ["high_impact", "other_organizations", "sign_in_disabled"] },
  {
    label: "Credentials",
    filters: [
      "expired",
      "expiring",
      "not_yet_valid",
      "no_valid_credential",
      "no_end_date",
      "no_credentials",
      "credentials_not_returned",
      "federated",
    ],
  },
  { label: "Returned by Microsoft", filters: ["missing", "not_returned"] },
];

/** The filter named in an address, when the list has it; otherwise the list's first one. */
export function listFilter(type: DirectoryObjectType, value: string | null): DirectoryFilter {
  return FILTERS_OF_TYPE[type].find((f) => f === value) ?? "returned";
}

export interface DirectoryQuery {
  connectionId: string;
  type: DirectoryObjectType;
  search?: string;
  filter?: DirectoryFilter;
  page?: number;
  pageSize?: number;
}

/** Stored objects of a connection still returned by Microsoft. Shown only with a complete read. */
export type DirectoryCounts = Record<DirectoryObjectType, number>;

/** One application with credentials near or past their end date (GR-06). */
export interface CredentialAlert {
  connectionId: string;
  clientId: string;
  /** Application (client) ID, or the object id when Microsoft returned none. */
  appKey: string;
  appId: string | null;
  displayName: string | null;
  type: "application" | "service_principal";
  objectId: string;
  firstEndAt: string;
  lastSeenAt: string;
  /**
   * When the last client secret of the app registration ends; null when one has no end date or was
   * not confirmed by the latest answer (F-03).
   */
  lastSecretEndAt: string | null;
  credentials: {
    type: "application" | "service_principal";
    kind: "secret" | "certificate";
    keyId: string | null;
    displayName: string | null;
    endAt: string;
    /** False when the last complete read left out this application's list of that kind. */
    confirmed: boolean;
  }[];
}

/** Said wherever an alert shows a credential the last complete read did not confirm. */
export function unconfirmedText(a: Pick<CredentialAlert, "credentials">): string | null {
  const kinds = new Set(a.credentials.filter((c) => !c.confirmed).map((c) => c.kind));
  if (!kinds.size) return null;
  const names = [
    ...(kinds.has("secret") ? ["client secrets"] : []),
    ...(kinds.has("certificate") ? ["certificates"] : []),
  ];
  return `Microsoft's latest answer left out this application's ${joinNames(names)}; whether their dates still apply is not known.`;
}

/**
 * Said beside an expired application credential. The end date is a fact about one credential;
 * whether the application still signs in, with this or another credential, is not read.
 */
export const EXPIRED_IS_NOT_AN_OUTAGE =
  "Whether the application still works is not known: it may use another credential.";
export const EXPIRED_IS_NOT_AN_OUTAGE_MANY =
  "Whether these applications still work is not known: they may use other credentials.";

/** An application with credentials that ended before the period of the credential alerts. */
export interface EarlierExpired {
  objectId: string;
  /** Application (client) ID, or the object id when Microsoft returned none. */
  appKey: string;
  displayName: string | null;
  lastSeenAt: string;
  /** The first to end comes first. */
  credentials: CredentialAlert["credentials"];
}

/**
 * Of applications with an expired credential, those whose credential ended more than `alertDays`
 * ago, which `directory_credential_alerts` no longer lists. They stay until a complete read no
 * longer returns the credential: time alone resolves nothing.
 */
export function earlierExpired(
  objects: readonly DirectoryObject[],
  now: Date,
  alertDays: number,
): EarlierExpired[] {
  const before = now.getTime() - alertDays * 86_400_000;
  return objects.flatMap((o) => {
    if (o.type !== "application" && o.type !== "service_principal") return [];
    const type = o.type;
    const credentials = o.credentials
      .flatMap((c) =>
        c.endAt && !c.renewedByMicrosoft && !c.notReturnedSince && Date.parse(c.endAt) < before
          ? [
              {
                type,
                kind: c.kind,
                keyId: c.keyId,
                displayName: c.displayName,
                endAt: c.endAt,
                confirmed: !!(c.kind === "secret"
                  ? o.properties.secretsReturned
                  : o.properties.certificatesReturned),
              },
            ]
          : [],
      )
      .sort((a, b) => a.endAt.localeCompare(b.endAt));
    return credentials.length
      ? [
          {
            objectId: o.objectId,
            appKey: o.appId ?? o.objectId,
            displayName: o.displayName,
            lastSeenAt: o.lastSeenAt,
            credentials,
          },
        ]
      : [];
  });
}

/** A stored directory object looked up by its object id, for Azure role assignments. */
export interface DirectoryName {
  connectionId: string;
  tenantId: string;
  type: DirectoryObjectType;
  objectId: string;
  displayName: string | null;
  userPrincipalName: string | null;
  subType: string | null;
  lastSeenAt: string;
  notReturnedSince: string | null;
}

export const DEFAULT_CREDENTIAL_ALERT_DAYS = 30;

/**
 * Where a credential's end date lies compared with now. A comparison of two dates, not an
 * assessment: an expired credential says nothing about whether the application still uses it.
 */
export type CredentialTiming =
  "expired" | "week" | "soon" | "later" | "not_yet_valid" | "no_end_date" | "managed";

const DAY_MS = 86_400_000;

export function credentialTiming(
  c: Pick<DirectoryCredential, "endAt" | "renewedByMicrosoft"> &
    Partial<Pick<DirectoryCredential, "startAt">>,
  now: Date,
  alertDays: number,
): CredentialTiming {
  if (c.renewedByMicrosoft) return "managed";
  const end = c.endAt ? Date.parse(c.endAt) : Number.NaN;
  if (!Number.isFinite(end)) return "no_end_date";
  const left = end - now.getTime();
  if (left <= 0) return "expired";
  if (c.startAt && Date.parse(c.startAt) > now.getTime()) return "not_yet_valid";
  if (left <= 7 * DAY_MS) return "week";
  return left <= alertDays * DAY_MS ? "soon" : "later";
}

/** Full days between now and the end date: positive ahead, negative past. */
export function daysUntil(endAt: string, now: Date): number {
  const days = (Date.parse(endAt) - now.getTime()) / DAY_MS;
  return days >= 0 ? Math.floor(days) : -Math.floor(-days);
}

/**
 * Microsoft's kind of a group, from `groupTypes`, `securityEnabled` and `mailEnabled`. A kind
 * that follows from the absence of something is only named when Microsoft returned that property.
 */
export function groupKindText(p: DirectoryProperties): string {
  const kinds: string[] = [];
  const unified = p.groupTypes?.includes("Unified");
  const secure = p.securityEnabled ?? null;
  if (unified) kinds.push("Microsoft 365");
  if (secure) kinds.push("Security");
  if (p.mailEnabled && unified === false && secure !== null)
    kinds.push(secure ? "Mail-enabled" : "Distribution");
  if (p.groupTypes?.includes("DynamicMembership")) kinds.push("Dynamic membership");
  const complete = !!p.groupTypes && secure !== null && (p.mailEnabled ?? null) !== null;
  if (!kinds.length) return complete ? "No type" : "Not returned";
  return complete ? kinds.join(", ") : `${kinds.join(", ")} (not every property returned)`;
}

/**
 * Words for values Microsoft returns as names of its own. A value that is not listed here is shown
 * as it came; the original of every one stands in the technical details.
 */
const SIGN_IN_AUDIENCE: Record<string, string> = {
  AzureADMyOrg: "Accounts of this directory only (single tenant)",
  AzureADMultipleOrgs: "Accounts of any organization (multitenant)",
  AzureADandPersonalMicrosoftAccount:
    "Accounts of any organization and personal Microsoft accounts",
  PersonalMicrosoftAccount: "Personal Microsoft accounts only",
};
export const signInAudienceText = (v: string): string => SIGN_IN_AUDIENCE[v] ?? v;

const SERVICE_PRINCIPAL_TYPE: Record<string, string> = {
  ManagedIdentity: "Managed identity",
  Legacy: "Legacy application",
};
export const servicePrincipalTypeText = (v: string): string => SERVICE_PRINCIPAL_TYPE[v] ?? v;

const GROUP_TYPE: Record<string, string> = {
  Unified: "Microsoft 365",
  DynamicMembership: "Dynamic membership",
};
export const groupTypeText = (v: string): string => GROUP_TYPE[v] ?? v;

/** "#microsoft.graph.agentIdentity" → "agentIdentity"; Microsoft's own word, unchanged. */
export function specialType(p: DirectoryProperties): string | null {
  return p.odataType ? p.odataType.replace(/^#?microsoft\.graph\./, "") : null;
}

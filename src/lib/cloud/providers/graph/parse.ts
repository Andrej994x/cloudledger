import { createHash } from "node:crypto";
import type { DirectoryObjectType, DirectoryProperties } from "@/lib/domain/directory";

/**
 * Microsoft Graph rows → the rows CloudLedger stores. Built field by field from an allowlist, so
 * a secret's hint, its text, a certificate's key and its thumbprint never leave this module: they
 * are not copied anywhere. A row without an object id, or with an unusable credential entry,
 * makes the whole read malformed: a skipped entry would look like a credential that is gone.
 */

export interface DirectoryCredentialRow {
  kind: "secret" | "certificate";
  credential_key: string;
  key_id: string | null;
  usage: string | null;
  display_name: string | null;
  start_at: string | null;
  end_at: string | null;
}

export interface DirectoryRow {
  object_type: DirectoryObjectType;
  object_id: string;
  display_name: string | null;
  user_principal_name: string | null;
  mail: string | null;
  app_id: string | null;
  sub_type: string | null;
  properties: DirectoryProperties;
  credentials: DirectoryCredentialRow[];
  /** What an app registration asks for; absent when Microsoft left the list out. */
  requested?: RequestedPermissionRow[];
}

/** A permission an app registration asks for. It says nothing about consent. */
export interface RequestedPermissionRow {
  key: string;
  resourceAppId: string;
  permissionId: string;
  /** role: an application permission; scope: a delegated permission. */
  kind: "role" | "scope";
}

type Raw = Record<string, unknown>;

const MAX_TEXT = 1000;

function text(v: unknown): string | null {
  if (typeof v !== "string" || v === "") return null;
  return v.length > MAX_TEXT ? `${v.slice(0, MAX_TEXT - 1)}…` : v;
}
const bool = (v: unknown): boolean | null => (typeof v === "boolean" ? v : null);

function time(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** The requested properties of each list that a row should carry (null counts as returned). */
const EXPECTED: Record<DirectoryObjectType, readonly string[]> = {
  user: ["displayName", "givenName", "surname", "userPrincipalName", "mail"],
  group: ["displayName", "description", "mail", "groupTypes", "securityEnabled", "mailEnabled"],
  application: ["appId", "displayName", "createdDateTime", "signInAudience"],
  service_principal: [
    "appId",
    "displayName",
    "servicePrincipalType",
    "accountEnabled",
    "appOwnerOrganizationId",
  ],
};

/** Null when the row has no usable object id, or a credential entry that is not an object. */
export function parseDirectoryRow(type: DirectoryObjectType, value: unknown): DirectoryRow | null {
  if (!value || typeof value !== "object") return null;
  const r = value as Raw;
  if (typeof r.id !== "string" || !/^[0-9a-z-]{1,100}$/i.test(r.id)) return null;
  const missing = EXPECTED[type].filter((k) => !(k in r));
  const odataType = text(r["@odata.type"]);
  const base = {
    ...(odataType ? { odataType } : {}),
    ...(missing.length ? { notReturned: missing } : {}),
  };
  const row: DirectoryRow = {
    object_type: type,
    object_id: r.id.toLowerCase(),
    display_name: text(r.displayName),
    user_principal_name: null,
    mail: null,
    app_id: null,
    sub_type: null,
    properties: base,
    credentials: [],
  };
  switch (type) {
    case "user":
      return {
        ...row,
        user_principal_name: text(r.userPrincipalName),
        mail: text(r.mail),
        properties: { givenName: text(r.givenName), surname: text(r.surname), ...base },
      };
    case "group":
      return {
        ...row,
        mail: text(r.mail),
        properties: {
          description: text(r.description),
          groupTypes: Array.isArray(r.groupTypes)
            ? r.groupTypes.filter((g): g is string => typeof g === "string").slice(0, 20)
            : null,
          securityEnabled: bool(r.securityEnabled),
          mailEnabled: bool(r.mailEnabled),
          ...base,
        },
      };
    case "application":
    case "service_principal": {
      const parsed = parseCredentials(r);
      if (!parsed) return null;
      const { credentials, secretsReturned, certificatesReturned } = parsed;
      const requested = type === "application" ? parseRequested(r.requiredResourceAccess) : null;
      const azureResourceId =
        type === "service_principal" && r.servicePrincipalType === "ManagedIdentity"
          ? azureResource(r.alternativeNames)
          : null;
      return {
        ...row,
        app_id: text(r.appId)?.toLowerCase() ?? null,
        sub_type: type === "service_principal" ? text(r.servicePrincipalType) : null,
        properties: {
          ...(type === "application"
            ? {
                createdDateTime: time(r.createdDateTime),
                signInAudience: text(r.signInAudience),
                requestedReturned: requested !== null,
              }
            : {
                accountEnabled: bool(r.accountEnabled),
                appOwnerOrganizationId: text(r.appOwnerOrganizationId),
                ...(azureResourceId ? { azureResourceId } : {}),
              }),
          secretsReturned,
          certificatesReturned,
          ...base,
        },
        credentials,
        ...(requested ? { requested } : {}),
      };
    }
  }
}

/** Microsoft's `requiredResourceAccess`; null when it was left out or has another shape. */
function parseRequested(v: unknown): RequestedPermissionRow[] | null {
  if (!Array.isArray(v)) return null;
  const rows = new Map<string, RequestedPermissionRow>();
  for (const api of v as Raw[]) {
    if (!api || typeof api.resourceAppId !== "string" || !Array.isArray(api.resourceAccess))
      return null;
    const resourceAppId = api.resourceAppId.toLowerCase().slice(0, 100);
    for (const p of api.resourceAccess as Raw[]) {
      if (!p || typeof p.id !== "string") return null;
      const kind = p.type === "Role" ? "role" : p.type === "Scope" ? "scope" : null;
      if (!kind) continue;
      const permissionId = p.id.toLowerCase().slice(0, 100);
      const key = `${resourceAppId}:${kind}:${permissionId}`;
      rows.set(key, { key, resourceAppId, permissionId, kind });
    }
  }
  return [...rows.values()];
}

/**
 * The Azure resource a managed identity belongs to. Microsoft documents `alternativeNames` as
 * holding "resource group and full resource IDs for managed identities".
 */
function azureResource(v: unknown): string | null {
  if (!Array.isArray(v)) return null;
  const ids = v.filter(
    (x): x is string =>
      typeof x === "string" && x.length <= 1000 && /^\/subscriptions\/.+\/providers\/.+/i.test(x),
  );
  return ids.sort((a, b) => b.length - a.length)[0]?.toLowerCase() ?? null;
}

/**
 * Secrets and certificates of one application. A list Microsoft left out is "not returned",
 * which is different from an empty one.
 *
 * A SAML signing certificate appears as three entries: a "Sign" key, a "Verify" key with the same
 * certificate identifier and dates, and a password with the "Sign" key's id. They are one
 * certificate, so they become one row, and the password is not counted as a client secret.
 *
 * Null when an entry is not an object.
 */
export function parseCredentials(r: Raw): {
  credentials: DirectoryCredentialRow[];
  secretsReturned: boolean;
  certificatesReturned: boolean;
} | null {
  const isEntry = (v: unknown): v is Raw => !!v && typeof v === "object" && !Array.isArray(v);
  const keys: unknown[] | null = Array.isArray(r.keyCredentials) ? r.keyCredentials : null;
  const secrets: unknown[] | null = Array.isArray(r.passwordCredentials)
    ? r.passwordCredentials
    : null;
  if (!(keys ?? []).every(isEntry) || !(secrets ?? []).every(isEntry)) return null;
  const credentials: DirectoryCredentialRow[] = [];
  const signing = new Set<string>();

  const groups = new Map<string, Raw[]>();
  ((keys ?? []) as Raw[]).forEach((k, i) => {
    if (k.usage === "Sign" && typeof k.keyId === "string") signing.add(k.keyId.toLowerCase());
    const identifier = typeof k.customKeyIdentifier === "string" ? k.customKeyIdentifier : null;
    // Joined only as a Sign/Verify pair of the same certificate with the same dates.
    const shared = identifier
      ? JSON.stringify([identifier, time(k.startDateTime), time(k.endDateTime)])
      : `entry ${i}`;
    const group = groups.get(shared);
    if (group && !group.some((g) => g.usage === k.usage)) group.push(k);
    else groups.set(group ? `${shared} ${i}` : shared, [k]);
  });
  for (const group of groups.values()) {
    const ids = group.map((k) => keyId(k)).filter((id): id is string => id !== null);
    const first = group.find((k) => k.usage === "Sign") ?? group[0]!;
    credentials.push({
      kind: "certificate",
      credential_key: ids.length ? ids.sort().join("+").slice(0, 200) : derivedKey(first),
      key_id: keyId(first),
      usage:
        group
          .map((k) => text(k.usage))
          .filter((u): u is string => u !== null)
          .sort()
          .join(", ")
          .slice(0, 200) || null,
      display_name: group.map((k) => text(k.displayName)).find((n) => n !== null) ?? null,
      start_at: time(first.startDateTime),
      end_at: time(first.endDateTime),
    });
  }

  for (const p of (secrets ?? []) as Raw[]) {
    const id = keyId(p);
    if (id && signing.has(id)) continue;
    credentials.push({
      kind: "secret",
      credential_key: id ?? derivedKey(p),
      key_id: id,
      usage: null,
      display_name: text(p.displayName),
      start_at: time(p.startDateTime),
      end_at: time(p.endDateTime),
    });
  }
  return {
    credentials,
    secretsReturned: secrets !== null,
    certificatesReturned: keys !== null,
  };
}

function keyId(k: Raw): string | null {
  return typeof k.keyId === "string" && k.keyId.length > 0 && k.keyId.length <= 100
    ? k.keyId.toLowerCase()
    : null;
}

/** A stable key for an entry Microsoft returned without an id. */
function derivedKey(k: Raw): string {
  return `derived:${createHash("sha256")
    .update(
      JSON.stringify([
        time(k.startDateTime),
        time(k.endDateTime),
        text(k.displayName),
        text(k.usage),
      ]),
    )
    .digest("hex")}`;
}

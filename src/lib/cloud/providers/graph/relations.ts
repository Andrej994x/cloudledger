import type { DirectoryRelation } from "@/lib/domain/directory";
import type { LinkReason } from "@/lib/domain/directory-relations";
import { ProviderReadError } from "@/lib/cloud/contract";
import {
  apiDefinitionRequest,
  EXPAND_LIMIT,
  RELATION_PROPERTY,
  RELATION_REQUESTS,
  relationRequest,
} from "./requests";
import { GraphApiError, GraphIncompleteError, type GraphTransport } from "./transport";

/**
 * Owners, granted permissions, federated credentials and group members. Many objects are read with
 * one request (`$expand`); an object with as many related items as such an answer can hold is read
 * alone, to its last page. Every object says for itself how far it was read, and nothing that was
 * cut off is ever presented as the whole.
 */

export interface DirectoryLinkRow {
  key: string;
  target_type?: string;
  target_id?: string;
  details?: Record<string, unknown>;
}

/** Part of what is known about one object; the parts of one object belong together. */
export interface RelationRow {
  relation: DirectoryRelation;
  object_id: string;
  state: "complete" | "partial" | "not_read";
  reason?: LinkReason;
  /** The entries came on several pages, so the list can have changed in between. */
  paged?: boolean;
  links: DirectoryLinkRow[];
}

/** An object of a list as it is stored. */
export interface StoredObject {
  id: string;
  /**
   * A group with `Unified` among its types. Only such a group can hide its members: Microsoft
   * documents that `HiddenMembership` "can be set only for Microsoft 365 groups when the groups are
   * created". Undefined when Microsoft did not return the types.
   */
  microsoft365?: boolean;
}

export interface RelationResult {
  /** Objects Microsoft answered for, completely or with a documented limit. */
  objects: number;
  links: number;
  /** Objects without an answer, by reason. */
  unread: Partial<Record<LinkReason, number>>;
  /** Set when a passing error kept objects unread, with Microsoft's delay if it named one. */
  transient: { retryAfterMs: number | null } | null;
}

export interface RelationLimits {
  /** Objects read one at a time per run. */
  single: number;
  /** Links of one object; a larger list is not collected. */
  perObject: number;
  /** Links of one relation in one directory per run. */
  total: number;
  /** Requests at the same time for single objects. */
  parallel: number;
}
export const RELATION_LIMITS: RelationLimits = {
  single: 5_000,
  perObject: 50_000,
  total: 500_000,
  parallel: 4,
};
/** After so many objects in a row without an answer the rest is not asked for. */
const GIVE_UP_AFTER = 10;

type Raw = Record<string, unknown>;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const text = (v: unknown, max: number): string | null =>
  typeof v === "string" && v !== "" ? v.slice(0, max) : null;

/** Null when an entry does not have the documented shape: a skipped one would look removed. */
export function parseLink(relation: DirectoryRelation, value: unknown): DirectoryLinkRow | null {
  if (!value || typeof value !== "object") return null;
  const r = value as Raw;
  if (relation === "granted_permission") {
    if (typeof r.resourceId !== "string" || typeof r.appRoleId !== "string") return null;
    const resource = r.resourceId.toLowerCase();
    const roleId = r.appRoleId.toLowerCase();
    const at = typeof r.createdDateTime === "string" ? Date.parse(r.createdDateTime) : Number.NaN;
    return {
      key: `${resource}:${roleId}`,
      target_type: "servicePrincipal",
      target_id: resource,
      details: {
        roleId,
        resourceName: text(r.resourceDisplayName, 1000),
        grantedAt: Number.isFinite(at) ? new Date(at).toISOString() : null,
      },
    };
  }
  if (typeof r.id !== "string" || !r.id) return null;
  if (relation === "federated_credential")
    return {
      key: r.id.toLowerCase().slice(0, 300),
      details: {
        name: text(r.name, 300),
        issuer: text(r.issuer, 1000),
        subject: text(r.subject, 1000),
        audiences: Array.isArray(r.audiences)
          ? r.audiences.filter((a): a is string => typeof a === "string").slice(0, 10)
          : null,
      },
    };
  // An owner or member CloudLedger may not read comes with its type and id only; that is enough.
  const type = text(r["@odata.type"], 100)?.replace(/^#?microsoft\.graph\./, "") ?? "unknown";
  const id = r.id.toLowerCase();
  return { key: id, target_type: type, target_id: id };
}

export async function readRelation(
  transport: GraphTransport,
  relation: DirectoryRelation,
  /** The stored objects; asked for only when they are read one by one. */
  stored: () => Promise<StoredObject[]>,
  save: (rows: RelationRow[]) => Promise<void>,
  opts: {
    limits?: RelationLimits;
    /** False when the combined request would only be refused. */
    together?: boolean;
    /** Which of too many objects to read alone in this run: those read the longest ago first. */
    order?: (ids: string[]) => Promise<string[]>;
  } = {},
): Promise<RelationResult> {
  const limits = opts.limits ?? RELATION_LIMITS;
  const result: RelationResult = { objects: 0, links: 0, unread: {}, transient: null };
  /** Objects to read alone, with what the combined answer already showed. */
  const alone = new Map<string, { links: DirectoryLinkRow[]; reason?: LinkReason }>();
  const property = RELATION_PROPERTY[relation];
  const request = RELATION_REQUESTS[relation];
  const unread = async (ids: readonly string[], reason: LinkReason) => {
    if (!ids.length) return;
    result.unread[reason] = (result.unread[reason] ?? 0) + ids.length;
    await save(
      ids.map((object_id) => ({ relation, object_id, state: "not_read", reason, links: [] })),
    );
  };

  const oneByOne = async () => {
    for (const o of await stored())
      if (GUID.test(o.id))
        alone.set(o.id, {
          links: [],
          // Nothing said whether this group hides its members, and it is of the kind that can.
          ...(relation === "group_member" && o.microsoft365 !== false
            ? { reason: "visibility_unknown" as const }
            : {}),
        });
  };

  if (opts.together === false) await oneByOne();
  else
    try {
      for await (const page of transport.pages(request)) {
        const rows: RelationRow[] = [];
        const over: string[] = [];
        for (const value of page) {
          const r = value as Raw;
          if (typeof r?.id !== "string" || !GUID.test(r.id))
            throw new GraphIncompleteError("malformed", request.operation);
          const object_id = r.id.toLowerCase();
          // Microsoft leaves out an empty relationship as well as one it cannot expand.
          const items = r[property];
          const reason = relation === "group_member" ? membershipReason(r) : undefined;
          const links = Array.isArray(items) ? items.map((x) => parseLink(relation, x)) : [];
          if (links.some((l) => !l)) throw new GraphIncompleteError("malformed", request.operation);
          const known = links as DirectoryLinkRow[];
          if (
            !Array.isArray(items) ||
            known.length >= EXPAND_LIMIT ||
            r[`${property}@odata.nextLink`] !== undefined ||
            // "No owner" is said about a registration, so its own list has to confirm it.
            (relation === "application_owner" && !known.length)
          ) {
            alone.set(object_id, { links: known, ...(reason ? { reason } : {}) });
            continue;
          }
          if (result.links + known.length > limits.total) {
            over.push(object_id);
            continue;
          }
          result.objects++;
          result.links += known.length;
          rows.push({
            relation,
            object_id,
            state: reason ? "partial" : "complete",
            ...(reason ? { reason } : {}),
            links: known,
          });
        }
        if (rows.length) await save(rows);
        await unread(over, "limit");
      }
    } catch (e) {
      // Refused as a whole: the documented single requests may still be allowed.
      if (!(e instanceof GraphApiError) || (e.status !== 400 && e.status !== 403) || result.objects)
        throw e;
      alone.clear();
      await oneByOne();
    }

  let ordered = [...alone.keys()];
  if (ordered.length > limits.single && opts.order) ordered = await opts.order(ordered);
  await unread(ordered.splice(limits.single), "limit");

  let failures = 0;
  let last: Error | null = null;
  const one = async (object_id: string) => {
    const known = alone.get(object_id)!;
    if (result.links >= limits.total) return unread([object_id], "limit");
    const single = relationRequest(relation, object_id);
    const listed = new Set<string>();
    let pages = 0;
    try {
      for await (const page of transport.pages(single)) {
        pages++;
        const links = page.map((x) => parseLink(relation, x));
        if (links.some((l) => !l)) throw new GraphIncompleteError("malformed", single.operation);
        const fresh = (links as DirectoryLinkRow[]).filter((l) => !listed.has(l.key));
        for (const l of fresh) listed.add(l.key);
        if (listed.size > limits.perObject) {
          failures = 0;
          return await unread([object_id], "too_many");
        }
        if (fresh.length) await save([{ relation, object_id, state: "complete", links: fresh }]);
      }
    } catch (e) {
      if (!(e instanceof ProviderReadError) && !(e instanceof GraphIncompleteError)) throw e;
      const status = e instanceof GraphApiError ? e.status : null;
      if (status === 401 || (e instanceof ProviderReadError && e.throttled)) throw e;
      // Deleted since the list was read, or not shown to the application. Either way nothing is known
      // about it now: an earlier "no owner" must not stay as if it had been confirmed.
      if (status === 404 && !pages) return unread([object_id], "failed");
      failures++;
      last = e;
      if (e instanceof ProviderReadError && e.transient)
        result.transient = { retryAfterMs: e.retryAfterMs };
      return unread([object_id], status === 403 ? "refused" : "failed");
    }
    failures = 0;
    // The list of one group leaves out service principals (a documented limit of v1.0), which the
    // combined answer contains. What only that one showed is added; it held 20 at most, so other
    // service principals can be missing.
    const members = relation === "group_member";
    const extra = members ? known.links.filter((l) => !listed.has(l.key)) : [];
    const reason = known.reason ?? (members ? "service_principals_not_listed" : undefined);
    result.objects++;
    result.links += listed.size + extra.length;
    await save([
      {
        relation,
        object_id,
        state: reason ? "partial" : "complete",
        ...(reason ? { reason } : {}),
        ...(pages > 1 ? { paged: true } : {}),
        links: extra,
      },
    ]);
  };
  while (ordered.length && failures < GIVE_UP_AFTER)
    await Promise.all(ordered.splice(0, limits.parallel).map(one));
  // Without a single answer the relation as a whole failed, and nothing of it is stored.
  if (!result.objects && last) throw last;
  await unread(ordered, "failed");
  return result;
}

/**
 * Members of a group with hidden membership are not returned without another permission, and an
 * answer without `visibility` does not tell whether this is such a group. Null does: Microsoft returns
 * it for groups that never had one chosen, and hidden membership is always chosen, at creation.
 */
function membershipReason(r: Raw): LinkReason | undefined {
  if (r.visibility === "HiddenMembership") return "hidden_membership";
  return "visibility" in r ? undefined : "visibility_unknown";
}

// ------------------------------------------------------------------ names of permissions
export interface ApiPermissionRow {
  resource_id: string;
  resource_app_id: string | null;
  permissions: { id: string; kind: "role" | "scope"; value: string | null; name: string | null }[];
}

/** The names of the given permissions of one API; null when the tenant does not have the API. */
export async function readApiPermissions(
  transport: GraphTransport,
  api: { id: string } | { appId: string },
  wanted: ReadonlySet<string>,
): Promise<ApiPermissionRow | null> {
  let r: Raw;
  try {
    r = await transport.readOne(apiDefinitionRequest(api));
  } catch (e) {
    if (e instanceof GraphApiError && e.status === 404) return null;
    throw e;
  }
  if (typeof r.id !== "string") return null;
  const named = (v: unknown, kind: "role" | "scope") =>
    (Array.isArray(v) ? (v as Raw[]) : []).flatMap((p) =>
      typeof p?.id === "string" && wanted.has(`${kind}:${p.id.toLowerCase()}`)
        ? [
            {
              id: p.id.toLowerCase(),
              kind,
              value: text(p.value, 300),
              name: text(kind === "role" ? p.displayName : p.adminConsentDisplayName, 1000),
            },
          ]
        : [],
    );
  return {
    resource_id: r.id.toLowerCase(),
    resource_app_id: text(r.appId, 100)?.toLowerCase() ?? null,
    permissions: [...named(r.appRoles, "role"), ...named(r.oauth2PermissionScopes, "scope")],
  };
}

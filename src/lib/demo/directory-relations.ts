import {
  DEFAULT_CREDENTIAL_ALERT_DAYS,
  type DirectoryObject,
  type DirectoryObjectType,
} from "@/lib/domain/directory";
import type { DirectoryChange, DirectoryChangeQuery } from "@/lib/domain/directory-changes";
import type {
  DirectoryCheck,
  DirectoryChecks,
  DirectoryFinding,
} from "@/lib/domain/directory-findings";
import { applicationOrigin, registrationOrigin } from "@/lib/domain/application-origin";
import type {
  ApplicationHit,
  AzureIdentity,
  RelatedObject,
  RelationKind,
  RelationQuery,
  RelationRows,
} from "@/lib/domain/directory-relations";
import { GRAPH_APPLICATION_ID, impactOf } from "@/lib/domain/high-impact-permissions";
import type { GraphConnection } from "@/lib/domain/types";

/** The database functions about owners, members, permissions and changes, in memory. */

const DAY = 86_400_000;

/** One row of `directory_links`. */
export interface DirectoryLink {
  id: string;
  clientId: string;
  connectionId: string;
  relation: RelationKind;
  objectType: DirectoryObjectType;
  objectId: string;
  key: string;
  targetType: string | null;
  targetId: string | null;
  details: {
    roleId?: string;
    resourceName?: string;
    grantedAt?: string;
    resourceAppId?: string;
    permissionId?: string;
    kind?: "role" | "scope";
    name?: string;
    issuer?: string;
    subject?: string;
    audiences?: string[];
  };
  firstSeenAt: string;
}

/** One permission an API publishes, as its enterprise application lists it. */
export interface ApiPermission {
  clientId: string;
  connectionId: string;
  resourceId: string;
  resourceAppId: string | null;
  permissionId: string;
  kind: "role" | "scope";
  value: string;
  displayName: string;
  readAt: string;
}

export interface DirectoryRelationsData {
  graphConnections: readonly GraphConnection[];
  directoryObjects: readonly DirectoryObject[];
  directoryLinks: readonly DirectoryLink[];
  directoryApiPermissions: readonly ApiPermission[];
  directoryChanges: readonly DirectoryChange[];
}

const TYPE_OF_TARGET: Record<string, DirectoryObjectType> = {
  user: "user",
  group: "group",
  application: "application",
  servicePrincipal: "service_principal",
};
const byText = (a: string | null | undefined, b: string | null | undefined) =>
  !a !== !b ? (a ? -1 : 1) : (a ?? "").toLowerCase().localeCompare((b ?? "").toLowerCase());

export function demoRelations<K extends RelationKind>(
  d: DirectoryRelationsData,
  q: RelationQuery<K>,
): RelationRows[K][] {
  const text = (q.search ?? "").trim().toLowerCase();
  const inside = (...v: (string | null | undefined)[]) =>
    !text || v.some((x) => x?.toLowerCase().includes(text));
  const objects = d.directoryObjects.filter((o) => o.connectionId === q.connectionId);
  const object = (type: DirectoryObjectType | undefined, id: string | null) =>
    objects.find((o) => o.type === type && o.objectId === id) ?? null;
  const links = d.directoryLinks.filter(
    (l) =>
      l.connectionId === q.connectionId &&
      l.relation === q.relation &&
      (!q.objectId || l.objectId === q.objectId) &&
      (!q.targetId || l.targetId === q.targetId),
  );
  let rows: unknown[];
  if (q.relation === "federated_credential")
    rows = links
      .filter((l) => inside(l.details.name, l.details.issuer, l.details.subject))
      .map((l) => ({
        id: l.id,
        name: l.details.name ?? null,
        issuer: l.details.issuer ?? null,
        subject: l.details.subject ?? null,
        audiences: l.details.audiences ?? null,
        firstSeenAt: l.firstSeenAt,
      }));
  else if (q.relation === "granted_permission" || q.relation === "requested_permission") {
    const granted = q.relation === "granted_permission";
    rows = links
      .map((l) => {
        const permissionId = (granted ? l.details.roleId : l.details.permissionId)!;
        const api = granted
          ? object("service_principal", l.targetId)
          : (objects.find(
              (o) => o.type === "service_principal" && o.appId === l.details.resourceAppId,
            ) ?? null);
        const kind = granted ? "role" : (l.details.kind ?? "role");
        const known = d.directoryApiPermissions.find(
          (p) =>
            p.connectionId === l.connectionId &&
            p.resourceId === api?.objectId &&
            p.kind === kind &&
            p.permissionId === permissionId,
        );
        const source = object(l.objectType, l.objectId);
        const principal =
          !granted && kind === "role"
            ? objects.find((o) => o.type === "service_principal" && o.appId === source?.appId)
            : undefined;
        const apiAppId = api?.appId ?? l.details.resourceAppId ?? null;
        return {
          id: l.id,
          kind,
          permissionId,
          permission: known?.value ?? null,
          permissionName: known?.displayName ?? null,
          apiId: api?.objectId ?? null,
          api: api?.displayName ?? l.details.resourceName ?? null,
          apiAppId,
          highImpact: kind === "role" ? impactOf(apiAppId, permissionId) : null,
          grantedAt: l.details.grantedAt ?? null,
          sourceId: l.objectId,
          sourceName: source?.displayName ?? null,
          granted:
            principal?.reads.granted_permission?.state === "complete"
              ? d.directoryLinks.some(
                  (x) =>
                    x.relation === "granted_permission" &&
                    x.connectionId === l.connectionId &&
                    x.objectId === principal.objectId &&
                    x.details.roleId === permissionId,
                )
              : null,
        };
      })
      .filter((p) => inside(p.permission, p.permissionName, p.api, p.sourceName))
      .sort(
        (a, b) =>
          (granted ? Number(!a.highImpact) - Number(!b.highImpact) : 0) ||
          byText(a.api, b.api) ||
          byText(a.permission, b.permission),
      );
  } else
    rows = links
      .map((l): RelatedObject => {
        const o = q.targetId
          ? object(l.objectType, l.objectId)
          : object(TYPE_OF_TARGET[l.targetType ?? ""], l.targetId);
        return {
          id: l.id,
          targetType: l.targetType,
          targetId: l.targetId,
          sourceType: l.objectType,
          sourceId: l.objectId,
          firstSeenAt: l.firstSeenAt,
          missingSince: null,
          object: o && {
            type: o.type,
            objectId: o.objectId,
            displayName: o.displayName,
            userPrincipalName: o.userPrincipalName,
            mail: o.mail,
            appId: o.appId,
            subType: o.subType,
            notReturnedSince: o.notReturnedSince,
          },
        };
      })
      .filter(
        (r) =>
          inside(r.object?.displayName, r.object?.userPrincipalName, r.object?.mail) ||
          r.targetId === text,
      )
      .sort((a, b) => byText(a.object?.displayName, b.object?.displayName));
  return rows as RelationRows[K][];
}

const isApplication = (
  o: DirectoryObject,
): o is DirectoryObject & { type: "application" | "service_principal" } =>
  o.type === "application" || o.type === "service_principal";

export function demoApplicationSearch(
  d: DirectoryRelationsData,
  search: string,
  limit: number,
): ApplicationHit[] {
  const text = search.trim().toLowerCase();
  if (text.length < 2) return [];
  const rank = (o: DirectoryObject) =>
    o.objectId === text || o.appId === text
      ? 0
      : o.displayName?.toLowerCase().startsWith(text)
        ? 1
        : 2;
  const connected = new Set(
    d.graphConnections.filter((c) => c.status !== "disabled").map((c) => c.id),
  );
  const order = ["tenant", "external", "unknown", "microsoft"];
  return d.directoryObjects
    .filter(isApplication)
    .filter(
      (o) =>
        !o.notReturnedSince &&
        connected.has(o.connectionId) &&
        (rank(o) < 2 || !!o.displayName?.toLowerCase().includes(text)),
    )
    .map((o) => ({
      id: o.id,
      connectionId: o.connectionId,
      clientId: o.clientId,
      type: o.type,
      objectId: o.objectId,
      appId: o.appId,
      displayName: o.displayName,
      origin: applicationOrigin(o) ?? ("unknown" as const),
      rank: rank(o),
    }))
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        order.indexOf(a.origin) - order.indexOf(b.origin) ||
        byText(a.displayName, b.displayName) ||
        a.type.localeCompare(b.type),
    )
    .slice(0, limit)
    .map(({ rank: _rank, ...hit }) => hit);
}

export function demoAzureIdentities(
  objects: readonly DirectoryObject[],
  clientId: string,
  resourceIds: readonly string[],
): AzureIdentity[] {
  const wanted = new Set(resourceIds.map((r) => r.toLowerCase()));
  return objects
    .filter(
      (o) =>
        o.clientId === clientId &&
        !!o.properties.azureResourceId &&
        wanted.has(o.properties.azureResourceId),
    )
    .map((o) => ({
      resourceId: o.properties.azureResourceId!,
      connectionId: o.connectionId,
      tenantId: o.tenantId,
      objectId: o.objectId,
      appId: o.appId,
      displayName: o.displayName,
      lastSeenAt: o.lastSeenAt,
      notReturnedSince: o.notReturnedSince,
    }));
}

/** Granted application permissions of Microsoft Graph with a high impact, per object. */
function impacts(d: DirectoryRelationsData, o: DirectoryObject) {
  return demoRelations(d, {
    connectionId: o.connectionId,
    relation: "granted_permission",
    objectId: o.objectId,
  }).filter((p) => p.highImpact);
}

/** Credentials of applications not registered in a directory of Microsoft, by application. */
function dueCredentials(
  objects: readonly DirectoryObject[],
  test: (end: number) => boolean,
): Map<string, { object: DirectoryObject; credentials: DirectoryObject["credentials"] }> {
  const out = new Map<
    string,
    { object: DirectoryObject; credentials: DirectoryObject["credentials"] }
  >();
  for (const o of [...objects].sort((a, b) => a.type.localeCompare(b.type))) {
    if (o.notReturnedSince || !isApplication(o) || registrationOrigin(o) === "microsoft") continue;
    const due = o.credentials.filter(
      (c) => !c.renewedByMicrosoft && !!c.endAt && test(Date.parse(c.endAt)),
    );
    if (!due.length) continue;
    const key = `${o.connectionId}|${o.appId ?? o.objectId}`;
    const entry = out.get(key) ?? { object: o, credentials: [] };
    entry.credentials = [...entry.credentials, ...due].sort((a, b) =>
      a.endAt!.localeCompare(b.endAt!),
    );
    out.set(key, entry);
  }
  return out;
}

const dueTest = (check: "expired" | "expiring", now: number, alertDays: number) => (end: number) =>
  check === "expired" ? end <= now : end > now && end <= now + alertDays * DAY;

export function demoChecks(
  d: DirectoryRelationsData,
  connections: readonly GraphConnection[],
  now: number,
  alertDays = DEFAULT_CREDENTIAL_ALERT_DAYS,
): Map<string, DirectoryChecks> {
  return new Map(
    connections.map((c) => {
      const mine = d.directoryObjects.filter((o) => o.connectionId === c.id && !o.notReturnedSince);
      const apps = mine.filter((o) => o.type === "application");
      const principals = mine.filter((o) => o.type === "service_principal");
      const groups = mine.filter((o) => o.type === "group");
      const origin = (x: string) => principals.filter((o) => applicationOrigin(o) === x).length;
      const owners = apps.filter((o) => o.reads.application_owner?.state === "complete");
      const high = principals.filter((o) => impacts(d, o).length);
      const own = principals.filter((o) => registrationOrigin(o) !== "microsoft");
      const microsoft = high.filter((o) => registrationOrigin(o) === "microsoft").length;
      return [
        c.id,
        {
          applications: apps.length,
          ownersRead: owners.length,
          noOwner: owners.filter((o) => o.reads.application_owner!.links === 0).length,
          oneOwner: owners.filter((o) => o.reads.application_owner!.links === 1).length,
          federatedRead: apps.filter((o) => o.reads.federated_credential?.state === "complete")
            .length,
          federated: apps.filter(
            (o) =>
              o.reads.federated_credential?.state === "complete" &&
              o.reads.federated_credential.links > 0,
          ).length,
          servicePrincipals: principals.length,
          originTenant: origin("tenant"),
          originMicrosoft: origin("microsoft"),
          originExternal: origin("external"),
          originUnknown: origin("unknown"),
          managedIdentities: principals.filter((o) => o.subType === "ManagedIdentity").length,
          grantsOf: own.length,
          grantsRead: own.filter((o) => o.reads.granted_permission?.state === "complete").length,
          highImpact: high.length - microsoft,
          highImpactMicrosoft: microsoft,
          expired: dueCredentials(mine, dueTest("expired", now, alertDays)).size,
          expiring: dueCredentials(mine, dueTest("expiring", now, alertDays)).size,
          groups: groups.length,
          membersRead: groups.filter((o) => o.reads.group_member?.state === "complete").length,
          membersPartial: groups.filter((o) => o.reads.group_member?.state === "partial").length,
        },
      ];
    }),
  );
}

export function demoFindings(
  d: DirectoryRelationsData,
  q: { check: DirectoryCheck; clientId?: string | null; connectionId?: string | null },
  now: number,
  alertDays = DEFAULT_CREDENTIAL_ALERT_DAYS,
): DirectoryFinding[] {
  const connected = new Set(
    d.graphConnections
      .filter(
        (c) =>
          c.status !== "disabled" &&
          (!q.clientId || c.clientId === q.clientId) &&
          (!q.connectionId || c.id === q.connectionId),
      )
      .map((c) => c.id),
  );
  const mine = d.directoryObjects.filter(
    (o) => connected.has(o.connectionId) && !o.notReturnedSince,
  );
  const row = (o: DirectoryObject, more: Partial<DirectoryFinding>): DirectoryFinding => ({
    id: `${o.connectionId}:${o.type}:${o.objectId}`,
    check: q.check,
    clientId: o.clientId,
    connectionId: o.connectionId,
    type: o.type === "service_principal" ? "service_principal" : "application",
    objectId: o.objectId,
    appId: o.appId,
    displayName: o.displayName,
    at: null,
    observedAt: null,
    credentials: [],
    permissions: [],
    lastOwnerRemovedAt: null,
    ...more,
  });
  const byName = (a: DirectoryFinding, b: DirectoryFinding) => byText(a.displayName, b.displayName);
  if (q.check === "expired" || q.check === "expiring")
    return [...dueCredentials(mine, dueTest(q.check, now, alertDays)).values()]
      .map(({ object, credentials }) =>
        row(object, {
          at: credentials[0]!.endAt,
          observedAt: object.lastSeenAt,
          credentials: credentials.map((c) => ({
            kind: c.kind,
            keyId: c.keyId,
            displayName: c.displayName,
            endAt: c.endAt!,
          })),
        }),
      )
      .sort((a, b) => a.at!.localeCompare(b.at!) || byName(a, b));
  if (q.check === "no_owner")
    return mine
      .filter(
        (o) =>
          o.type === "application" &&
          o.reads.application_owner?.state === "complete" &&
          o.reads.application_owner.links === 0,
      )
      .map((o) =>
        row(o, {
          at: o.reads.application_owner!.readAt,
          observedAt: o.reads.application_owner!.readAt,
          lastOwnerRemovedAt:
            d.directoryChanges.find(
              (c) =>
                c.connectionId === o.connectionId &&
                c.objectId === o.objectId &&
                c.area === "owner" &&
                c.details.left === 0,
            )?.detectedAt ?? null,
        }),
      )
      .sort(byName);
  return mine
    .filter((o) => o.type === "service_principal" && registrationOrigin(o) !== "microsoft")
    .flatMap((o) => {
      const high = impacts(d, o);
      return high.length
        ? [
            row(o, {
              at:
                high
                  .map((p) => p.grantedAt)
                  .filter((x): x is string => !!x)
                  .sort()
                  .at(-1) ?? null,
              observedAt: o.reads.granted_permission?.readAt ?? null,
              permissions: high.map((p) => ({
                permission: p.permission ?? p.permissionId,
                reason: p.highImpact!,
                grantedAt: p.grantedAt,
              })),
            }),
          ]
        : [];
    })
    .sort(byName);
}

export function demoDirectoryChanges(
  changes: readonly DirectoryChange[],
  q: DirectoryChangeQuery,
): DirectoryChange[] {
  const text = (q.search ?? "").trim().toLowerCase();
  return [...changes]
    .sort((a, b) => b.detectedAt.localeCompare(a.detectedAt) || a.id.localeCompare(b.id))
    .filter(
      (c) =>
        (!q.clientId || c.clientId === q.clientId) &&
        (!q.connectionId || c.connectionId === q.connectionId) &&
        (!q.area || c.area === q.area) &&
        (!q.action || c.action === q.action) &&
        (!q.objectId || c.objectId === q.objectId) &&
        (!q.highImpact || c.highImpact) &&
        (!q.from || c.detectedAt.slice(0, 10) >= q.from) &&
        (!q.to || c.detectedAt.slice(0, 10) <= q.to) &&
        (!text ||
          [c.objectName, c.objectId, c.targetId, c.details.permission, c.details.name].some((v) =>
            v?.toLowerCase().includes(text),
          )),
    );
}

export { GRAPH_APPLICATION_ID };

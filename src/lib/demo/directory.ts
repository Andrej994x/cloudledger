import {
  DEFAULT_CREDENTIAL_ALERT_DAYS,
  type CredentialAlert,
  type DirectoryCounts,
  type DirectoryCredential,
  type DirectoryName,
  type DirectoryObject,
  type DirectoryObjectType,
  type DirectoryQuery,
} from "@/lib/domain/directory";
import type { GraphConnection, SyncJob } from "@/lib/domain/types";
import { stableUuid } from "./prng";

/**
 * Synthetic Microsoft Entra directories for the demo: invented people of the reserved
 * `.example` domains. One client has two directories, one has a refused list and a directory that
 * is not connected, one has none, so that every state of the Identity module can be seen without
 * any call to Microsoft.
 */

const DAY = 86_400_000;

interface TenantSpec {
  key: string;
  clientId: string;
  tenantId: string;
  tenantName: string;
  /** Name of the connection; by default the first word of the tenant name. */
  connectionName?: string;
  domain: string;
  /** [object id seed, given name, surname]; seeds match the demo's Azure role assignments. */
  people: [string, string, string][];
  groups: { seed: string; name: string; kind: "security" | "microsoft365"; description?: string }[];
  apps: {
    name: string;
    /** Seed of the enterprise application's object id; null for an app registration alone. */
    principal: string | null;
    registration: boolean;
    type?: string;
    /** Days until the end date; null: Microsoft returned no end date. */
    credentials: ["secret" | "certificate", string | null, number | null][];
  }[];
  groupsRefused?: boolean;
  /** Accounts of a customer directory: Microsoft's basic profile carries no email address. */
  customers?: [string, string][];
}

/** The second directory of the first client: a customer directory (External ID). */
function northstarCustomers(clientId: string): TenantSpec {
  return {
    key: "northstar-customers",
    clientId,
    tenantId: stableUuid("tenant:northstar-customers"),
    tenantName: "Northstar Customers",
    connectionName: "Northstar Customers",
    domain: "northstar-customers.example",
    // The same person and address as in the first directory: another account, never merged.
    people: [["nsc-admin", "Mara", "Keller"]],
    customers: [
      ["nsc-1", "Paul Winkler"],
      ["nsc-2", "Ines Carvalho"],
      ["nsc-3", "Omar Haddad"],
      ["nsc-4", "Greta Sorensen"],
    ],
    groups: [{ seed: "nsc-group-pilot", name: "Portal pilot customers", kind: "security" }],
    apps: [
      {
        name: "Customer portal sign-in",
        principal: "nsc-sp-portal",
        registration: true,
        credentials: [["secret", "portal", 210]],
      },
    ],
  };
}

function northstar(clientId: string, tenantId: string): TenantSpec {
  const rbac = (i: number) => `principal:${clientId}:${i}`;
  return {
    key: "northstar",
    clientId,
    tenantId,
    tenantName: "Northstar Technologies GmbH",
    domain: "northstar.example",
    people: [
      [rbac(0), "Mara", "Keller"],
      ["ns-user-1", "Jonas", "Brandt"],
      ["ns-user-2", "Aylin", "Demir"],
      ["ns-user-3", "Tobias", "Vogel"],
      ["ns-user-4", "Clara", "Neumann"],
      ["ns-user-5", "Felix", "Hartmann"],
      ["ns-user-6", "Sofia", "Lindner"],
      ["ns-user-7", "David", "Okafor"],
      ["ns-user-8", "Hanna", "Weiss"],
      ["ns-user-9", "Milan", "Horvat"],
      ["ns-user-10", "Ines", "Moreau"],
      ["ns-user-11", "Paul", "Schuster"],
    ],
    groups: [
      {
        seed: rbac(1),
        name: "Platform engineers",
        kind: "security",
        description: "Azure platform",
      },
      { seed: "ns-group-1", name: "Data platform readers", kind: "security" },
      { seed: "ns-group-2", name: "All employees", kind: "microsoft365" },
      { seed: "ns-group-3", name: "Customer portal", kind: "microsoft365", description: "Project" },
      { seed: "ns-group-4", name: "Finance", kind: "security" },
    ],
    apps: [
      {
        name: "northstar-deploy-pipeline",
        principal: rbac(2),
        registration: true,
        credentials: [
          ["secret", "pipeline 2026", 5],
          ["secret", "pipeline 2025", -11],
        ],
      },
      {
        name: "Customer portal API",
        principal: "ns-sp-portal",
        registration: true,
        credentials: [["certificate", "CN=portal-api.northstar.example", 24]],
      },
      {
        name: "Reporting export",
        principal: "ns-sp-report",
        registration: true,
        credentials: [["secret", "export job", 210]],
      },
      {
        name: "Legacy intranet",
        principal: "ns-sp-intranet",
        registration: true,
        credentials: [["secret", null, null]],
      },
      { name: "Travel booking", principal: "ns-sp-travel", registration: true, credentials: [] },
      {
        name: "id-portal-api",
        principal: rbac(3),
        registration: false,
        type: "ManagedIdentity",
        credentials: [["certificate", null, 38]],
      },
      {
        name: "Expense management (vendor)",
        principal: "ns-sp-expense",
        registration: false,
        credentials: [["certificate", "Single sign-on", 330]],
      },
    ],
  };
}

function meridian(clientId: string, tenantId: string): TenantSpec {
  const rbac = (i: number) => `principal:${clientId}:${i}`;
  return {
    key: "meridian",
    clientId,
    tenantId,
    tenantName: "Meridian Commerce AG",
    domain: "meridian-commerce.example",
    // The groups list is refused, so the role assignment of a group keeps its id.
    groupsRefused: true,
    people: [
      [rbac(0), "Luca", "Bianchi"],
      ["mc-user-1", "Nora", "Aebi"],
      ["mc-user-2", "Samuel", "Frei"],
      ["mc-user-3", "Elif", "Kaya"],
      ["mc-user-4", "Marc", "Dubois"],
      ["mc-user-5", "Leonie", "Graf"],
    ],
    groups: [],
    apps: [
      {
        name: "storefront-release",
        principal: rbac(2),
        registration: true,
        credentials: [["secret", "release", 96]],
      },
      {
        name: "Order import",
        principal: "mc-sp-import",
        registration: true,
        credentials: [["secret", "import 2025", -3]],
      },
      // The second service principal of the role assignments is not in this directory.
    ],
  };
}

export interface DemoDirectory {
  graphConnections: GraphConnection[];
  directoryObjects: DirectoryObject[];
  directoryJobs: SyncJob[];
}

export function generateDirectory(
  now: Date,
  clientOf: (key: string) => { id: string; tenantId: string },
): DemoDirectory {
  const at = (days: number, hours = 0) =>
    new Date(now.getTime() + days * DAY - hours * 3_600_000).toISOString();
  const specs = [
    northstar(clientOf("northstar").id, clientOf("northstar").tenantId),
    northstarCustomers(clientOf("northstar").id),
    meridian(clientOf("meridian").id, clientOf("meridian").tenantId),
  ];
  const out: DemoDirectory = { graphConnections: [], directoryObjects: [], directoryJobs: [] };
  for (const s of specs) {
    const connectionId = stableUuid(`graph-connection:${s.key}`);
    const readAt = at(0, 2);
    const firstSeenAt = at(-40);
    const object = (
      type: DirectoryObjectType,
      seed: string,
      fields: Partial<DirectoryObject>,
    ): DirectoryObject => ({
      id: stableUuid(`directory:${s.key}:${type}:${seed}`),
      clientId: s.clientId,
      connectionId,
      tenantId: s.tenantId,
      type,
      objectId: stableUuid(seed),
      displayName: null,
      userPrincipalName: null,
      mail: null,
      appId: null,
      subType: null,
      properties: {},
      firstSeenAt,
      lastSeenAt: readAt,
      notReturnedSince: null,
      credentials: [],
      ...fields,
    });
    const objects: DirectoryObject[] = [];
    for (const [seed, given, surname] of s.people) {
      const upn = `${given[0]}.${surname}@${s.domain}`.toLowerCase();
      objects.push(
        object("user", seed, {
          displayName: `${given} ${surname}`,
          userPrincipalName: upn,
          mail: upn,
          properties: { givenName: given, surname },
        }),
      );
    }
    for (const [seed, displayName] of s.customers ?? [])
      objects.push(
        object("user", seed, {
          displayName,
          userPrincipalName: `${stableUuid(seed)}@${s.domain}`,
          properties: { givenName: null, surname: null },
        }),
      );
    for (const g of s.groups)
      objects.push(
        object("group", g.seed, {
          displayName: g.name,
          mail:
            g.kind === "microsoft365"
              ? `${g.name.toLowerCase().replaceAll(" ", "-")}@${s.domain}`
              : null,
          properties: {
            description: g.description ?? null,
            groupTypes: g.kind === "microsoft365" ? ["Unified"] : [],
            securityEnabled: g.kind === "security",
            mailEnabled: g.kind === "microsoft365",
          },
        }),
      );
    for (const a of s.apps) {
      const appId = stableUuid(`app-id:${s.key}:${a.name}`);
      const credentials = a.credentials.map(
        ([kind, displayName, days], i): DirectoryCredential => ({
          kind,
          keyId: stableUuid(`key:${s.key}:${a.name}:${i}`),
          displayName,
          usage: kind === "certificate" ? (a.registration ? "Verify" : "Sign, Verify") : null,
          startAt: at((days ?? 0) - 365),
          endAt: days === null ? null : at(days),
          renewedByMicrosoft: a.type === "ManagedIdentity",
          notReturnedSince: null,
        }),
      );
      const returned = { secretsReturned: true, certificatesReturned: true };
      if (a.registration)
        objects.push(
          object("application", `app:${s.key}:${a.name}`, {
            displayName: a.name,
            appId,
            properties: {
              createdDateTime: at(-400),
              signInAudience: "AzureADMyOrg",
              ...returned,
            },
            credentials,
          }),
        );
      if (a.principal)
        objects.push(
          object("service_principal", a.principal, {
            displayName: a.name,
            appId,
            subType: a.type ?? "Application",
            properties: {
              accountEnabled: true,
              appOwnerOrganizationId:
                a.registration || a.type === "ManagedIdentity"
                  ? s.tenantId
                  : stableUuid("tenant:vendor"),
              ...returned,
            },
            credentials: a.registration ? [] : credentials,
          }),
        );
    }
    if (s.key === "northstar")
      objects.push(
        object("user", "ns-user-left", {
          displayName: "Rosa Winter",
          userPrincipalName: `r.winter@${s.domain}`,
          mail: `r.winter@${s.domain}`,
          properties: { givenName: "Rosa", surname: "Winter" },
          lastSeenAt: at(-6, 2),
          notReturnedSince: at(-5, 2),
        }),
      );
    out.directoryObjects.push(...objects);

    const ok = { status: "available" as const, checkedAt: readAt, lastCompleteAt: readAt };
    out.graphConnections.push({
      id: connectionId,
      clientId: s.clientId,
      provider: "microsoft_graph",
      displayName: s.connectionName ?? `${s.tenantName.split(" ")[0]} Entra ID`,
      authMethod: "synthetic",
      externalTenantId: s.tenantId,
      externalTenantName: s.tenantName,
      applicationId: null,
      status: s.groupsRefused ? "degraded" : "active",
      statusMessage: s.groupsRefused ? "No permission: groups" : null,
      capabilities: {
        directory_users: ok,
        directory_groups: s.groupsRefused
          ? {
              status: "missing_permission",
              checkedAt: readAt,
              message:
                "Microsoft Graph refused access (HTTP 403 Authorization_RequestDenied). Needed: Group.ReadBasic.All as an application permission with admin consent.",
            }
          : ok,
        directory_applications: ok,
        directory_service_principals: ok,
      },
      isSynthetic: true,
      credentialExpiresAt: null,
      lastValidatedAt: at(-40),
      lastSyncAt: readAt,
      lastSuccessfulSyncAt: readAt,
      createdAt: at(-40),
      permissionCheck: {
        result: "read_only",
        checkedAt: readAt,
        write: [],
        extraRead: s.groupsRefused ? ["User.Read.All"] : [],
        unclear: [],
        missing: s.groupsRefused ? ["Group.ReadBasic.All"] : [],
      },
      disconnectedAt: null,
    });

    const count = (type: DirectoryObjectType) =>
      objects.filter((o) => o.type === type && !o.notReturnedSince).length;
    for (const [i, hours] of [2, 26, 50].entries()) {
      const finished = at(0, hours);
      out.directoryJobs.push({
        id: stableUuid(`graph-sync:${s.key}:${i}`),
        clientId: s.clientId,
        connectionId,
        kind: "identity",
        trigger: "scheduled",
        status: s.groupsRefused ? "partial" : "succeeded",
        attempts: 1,
        progress: 100,
        stage: "completed",
        capabilityResults: {
          directory_users: { status: "succeeded", count: count("user") },
          directory_groups: s.groupsRefused
            ? { status: "failed", message: "HTTP 403 Authorization_RequestDenied reading groups." }
            : { status: "succeeded", count: count("group") },
          directory_applications: { status: "succeeded", count: count("application") },
          directory_service_principals: { status: "succeeded", count: count("service_principal") },
        },
        stats: {},
        errorSummary: s.groupsRefused ? "No permission: groups" : null,
        createdAt: new Date(Date.parse(finished) - 90_000).toISOString(),
        runAfter: new Date(Date.parse(finished) - 90_000).toISOString(),
        retryCapabilities: null,
        startedAt: new Date(Date.parse(finished) - 60_000).toISOString(),
        finishedAt: finished,
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------- the database functions, in memory

export function demoDirectoryCounts(
  connections: readonly GraphConnection[],
  objects: readonly DirectoryObject[],
): Map<string, DirectoryCounts> {
  return new Map(
    connections.map((c) => {
      const n = (type: DirectoryObjectType) =>
        objects.filter((o) => o.connectionId === c.id && o.type === type && !o.notReturnedSince)
          .length;
      return [
        c.id,
        {
          user: n("user"),
          group: n("group"),
          application: n("application"),
          service_principal: n("service_principal"),
        },
      ];
    }),
  );
}

/** The rules of `directory_search`. */
export function demoDirectorySearch(
  objects: readonly DirectoryObject[],
  q: DirectoryQuery,
  now: number,
  alertDays = DEFAULT_CREDENTIAL_ALERT_DAYS,
): DirectoryObject[] {
  const text = (q.search ?? "").trim().toLowerCase();
  const filter = q.filter ?? "returned";
  const has = (o: DirectoryObject, test: (end: number) => boolean) =>
    o.credentials.some((c) => !c.renewedByMicrosoft && !!c.endAt && test(Date.parse(c.endAt)));
  const matches = (o: DirectoryObject): boolean => {
    switch (filter) {
      case "security":
        return o.properties.securityEnabled === true;
      case "microsoft365":
        return !!o.properties.groupTypes?.includes("Unified");
      case "managed_identity":
        return o.subType === "ManagedIdentity";
      case "registered_here":
        return o.properties.appOwnerOrganizationId?.toLowerCase() === o.tenantId.toLowerCase();
      case "no_credentials":
        return (
          !!o.properties.secretsReturned &&
          !!o.properties.certificatesReturned &&
          !o.credentials.length
        );
      case "credentials_not_returned":
        return !(o.properties.secretsReturned && o.properties.certificatesReturned);
      case "expired":
        return has(o, (end) => end <= now);
      case "expiring":
        return has(o, (end) => end > now && end <= now + alertDays * DAY);
      case "no_end_date":
        return o.credentials.some((c) => c.endAt === null);
      default:
        return true;
    }
  };
  return objects
    .filter(
      (o) =>
        o.connectionId === q.connectionId &&
        o.type === q.type &&
        (filter === "not_returned") === (o.notReturnedSince !== null) &&
        (!text ||
          [o.displayName, o.userPrincipalName, o.mail].some((v) =>
            v?.toLowerCase().includes(text),
          ) ||
          o.objectId === text ||
          o.appId === text) &&
        matches(o),
    )
    .sort(
      (a, b) =>
        (a.displayName ?? "￿").toLowerCase().localeCompare((b.displayName ?? "￿").toLowerCase()) ||
        a.objectId.localeCompare(b.objectId),
    );
}

/** The rules of `directory_credential_alerts`: one entry per application. */
export function demoCredentialAlerts(
  objects: readonly DirectoryObject[],
  now: number,
  alertDays = DEFAULT_CREDENTIAL_ALERT_DAYS,
): CredentialAlert[] {
  const apps = new Map<string, CredentialAlert>();
  const appTypes = [...objects].sort((a, b) => a.type.localeCompare(b.type));
  for (const o of appTypes) {
    if (o.notReturnedSince || (o.type !== "application" && o.type !== "service_principal"))
      continue;
    const type = o.type;
    const due = o.credentials.filter(
      (c) =>
        !c.renewedByMicrosoft &&
        !!c.endAt &&
        Math.abs(Date.parse(c.endAt) - now) <= alertDays * DAY,
    );
    if (!due.length) continue;
    const appKey = o.appId ?? o.objectId;
    const key = `${o.connectionId}|${appKey}`;
    const entry = apps.get(key) ?? {
      connectionId: o.connectionId,
      clientId: o.clientId,
      appKey,
      appId: o.appId,
      displayName: o.displayName,
      type,
      objectId: o.objectId,
      firstEndAt: due[0]!.endAt!,
      lastSeenAt: o.lastSeenAt,
      credentials: [],
    };
    entry.credentials.push(
      ...due.map((c) => ({
        type,
        kind: c.kind,
        keyId: c.keyId,
        displayName: c.displayName,
        endAt: c.endAt!,
        confirmed:
          (c.kind === "secret"
            ? o.properties.secretsReturned
            : o.properties.certificatesReturned) === true,
      })),
    );
    entry.credentials.sort((a, b) => a.endAt.localeCompare(b.endAt));
    entry.firstEndAt = entry.credentials[0]!.endAt;
    apps.set(key, entry);
  }
  return [...apps.values()].sort((a, b) => a.firstEndAt.localeCompare(b.firstEndAt));
}

/** The rules of `directory_names`. */
export function demoDirectoryNames(
  objects: readonly DirectoryObject[],
  clientId: string,
  objectIds: readonly string[],
): DirectoryName[] {
  const wanted = new Set(objectIds.map((x) => x.toLowerCase()));
  return objects
    .filter((o) => o.clientId === clientId && o.type !== "application" && wanted.has(o.objectId))
    .map((o) => ({
      connectionId: o.connectionId,
      tenantId: o.tenantId,
      type: o.type,
      objectId: o.objectId,
      displayName: o.displayName,
      userPrincipalName: o.userPrincipalName,
      subType: o.subType,
      lastSeenAt: o.lastSeenAt,
      notReturnedSince: o.notReturnedSince,
    }));
}

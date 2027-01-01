import { applicationOrigin } from "@/lib/domain/application-origin";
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
import type { DirectoryChange } from "@/lib/domain/directory-changes";
import {
  MICROSOFT_TENANTS,
  type ObjectRead,
  type ObjectReads,
} from "@/lib/domain/directory-relations";
import {
  GRAPH_APPLICATION_ID,
  HIGH_IMPACT_PERMISSIONS,
} from "@/lib/domain/high-impact-permissions";
import type { GraphConnection, SyncJob } from "@/lib/domain/types";
import type { ApiPermission, DirectoryLink } from "./directory-relations";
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
  groups: {
    seed: string;
    name: string;
    kind: "security" | "microsoft365";
    description?: string;
    /** Seeds of users, groups ("group:…") and enterprise applications ("app:…"). */
    members?: string[];
    /** The group hides its members, so nothing is known about them. */
    hidden?: boolean;
  }[];
  apps: {
    name: string;
    /** Seed of the enterprise application's object id; null for an app registration alone. */
    principal: string | null;
    registration: boolean;
    type?: string;
    /** Days until the end date; null: Microsoft returned no end date. */
    credentials: ["secret" | "certificate", string | null, number | null][];
    /** Seeds of the owning users; an empty list was confirmed by a complete read. */
    owners?: string[];
    /** Microsoft Graph permissions the registration asks for. */
    requests?: PermissionName[];
    /** Application permissions granted to the enterprise application, with their age in days. */
    grants?: [PermissionName, number][];
    federated?: { name: string; issuer: string; subject: string }[];
    /** Name of the Azure resource of a managed identity. */
    azureIdentity?: string;
  }[];
  groupsRefused?: boolean;
  /** Accounts of a customer directory: Microsoft's basic profile carries no email address. */
  customers?: [string, string][];
}

/** Microsoft's published ids and names of the permissions used below. */
const PERMISSIONS = {
  "User.Read": ["scope", "e1fe6dd8-ba31-4d61-89e7-88639da4683d", "Sign in and read user profile"],
  "User.Read.All": [
    "role",
    "df021288-bdef-4463-88db-98f22de89214",
    "Read all users' full profiles",
  ],
  "Reports.Read.All": ["role", "230c1aed-a721-4c5d-9cb4-a90514e508ef", "Read all usage reports"],
  "Mail.Read": ["role", "810c84a8-4a9e-49e6-bf7d-12d183f40d01", "Read mail in all mailboxes"],
  "Application.ReadWrite.All": [
    "role",
    "1bfefb4e-e0b5-418b-a88f-73c46d2cc8e9",
    "Read and write all applications",
  ],
} as const;
type PermissionName = keyof typeof PERMISSIONS;
const HIGH_IMPACT = new Set(HIGH_IMPACT_PERMISSIONS.map(([id]) => id));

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
    groups: [
      {
        seed: "nsc-group-pilot",
        name: "Portal pilot customers",
        kind: "security",
        members: ["nsc-1", "nsc-2", "nsc-3"],
      },
    ],
    apps: [
      {
        name: "Customer portal sign-in",
        principal: "nsc-sp-portal",
        registration: true,
        credentials: [["secret", "portal", 210]],
        owners: ["nsc-admin"],
        requests: ["User.Read"],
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
        members: [rbac(0), "ns-user-1", "ns-user-3", `app:${rbac(2)}`],
      },
      {
        seed: "ns-group-1",
        name: "Data platform readers",
        kind: "security",
        members: [`group:${rbac(1)}`, "ns-user-4"],
      },
      {
        seed: "ns-group-2",
        name: "All employees",
        kind: "microsoft365",
        members: [rbac(0), ...Array.from({ length: 11 }, (_, i) => `ns-user-${i + 1}`)],
      },
      {
        seed: "ns-group-3",
        name: "Customer portal",
        kind: "microsoft365",
        description: "Project",
        hidden: true,
      },
      { seed: "ns-group-4", name: "Finance", kind: "security", members: [] },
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
        owners: ["ns-user-1", "ns-user-3"],
        requests: ["Application.ReadWrite.All"],
        grants: [["Application.ReadWrite.All", 12]],
        federated: [
          {
            name: "production deployments",
            issuer: "https://pipelines.example",
            subject: "repo:northstar-example/platform:environment:production",
          },
        ],
      },
      {
        name: "Customer portal API",
        principal: "ns-sp-portal",
        registration: true,
        credentials: [["certificate", "CN=portal-api.northstar.example", 24]],
        owners: [rbac(0), "ns-user-2"],
        requests: ["User.Read"],
      },
      {
        name: "Reporting export",
        principal: "ns-sp-report",
        registration: true,
        credentials: [["secret", "export job", 210]],
        owners: [],
        requests: ["Reports.Read.All", "Mail.Read"],
        grants: [["Reports.Read.All", 300]],
      },
      {
        name: "Legacy intranet",
        principal: "ns-sp-intranet",
        registration: true,
        credentials: [["secret", null, null]],
        owners: ["ns-user-8"],
      },
      {
        name: "Travel booking",
        principal: "ns-sp-travel",
        registration: true,
        credentials: [],
        owners: ["ns-user-5"],
      },
      {
        name: "id-portal-api",
        principal: rbac(3),
        registration: false,
        type: "ManagedIdentity",
        credentials: [["certificate", null, 38]],
        azureIdentity: "id-portal-api",
      },
      {
        name: "Expense management (vendor)",
        principal: "ns-sp-expense",
        registration: false,
        credentials: [["certificate", "Single sign-on", 330]],
        owners: ["ns-user-5"],
        grants: [["User.Read.All", 210]],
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
        owners: [rbac(0), "mc-user-1"],
        requests: ["User.Read"],
      },
      {
        name: "Order import",
        principal: "mc-sp-import",
        registration: true,
        credentials: [["secret", "import 2025", -3]],
        owners: ["mc-user-4"],
      },
      // The second service principal of the role assignments is not in this directory.
    ],
  };
}

export interface DemoDirectory {
  graphConnections: GraphConnection[];
  directoryObjects: DirectoryObject[];
  directoryLinks: DirectoryLink[];
  directoryApiPermissions: ApiPermission[];
  directoryChanges: DirectoryChange[];
  directoryJobs: SyncJob[];
}

export function generateDirectory(
  now: Date,
  clientOf: (key: string) => { id: string; tenantId: string },
  /** Azure resource id of a managed identity of the inventory, by name. */
  azureIdentityId: (name: string) => string | null = () => null,
): DemoDirectory {
  const at = (days: number, hours = 0) =>
    new Date(now.getTime() + days * DAY - hours * 3_600_000).toISOString();
  const specs = [
    northstar(clientOf("northstar").id, clientOf("northstar").tenantId),
    northstarCustomers(clientOf("northstar").id),
    meridian(clientOf("meridian").id, clientOf("meridian").tenantId),
  ];
  const out: DemoDirectory = {
    graphConnections: [],
    directoryObjects: [],
    directoryLinks: [],
    directoryApiPermissions: [],
    directoryChanges: [],
    directoryJobs: [],
  };
  for (const s of specs) {
    const connectionId = stableUuid(`graph-connection:${s.key}`);
    const readAt = at(0, 2);
    const firstSeenAt = at(-40);
    const object = (
      type: DirectoryObjectType,
      seed: string,
      fields: Partial<DirectoryObject>,
    ): DirectoryObject => {
      const o: DirectoryObject = {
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
        origin: null,
        reads: {},
        highImpact: [],
        ...fields,
      };
      return { ...o, origin: applicationOrigin(o) };
    };
    const read = (links: number, more: Partial<ObjectRead> = {}): ObjectRead => ({
      state: "complete",
      reason: null,
      links,
      readAt,
      checkedAt: readAt,
      ...more,
    });
    const link = (
      relation: DirectoryLink["relation"],
      objectType: DirectoryObjectType,
      objectId: string,
      key: string,
      more: Partial<DirectoryLink>,
    ) =>
      out.directoryLinks.push({
        id: stableUuid(`link:${s.key}:${relation}:${objectId}:${key}`),
        clientId: s.clientId,
        connectionId,
        relation,
        objectType,
        objectId,
        key,
        targetType: null,
        targetId: null,
        details: {},
        firstSeenAt,
        ...more,
      });
    const graphApi = `api:${s.key}:graph`;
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
    for (const g of s.groups) {
      for (const m of g.members ?? []) {
        const [kind, seed] = m.startsWith("group:")
          ? ["group", m.slice(6)]
          : m.startsWith("app:")
            ? ["servicePrincipal", m.slice(4)]
            : ["user", m];
        link("group_member", "group", stableUuid(g.seed), stableUuid(seed!), {
          targetType: kind,
          targetId: stableUuid(seed!),
        });
      }
      objects.push(
        object("group", g.seed, {
          reads: {
            group_member: g.hidden
              ? read(0, { state: "partial", reason: "hidden_membership" })
              : read(g.members?.length ?? 0),
          },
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
    }
    objects.push(
      object("service_principal", graphApi, {
        displayName: "Microsoft Graph",
        appId: GRAPH_APPLICATION_ID,
        subType: "Application",
        properties: {
          accountEnabled: true,
          appOwnerOrganizationId: MICROSOFT_TENANTS[0]!,
          secretsReturned: true,
          certificatesReturned: true,
        },
        reads: { service_principal_owner: read(0), granted_permission: read(0) },
      }),
    );
    for (const [value, [kind, permissionId, displayName]] of Object.entries(PERMISSIONS))
      out.directoryApiPermissions.push({
        clientId: s.clientId,
        connectionId,
        resourceId: stableUuid(graphApi),
        resourceAppId: GRAPH_APPLICATION_ID,
        permissionId,
        kind,
        value,
        displayName,
        readAt,
      });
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
      const applicationId = stableUuid(`app:${s.key}:${a.name}`);
      const principalId = a.principal && stableUuid(a.principal);
      for (const seed of a.owners ?? []) {
        const target = { targetType: "user", targetId: stableUuid(seed) };
        if (a.registration)
          link("application_owner", "application", applicationId, target.targetId, target);
        if (principalId)
          link(
            "service_principal_owner",
            "service_principal",
            principalId,
            target.targetId,
            target,
          );
      }
      for (const name of a.requests ?? []) {
        const [kind, permissionId] = PERMISSIONS[name];
        link(
          "requested_permission",
          "application",
          applicationId,
          `${GRAPH_APPLICATION_ID}:${kind}:${permissionId}`,
          { details: { resourceAppId: GRAPH_APPLICATION_ID, permissionId, kind } },
        );
      }
      for (const [name, days] of a.grants ?? [])
        if (principalId)
          link(
            "granted_permission",
            "service_principal",
            principalId,
            `${stableUuid(graphApi)}:${PERMISSIONS[name][1]}`,
            {
              targetType: "servicePrincipal",
              targetId: stableUuid(graphApi),
              details: {
                roleId: PERMISSIONS[name][1],
                resourceName: "Microsoft Graph",
                grantedAt: at(-days),
              },
            },
          );
      for (const f of a.federated ?? [])
        link("federated_credential", "application", applicationId, stableUuid(`fic:${f.name}`), {
          details: { ...f, audiences: ["api://AzureADTokenExchange"] },
        });
      const applicationReads: ObjectReads = {
        application_owner: read(a.owners?.length ?? 0),
        requested_permission: read(a.requests?.length ?? 0),
        federated_credential: read(a.federated?.length ?? 0),
      };
      if (a.registration)
        objects.push(
          object("application", `app:${s.key}:${a.name}`, {
            reads: applicationReads,
            displayName: a.name,
            appId,
            properties: {
              createdDateTime: at(-400),
              signInAudience: "AzureADMyOrg",
              requestedReturned: true,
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
            reads: {
              service_principal_owner: read(a.owners?.length ?? 0),
              granted_permission: read(a.grants?.length ?? 0),
            },
            highImpact: (a.grants ?? [])
              .map(([name]) => name)
              .filter((name) => HIGH_IMPACT.has(PERMISSIONS[name][1])),
            properties: {
              accountEnabled: true,
              ...(a.azureIdentity
                ? { azureResourceId: azureIdentityId(a.azureIdentity)?.toLowerCase() }
                : {}),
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
    out.directoryChanges.push(...changesOf(s, connectionId, objects, at));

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
        directory_application_owners: ok,
        directory_service_principal_owners: ok,
        directory_granted_permissions: ok,
        directory_federated_credentials: ok,
        directory_group_members: s.groupsRefused
          ? {
              status: "error",
              checkedAt: readAt,
              message: "Not read: the list of groups has no complete read",
            }
          : s.groups.some((g) => g.hidden)
            ? {
                status: "partial",
                checkedAt: readAt,
                limitedAt: readAt,
              }
            : ok,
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
    const links = (relation: DirectoryLink["relation"]) =>
      out.directoryLinks.filter((l) => l.connectionId === connectionId && l.relation === relation)
        .length;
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
          directory_application_owners: { status: "succeeded", count: links("application_owner") },
          directory_service_principal_owners: {
            status: "succeeded",
            count: links("service_principal_owner"),
          },
          directory_granted_permissions: {
            status: "succeeded",
            count: links("granted_permission"),
          },
          directory_federated_credentials: {
            status: "succeeded",
            count: links("federated_credential"),
          },
          directory_group_members: s.groupsRefused
            ? { status: "failed", message: "Not read: the list of groups has no complete read" }
            : { status: "succeeded", count: links("group_member") },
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

/** What two consecutive reads of the last weeks showed. */
function changesOf(
  s: TenantSpec,
  connectionId: string,
  objects: readonly DirectoryObject[],
  at: (days: number, hours?: number) => string,
): DirectoryChange[] {
  const named = (name: string, type: DirectoryObjectType) =>
    objects.find((o) => o.displayName === name && o.type === type)!;
  const change = (
    days: number,
    o: DirectoryObject,
    more: Pick<DirectoryChange, "area" | "action"> & Partial<DirectoryChange>,
  ): DirectoryChange => ({
    id: stableUuid(`directory-change:${s.key}:${more.area}:${o.objectId}:${days}`),
    clientId: s.clientId,
    connectionId,
    objectType: o.type,
    objectId: o.objectId,
    objectName: o.displayName,
    targetType: null,
    targetId: null,
    targetName: null,
    details: {},
    highImpact: false,
    names: {},
    readFrom: at(-days - 1, 2),
    detectedAt: at(-days, 2),
    ...more,
  });
  if (s.key === "northstar-customers")
    return [
      change(3, named("Greta Sorensen", "user"), { area: "object", action: "added" }),
      change(9, named("Portal pilot customers", "group"), {
        area: "member",
        action: "changed",
        details: { added: 2, removed: 0, left: 3 },
      }),
    ];
  if (s.key !== "northstar") return [];
  const left = named("Rosa Winter", "user");
  const export_ = named("Reporting export", "application");
  const engineers = named("Platform engineers", "group");
  const tobias = named("Tobias Vogel", "user");
  const [, permissionId] = PERMISSIONS["Application.ReadWrite.All"];
  return [
    change(5, left, { area: "object", action: "not_returned" }),
    change(5, export_, {
      area: "owner",
      action: "removed",
      targetType: "user",
      targetId: left.objectId,
      targetName: left.displayName,
      details: { left: 0 },
    }),
    change(9, engineers, {
      area: "member",
      action: "changed",
      details: {
        added: 1,
        removed: 0,
        left: 4,
        addedIds: [`user:${tobias.objectId}`],
        removedIds: [],
      },
      names: { [`user:${tobias.objectId}`]: tobias.displayName! },
    }),
    change(12, named("northstar-deploy-pipeline", "service_principal"), {
      area: "granted_permission",
      action: "added",
      targetType: "servicePrincipal",
      targetId: stableUuid("api:northstar:graph"),
      targetName: "Microsoft Graph",
      details: {
        permissionId,
        permission: "Application.ReadWrite.All",
        api: "Microsoft Graph",
        apiId: GRAPH_APPLICATION_ID,
        grantedAt: at(-12),
      },
      highImpact: true,
    }),
    change(12, named("northstar-deploy-pipeline", "application"), {
      area: "federated_credential",
      action: "added",
      details: {
        name: "production deployments",
        issuer: "https://pipelines.example",
        subject: "repo:northstar-example/platform:environment:production",
        audiences: ["api://AzureADTokenExchange"],
      },
    }),
    change(15, named("Customer portal", "group"), {
      area: "object",
      action: "changed",
      details: { fields: { displayName: ["Portal project", "Customer portal"] } },
    }),
    change(20, named("Customer portal API", "application"), {
      area: "credential",
      action: "removed",
      details: { kind: "certificate", name: "CN=portal-api-old.northstar.example", endAt: at(-2) },
    }),
  ];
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
  const owners = (o: DirectoryObject) =>
    o.reads[o.type === "application" ? "application_owner" : "service_principal_owner"];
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
      case "not_yet_valid":
        return o.credentials.some((c) => !!c.startAt && Date.parse(c.startAt) > now);
      case "no_valid_credential":
        return (
          !!o.properties.secretsReturned &&
          !!o.properties.certificatesReturned &&
          o.credentials.length > 0 &&
          o.credentials.every(
            (c) =>
              !c.renewedByMicrosoft &&
              ((!!c.endAt && Date.parse(c.endAt) <= now) ||
                (!!c.startAt && Date.parse(c.startAt) > now)),
          )
        );
      case "mail_enabled":
        return o.properties.mailEnabled === true;
      case "dynamic":
        return !!o.properties.groupTypes?.includes("DynamicMembership");
      case "sign_in_disabled":
        return o.properties.accountEnabled === false;
      case "other_organizations":
        return [
          "AzureADMultipleOrgs",
          "AzureADandPersonalMicrosoftAccount",
          "PersonalMicrosoftAccount",
        ].includes(o.properties.signInAudience ?? "");
      case "origin_microsoft":
        return o.origin === "microsoft";
      case "origin_external":
        return o.origin === "external";
      case "origin_unknown":
        return o.origin === "unknown";
      case "federated":
        return (o.reads.federated_credential?.links ?? 0) > 0;
      case "high_impact":
        return o.highImpact.length > 0;
      case "no_owner":
        return owners(o)?.state === "complete" && owners(o)!.links === 0;
      case "one_owner":
        return owners(o)?.state === "complete" && owners(o)!.links === 1;
      case "several_owners":
        return (owners(o)?.links ?? 0) > 1;
      case "owners_unknown":
        return owners(o)?.state !== "complete";
      case "no_members":
        return o.reads.group_member?.state === "complete" && o.reads.group_member.links === 0;
      case "members_incomplete":
        return o.reads.group_member?.state !== "complete";
      case "missing":
        return false;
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

function lastSecretEnd(o: DirectoryObject): string | null {
  const ends = o.credentials.filter((c) => c.kind === "secret").map((c) => c.endAt);
  return o.properties.secretsReturned && ends.length && ends.every((e) => !!e)
    ? ends.sort().at(-1)!
    : null;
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
      // Of the app registration, which comes before its enterprise application.
      lastSecretEndAt: type === "application" ? lastSecretEnd(o) : null,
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

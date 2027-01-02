import { formatDate } from "./format";
import type { Connection, GraphConnection, Resource } from "./types";

/**
 * Which Microsoft Entra directories (tenants) belong to one client: the connected ones, and
 * those Azure itself names that are not connected.
 *
 * Azure is a certain source in two cases only: the tenant of the client's own Azure connection,
 * and the resources that link a directory to a subscription for billing, whose `tenantId`
 * Microsoft documents as the identifier of that directory. Nothing else in Azure's data is used:
 * a guessed domain, the owner of an application or a tenant ID on some other resource does not
 * show whose directory it is.
 *
 * The answer is never complete. A directory that is not linked, or is linked to a subscription
 * CloudLedger does not read, cannot be found. The caller always says so.
 *
 * Microsoft's other sources are not used (docs/AZURE_PROVIDER_CONTRACTS.md, "Finding further
 * directories"): Azure's list of tenants holds those of the application itself, which is
 * registered in one; related tenants, multitenant organizations and billing need permissions,
 * licences or roles CloudLedger does not ask for, and most of them do not show ownership.
 */
export type LinkedKind = "external_id" | "b2c" | "guest_billing";
/** `azure`: the tenant of the client's Azure connection. */
export type DirectoryKind = "azure" | LinkedKind;

const KIND_OF_TYPE: Record<string, LinkedKind> = {
  "microsoft.azureactivedirectory/ciamdirectories": "external_id",
  "microsoft.azureactivedirectory/b2cdirectories": "b2c",
  "microsoft.azureactivedirectory/guestusages": "guest_billing",
};
/** As Microsoft writes the types. */
const RESOURCE_TYPE_OF: Record<LinkedKind, string> = {
  external_id: "Microsoft.AzureActiveDirectory/ciamDirectories",
  b2c: "Microsoft.AzureActiveDirectory/b2cDirectories",
  guest_billing: "Microsoft.AzureActiveDirectory/guestUsages",
};
/** The Azure resource types that name a linked directory, as stored in the inventory. */
export const DIRECTORY_RESOURCE_TYPES = Object.keys(KIND_OF_TYPE);

export const DIRECTORY_KIND_LABEL: Record<DirectoryKind, string> = {
  azure: "Same tenant as Azure",
  external_id: "Customer directory (Microsoft Entra External ID)",
  b2c: "Customer directory (Azure AD B2C)",
  guest_billing: "Linked for guest user billing",
};

/** A directory Azure names for a client. */
export interface FoundDirectory {
  clientId: string;
  tenantId: string;
  kind: DirectoryKind;
  /** The name of the Azure resource (usually a domain) or of the Azure connection. */
  name: string;
  /** The inventory resource; null for the tenant of the Azure connection itself. */
  resourceId: string | null;
  /** When Azure last returned the resource; null for the Azure connection itself. */
  lastSeenAt: string | null;
  /** Azure no longer returns the resource, but its deletion is not confirmed. */
  missingSince: string | null;
}

const TENANT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A tenant ID in lower case, or null for anything else. */
export function tenantIdOf(value: unknown): string | null {
  const id = typeof value === "string" ? value.trim().toLowerCase() : "";
  return TENANT_ID.test(id) ? id : null;
}

type InventoryRow = Pick<
  Resource,
  | "id"
  | "clientId"
  | "name"
  | "providerType"
  | "properties"
  | "lastSeenAt"
  | "deletedAt"
  | "missingSince"
>;

/** Directories linked to the clients' subscriptions: one per client and tenant, newest read. */
export function linkedDirectories(resources: readonly InventoryRow[]): FoundDirectory[] {
  const found = new Map<string, FoundDirectory & { lastSeenAt: string }>();
  for (const r of resources) {
    const kind = KIND_OF_TYPE[r.providerType.toLowerCase()];
    const tenantId = tenantIdOf(r.properties.tenantId);
    if (!kind || !tenantId || r.deletedAt) continue;
    const key = `${r.clientId}|${tenantId}`;
    const known = found.get(key);
    // A link Azure still returns comes first. Then a customer directory, which says more than a
    // billing link of the same tenant; then the newest.
    const better =
      !known ||
      (!known.missingSince !== !r.missingSince
        ? !r.missingSince
        : isCustomerDirectory(known.kind) === isCustomerDirectory(kind)
          ? known.lastSeenAt < r.lastSeenAt
          : isCustomerDirectory(kind));
    if (better)
      found.set(key, {
        clientId: r.clientId,
        tenantId,
        kind,
        name: r.name,
        resourceId: r.id,
        lastSeenAt: r.lastSeenAt,
        missingSince: r.missingSince ?? null,
      });
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

type Tenant = Pick<GraphConnection, "clientId" | "externalTenantId">;
type AzureTenant = Pick<Connection, "clientId" | "externalTenantId" | "displayName" | "status">;
const sameTenant = (a: Tenant, clientId: string, tenantId: string) =>
  a.clientId === clientId && a.externalTenantId?.toLowerCase() === tenantId;

/**
 * Directories Azure names that the client has no Microsoft Graph connection for. A disconnected
 * one is shown as disconnected, not as found. The tenant of the Azure connection is added when
 * the client has another directory connected; without any, "Microsoft Graph is not connected"
 * says it already. Another client's connection to the same tenant is neither looked at nor
 * mentioned: the reader may not be allowed to know of it.
 */
export function unconnectedDirectories(
  linked: readonly FoundDirectory[],
  azure: readonly AzureTenant[],
  graph: readonly Tenant[],
  /** Names the tenant of Azure also before the client has any directory, for the first choice. */
  first = false,
): FoundDirectory[] {
  const own = new Map<string, FoundDirectory>();
  for (const a of azure) {
    const tenantId = tenantIdOf(a.externalTenantId);
    const named = first || graph.some((g) => g.clientId === a.clientId);
    if (!tenantId || a.status === "disabled" || !named) continue;
    own.set(`${a.clientId}|${tenantId}`, {
      clientId: a.clientId,
      tenantId,
      kind: "azure",
      name: a.displayName,
      resourceId: null,
      lastSeenAt: null,
      missingSince: null,
    });
  }
  return [...own.values(), ...linked.filter((d) => !own.has(`${d.clientId}|${d.tenantId}`))].filter(
    (d) => !graph.some((g) => sameTenant(g, d.clientId, d.tenantId)),
  );
}

/** What is certain about a directory; null when nothing is. */
export function directoryKind(
  c: Tenant,
  azure: readonly Tenant[],
  linked: readonly FoundDirectory[],
): DirectoryKind | null {
  const tenant = tenantIdOf(c.externalTenantId);
  if (!tenant) return null;
  const link = linked.find((d) => d.clientId === c.clientId && d.tenantId === tenant)?.kind;
  if (isCustomerDirectory(link)) return link!;
  return azure.some((a) => sameTenant(a, c.clientId, tenant)) ? "azure" : (link ?? null);
}

export const isCustomerDirectory = (kind: DirectoryKind | null | undefined): boolean =>
  kind === "external_id" || kind === "b2c";

/**
 * What a directory is, as far as it is certain (H-11, C-15). Azure's word is the only source: the
 * form of a user name or a domain proves nothing, and the permissions of a Microsoft Graph
 * connection do not include the type.
 */
export type DirectoryClass = "workforce" | "customer" | "unknown";
export const DIRECTORY_CLASS_LABEL: Record<DirectoryClass, string> = {
  workforce: "Workforce",
  customer: "Customer",
  unknown: "Type not known",
};

export const directoryClass = (kind: DirectoryKind | null): DirectoryClass =>
  kind === "azure" ? "workforce" : isCustomerDirectory(kind) ? "customer" : "unknown";

/** Whether Azure's inventory could be looked at for the type of a directory. */
export type KindSource = "read" | "loading" | "failed" | "no_access";

export function directoryClassText(kind: DirectoryKind | null, source: KindSource): string {
  switch (kind) {
    case "azure":
      return "The tenant of this client's Azure subscriptions.";
    case "external_id":
    case "b2c":
      return `${DIRECTORY_KIND_LABEL[kind]}, as Azure names it.`;
    case "guest_billing":
      return "Azure links this directory to a subscription for guest user billing, which does not say what type it is.";
  }
  return source === "no_access"
    ? "The type comes from Azure's inventory and is part of Identity, which your role does not include."
    : source === "failed"
      ? "The type could not be looked up in Azure's inventory."
      : "Azure names no type for this directory, and the Microsoft Graph permissions do not include it. A customer directory whose billing link is in a subscription that is not read looks the same.";
}

/** Where the directory was found. */
export const foundSource = (d: Pick<FoundDirectory, "kind">): string =>
  d.kind === "azure"
    ? "Azure connection of this client"
    : `Azure inventory, resource type ${RESOURCE_TYPE_OF[d.kind]}`;

/** What is known about the link now. That the directory is not connected is always part of it. */
export function foundStatus(d: Pick<FoundDirectory, "lastSeenAt" | "missingSince">): string {
  if (d.missingSince)
    return `Not connected to Microsoft Graph. Azure has not returned the link since ${formatDate(d.missingSince)}, so whether it still applies is not known.`;
  return d.lastSeenAt
    ? `Not connected to Microsoft Graph. Azure last returned the link on ${formatDate(d.lastSeenAt)}.`
    : "Not connected to Microsoft Graph.";
}

/** Said wherever directories are looked for in Azure, also when none was found. */
export const DISCOVERY_LIMIT =
  "This list can be incomplete: only directories linked to an Azure subscription that CloudLedger reads are found. Any other directory can be added with its tenant ID. A directory found here is never connected automatically.";

/** Said where the email addresses of a customer directory are shown. */
export const CUSTOMER_EMAIL_NOTE =
  "In a customer directory, the address a customer signs in with is kept in a property outside the basic profile. Email can be empty although the account has one.";

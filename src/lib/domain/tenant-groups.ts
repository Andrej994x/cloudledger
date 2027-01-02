import { tenantIdOf, type DirectoryKind, type FoundDirectory } from "./customer-directories";
import type { CapabilityStatus, Connection, GraphConnection, Subscription } from "./types";

/**
 * Client → tenant (Microsoft Entra directory) → Azure and Microsoft Graph (owner request
 * 2026-12-26). Connections are put together by the client and the tenant ID, and by nothing else:
 * a name, a domain or a billing link does not show that two of them belong to one tenant.
 */
export interface TenantGroup {
  clientId: string;
  tenantId: string;
  azure: Connection[];
  graph: GraphConnection[];
  /** Azure names this directory and no Microsoft Graph connection reads it. */
  detected: FoundDirectory | null;
}

export interface ClientTenants {
  clientId: string;
  tenants: TenantGroup[];
  /** Connections whose tenant nobody confirmed; never placed under a tenant. */
  unconfirmed: { azure: Connection[]; graph: GraphConnection[] };
}

/** Microsoft answered with a token of the tenant, whatever it then allowed. */
const ANSWERED: ReadonlySet<CapabilityStatus["status"]> = new Set([
  "available",
  "partial",
  "missing_permission",
]);

/**
 * Whether the tenant ID of a connection is more than what somebody typed: Microsoft Entra ID
 * signed the application in to that tenant, or an administrator of it gave consent, whose tenant
 * the server verified. The ID alone proves nothing.
 */
export function tenantConfirmed(c: Connection | GraphConnection): boolean {
  if (!tenantIdOf(c.externalTenantId)) return false;
  return (
    c.isSynthetic ||
    c.authMethod === "multi_tenant_consent" ||
    !!c.lastValidatedAt ||
    !!c.lastSuccessfulSyncAt ||
    Object.values(c.capabilities).some((s) => !!s && ANSWERED.has(s.status))
  );
}

export function groupByTenant(
  azure: readonly Connection[],
  graph: readonly GraphConnection[],
  detected: readonly FoundDirectory[],
): ClientTenants[] {
  const clients = new Map<string, ClientTenants>();
  const clientOf = (clientId: string) => {
    let c = clients.get(clientId);
    if (!c) {
      c = { clientId, tenants: [], unconfirmed: { azure: [], graph: [] } };
      clients.set(clientId, c);
    }
    return c;
  };
  const tenantOf = (clientId: string, tenantId: string) => {
    const { tenants } = clientOf(clientId);
    let t = tenants.find((x) => x.tenantId === tenantId);
    if (!t) {
      t = { clientId, tenantId, azure: [], graph: [], detected: null };
      tenants.push(t);
    }
    return t;
  };
  for (const c of azure)
    if (tenantConfirmed(c)) tenantOf(c.clientId, tenantIdOf(c.externalTenantId)!).azure.push(c);
    else clientOf(c.clientId).unconfirmed.azure.push(c);
  for (const c of graph)
    if (tenantConfirmed(c)) tenantOf(c.clientId, tenantIdOf(c.externalTenantId)!).graph.push(c);
    else clientOf(c.clientId).unconfirmed.graph.push(c);
  for (const d of detected) {
    const t = tenantOf(d.clientId, d.tenantId);
    if (t.graph.length === 0) t.detected ??= d;
  }
  // Azure first, then connected directories, then those that were only found.
  const rank = (t: TenantGroup) => (t.azure.length ? 0 : t.graph.length ? 1 : 2);
  for (const c of clients.values())
    c.tenants.sort((a, b) => rank(a) - rank(b) || a.tenantId.localeCompare(b.tenantId));
  return [...clients.values()];
}

/**
 * The name of a tenant, or null. A name comes from Microsoft or from the demo data; the name
 * somebody gave a connection is not the name of its tenant.
 */
export function tenantName(
  t: Pick<TenantGroup, "azure" | "graph">,
  link: FoundDirectory | null,
): string | null {
  const named = [...t.azure, ...t.graph].find((c) => c.externalTenantName)?.externalTenantName;
  // Microsoft names the resource of a customer directory after its domain. The name of a billing
  // link for guest users says nothing about the directory.
  return (
    named ?? (link && link.kind !== "guest_billing" && link.kind !== "azure" ? link.name : null)
  );
}

/** Whether a subscription belongs to the tenant of its connection, as far as Azure said so. */
export type SubscriptionTenant = "confirmed" | "not_named" | "another";
export function subscriptionTenant(
  s: Pick<Subscription, "tenantId">,
  c: Pick<Connection, "externalTenantId">,
): SubscriptionTenant {
  const own = tenantIdOf(s.tenantId);
  if (!own) return "not_named";
  return own === tenantIdOf(c.externalTenantId) ? "confirmed" : "another";
}

export interface TenantSubscriptions {
  /** Null for subscriptions whose tenant Azure did not name. */
  tenantId: string | null;
  name: string | null;
  subscriptions: Subscription[];
}
/** Subscriptions under the tenant Azure named for each; those without one come last. */
export function subscriptionsByTenant(
  subscriptions: readonly Subscription[],
  connections: readonly Pick<Connection, "externalTenantId" | "externalTenantName">[],
): TenantSubscriptions[] {
  const byTenant = new Map<string | null, TenantSubscriptions>();
  for (const s of subscriptions) {
    const tenantId = tenantIdOf(s.tenantId);
    let t = byTenant.get(tenantId);
    if (!t) {
      const named = connections.find(
        (c) => tenantId && c.externalTenantName && tenantIdOf(c.externalTenantId) === tenantId,
      );
      t = { tenantId, name: named?.externalTenantName ?? null, subscriptions: [] };
      byTenant.set(tenantId, t);
    }
    t.subscriptions.push(s);
  }
  const label = (t: TenantSubscriptions) => t.name ?? t.tenantId ?? "";
  return [...byTenant.values()].sort(
    (a, b) => Number(!a.tenantId) - Number(!b.tenantId) || label(a).localeCompare(label(b)),
  );
}

/** Another connection of the same client that a subscription is, or was, read through. */
export interface ReadElsewhere {
  connectionId: string;
  /** False: excluded there, and what was read is still stored. */
  monitored: boolean;
}
/**
 * Subscriptions that another connection of the same client reads or has read, by their ID in
 * Azure. Read here too, their data would be counted twice, so the database refuses it. It also
 * knows of data from a run that did not succeed, which has no date here.
 */
export function readElsewhere(
  all: readonly Pick<
    Subscription,
    "clientId" | "connectionId" | "externalId" | "isSelected" | "lastSyncAt"
  >[],
  c: Pick<Connection, "id" | "clientId">,
): Map<string, ReadElsewhere> {
  const out = new Map<string, ReadElsewhere>();
  for (const s of all) {
    if (s.clientId !== c.clientId || s.connectionId === c.id) continue;
    if (!s.isSelected && !s.lastSyncAt) continue;
    const id = s.externalId.toLowerCase();
    if (!out.get(id)?.monitored)
      out.set(id, { connectionId: s.connectionId, monitored: s.isSelected });
  }
  return out;
}

/** What to say about it. `counted`: the subscription is read, or was read, here too. */
export function elsewhereText(e: ReadElsewhere, name: string, counted: boolean): string {
  const where = e.monitored
    ? `read through “${name}”`
    : `stored from “${name}”, where it is excluded`;
  return counted
    ? `Its data is also ${where}: its resources and costs are counted twice.`
    : `Its data is ${where}. Read here too, its resources and costs would be counted twice.`;
}

/** Azure links the directory to a subscription, which stays in its own tenant. */
export const isBillingLink = (kind: DirectoryKind | null): boolean => !!kind && kind !== "azure";

import type { Connection, GraphConnection } from "./types";

/**
 * Names of the two connections of one application. The service stands once at the end, whatever
 * name it is made from: a name that already ends with a service does not get a second one.
 */
const SERVICE_SUFFIX = /(?:\s*\((?:Azure|Microsoft Graph)\))+$/;

/** The name without the service, for a place that already says which service it is. */
export function nameWithoutService(name: string): string {
  return name.replace(SERVICE_SUFFIX, "").trim() || name;
}

export function nameForService(name: string, service: "Azure" | "Microsoft Graph"): string {
  return `${nameWithoutService(name).slice(0, 82)} (${service})`;
}

/**
 * A connection wherever Azure and Microsoft Graph can stand side by side: in the Action Center, on
 * the dashboard, in notices and in the sync history. Both can have the same name, so the service
 * is always said, once. Notices made by the database use `private.connection_label`, which does
 * the same.
 */
export function connectionLabel(
  c: Pick<Connection | GraphConnection, "displayName" | "provider">,
): string {
  return `${nameWithoutService(c.displayName)} (${c.provider === "microsoft_graph" ? "Microsoft Graph" : "Azure"})`;
}

/** A stored name whose service was added more than once, shown with it once. */
export function readableConnectionName(name: string): string {
  return name.replace(/(\s*\((?:Azure|Microsoft Graph)\))\1+$/, "$1");
}

type Named = Pick<
  GraphConnection,
  "id" | "clientId" | "displayName" | "externalTenantId" | "externalTenantName" | "status"
>;

/**
 * What every directory is called, the same on every page (H-10): the name of its connection
 * without the service. Only where two directories of one client would read the same, the domain
 * or the start of the tenant ID follows, or that one of them is the disconnected connection of
 * the same tenant.
 */
export function directoryTitles(all: readonly Named[]): Map<string, string> {
  const key = (c: Named) => `${c.clientId}|${nameWithoutService(c.displayName).toLowerCase()}`;
  const same = new Map<string, Named[]>();
  for (const c of all) same.set(key(c), [...(same.get(key(c)) ?? []), c]);
  return new Map(
    all.map((c) => {
      const title = nameWithoutService(c.displayName);
      const others = same.get(key(c))!.filter((o) => o.id !== c.id);
      if (!others.length) return [c.id, title];
      const repeated = others.some(
        (o) => o.externalTenantId?.toLowerCase() === c.externalTenantId?.toLowerCase(),
      );
      const more = [
        others.some((o) => o.externalTenantId !== c.externalTenantId)
          ? (c.externalTenantName ?? c.externalTenantId?.slice(0, 8))
          : null,
        repeated && c.status === "disabled" ? "disconnected" : null,
      ].filter(Boolean);
      return [c.id, more.length ? `${title} (${more.join(", ")})` : title];
    }),
  );
}

export const directoryTitle = (c: Named, all: readonly Named[]): string =>
  directoryTitles(all).get(c.id) ?? nameWithoutService(c.displayName);

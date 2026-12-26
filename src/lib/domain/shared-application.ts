import type { Connection, GraphConnection } from "./types";

/**
 * One App Registration that serves both Azure and Microsoft Graph of one client (GR-11). They are
 * two connections; that they share an identity follows from the same client, tenant and
 * application, and is never inferred across clients.
 */
export interface ApplicationIds {
  clientId: string;
  tenantId: string | null;
  applicationId: string | null;
}

export function sameApplication(a: ApplicationIds, b: ApplicationIds): boolean {
  return (
    a.clientId === b.clientId &&
    !!a.tenantId &&
    !!a.applicationId &&
    a.tenantId.toLowerCase() === b.tenantId?.toLowerCase() &&
    a.applicationId.toLowerCase() === b.applicationId?.toLowerCase()
  );
}

type AnyConnection = Connection | GraphConnection;
const idsOf = (c: AnyConnection): ApplicationIds => ({
  clientId: c.clientId,
  tenantId: c.externalTenantId,
  applicationId: c.applicationId,
});
export const isGraph = (c: AnyConnection): c is GraphConnection => c.provider === "microsoft_graph";

/** The connection of the other Microsoft service that uses the same application, if any. */
export function applicationPartner<T extends AnyConnection>(
  c: AnyConnection,
  others: readonly T[] | undefined,
): T | null {
  if (c.authMethod !== "service_principal") return null;
  return (
    others?.find(
      (o) =>
        o.id !== c.id &&
        isGraph(o) !== isGraph(c) &&
        o.authMethod === "service_principal" &&
        sameApplication(idsOf(c), idsOf(o)),
    ) ?? null
  );
}

/** The other Microsoft service connected for the same client and tenant, whatever its application. */
export function sameTenant(a: AnyConnection, b: AnyConnection): boolean {
  return (
    isGraph(a) !== isGraph(b) &&
    a.clientId === b.clientId &&
    !!a.externalTenantId &&
    a.externalTenantId.toLowerCase() === b.externalTenantId?.toLowerCase()
  );
}

/**
 * Connections whose application and stored secret can serve the other Microsoft service too:
 * their own application, in use, and that service is not connected for the client and tenant,
 * neither through this application nor through another one.
 */
export function reusableApplications<T extends AnyConnection>(all: readonly T[]): T[] {
  return all.filter(
    (c) =>
      c.authMethod === "service_principal" &&
      !c.isSynthetic &&
      c.status !== "disabled" &&
      !all.some((o) => o.status !== "disabled" && (sameTenant(c, o) || applicationPartner(c, [o]))),
  );
}

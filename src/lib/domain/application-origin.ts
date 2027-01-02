import type { DirectoryObject } from "./directory";
import { MICROSOFT_TENANTS, type ApplicationOrigin } from "./directory-relations";
import published from "./microsoft-applications.json";

/**
 * Where an application comes from, by identifiers only. The rules of the database functions
 * `private.directory_origin` and `private.application_origin`, which answer for stored
 * applications; here they serve the demo and the tests. Not part of `directory-relations.ts`, so
 * that no page of the product carries Microsoft's list.
 */
type Application = Pick<DirectoryObject, "type" | "subType" | "properties" | "tenantId" | "appId">;

/** Application IDs Microsoft publishes as its own, with the pages they come from. */
export const MICROSOFT_APPLICATIONS: Readonly<Record<string, string>> = published.applications;

/** By the organization Microsoft returned as the owner of the registration. */
export function registrationOrigin(o: Omit<Application, "appId">): ApplicationOrigin | null {
  if (
    o.type === "application" ||
    (o.type === "service_principal" && o.subType === "ManagedIdentity")
  )
    return "tenant";
  if (o.type !== "service_principal") return null;
  const owner = o.properties.appOwnerOrganizationId?.toLowerCase();
  if (!owner) return "unknown";
  if (owner === o.tenantId.toLowerCase()) return "tenant";
  return MICROSOFT_TENANTS.includes(owner) ? "microsoft" : "external";
}

/**
 * The same, and "microsoft" for an application ID Microsoft publishes as its own: Microsoft does
 * not always return the owner, and can name another organization than its two documented ones. An
 * application ID belongs to one application everywhere, so it is as certain as the owner. A name
 * proves nothing and is never used.
 */
export function applicationOrigin(o: Application): ApplicationOrigin | null {
  const origin = registrationOrigin(o);
  return (origin === "external" || origin === "unknown") &&
    !!o.appId &&
    Object.hasOwn(MICROSOFT_APPLICATIONS, o.appId.toLowerCase())
    ? "microsoft"
    : origin;
}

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

/** A stored name whose service was added more than once, shown with it once. */
export function readableConnectionName(name: string): string {
  return name.replace(/(\s*\((?:Azure|Microsoft Graph)\))\1+$/, "$1");
}

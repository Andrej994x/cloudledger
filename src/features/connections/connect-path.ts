/** What a person wants to see through a connection. */
export type See = "azure" | "directory" | "both";
export const asSee = (v: unknown): See | undefined =>
  v === "azure" || v === "directory" || v === "both" ? v : undefined;

const path = (params: Record<string, string | null | undefined>) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
  const s = q.toString();
  return `/connections/new${s ? `?${s}` : ""}`;
};

/** The start: what to connect for a client. Both can be suggested. */
export const connectPath = (o: { client?: string | null; see?: See } = {}) => path(o);
/**
 * One service, named by the link, so the start does not ask for it again. `tenant` is the tenant
 * the link stands at.
 */
export const connectAzurePath = (client: string, tenant?: string | null) =>
  path({ client, see: "azure", tenant, direct: "1" });
export const connectDirectoryPath = (client: string, tenant?: string | null) =>
  path({ client, see: "directory", tenant, direct: "1" });
/** Adds or resumes the other service with the stored secret of `source`. */
export const sharedWizardPath = (client: string, source: string) => path({ client, source });

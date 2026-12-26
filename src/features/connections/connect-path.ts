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

/** The start: client, then what to see. Both can be suggested. */
export const connectPath = (o: { client?: string | null; see?: See } = {}) => path(o);
/** `then` continues with the directory after Azure (two App Registrations). */
export const connectAzurePath = (client: string, then?: "directory") =>
  path({ type: "azure", client, then });
export const connectDirectoryPath = (client: string, tenant?: string | null) =>
  path({ type: "graph", client, tenant });
/** One new application for both services of the client. */
export const connectBothPath = (client: string) => path({ type: "shared", client });
/** Adds or resumes the other service with the stored secret of `source`. */
export const sharedWizardPath = (source: string) => path({ type: "shared", source });

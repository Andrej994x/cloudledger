/**
 * Reads a dotted path from a provider properties object, matching keys case-insensitively (Azure
 * property casing varies between APIs). Returns undefined when any segment is missing.
 */
export function getPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const part of path.split(".")) {
    if (cur == null || typeof cur !== "object") return undefined;
    const rec = cur as Record<string, unknown>;
    const key = Object.keys(rec).find((k) => k.toLowerCase() === part.toLowerCase());
    if (key === undefined) return undefined;
    cur = rec[key];
  }
  return cur;
}

import {
  followsSecretOption,
  isSecretKey,
  isValueField,
  namesASecret,
  REDACTED,
  redactText,
} from "./redact";
import type { DiffEntry } from "./types";

/**
 * Deterministic configuration snapshots and comparison.
 *
 * - Keys are sorted recursively so property ordering never produces a change.
 * - Volatile provider metadata (etags, timestamps, provisioning bookkeeping) is dropped.
 * - Anything that looks like a secret is removed before it is ever stored: properties with a
 *   secret-like name are left out, secrets inside other values are replaced (`redact.ts`).
 */
const VOLATILE_KEYS = new Set(
  [
    "etag",
    "systemData",
    "lastModifiedTime",
    "lastModifiedAt",
    "lastModifiedBy",
    "lastModifiedByType",
    "createdAt",
    "createdBy",
    "createdTime",
    "creationTime",
    "timeCreated",
    "changedTime",
    "lastUpdatedTime",
    "lastStateChangeTime",
    "statusTimestamp",
    "instanceView",
    "provisioningState",
    "resourceGuid",
    "lastGitUpdatedTime",
    "inProgressOperationId",
    "operationId",
  ].map((k) => k.toLowerCase()),
);

export { isSecretKey };

export function sanitizeConfig(value: unknown, depth = 0): unknown {
  if (depth > 12) return "[truncated]";
  if (Array.isArray(value))
    return value
      .slice(0, 200)
      .map((v, i) =>
        followsSecretOption(value, i) && typeof v === "string"
          ? REDACTED
          : sanitizeConfig(v, depth + 1),
      );
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const pair = namesASecret(record);
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      if (VOLATILE_KEYS.has(key.toLowerCase()) || isSecretKey(key)) continue;
      const v = record[key];
      if (v === undefined) continue;
      out[key] =
        pair && isValueField(key) && v !== null && typeof v !== "boolean"
          ? REDACTED
          : sanitizeConfig(v, depth + 1);
    }
    return out;
  }
  if (typeof value === "string") {
    // Redacted before it is cut, so a cut never leaves the start of a secret behind.
    const text = redactText(value);
    return text.length > 2000 ? `${text.slice(0, 2000)}…` : text;
  }
  return value;
}

/** Stable JSON: keys sorted at every level. */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const rec = value as Record<string, unknown>;
    return `{${Object.keys(rec)
      .sort()
      .filter((k) => rec[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stableStringify(rec[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** FNV-1a 64-bit hash (non-cryptographic; used only to detect configuration changes). */
export function configHash(value: unknown): string {
  const text = stableStringify(value);
  let h = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  for (let i = 0; i < text.length; i++) {
    h ^= BigInt(text.charCodeAt(i));
    h = (h * prime) & 0xffffffffffffffffn;
  }
  return h.toString(16).padStart(16, "0");
}

export function diffConfig(
  before: unknown,
  after: unknown,
  path = "",
  out: DiffEntry[] = [],
  limit = 50,
): DiffEntry[] {
  if (out.length >= limit) return out;
  const isObj = (v: unknown): v is Record<string, unknown> =>
    !!v && typeof v === "object" && !Array.isArray(v);
  if (isObj(before) && isObj(after)) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
    for (const k of keys) diffConfig(before[k], after[k], path ? `${path}.${k}` : k, out, limit);
    return out;
  }
  if (stableStringify(before) !== stableStringify(after)) {
    out.push({ path: path || "(root)", before: before ?? null, after: after ?? null });
  }
  return out;
}

export interface SnapshotComparison {
  changed: boolean;
  tagChanges: DiffEntry[];
  configChanges: DiffEntry[];
  statusChange: DiffEntry | null;
}

export function compareSnapshots(
  before: { tags: Record<string, string>; properties: unknown; status: string | null },
  after: { tags: Record<string, string>; properties: unknown; status: string | null },
): SnapshotComparison {
  const tagChanges = diffConfig(before.tags, after.tags, "tags");
  const configChanges = diffConfig(
    sanitizeConfig(before.properties),
    sanitizeConfig(after.properties),
    "properties",
  );
  const statusChange =
    (before.status ?? null) !== (after.status ?? null)
      ? { path: "status", before: before.status, after: after.status }
      : null;
  return {
    changed: tagChanges.length > 0 || configChanges.length > 0 || statusChange !== null,
    tagChanges,
    configChanges,
    statusChange,
  };
}

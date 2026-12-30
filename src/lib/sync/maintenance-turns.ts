import type { SupabaseClient } from "@supabase/supabase-js";
import { safeDbCode } from "@/lib/errors/safe";
import type { Database } from "@/types/database";

/** Kinds of data with a period, as `apply_organization_retention` names them. */
export const RETENTION_KINDS = [
  "directory",
  "staged",
  "activity",
  "metrics",
  "changes",
  "sync_events",
  "notifications",
  "provider_records",
  "monitor_alerts",
] as const;
type Kind = (typeof RETENTION_KINDS)[number];

interface Portion {
  failed?: Record<string, string>;
  unreadable_settings?: string[];
  more?: boolean;
}

/** PostgREST: the database does not have this function yet (its migration was not applied). */
const missing = (error: { code?: string } | null) => error?.code === "PGRST202";

/**
 * Kinds that failed in this process, per organization. They are tried last, so that a kind that
 * uses up the time of its run does not keep the organization's other kinds waiting for good.
 */
const troubled = new Map<string, Set<Kind>>();

/**
 * Deletes what is past its period, one organization after the other and in portions. The database
 * names the next organization and moves it to the end of the queue before anything is deleted, so
 * a slow or failing one takes its own turn and never another's. A run ends when nothing is due or
 * after `budgetMs`; the next one continues with the organizations that are still waiting.
 */
export async function runRetention(
  db: SupabaseClient<Database>,
  log: (m: string) => void,
  { budgetMs = 30_000, clock = Date.now }: { budgetMs?: number; clock?: () => number } = {},
): Promise<void> {
  const until = clock() + budgetMs;
  const reported = new Set<string>();
  /** The same problem of an organization is said once in a run, however many portions it takes. */
  const report = (message: string) => {
    if (reported.has(message)) return;
    reported.add(message);
    log(message);
  };
  let waiting = true;
  while (clock() < until) {
    const { data: org, error } = await db.rpc("claim_retention_organization");
    if (missing(error)) return allAtOnce(db, log);
    if (error) {
      log(`claim_retention_organization failed (${safeDbCode(error)})`);
      waiting = false;
      break;
    }
    if (typeof org !== "string") {
      waiting = false;
      break;
    }
    await retainOrganization(db, org, report, () => clock() < until);
  }
  if (waiting) log("retention: not finished in this run; the next one continues");

  const { error } = await db.rpc("apply_account_retention");
  if (error) log(`apply_account_retention failed (${safeDbCode(error)})`);
}

async function retainOrganization(
  db: SupabaseClient<Database>,
  org: string,
  report: (m: string) => void,
  timeLeft: () => boolean,
): Promise<void> {
  const bad = troubled.get(org) ?? new Set<Kind>();
  const failed = (kind: Kind, code: string) => {
    bad.add(kind);
    troubled.set(org, bad);
    report(`retention: ${kind} of organization ${org} failed (${code})`);
  };
  const portion = async (kinds?: Kind[]) => {
    const { data, error } = await db.rpc("apply_organization_retention", {
      p_org: org,
      ...(kinds ? { p_kinds: kinds } : {}),
    });
    if (error) return error;
    const result = (data ?? {}) as Portion;
    for (const [kind, code] of Object.entries(result.failed ?? {}))
      failed(kind as Kind, safeDbCode({ code }));
    if (result.unreadable_settings?.length)
      report(
        `retention: organization ${org} has unreadable settings; not deleted: ${result.unreadable_settings.join(", ")}`,
      );
    return null;
  };

  if (!bad.size) {
    const error = await portion();
    if (!error) return;
    // The time limit ends the whole portion without naming the kind that used it up.
    report(`retention: organization ${org} failed (${safeDbCode(error)}); trying each kind alone`);
  }
  const order = [...RETENTION_KINDS.filter((k) => !bad.has(k)), ...bad];
  for (const kind of order) {
    if (!timeLeft()) return;
    bad.delete(kind);
    const error = await portion([kind]);
    if (error) failed(kind, safeDbCode(error));
  }
  if (!bad.size) troubled.delete(org);
}

/** The database is older than this worker: all organizations in one call, as before. */
async function allAtOnce(db: SupabaseClient<Database>, log: (m: string) => void): Promise<void> {
  const { data, error } = await db.rpc("apply_retention");
  if (error) return log(`apply_retention failed (${safeDbCode(error)})`);
  // Organizations with unreadable settings, for example, do not block the others (F-22).
  const failed = (data as { failed_organizations?: unknown } | null)?.failed_organizations;
  if (Array.isArray(failed) && failed.length > 0)
    log(`apply_retention skipped ${failed.length} organization(s): ${failed.join(", ")}`);
}

/** Notices about end dates; a connection that fails is reported and does not stop the others. */
export async function announceExpiringCredentials(
  db: SupabaseClient<Database>,
  log: (m: string) => void,
): Promise<void> {
  const result = await db.rpc("announce_expiring_credentials");
  if (missing(result.error)) {
    const old = await db.rpc("notify_expiring_credentials");
    if (old.error) log(`notify_expiring_credentials failed (${safeDbCode(old.error)})`);
    else if (old.data) log(`created ${old.data} credential notice(s)`);
    return;
  }
  if (result.error)
    return log(`announce_expiring_credentials failed (${safeDbCode(result.error)})`);
  const { sent, failed_connections: failed } = (result.data ?? {}) as {
    sent?: number;
    failed_connections?: string[];
  };
  if (sent) log(`created ${sent} credential notice(s)`);
  if (failed?.length)
    log(`credential notices failed for ${failed.length} connection(s): ${failed.join(", ")}`);
}

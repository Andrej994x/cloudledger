import type { SupabaseClient } from "@supabase/supabase-js";
import { safeDbCode } from "@/lib/errors/safe";
import type { Database } from "@/types/database";

interface TurnResult {
  sent?: number;
  unreadable_settings?: boolean;
}

/**
 * Deletes what is past its period and announces end dates, in small turns: one kind of data of one
 * organization, or one connection. The database names the turn that has waited longest and moves
 * it to the end of the queue before the work starts, so a slow or failing one takes its own time
 * and never another's, whatever happens to this process. A run ends when nothing is due or after
 * `budgetMs`; the next one, here or in another process, continues where it stopped.
 */
export async function runMaintenanceTurns(
  db: SupabaseClient<Database>,
  log: (m: string) => void,
  { budgetMs = 30_000, clock = Date.now }: { budgetMs?: number; clock?: () => number } = {},
): Promise<void> {
  const until = clock() + budgetMs;
  const refreshed = await db.rpc("refresh_maintenance_turns");
  // PostgREST: the database does not have this function yet, its migration was not applied.
  if (refreshed.error?.code === "PGRST202") return allAtOnce(db, log);
  if (refreshed.error) log(`refresh_maintenance_turns failed (${safeDbCode(refreshed.error)})`);

  let sent = 0;
  /** Said once in a run, however many kinds of data it concerns. */
  const unreadable = new Map<string, string[]>();
  let finished = false;
  while (clock() < until) {
    const claim = await db.rpc("claim_maintenance_turn");
    if (claim.error) log(`claim_maintenance_turn failed (${safeDbCode(claim.error)})`);
    const { task, subject_id: subject } = (claim.data ?? {}) as {
      task?: string | null;
      subject_id?: string | null;
    };
    if (claim.error || !task || !subject) {
      finished = true;
      break;
    }
    const { data, error } = await db.rpc("run_maintenance_turn", {
      p_task: task,
      p_subject: subject,
    });
    if (error) {
      const of = task === "notices" ? `connection ${subject}` : `organization ${subject}`;
      log(
        `maintenance: ${task}${task === "security_events" ? "" : ` of ${of}`} failed (${safeDbCode(error)})`,
      );
      continue;
    }
    const result = (data ?? {}) as TurnResult;
    sent += result.sent ?? 0;
    if (result.unreadable_settings)
      unreadable.set(subject, [...(unreadable.get(subject) ?? []), task]);
  }
  if (sent) log(`created ${sent} credential notice(s)`);
  for (const [org, kinds] of unreadable)
    log(
      `maintenance: organization ${org} has unreadable settings; not deleted: ${kinds.join(", ")}`,
    );
  if (!finished) log("maintenance: not finished in this run; the next one continues");
}

/** The database is older than this worker: everything in two calls, as before. */
async function allAtOnce(db: SupabaseClient<Database>, log: (m: string) => void): Promise<void> {
  const notices = await db.rpc("notify_expiring_credentials");
  if (notices.error) log(`notify_expiring_credentials failed (${safeDbCode(notices.error)})`);
  else if (notices.data) log(`created ${notices.data} credential notice(s)`);
  const retention = await db.rpc("apply_retention");
  if (retention.error) return log(`apply_retention failed (${safeDbCode(retention.error)})`);
  // Organizations with unreadable settings, for example, do not block the others (F-22).
  const failed = (retention.data as { failed_organizations?: unknown } | null)
    ?.failed_organizations;
  if (Array.isArray(failed) && failed.length > 0)
    log(`apply_retention skipped ${failed.length} organization(s): ${failed.join(", ")}`);
}

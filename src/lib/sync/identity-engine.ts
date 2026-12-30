import type { SupabaseClient } from "@supabase/supabase-js";
import { IncompleteResultError, ProviderReadError } from "@/lib/cloud/contract";
import { GraphAuthError } from "@/lib/cloud/providers/graph/auth";
import { notChecked } from "@/lib/cloud/providers/graph/permissions";
import type { GraphReader } from "@/lib/cloud/providers/graph/reader";
import {
  CAPABILITY_OF_TYPE,
  DIRECTORY_LABEL,
  DIRECTORY_OBJECT_TYPES,
  DIRECTORY_PERMISSION,
  DIRECTORY_SHORT,
  directorySummary,
  isDirectoryCapability,
  joinNames,
  parsePermissionCheck,
  TYPE_OF_CAPABILITY,
  writePermissionMessage,
  writeUnreadMessage,
  type DirectoryCapabilities,
  type DirectoryCapability,
  type DirectoryObjectType,
  type PermissionCheck,
} from "@/lib/domain/directory";
import type { CapabilityStatus } from "@/lib/domain/types";
import { safeDbCode } from "@/lib/errors/safe";
import type { Database, Json, Tables } from "@/types/database";
import { fenceErrorFromDb, isFenceError, LeaseLostError, type SyncOutcome } from "./engine";

/**
 * Reads one Microsoft Entra tenant for one Graph connection (Microsoft Graph Core, plan 3.3).
 *
 * Separate from the Azure engine: it shares only the job, lease and outcome contracts, writes
 * only directory tables (enforced by the database), and an Azure job never does.
 * - The application's own permissions are checked first; a confirmed write permission stops the
 *   job before any list is read and keeps what is stored (GR-10).
 * - The four lists are independent: one that is refused, limited or incomplete does not stop the
 *   others, and its earlier data and date stay as they were.
 * - A list is stored only after it was read to its end, in one transaction.
 * - Job events and logs carry list names, counts and codes, never a directory name or address.
 */

type Db = SupabaseClient<Database>;
type Level = "info" | "warn" | "error";
type JsonValue = NonNullable<Json>;

export interface IdentitySyncDeps {
  db: Db;
  reader: GraphReader;
  now?: () => Date;
  onLog?: (level: Level, message: string) => void;
  signal?: AbortSignal;
}

const STAGE_ROWS = 500;
const QUOTA_SCOPE = "microsoft_graph";
const PROGRESS: Record<DirectoryObjectType, number> = {
  user: 15,
  group: 40,
  application: 60,
  service_principal: 75,
};

class StageError extends Error {}

export function runIdentityJob(
  job: Tables<"sync_jobs">,
  deps: IdentitySyncDeps,
): Promise<SyncOutcome> {
  return new IdentityRun(job, deps).run();
}

class IdentityRun {
  private readonly db: Db;
  private readonly now: Date;
  private connection!: Tables<"cloud_connections">;
  private previous: DirectoryCapabilities = {};
  private readonly results: SyncOutcome["capabilityResults"] = {};
  private readonly capabilities: DirectoryCapabilities = {};
  private readonly stats: Record<string, number> = {};
  private readonly transient = new Map<DirectoryCapability, number | null>();
  private permissionCheck: PermissionCheck | null = null;
  /** Until when Microsoft asked this tenant and application to wait. */
  private waitUntil: string | null = null;

  constructor(
    private readonly job: Tables<"sync_jobs">,
    private readonly deps: IdentitySyncDeps,
  ) {
    this.db = deps.db;
    this.now = deps.now?.() ?? new Date();
  }

  async run(): Promise<SyncOutcome> {
    try {
      await this.loadConnection();
    } catch (e) {
      if (isFenceError(e)) throw e;
      return this.fail(describe(e));
    }
    if (await this.superseded()) {
      const text = "Nothing to retry: a later synchronization already read these lists";
      await this.log("info", text, "retry superseded by a later read; nothing to do");
      return {
        status: "succeeded",
        capabilityResults: {},
        stats: { api_requests: this.deps.reader.requestCount },
        errorSummary: text,
      };
    }
    await this.loadWaits();

    await this.progress(5, "permissions");
    const refused = await this.checkPermissions();
    if (refused) return refused;

    for (const type of this.requestedTypes()) {
      this.assertLease();
      await this.progress(PROGRESS[type], CAPABILITY_OF_TYPE[type]);
      await this.source(type);
    }
    return this.complete();
  }

  /** Every list, or only those an automatic retry was queued for. */
  private requestedTypes(): readonly DirectoryObjectType[] {
    const wanted = this.job.trigger === "retry" ? this.job.retry_capabilities : null;
    const types = (wanted ?? []).filter(isDirectoryCapability).map((c) => TYPE_OF_CAPABILITY[c]);
    return types.length
      ? DIRECTORY_OBJECT_TYPES.filter((t) => types.includes(t))
      : DIRECTORY_OBJECT_TYPES;
  }

  private assertLease() {
    const signal = this.deps.signal;
    if (!signal?.aborted) return;
    throw isFenceError(signal.reason) ? signal.reason : new LeaseLostError();
  }

  private async loadConnection() {
    this.connection = must(
      await this.db
        .from("cloud_connections")
        .select("*")
        .eq("id", this.job.connection_id)
        .eq("organization_id", this.job.organization_id)
        .eq("client_id", this.job.client_id)
        .single(),
      "Reading the connection",
    );
    if (this.connection.provider !== "microsoft_graph")
      throw new StageError("The connection is not a Microsoft Graph connection");
    if (this.connection.is_synthetic)
      throw new StageError("Synthetic connections are never synchronized");
    if (this.connection.status === "disabled") throw new StageError("Connection is disabled");
    this.previous = (this.connection.capabilities ?? {}) as DirectoryCapabilities;
  }

  private async superseded(): Promise<boolean> {
    if (this.job.trigger !== "retry" || !this.job.follow_up_of) return false;
    const { data, error } = await this.db.rpc("sync_retry_superseded", { p_job_id: this.job.id });
    const fence = fenceErrorFromDb(error);
    if (fence) throw fence;
    // Without an answer the retry runs.
    return !error && data === true;
  }

  /** Waits of other connections with the same tenant and application, and this one's own. */
  private async loadWaits() {
    const { data, error } = await this.db.rpc("sync_quota_waits", { p_job_id: this.job.id });
    const fence = fenceErrorFromDb(error);
    if (fence) throw fence;
    const shared = (data as Record<string, unknown> | null)?.[QUOTA_SCOPE];
    if (!error && typeof shared === "string") this.extendWait(shared);
    for (const s of Object.values(this.previous))
      if (s?.throttled && s.waitUntil) this.extendWait(s.waitUntil);
  }

  private extendWait(until: string) {
    const ms = Date.parse(until);
    if (!Number.isFinite(ms) || ms <= Date.now()) return;
    if (!this.waitUntil || ms > Date.parse(this.waitUntil)) this.waitUntil = until;
  }

  private remainingWait(): number {
    return this.waitUntil ? Math.max(0, Date.parse(this.waitUntil) - Date.now()) : 0;
  }

  // ------------------------------------------------------------------ own permissions (GR-10)
  private async checkPermissions(): Promise<SyncOutcome | null> {
    const earlier = parsePermissionCheck(this.connection.permission_check);
    if (this.remainingWait() > 0)
      return earlier?.result === "write" ? this.stillRefused(earlier, false) : null;
    try {
      this.permissionCheck = await this.deps.reader.checkPermissions(
        this.connection.application_id ?? "",
        this.now,
      );
    } catch (e) {
      if (isFenceError(e)) throw e;
      this.assertLease();
      if (isSignInFailure(e)) return this.signInFailed(e);
      const transient = e instanceof ProviderReadError && e.transient;
      if (transient && e.throttled) await this.throttled(e.retryAfterMs);
      if (earlier?.result === "write") return this.stillRefused(earlier, !transient);
      if (transient) {
        // Nothing new was learned: the earlier result and its date stay.
        await this.log(
          "warn",
          `Permission check: ${e.message}. The earlier result is kept.`,
          "permissions: temporary error",
        );
        if (!earlier) this.permissionCheck = notChecked(this.now.toISOString());
        return null;
      }
      this.permissionCheck = notChecked(this.now.toISOString());
      await this.log(
        "warn",
        `Permission check: ${describe(e)}. The application's permissions could not be verified; checking them needs Application.Read.All.`,
        `permissions: not checked (${errorClass(e)})`,
      );
      return null;
    }
    const check = this.permissionCheck;
    if (check.result !== "write") {
      await this.log(
        "info",
        check.result === "read_only"
          ? "Permission check: only read permissions were found"
          : // The names stay on the connection: they can include a name the customer gave an API.
            `Permission check: could not be confirmed as read-only: ${check.unclear.length} permission${check.unclear.length === 1 ? "" : "s"} could not be classified`,
        `permissions: ${check.result}`,
      );
      return null;
    }
    const message = writePermissionMessage(check.write);
    await this.log("error", message, "permissions: write permission found; nothing read");
    this.markUnread(writeUnreadMessage(check.write));
    await this.finishConnection({ status: "error", message }, false);
    return this.fail(message, true);
  }

  /** A write permission once found counts until a check shows that it is gone. */
  private async stillRefused(earlier: PermissionCheck, permanent: boolean): Promise<SyncOutcome> {
    const message = `${writePermissionMessage(earlier.write)} The check could not be repeated in this run, so nothing was read.`;
    await this.log(
      "error",
      message,
      "permissions: earlier write permission not cleared; nothing read",
    );
    this.markUnread(writeUnreadMessage(earlier.write));
    await this.finishConnection({ status: "error", message }, false);
    return this.fail(message, permanent);
  }

  private async signInFailed(e: unknown): Promise<SyncOutcome> {
    const auth = e instanceof GraphAuthError ? e : null;
    const message = auth?.accessRemoved
      ? `Access removed in Microsoft Entra. ${auth.message}`
      : describe(e);
    await this.log("error", `Sign-in failed: ${message}`, `sign-in: failed (${errorClass(e)})`);
    // A rejected token or a refused credential does not get better by repeating the job.
    const permanent = auth ? auth.permanent : true;
    this.markUnread(`Microsoft Entra sign-in failed: ${message}`);
    // While Microsoft Entra cannot be reached, the schedule keeps trying: nothing is refused.
    await this.finishConnection({ status: permanent ? "error" : "degraded", message }, false);
    return this.fail(message, permanent);
  }

  /**
   * The job ends before any list is read. Each list keeps its data and the date of its last
   * complete read, but no longer passes as read by the latest attempt. A missing permission
   * stays named: this run learned nothing about it. The same holds for one list that Microsoft
   * asked to wait for.
   */
  private markUnread(
    message: string,
    types: readonly DirectoryObjectType[] = DIRECTORY_OBJECT_TYPES,
    until?: string,
  ) {
    for (const type of types) {
      const cap = CAPABILITY_OF_TYPE[type];
      const previous = this.previous[cap];
      if (previous?.status === "missing_permission") continue;
      const waitUntil = until ?? previous?.waitUntil;
      this.capabilities[cap] = {
        status: "error",
        message,
        checkedAt: this.now.toISOString(),
        ...(previous?.lastCompleteAt ? { lastCompleteAt: previous.lastCompleteAt } : {}),
        ...(waitUntil ? { waitUntil } : {}),
        ...(previous?.throttled ? { throttled: true } : {}),
      };
    }
  }

  // ------------------------------------------------------------------ one list
  private async source(type: DirectoryObjectType) {
    const cap = CAPABILITY_OF_TYPE[type];
    const label = DIRECTORY_LABEL[type];
    const previous = this.previous[cap];
    const lastCompleteAt = previous?.lastCompleteAt;
    const kept = lastCompleteAt ? { lastCompleteAt } : {};
    const ownWait = previous?.waitUntil ? Date.parse(previous.waitUntil) - Date.now() : 0;
    const wait = Math.max(this.remainingWait(), Number.isFinite(ownWait) ? ownWait : 0);
    if (wait > 0) {
      const until = new Date(Date.now() + wait).toISOString();
      const message = `Not read in this run: Microsoft Graph asked CloudLedger to wait until ${until}`;
      this.results[cap] = { status: "skipped", message };
      this.transient.set(cap, wait);
      this.markUnread(message, [type], until);
      await this.log("info", `${label}: ${message}`, `${cap}: skipped, provider wait`);
      return;
    }
    const checkedAt = this.now.toISOString();
    const requests = this.deps.reader.requestCount;
    const started = Date.now();
    let committing: number | null = null;
    try {
      const rows = await this.deps.reader.read(type);
      this.assertLease();
      for (let i = 0; i < rows.length; i += STAGE_ROWS) {
        must(
          await this.db.rpc("sync_stage_rows", {
            p_job_id: this.job.id,
            p_kind: "directory_object",
            p_rows: rows.slice(i, i + STAGE_ROWS) as unknown as JsonValue,
          }),
          `Saving ${DIRECTORY_SHORT[type]}`,
        );
      }
      committing = rows.length;
      must(
        await this.db.rpc("sync_commit_directory", {
          p_job_id: this.job.id,
          p_object_type: type,
          p_expected: rows.length,
          p_now: checkedAt,
        }),
        `Saving ${DIRECTORY_SHORT[type]}`,
      );
      this.results[cap] = { status: "succeeded", count: rows.length };
      this.capabilities[cap] = { status: "available", checkedAt, lastCompleteAt: checkedAt };
      await this.log("info", `${label}: ${rows.length} read`, `${cap}: read`);
    } catch (e) {
      if (isFenceError(e)) throw e;
      this.assertLease();
      // The answer to the last step can get lost although the database stored the list. The
      // stored state decides, so that a list that was replaced does not keep its earlier date.
      if (
        committing !== null &&
        (await this.storedState())?.capabilities[cap]?.lastCompleteAt === checkedAt
      ) {
        this.results[cap] = { status: "succeeded", count: committing };
        this.capabilities[cap] = { status: "available", checkedAt, lastCompleteAt: checkedAt };
        await this.log("info", `${label}: ${committing} read`, `${cap}: read, answer was lost`);
        return;
      }
      const provider = e instanceof ProviderReadError ? e : null;
      const status = provider?.capabilityStatus ?? "error";
      const message =
        status === "missing_permission"
          ? `${describe(e)}. ${label} need the application permission ${DIRECTORY_PERMISSION[type]} with admin consent.`
          : describe(e);
      const retryAfterMs = provider?.retryAfterMs ?? null;
      if (provider?.transient) this.transient.set(cap, retryAfterMs);
      if (provider?.throttled) await this.throttled(retryAfterMs);
      this.results[cap] = { status: "failed", message };
      this.capabilities[cap] = {
        status,
        message,
        checkedAt,
        ...kept,
        ...(provider?.transient && retryAfterMs !== null
          ? { waitUntil: new Date(Date.now() + retryAfterMs).toISOString() }
          : {}),
        ...(provider?.throttled && retryAfterMs !== null ? { throttled: true } : {}),
      } satisfies CapabilityStatus;
      await this.log(
        status === "error" ? "error" : "warn",
        `${label}: ${message}`,
        `${cap}: ${status} (${errorClass(e)})`,
      );
    } finally {
      this.stats[`requests_${cap}`] = this.deps.reader.requestCount - requests;
      this.stats[`ms_${cap}`] = Date.now() - started;
    }
  }

  /** Microsoft limits a tenant and application together, so every connection of both waits. */
  private async throttled(retryAfterMs: number | null) {
    if (retryAfterMs === null || retryAfterMs <= 0) return;
    const until = new Date(Date.now() + retryAfterMs).toISOString();
    this.extendWait(until);
    const { error } = await this.db.rpc("sync_record_quota_wait", {
      p_job_id: this.job.id,
      p_scope: QUOTA_SCOPE,
      p_until: until,
    });
    const fence = fenceErrorFromDb(error);
    if (fence) throw fence;
  }

  // ------------------------------------------------------------------ outcome
  private async complete(): Promise<SyncOutcome> {
    this.assertLease();
    const entries = Object.entries(this.results) as [
      DirectoryCapability,
      SyncOutcome["capabilityResults"][string],
    ][];
    const names = (status: string) =>
      entries
        .filter(([, r]) => r.status === status)
        .map(([c]) => DIRECTORY_SHORT[TYPE_OF_CAPABILITY[c]]);
    const failed = names("failed");
    const skipped = names("skipped");
    const read = names("succeeded");
    const status: SyncOutcome["status"] =
      read.length === entries.length
        ? "succeeded"
        : failed.length === entries.length
          ? "failed"
          : "partial";
    const message =
      [
        failed.length ? `Not read: ${joinNames(failed)}` : null,
        skipped.length ? `Postponed: ${joinNames(skipped)}` : null,
      ]
        .filter(Boolean)
        .join("; ") || null;
    this.stats.api_requests = this.deps.reader.requestCount;
    await this.finishConnection(directorySummary, read.length > 0);
    // Uses the capability dates just stored, so only dates of a complete read are announced.
    if (this.results.directory_applications || this.results.directory_service_principals) {
      const { error } = await this.db.rpc("sync_notify_credentials", { p_job_id: this.job.id });
      const fence = fenceErrorFromDb(error);
      if (fence) throw fence;
      if (error)
        await this.log(
          "warn",
          "Announcing credential end dates failed; maintenance repeats it",
          "credential notices: failed",
        );
    }
    if (status === "failed") await this.notifyFailure(message);
    await this.log("info", `Sync finished: ${status}`, `finished: ${status}`);
    const waits = [...this.transient.values()].filter((v): v is number => v !== null);
    return {
      status,
      capabilityResults: this.results,
      stats: this.stats,
      errorSummary: message,
      ...(this.transient.size
        ? {
            followUp: {
              capabilities: [...this.transient.keys()],
              retryAfterMs: waits.length ? Math.max(...waits) : null,
            },
          }
        : {}),
    };
  }

  private async fail(message: string, permanent = false): Promise<SyncOutcome> {
    this.assertLease();
    if (this.connection) await this.notifyFailure(message);
    return {
      status: "failed",
      capabilityResults: this.results,
      stats: { ...this.stats, api_requests: this.deps.reader.requestCount },
      errorSummary: message.slice(0, 2000),
      ...(permanent ? { permanent: true } : {}),
    };
  }

  /** The state of the lists as stored now; null when it cannot be read, undefined without a row. */
  private async storedState(): Promise<StoredState | null | undefined> {
    const { data, error } = await this.db
      .from("cloud_connections")
      .select("capabilities, updated_at")
      .eq("id", this.connection.id)
      .eq("organization_id", this.job.organization_id)
      .maybeSingle();
    const fence = fenceErrorFromDb(error);
    if (fence) throw fence;
    if (error) return null;
    return data
      ? {
          capabilities: (data.capabilities ?? {}) as DirectoryCapabilities,
          updatedAt: data.updated_at,
        }
      : undefined;
  }

  /**
   * `state` is the connection's own state, or how it follows from its lists. The lists are
   * written over what is stored at that moment: a list that the database finished storing after
   * its answer was lost keeps the newer date, also when that happens during this very step. What
   * is stored has to be known for that: when it cannot be read three times, nothing is written
   * and the job fails.
   */
  private async finishConnection(
    state:
      { status: "active" | "degraded" | "error"; message: string | null } | typeof directorySummary,
    success: boolean,
  ) {
    const at = this.now.toISOString();
    let unreadable = 0;
    for (let attempt = 0; attempt < 6; attempt++) {
      if (attempt) await new Promise((r) => setTimeout(r, 100 * attempt));
      const stored = await this.storedState();
      if (stored === undefined) return;
      if (!stored) {
        if (++unreadable === 3) break;
        continue;
      }
      const capabilities = withStoredDates(
        { ...this.previous, ...this.capabilities },
        stored.capabilities,
      );
      const { status, message } = typeof state === "function" ? state(capabilities) : state;
      const update = this.db
        .from("cloud_connections")
        .update({
          status,
          status_message: message?.slice(0, 1000) ?? null,
          capabilities: capabilities as JsonValue,
          last_sync_at: at,
          ...(success ? { last_successful_sync_at: at } : {}),
          ...(this.permissionCheck
            ? { permission_check: this.permissionCheck as unknown as JsonValue }
            : {}),
        })
        .eq("id", this.connection.id)
        .eq("organization_id", this.job.organization_id)
        .eq("updated_at", stored.updatedAt);
      if (must(await update.select("id"), "Saving the connection state").length) return;
    }
    throw new StageError("Saving the connection state failed");
  }

  private async progress(progress: number, stage: string) {
    await this.db
      .from("sync_jobs")
      .update({ progress, stage, heartbeat_at: new Date().toISOString() })
      .eq("id", this.job.id)
      .eq("organization_id", this.job.organization_id);
  }

  /** `message` is the tenant's job event; `console` is the operator's line and names no data. */
  private async log(level: Level, message: string, console: string) {
    this.deps.onLog?.(level, console);
    await this.db.from("sync_job_events").insert({
      organization_id: this.job.organization_id,
      job_id: this.job.id,
      level,
      message: message.slice(0, 2000),
    });
  }

  private async notifyFailure(message: string | null) {
    await this.db.rpc("create_notification", {
      p_org: this.job.organization_id,
      p_client: this.job.client_id,
      p_category: "sync_failed",
      p_severity: "high",
      p_title: `Sync failed for ${this.connection.display_name}`.slice(0, 200),
      p_body: (message ?? "").slice(0, 1000),
      p_link: "/connections",
      p_dedupe_key: `sync-failed:${this.job.id}`,
      p_permission: "connections.view",
    });
  }
}

interface StoredState {
  capabilities: DirectoryCapabilities;
  updatedAt: string;
}

/** A stored complete read that is newer than what this job knows about the list stays. */
function withStoredDates(
  own: DirectoryCapabilities,
  stored: DirectoryCapabilities | undefined,
): DirectoryCapabilities {
  const out = { ...own };
  for (const type of DIRECTORY_OBJECT_TYPES) {
    const cap = CAPABILITY_OF_TYPE[type];
    const at = Date.parse(stored?.[cap]?.lastCompleteAt ?? "");
    if (at > (Date.parse(out[cap]?.lastCompleteAt ?? "") || 0)) out[cap] = stored![cap];
  }
  return out;
}

function must<T>(
  res: { data: T; error: { message: string; code?: string } | null },
  what: string,
): NonNullable<T> {
  const fence = fenceErrorFromDb(res.error);
  if (fence) throw fence;
  // Database error text can contain row values; only the code is kept (F-240).
  if (res.error) throw new StageError(`${what} failed (database error ${safeDbCode(res.error)})`);
  return res.data as NonNullable<T>;
}

/** Microsoft Entra ID refused the application, or Microsoft Graph refused its token. */
function isSignInFailure(e: unknown): boolean {
  return (
    e instanceof GraphAuthError ||
    (e instanceof ProviderReadError && (e as { status?: unknown }).status === 401)
  );
}

function describe(e: unknown): string {
  return e instanceof ProviderReadError ||
    e instanceof IncompleteResultError ||
    e instanceof GraphAuthError ||
    e instanceof StageError
    ? e.message
    : "Unexpected error";
}

function errorClass(e: unknown): string {
  if (e instanceof GraphAuthError) return "authentication failed";
  if (e instanceof IncompleteResultError) return "incomplete response";
  if (e instanceof ProviderReadError) {
    if (e.transient) return "temporary error or throttling";
    return e.capabilityStatus === "missing_permission" ? "missing permission" : "provider error";
  }
  return "unexpected error";
}

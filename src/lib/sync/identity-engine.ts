import type { SupabaseClient } from "@supabase/supabase-js";
import { IncompleteResultError, ProviderReadError } from "@/lib/cloud/contract";
import { GraphAuthError } from "@/lib/cloud/providers/graph/auth";
import { notChecked, readsMembersTogether } from "@/lib/cloud/providers/graph/permissions";
import type { GraphReader } from "@/lib/cloud/providers/graph/reader";
import type {
  RelationResult,
  RelationRow,
  StoredObject,
} from "@/lib/cloud/providers/graph/relations";
import { connectionLabel } from "@/lib/domain/connection-name";
import {
  CAPABILITY_OF_RELATION,
  CAPABILITY_OF_TYPE,
  DIRECTORY_LABEL,
  DIRECTORY_OBJECT_TYPES,
  DIRECTORY_PERMISSION,
  DIRECTORY_RELATIONS,
  DIRECTORY_SHORT,
  directorySummary,
  identityCapabilityText,
  isDirectoryCapability,
  isIdentityCapability,
  isRelationCapability,
  joinNames,
  parsePermissionCheck,
  RELATION_LABEL,
  RELATION_OF_CAPABILITY,
  TYPE_OF_CAPABILITY,
  TYPE_OF_RELATION,
  writePermissionMessage,
  writeUnreadMessage,
  type DirectoryCapabilities,
  type DirectoryObjectType,
  type DirectoryRelation,
  type IdentityCapability,
  type PermissionCheck,
} from "@/lib/domain/directory";
import { hasLimits, relationLimitText } from "@/lib/domain/directory-relations";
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
 * - Owners, granted permissions, federated credentials and members are read after the lists. Each
 *   has its own result: one that fails never changes what a list says, nor the connection's state.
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
  user: 10,
  group: 25,
  application: 35,
  service_principal: 45,
};
const RELATION_PROGRESS: Record<DirectoryRelation, number> = {
  application_owner: 60,
  service_principal_owner: 68,
  granted_permission: 76,
  federated_credential: 84,
  group_member: 90,
};
/** APIs whose permission names are read in one run. */
const MAX_APIS = 500;
/** Links handed to the database at once, besides `STAGE_ROWS` objects. */
const STAGE_LINKS = 2_000;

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
  private readonly transient = new Map<IdentityCapability, number | null>();
  /** Lists that could not be read in this run, and whether a later one may be able to. */
  private readonly unread = new Map<DirectoryObjectType, { transient: boolean }>();
  /** Permissions the app registrations ask for: application id of the API → "role:id". */
  private readonly requested = new Map<string, Set<string>>();
  /** Object id → application id of the enterprise applications read in this run. */
  private readonly appIds = new Map<string, string>();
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

    const { types, relations } = this.requestedSources();
    for (const type of types) {
      this.assertLease();
      await this.progress(PROGRESS[type], CAPABILITY_OF_TYPE[type]);
      await this.source(type);
    }
    for (const relation of relations) {
      this.assertLease();
      await this.progress(RELATION_PROGRESS[relation], CAPABILITY_OF_RELATION[relation]);
      await this.relation(relation);
    }
    return this.complete();
  }

  /** Everything, or only what an automatic retry was queued for. */
  private requestedSources(): {
    types: readonly DirectoryObjectType[];
    relations: readonly DirectoryRelation[];
  } {
    const wanted = this.job.trigger === "retry" ? (this.job.retry_capabilities ?? []) : [];
    const types = wanted.filter(isDirectoryCapability).map((c) => TYPE_OF_CAPABILITY[c]);
    const relations = wanted.filter(isRelationCapability).map((c) => RELATION_OF_CAPABILITY[c]);
    return types.length || relations.length
      ? {
          types: DIRECTORY_OBJECT_TYPES.filter((t) => types.includes(t)),
          relations: DIRECTORY_RELATIONS.filter((r) => relations.includes(r)),
        }
      : { types: DIRECTORY_OBJECT_TYPES, relations: DIRECTORY_RELATIONS };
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
  private markUnread(message: string, sources?: readonly IdentityCapability[], until?: string) {
    const all = [
      ...DIRECTORY_OBJECT_TYPES.map((t) => CAPABILITY_OF_TYPE[t]),
      // One that was never read has no state that this run could change.
      ...DIRECTORY_RELATIONS.map((r) => CAPABILITY_OF_RELATION[r]).filter((c) => this.previous[c]),
    ];
    for (const cap of sources ?? all) {
      const previous = this.previous[cap];
      if (previous?.status === "missing_permission") continue;
      const waitUntil = until ?? previous?.waitUntil;
      this.capabilities[cap] = {
        status: "error",
        message,
        checkedAt: this.now.toISOString(),
        ...lastRead(previous),
        ...(waitUntil ? { waitUntil } : {}),
        ...(previous?.throttled ? { throttled: true } : {}),
      };
    }
  }

  // ------------------------------------------------------------------ one list or relation
  private async source(type: DirectoryObjectType) {
    const cap = CAPABILITY_OF_TYPE[type];
    await this.read(cap, DIRECTORY_LABEL[type], DIRECTORY_PERMISSION[type], async (commit) => {
      const rows = await this.deps.reader.read(type);
      this.assertLease();
      for (let i = 0; i < rows.length; i += STAGE_ROWS)
        await this.stage("directory_object", rows.slice(i, i + STAGE_ROWS), DIRECTORY_SHORT[type]);
      commit(rows.length);
      must(
        await this.db.rpc("sync_commit_directory", {
          p_job_id: this.job.id,
          p_object_type: type,
          p_expected: rows.length,
          p_now: this.now.toISOString(),
        }),
        `Saving ${DIRECTORY_SHORT[type]}`,
      );
      for (const row of rows) {
        if (type === "service_principal" && row.app_id) this.appIds.set(row.object_id, row.app_id);
        for (const p of row.requested ?? [])
          this.want(p.resourceAppId, `${p.kind}:${p.permissionId}`);
      }
      return { count: rows.length, text: `${rows.length} read` };
    });
    const result = this.results[cap];
    if (result?.status !== "succeeded")
      this.unread.set(type, { transient: this.transient.has(cap) });
  }

  private want(api: string, permission: string) {
    const known = this.requested.get(api);
    if (known) known.add(permission);
    else this.requested.set(api, new Set([permission]));
  }

  private async relation(relation: DirectoryRelation) {
    const cap = CAPABILITY_OF_RELATION[relation];
    const type = TYPE_OF_RELATION[relation];
    const unread = this.unread.get(type);
    if (unread) {
      // Its objects are not known in this run. With a passing problem both are read again.
      const message = `Not read in this run, because the ${DIRECTORY_SHORT[type]} could not be read`;
      this.results[cap] = { status: unread.transient ? "skipped" : "failed", message };
      if (unread.transient) this.transient.set(cap, null);
      this.capabilities[cap] = {
        status: this.capabilities[CAPABILITY_OF_TYPE[type]]?.status ?? "error",
        message,
        checkedAt: this.now.toISOString(),
        ...lastRead(this.previous[cap]),
      };
      await this.log("info", `${RELATION_LABEL[relation]}: ${message}`, `${cap}: skipped, no list`);
      return;
    }
    await this.read(cap, RELATION_LABEL[relation], DIRECTORY_PERMISSION[type], async (commit) => {
      const saved = this.relationBuffer(cap);
      const granted = new Map<string, Set<string>>();
      const result = await this.deps.reader.readRelation(relation, {
        stored: () => this.storedObjects(type),
        // Without one of these permissions Microsoft refuses the combined request every time.
        ...(relation === "group_member" && !this.membersTogether() ? { together: false } : {}),
        order: (ids) => this.longestUnread(relation, ids),
        save: async (rows) => {
          this.assertLease();
          if (relation === "granted_permission")
            for (const l of rows.flatMap((r) => r.links)) {
              if (!l.target_id) continue;
              const roles = granted.get(l.target_id) ?? new Set();
              granted.set(l.target_id, roles.add(`role:${String(l.details?.roleId)}`));
            }
          await saved.add(rows);
        },
      });
      await saved.flush();
      const names = relation === "granted_permission" ? await this.permissionNames(granted) : null;
      const incomplete = [incompleteText(result), names?.message ?? null]
        .filter((m): m is string => m !== null)
        .join(". ");
      const transient = result.transient ?? names?.transient ?? null;
      if (transient) this.transient.set(cap, transient.retryAfterMs);
      this.assertLease();
      commit(result.links);
      const stored = must(
        await this.db.rpc("sync_commit_directory_links", {
          p_job_id: this.job.id,
          p_relation: relation,
          p_expected: saved.staged,
          p_now: this.now.toISOString(),
          ...(incomplete ? { p_incomplete: incomplete.slice(0, 500) } : {}),
        }),
        `Saving ${identityCapabilityText(cap)}`,
      );
      return {
        count: result.links,
        text: `${result.links} read for ${result.objects} ${DIRECTORY_SHORT[type]}`,
        // The database decides it from the reads of the single objects, this run's and earlier ones.
        capability: (stored as { capability?: CapabilityStatus }).capability,
        ...(incomplete ? { incomplete: incomplete.slice(0, 500) } : {}),
      };
    });
  }

  private async stage(
    kind: "directory_object" | "directory_link" | "directory_api",
    rows: readonly unknown[],
    what: string,
  ) {
    must(
      await this.db.rpc("sync_stage_rows", {
        p_job_id: this.job.id,
        p_kind: kind,
        p_rows: rows as unknown as JsonValue,
      }),
      `Saving ${what}`,
    );
  }

  /** Parts of what was not read to its end. Retention would remove them later. */
  private async discardParts() {
    const { error } = await this.db.rpc("sync_stage_reset", { p_job_id: this.job.id });
    const fence = fenceErrorFromDb(error);
    if (fence) throw fence;
  }

  /** Hands the parts of a relation to the database in batches, one after the other. */
  private relationBuffer(cap: IdentityCapability) {
    let rows: RelationRow[] = [];
    let links = 0;
    let queue: Promise<void> = Promise.resolve();
    const state = {
      staged: 0,
      flush: async () => {
        const batch = rows;
        rows = [];
        links = 0;
        if (batch.length) {
          state.staged += batch.length;
          queue = queue.then(() =>
            this.stage("directory_link", batch, identityCapabilityText(cap)),
          );
        }
        await queue;
      },
      add: async (more: RelationRow[]) => {
        for (const r of more) {
          rows.push(r);
          links += r.links.length;
        }
        if (rows.length >= STAGE_ROWS || links >= STAGE_LINKS) await state.flush();
      },
    };
    return state;
  }

  /** Whether the application may ask for groups together with their members. */
  private membersTogether(): boolean {
    const check = this.permissionCheck ?? parsePermissionCheck(this.connection.permission_check);
    return !!check && readsMembersTogether(check);
  }

  private async storedObjects(type: DirectoryObjectType): Promise<StoredObject[]> {
    const rows = await byObjectId((after) =>
      this.db
        .from("directory_objects")
        .select("object_id, group_types:properties->groupTypes")
        .eq("connection_id", this.connection.id)
        .eq("object_type", type)
        .is("not_returned_since", null)
        // The list this relation belongs to was just read. One it did not return is probably deleted:
        // asking for it would only be refused, and the next list decides.
        .is("missing_since", null)
        .gt("object_id", after)
        .order("object_id")
        .limit(PAGE),
    );
    return rows.map(({ object_id: id, group_types: types }) => ({
      id,
      ...(Array.isArray(types) ? { microsoft365: types.includes("Unified") } : {}),
    }));
  }

  /** More objects than one run reads alone: those that have waited longest come first. */
  private async longestUnread(relation: DirectoryRelation, ids: string[]): Promise<string[]> {
    const rows = await byObjectId((after) =>
      this.db
        .from("directory_link_reads")
        .select("object_id, read_at")
        .eq("connection_id", this.connection.id)
        .eq("relation", relation)
        .gt("object_id", after)
        .order("object_id")
        .limit(PAGE),
    );
    const read = new Map(rows.map((r) => [r.object_id, r.read_at ?? ""]));
    return [...ids].sort(
      (a, b) => (read.get(a) ?? "").localeCompare(read.get(b) ?? "") || a.localeCompare(b),
    );
  }

  /**
   * The names of the granted and requested permissions. Without them a permission is shown by its
   * identifier, so a name that cannot be read does not hold back what was granted.
   */
  private async permissionNames(granted: ReadonlyMap<string, Set<string>>): Promise<{
    message: string | null;
    transient: { retryAfterMs: number | null } | null;
  }> {
    const objectIds = new Map([...this.appIds].map(([object, app]) => [app, object]));
    const apis = new Map<
      string,
      { api: { id: string } | { appId: string }; wanted: Set<string> }
    >();
    for (const [id, wanted] of granted) apis.set(id, { api: { id }, wanted: new Set(wanted) });
    for (const [appId, wanted] of this.requested) {
      const id = objectIds.get(appId);
      // An API without an enterprise application in this tenant publishes nothing here.
      if (!id && this.appIds.size) continue;
      const known = id ? apis.get(id) : undefined;
      if (known) for (const w of wanted) known.wanted.add(w);
      else apis.set(id ?? `app:${appId}`, { api: id ? { id } : { appId }, wanted });
    }
    const todo = [...apis.values()];
    let unread = Math.max(0, todo.length - MAX_APIS);
    todo.length = Math.min(todo.length, MAX_APIS);
    let transient: { retryAfterMs: number | null } | null = null;
    while (todo.length && !transient) {
      this.assertLease();
      const batch = todo.splice(0, 4);
      const read = await Promise.all(
        batch.map(({ api, wanted }) =>
          this.deps.reader.readApiPermissions(api, wanted).catch((e: unknown) => {
            if (isSignInFailure(e) || isFenceError(e)) throw e;
            unread++;
            if (e instanceof ProviderReadError && e.transient)
              transient = { retryAfterMs: e.retryAfterMs };
            return null;
          }),
        ),
      );
      const rows = read.filter((r) => r !== null && r.permissions.length);
      if (rows.length) await this.stage("directory_api", rows, "permission names");
    }
    unread += todo.length;
    return {
      message: unread ? "The names of some permissions could not be read" : null,
      transient,
    };
  }

  /**
   * Reads and stores one source. `work` calls `commit` right before the database stores the
   * result, so that an answer lost after that point can be recognized.
   */
  private async read(
    cap: IdentityCapability,
    label: string,
    permission: string,
    work: (commit: (count: number) => void) => Promise<{
      count: number;
      text: string;
      incomplete?: string;
      /** As the database stored it, where it knows more than that the read succeeded. */
      capability?: CapabilityStatus;
    }>,
  ) {
    const previous = this.previous[cap];
    const ownWait = previous?.waitUntil ? Date.parse(previous.waitUntil) - Date.now() : 0;
    const wait = Math.max(this.remainingWait(), Number.isFinite(ownWait) ? ownWait : 0);
    if (wait > 0) {
      const until = new Date(Date.now() + wait).toISOString();
      const message = `Not read in this run: Microsoft Graph asked CloudLedger to wait until ${until}`;
      this.results[cap] = { status: "skipped", message };
      this.transient.set(cap, wait);
      this.markUnread(message, [cap], until);
      await this.log("info", `${label}: ${message}`, `${cap}: skipped, provider wait`);
      return;
    }
    const checkedAt = this.now.toISOString();
    const requests = this.deps.reader.requestCount;
    const started = Date.now();
    let committing: number | null = null;
    try {
      const { count, text, capability, ...read } = await work((n) => (committing = n));
      // The database can also find an object of the list that this read did not cover.
      const incomplete = read.incomplete ?? capability?.message;
      const relation = isRelationCapability(cap) ? RELATION_OF_CAPABILITY[cap] : null;
      const limits = relation && hasLimits(capability) ? relationLimitText(relation) : null;
      if (incomplete) {
        this.results[cap] = { status: "partial", count, message: incomplete };
        const wait = this.transient.get(cap);
        this.capabilities[cap] = {
          ...(capability ?? {
            status: "partial",
            message: incomplete,
            checkedAt,
            ...lastRead(previous),
          }),
          ...(wait ? { waitUntil: new Date(Date.now() + wait).toISOString() } : {}),
        };
        await this.log("warn", `${label}: ${text}. ${incomplete}`, `${cap}: read in part`);
        return;
      }
      // A documented limit is no failure of this run: another one would read the same.
      this.results[cap] = { status: "succeeded", count, ...(limits ? { message: limits } : {}) };
      this.capabilities[cap] = capability ?? {
        status: "available",
        checkedAt,
        lastCompleteAt: checkedAt,
      };
      await this.log(
        "info",
        `${label}: ${text}${limits ? `. ${limits}` : ""}`,
        `${cap}: read${limits ? " with limits" : ""}`,
      );
    } catch (e) {
      if (isFenceError(e)) throw e;
      this.assertLease();
      // The answer to the last step can get lost although the database stored the list. The
      // stored state decides, so that a list that was replaced does not keep its earlier date.
      const stored =
        committing !== null ? (await this.storedState())?.capabilities[cap] : undefined;
      if (committing !== null && stored && sameTime(stored.checkedAt, checkedAt)) {
        // Without a message only the documented limits are missing.
        const partial = stored.status === "partial" && !!stored.message;
        if (stored.status === "partial" || stored.status === "available") {
          this.results[cap] = partial
            ? { status: "partial", count: committing, message: stored.message ?? "" }
            : { status: "succeeded", count: committing };
          this.capabilities[cap] =
            stored.status === "partial"
              ? stored
              : { status: "available", checkedAt, lastCompleteAt: checkedAt };
          await this.log(
            partial ? "warn" : "info",
            `${label}: ${committing} read${partial ? `. ${stored.message}` : ""}`,
            `${cap}: read, answer was lost`,
          );
          return;
        }
      }
      const provider = e instanceof ProviderReadError ? e : null;
      const status = provider?.capabilityStatus ?? "error";
      const message =
        status === "missing_permission"
          ? `${describe(e)}. ${label} need the application permission ${permission} with admin consent.`
          : describe(e);
      const retryAfterMs = provider?.retryAfterMs ?? null;
      if (provider?.transient) this.transient.set(cap, retryAfterMs);
      if (provider?.throttled) await this.throttled(retryAfterMs);
      this.results[cap] = { status: "failed", message };
      this.capabilities[cap] = {
        status,
        message,
        checkedAt,
        ...lastRead(previous),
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
      IdentityCapability,
      SyncOutcome["capabilityResults"][string],
    ][];
    const names = (status: string) =>
      entries.filter(([, r]) => r.status === status).map(([c]) => identityCapabilityText(c));
    const failed = names("failed");
    const skipped = names("skipped");
    const partial = names("partial");
    const read = [...names("succeeded"), ...partial];
    // Without a single list there is nothing its owners or members could make up for.
    const lists = entries.filter(([c]) => isDirectoryCapability(c));
    const status: SyncOutcome["status"] = entries.every(([, r]) => r.status === "succeeded")
      ? "succeeded"
      : (lists.length ? lists : entries).every(([, r]) => r.status === "failed")
        ? "failed"
        : "partial";
    const message =
      [
        failed.length ? `Not read: ${joinNames(failed)}` : null,
        partial.length ? `Read in part: ${joinNames(partial)}` : null,
        skipped.length ? `Postponed: ${joinNames(skipped)}` : null,
      ]
        .filter(Boolean)
        .join("; ") || null;
    this.stats.api_requests = this.deps.reader.requestCount;
    await this.finishConnection(directorySummary, read.length > 0);
    if (failed.length) await this.discardParts();
    // Uses the capability dates just stored, so only dates of a complete read are announced. The
    // same call announces the last owner of an application that is gone and high-impact grants.
    if (Object.keys(this.results).some((c) => ANNOUNCED.has(c))) {
      const { error } = await this.db.rpc("sync_notify_credentials", { p_job_id: this.job.id });
      const fence = fenceErrorFromDb(error);
      if (fence) throw fence;
      if (error)
        await this.log(
          "warn",
          "Announcing credential end dates and changes failed; maintenance repeats it",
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
      p_title: `Sync failed for ${connectionLabel({
        displayName: this.connection.display_name,
        provider: "microsoft_graph",
      })}`.slice(0, 200),
      p_body: (message ?? "").slice(0, 1000),
      p_link: "/connections",
      p_dedupe_key: `sync-failed:${this.job.id}`,
      p_permission: "connections.view",
    });
  }
}

const ANNOUNCED: ReadonlySet<string> = new Set<IdentityCapability>([
  "directory_applications",
  "directory_service_principals",
  "directory_application_owners",
  "directory_granted_permissions",
]);

/** What an attempt that read nothing leaves as it was: the stored data is still of these reads. */
const lastRead = (s: CapabilityStatus | undefined) => ({
  ...(s?.lastCompleteAt ? { lastCompleteAt: s.lastCompleteAt } : {}),
  ...(s?.limitedAt ? { limitedAt: s.limitedAt } : {}),
});

const sameTime = (a: string | undefined, b: string) => !!a && Date.parse(a) === Date.parse(b);

/**
 * Why the answer does not cover every object. A documented limit of one object is not among the
 * reasons: the database finds those (`limitedAt`), and they are no failure. Without a number: this
 * text is part of the connection, which can be managed without `identity.view`.
 */
function incompleteText(r: RelationResult): string | null {
  const parts = [
    (r.unread.refused ?? 0) + (r.unread.failed ?? 0)
      ? "Microsoft Graph gave no answer for some objects"
      : null,
    r.unread.limit ? "Some objects wait for a later synchronization (limit per run)" : null,
  ].filter((p) => p !== null);
  return parts.length ? parts.join(". ") : null;
}

interface StoredState {
  capabilities: DirectoryCapabilities;
  updatedAt: string;
}

const readAt = (s: CapabilityStatus | undefined) =>
  Math.max(Date.parse(s?.lastCompleteAt ?? "") || 0, Date.parse(s?.limitedAt ?? "") || 0);

/**
 * What is stored about a source stays when it is of a newer read than what this job knows, or of the
 * same read and a later attempt: a source this job did not ask for keeps a failure recorded meanwhile.
 */
function withStoredDates(
  own: DirectoryCapabilities,
  stored: DirectoryCapabilities | undefined,
): DirectoryCapabilities {
  const out = { ...own };
  for (const cap of Object.keys(stored ?? {}).filter(isIdentityCapability)) {
    const [theirs, mine] = [stored![cap], out[cap]];
    const newer =
      readAt(theirs) - readAt(mine) ||
      (Date.parse(theirs?.checkedAt ?? "") || 0) - (Date.parse(mine?.checkedAt ?? "") || 0);
    if (newer > 0) out[cap] = theirs;
  }
  return out;
}

/** The Data API returns at most 1,000 rows per request, so a longer list is read in steps. */
const PAGE = 1000;
async function byObjectId<T extends { object_id: string }>(
  page: (after: string) => PromiseLike<{
    data: T[] | null;
    error: { message: string; code?: string } | null;
  }>,
): Promise<T[]> {
  const rows: T[] = [];
  for (let after = ""; ;) {
    const part = must(await page(after), "Reading the stored objects");
    for (const row of part) rows.push(row);
    if (part.length < PAGE) return rows;
    after = part.at(-1)!.object_id;
  }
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

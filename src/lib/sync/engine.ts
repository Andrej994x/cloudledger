import { createHash, randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  advisorInactive,
  IncompleteResultError,
  incompleteText,
  ProviderReadError,
  serviceHealthOpen,
  type AdvisorStatus,
  type CloudProvider,
  type HealthSignal,
  type IncompleteReason,
  type MetricErrorCode,
  type MetricQuery,
  type MetricSeries,
  safeMetricErrorCode,
  type NormalizedResource,
  type RelationshipRef,
  type ServiceHealthType,
} from "@/lib/cloud/contract";
import { safeDbCode } from "@/lib/errors/safe";
import * as m from "@/lib/data/mappers";
import { readAll } from "@/lib/data/read-all";
import { budgetSpend, evaluateBudget, newlyCrossed } from "@/lib/domain/budgets";
import { classifyResource, sortRules } from "@/lib/domain/classification";
import { compareSnapshots } from "@/lib/domain/config-diff";
import { costCoverage, detectAnomalies, denseDailySeries } from "@/lib/domain/costs";
import { addDays, toISODate } from "@/lib/domain/dates";
import { reportsHealth } from "@/lib/domain/health";
import {
  NOT_RETURNED_KEY,
  notReturnedSince,
  withNotReturned,
  withoutNotReturned,
} from "@/lib/domain/not-returned";
import {
  composeEvidence,
  evidenceBySource,
  hasSource,
  itemEvidence,
  savingsSourceOf,
  withAdvisorStatus,
  type RecommendationSource,
} from "@/lib/domain/recommendation-sources";
import {
  advisorCategory,
  advisorConcern,
  CPU_EVIDENCE_RULES,
  cpuEvidenceResources,
  dedupeRecommendations,
  evaluateRecommendations,
  RECOMMENDATION_RULES,
  RESOURCE_SET_RULES,
  recommendationKey,
  staleRecommendationIds,
  type RecommendationDraft,
  type ResourceCost,
} from "@/lib/domain/recommendations";
import type {
  Capability,
  CapabilityStatus,
  HealthState,
  MetricPoint,
  Relationship,
  Resource,
} from "@/lib/domain/types";
import type { Database, Json, Tables, TablesInsert, TablesUpdate } from "@/types/database";

/**
 * Synchronization engine: runs one claimed `sync_jobs` row for one cloud connection.
 *
 * - Uses the privileged client (the worker is a trusted system component), but every read
 *   and write is filtered by the job's organization, client and connection ids, which are
 *   re-read from the database rather than trusted from the job payload.
 * - Capabilities are independent: a missing permission for costs does not prevent inventory
 *   from syncing. Each outcome is recorded per capability on the job and the connection.
 * - Missing data is never written as zero. Findings are only resolved from a complete
 *   inventory snapshot; recommendations are only retired for rules that actually ran.
 * - Provider access goes only through the provider-neutral `CloudProvider` contract
 *   (src/lib/cloud/contract.ts, G-04); the Azure adapter is read-only by construction
 *   (see ArmTransport).
 */

type Db = SupabaseClient<Database>;
type JobRow = Tables<"sync_jobs">;
type Level = "info" | "warn" | "error";
type JsonValue = NonNullable<Json>;

export interface SyncDeps {
  db: Db;
  /** The connection's provider adapter (Azure: `AzureProvider`). */
  provider: CloudProvider;
  now?: () => Date;
  /** Extra sink for job log lines (the job event table is always written). */
  onLog?: (level: Level, message: string) => void;
  /**
   * Aborted by the worker when the database rejects a write of this job's lease (the job
   * was recovered/re-claimed, or its connection was disabled). The abort reason is thrown.
   */
  signal?: AbortSignal;
}

export interface SyncOutcome {
  status: "succeeded" | "partial" | "failed";
  capabilityResults: Record<
    string,
    { status: "succeeded" | "partial" | "skipped" | "failed"; message?: string; count?: number }
  >;
  stats: Record<string, number>;
  errorSummary: string | null;
  /**
   * Capabilities that failed, or are incomplete, for a temporary reason such as Azure
   * throttling, and the longest wait Azure asked for. The worker queues a bounded follow-up
   * for them (CB-12).
   */
  followUp?: { capabilities: Capability[]; retryAfterMs: number | null };
}

const COST_DAYS_INITIAL = 90;
const COST_DAYS_INCREMENTAL = 10;
/** Days into a month during which the previous month is still read again (restatements). */
const COST_PREVIOUS_MONTH_DAYS = 5;
const METRIC_DAYS = 14;
const MAX_METRIC_RESOURCES = 200;
const ACTIVITY_DAYS_INITIAL = 7;
/** Activity Log keeps 90 days; a catch-up window never reaches further back. */
const ACTIVITY_DAYS_MAX = 89;

const KIND_CAPABILITIES: Record<string, readonly Capability[]> = {
  full: [
    "inventory",
    "resource_health",
    "service_health",
    "defender",
    "secure_score",
    "costs",
    "metrics",
    "activity",
    "advisor",
  ],
  inventory: ["inventory", "resource_health", "service_health"],
  costs: ["costs"],
  security: ["defender", "secure_score"],
  metrics: ["metrics"],
  activity: ["activity"],
  validate: [],
};

class StageError extends Error {}

/**
 * What a stage reports. `partial` explains why the stage's result is known to be incomplete
 * (B2-W1): the capability is then shown as partial and nothing is inferred from absence.
 */
interface StageResult {
  count: number;
  partial?: string;
  /** The incompleteness is temporary (for example throttling); see SyncOutcome.followUp. */
  transient?: { retryAfterMs: number | null };
  /** Shown with a complete result, e.g. that Azure published no signal at all (CB-14). */
  note?: string;
}

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/** One metric query window: complete UTC buckets only (CB-10). */
interface MetricWindow {
  interval: "P1D" | "PT1H";
  sizeMs: number;
  from: string;
  to: string;
  fromMs: number;
  toMs: number;
}

/**
 * The daily window (the last `days` complete UTC days) and the hourly window (the last 48
 * complete UTC hours). Both start and end on a bucket boundary, so the bucket still in
 * progress is never requested (CB-10).
 */
export function metricWindows(now: Date, days: number): MetricWindow[] {
  const hourEnd = Math.floor(now.getTime() / HOUR_MS) * HOUR_MS;
  const dayEnd = Math.floor(now.getTime() / DAY_MS) * DAY_MS;
  const w = (interval: MetricWindow["interval"], sizeMs: number, toMs: number, n: number) => {
    const fromMs = toMs - n * sizeMs;
    return {
      interval,
      sizeMs,
      fromMs,
      toMs,
      from: new Date(fromMs).toISOString(),
      to: new Date(toMs).toISOString(),
    };
  };
  return [w("P1D", DAY_MS, dayEnd, days), w("PT1H", HOUR_MS, hourEnd, 48)];
}

interface MetricOutcome {
  resource: Resource;
  status: "collected" | "no_data" | "rejected" | "partial" | "deferred" | "failed";
  points: number;
  failure: unknown;
  metricErrors: { metric: string; code: MetricErrorCode }[];
  /** Metrics for which Azure returned points but none could be used (CX-C1-03). */
  rejectedMetrics: string[];
}

/** Plain words for each metric error code (CB-70); the codes themselves are allowlisted. */
const METRIC_ERROR_TEXT: Record<MetricErrorCode, string> = {
  ProviderError: "Azure reported an error",
  NotReturned: "not returned",
  InvalidRequest: "rejected as not valid",
  IntervalAdjusted: "returned in another time grain",
};

/** Share of a run's metric reads given to resources deferred by a temporary failure. */
const METRIC_RETRY_SHARE = 0.5;

/** A short, safe class of a failed read for messages and job events (CB-11, CB-70). */
function errorClass(e: unknown): string {
  if (e instanceof ProviderReadError) {
    if (e.transient) return "temporary error or throttling";
    if (e.capabilityStatus === "missing_permission") return "missing permission";
    if (e.capabilityStatus === "unsupported") return "not available";
    if (e.invalidRequest) return "request rejected as not valid";
    return "provider error";
  }
  if (e instanceof IncompleteResultError) return "incomplete response";
  if (e instanceof Error && e.name === "AzureAuthError") return "authentication failed";
  return "unexpected error";
}

/**
 * The failure to report for several failed reads: the temporary one with the longest wait
 * Azure asked for, so a follow-up never runs before any of those waits (CX-C1-05).
 */
function longestWait(failed: readonly { failure: unknown }[]): ProviderReadError {
  const errors = failed
    .map((o) => o.failure)
    .filter((e): e is ProviderReadError => e instanceof ProviderReadError);
  const transient = errors.filter((e) => e.transient);
  const pool = transient.length ? transient : errors;
  if (pool.length === 0) throw failed[0]?.failure;
  return pool.reduce((a, b) => ((b.retryAfterMs ?? -1) > (a.retryAfterMs ?? -1) ? b : a));
}

/** At most three names, then a count of the rest. */
function nameList(names: string[]): string {
  return names.length <= 3
    ? names.join(", ")
    : `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`;
}
const SERVICE_HEALTH_LABEL: Record<ServiceHealthType, string> = {
  ServiceIssue: "Service issue",
  PlannedMaintenance: "Planned maintenance",
  HealthAdvisory: "Health advisory",
  SecurityAdvisory: "Security advisory",
};

const partialText = (what: string, reason: IncompleteReason) =>
  `${what} is incomplete: ${incompleteText(reason)}`;

/** The job's claim is no longer current: it was recovered or re-claimed (SQLSTATE PT409). */
export class LeaseLostError extends Error {
  constructor(message = "The synchronization lease was lost") {
    super(message);
    this.name = "LeaseLostError";
  }
}

/** The job's connection was disabled (credential revoked) while it ran (SQLSTATE PT410). */
export class ConnectionDisabledError extends Error {
  constructor(message = "The connection was disabled during synchronization") {
    super(message);
    this.name = "ConnectionDisabledError";
  }
}

/** Errors that end the run immediately; they are never downgraded to a capability failure. */
export function isFenceError(e: unknown): e is LeaseLostError | ConnectionDisabledError {
  return e instanceof LeaseLostError || e instanceof ConnectionDisabledError;
}

/** Maps a database error of a fenced write to its fence error, if it is one. */
export function fenceErrorFromDb(error: { code?: string } | null | undefined) {
  if (error?.code === "PT409") return new LeaseLostError();
  if (error?.code === "PT410") return new ConnectionDisabledError();
  return null;
}

/**
 * Lifecycle history of findings and recommendations is written by database triggers in the
 * same statement as each status change (detected on insert, transitions on update), so a
 * state can never be saved without its event (N-02). The engine only supplies the note of a
 * transition through `status_note`.
 */
/** Defender identity key (the lower-cased assessment id), as the migration derived it. */
function defenderKey(externalId: string) {
  return `defender:${externalId.toLowerCase()}`.slice(0, 300);
}

/** A stored row without its generated columns, ready to be written back. */
function writable<T extends { is_current?: unknown }>(row: T): Omit<T, "is_current"> {
  const { is_current: _generated, ...rest } = row;
  return rest;
}
function writableScore(row: Tables<"secure_scores">): TablesInsert<"secure_scores"> {
  return { ...row };
}

function asRecord(evidence: unknown): Record<string, unknown> {
  return evidence && typeof evidence === "object" && !Array.isArray(evidence)
    ? (evidence as Record<string, unknown>)
    : {};
}
function deletedAt(evidence: unknown): string | null {
  const v = asRecord(evidence).resourceDeletedAt;
  return typeof v === "string" ? v : null;
}
/** Positive provider evidence clears the not-returned and resource-deleted markers. */
function withoutMarkers(evidence: unknown): unknown {
  const { resourceDeletedAt: _deleted, ...rest } = asRecord(withoutNotReturned(evidence));
  return rest;
}

function withStatusNotes<T extends { id?: string; status_note?: string | null }>(
  upserts: T[],
  transitions: [string, string | null | undefined][],
) {
  const notes = new Map(transitions.map(([id, note]) => [id, note ?? null]));
  for (const u of upserts) if (u.id && notes.has(u.id)) u.status_note = notes.get(u.id)!;
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function sha(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function must<T>(
  res: { data: T; error: { message: string; code?: string } | null },
  what: string,
): NonNullable<T> {
  const fence = fenceErrorFromDb(res.error);
  if (fence) throw fence;
  // Database error text can contain row values; only the error code is kept (F-240).
  if (res.error) throw new StageError(`${what} failed (database error ${safeDbCode(res.error)})`);
  return res.data as NonNullable<T>;
}

function describe(e: unknown): string {
  if (e instanceof ProviderReadError) return e.message;
  if (e instanceof IncompleteResultError) return e.message;
  if (e instanceof StageError) return e.message;
  if (e instanceof Error && e.name === "AzureAuthError") return e.message;
  return "Unexpected error";
}

export async function runSyncJob(job: JobRow, deps: SyncDeps): Promise<SyncOutcome> {
  return new SyncRun(job, deps).run();
}

class SyncRun {
  private readonly db: Db;
  private readonly provider: CloudProvider;
  private readonly now: Date;
  private readonly today: string;
  private readonly results: SyncOutcome["capabilityResults"] = {};
  private readonly capabilities: Partial<Record<Capability, CapabilityStatus>> = {};
  private readonly stats: Record<string, number> = {};
  private connection!: Tables<"cloud_connections">;
  private org!: Tables<"organizations">;
  private subscriptions: Tables<"cloud_subscriptions">[] = [];
  /** Active resources of this connection after inventory (domain model). */
  private resources: Resource[] = [];
  /**
   * Stored, undeleted resources of the read subscriptions that Azure did not return in this
   * run's inventory (complete or not), with `missingSince` set. Not current evidence: never
   * evaluated, but visible to rules that look up related resources (CX-R1-01).
   */
  private notReturned: Resource[] = [];
  private relationships: Relationship[] = [];
  private inventoryComplete = false;
  /** Why the run did not read every selected subscription (C1-14); null when it did. */
  private scopeNote: string | null = null;
  private healthByResource = new Map<string, HealthSignal>();
  /** Capabilities that failed or are incomplete for a temporary reason (CB-12). */
  private readonly transient = new Map<Capability, number | null>();

  constructor(
    private readonly job: JobRow,
    private readonly deps: SyncDeps,
  ) {
    this.db = deps.db;
    this.provider = deps.provider;
    this.now = deps.now?.() ?? new Date();
    this.today = toISODate(this.now);
  }

  private get scope() {
    return {
      organization_id: this.job.organization_id,
      client_id: this.job.client_id,
    };
  }

  // ---------------------------------------------------------------------------------------
  // Orchestration
  // ---------------------------------------------------------------------------------------

  /** Throws the fence error once the worker learned that this run may no longer write. */
  private assertLease() {
    const signal = this.deps.signal;
    if (!signal?.aborted) return;
    throw isFenceError(signal.reason) ? signal.reason : new LeaseLostError();
  }

  async run(): Promise<SyncOutcome> {
    try {
      await this.loadContext();
    } catch (e) {
      if (isFenceError(e)) throw e;
      return this.fail(describe(e));
    }
    // Checked before any Azure request, so a superseded follow-up costs none.
    if (await this.supersededFollowUp()) {
      await this.log(
        "info",
        "Nothing to retry: a later synchronization already read these capabilities",
        { console: "retry superseded by a later read; nothing to do" },
      );
      return {
        status: "succeeded",
        capabilityResults: {},
        stats: { api_requests: this.provider.requestCount },
        errorSummary: "Nothing to retry: a later synchronization already refreshed this data",
      };
    }

    // Credentials and subscription discovery gate everything else.
    await this.progress(5, "subscriptions");
    try {
      await this.discoverSubscriptions();
    } catch (e) {
      if (isFenceError(e)) throw e;
      this.assertLease();
      const message = describe(e);
      await this.log("error", `Could not list subscriptions: ${message}`, {
        console: `subscriptions: failed (${errorClass(e)})`,
      });
      await this.finishConnection("error", message);
      return this.fail(message);
    }
    if (this.job.kind === "validate") return this.complete();

    const caps = KIND_CAPABILITIES[this.job.kind] ?? [];
    const stages: [Capability, number, () => Promise<number | void | StageResult>][] = [
      ["inventory", 15, () => this.syncInventory()],
      ["resource_health", 35, () => this.syncHealth()],
      ["service_health", 40, () => this.syncServiceHealth()],
      ["defender", 45, () => this.syncDefender()],
      ["secure_score", 50, () => this.syncSecureScore()],
      ["costs", 55, () => this.syncCosts()],
      ["metrics", 70, () => this.syncMetrics()],
      ["activity", 82, () => this.syncActivity()],
      ["advisor", 88, () => this.syncRecommendations()],
    ];
    for (const [cap, pct, fn] of stages) {
      if (!caps.includes(cap)) continue;
      // Capability detection (R10.2): a capability the provider does not implement is
      // recorded as unsupported and never attempted; it does not make the run partial.
      if (!this.provider.capabilities.includes(cap)) {
        this.capabilities[cap] = {
          status: "unsupported",
          message: "This provider does not offer this capability.",
          checkedAt: this.now.toISOString(),
        };
        continue;
      }
      this.assertLease();
      // Later stages that depend on inventory reuse the stored inventory when this job did
      // not refresh it (e.g. a security-only job).
      if (cap !== "inventory" && this.resources.length === 0) await this.loadStoredResources();
      await this.progress(pct, cap);
      await this.stage(cap, fn);
    }
    if (caps.includes("costs")) {
      await this.progress(94, "budgets");
      await this.evaluateBudgetsAndAnomalies().catch((e) => {
        if (isFenceError(e)) throw e;
        return this.log("warn", `Budget evaluation failed: ${describe(e)}`, {
          console: `budgets: evaluation failed (${errorClass(e)})`,
        });
      });
    }
    if (caps.includes("inventory") && this.results.inventory?.status === "failed") {
      // Without inventory nothing else is trustworthy for this run.
    }
    return this.complete();
  }

  /**
   * Whether this automatic retry (CB-12) has nothing left to do. The database decides, with the
   * same rule that settles retry obligations: every capability the retry was queued for got a
   * definitive result from a later job that has finalized. A connection check, a cancelled job,
   * a job still running or a later temporary failure never counts (CX-C1-R2-04, CX-C1-R3-01).
   * If the question cannot be answered, the retry runs.
   */
  private async supersededFollowUp(): Promise<boolean> {
    if (this.job.trigger !== "retry" || !this.job.follow_up_of) return false;
    const { data, error } = await this.db.rpc("sync_retry_superseded", { p_job_id: this.job.id });
    if (error) {
      await this.log("warn", "Could not check whether this retry is still needed; running it", {
        console: "retry: supersession check failed; running it",
      });
      return false;
    }
    return data === true;
  }

  private async stage(cap: Capability, fn: () => Promise<number | void | StageResult>) {
    const checkedAt = this.now.toISOString();
    const previous = (this.connection.capabilities ?? {}) as Partial<
      Record<Capability, CapabilityStatus>
    >;
    const lastCompleteAt = previous[cap]?.lastCompleteAt;
    // Azure asked to wait before this capability is read again (Retry-After). No job reads it
    // earlier, a manual one included; its last result and data are kept, and a follow-up is
    // planned for the end of the wait (CX-C1-05). Real time: the wait is wall-clock time.
    const waitUntil = previous[cap]?.waitUntil;
    const waitMs = waitUntil ? Date.parse(waitUntil) - Date.now() : 0;
    if (waitMs > 0) {
      const wait = `Not read in this run: Azure asked CloudLedger to wait until ${waitUntil}`;
      // CX-R1-05: a wait does not hide that this run did not read every selected subscription.
      // The capability is then recorded as partial with both reasons; its last complete time
      // and the wait are kept.
      const message = this.scopeNote ? `${wait}; ${this.scopeNote}` : wait;
      this.transient.set(cap, waitMs);
      this.results[cap] = { status: "skipped", message };
      if (this.scopeNote)
        this.capabilities[cap] = { ...previous[cap]!, status: "partial", message };
      await this.log("info", `${cap}: ${message}`, {
        console: `${cap}: skipped, provider wait until ${new Date(Date.now() + waitMs).toISOString()}`,
      });
      return;
    }
    // The wait Azure asked for after a temporary failure in this run, as an absolute time.
    const waitFrom = (retryAfterMs: number | null) =>
      retryAfterMs !== null ? { waitUntil: new Date(Date.now() + retryAfterMs).toISOString() } : {};
    try {
      const out = await fn();
      const result: StageResult | null =
        typeof out === "number" ? { count: out } : out ? out : null;
      // C1-14: a run that did not read every selected subscription is never complete.
      const partial =
        [this.scopeNote, result?.partial].filter((p): p is string => !!p).join("; ") || null;
      if (partial) {
        if (result?.transient) this.transient.set(cap, result.transient.retryAfterMs);
        this.results[cap] = { status: "partial", count: result?.count ?? 0, message: partial };
        this.capabilities[cap] = {
          status: "partial",
          message: partial,
          checkedAt,
          ...(lastCompleteAt ? { lastCompleteAt } : {}),
          ...(result?.transient ? waitFrom(result.transient.retryAfterMs) : {}),
        };
        await this.log("warn", `${cap}: ${partial}`, {
          console: `${cap}: partial${result?.transient ? " (temporary)" : ""}`,
        });
        return;
      }
      this.results[cap] = {
        status: "succeeded",
        ...(result ? { count: result.count } : {}),
        ...(result?.note ? { message: result.note } : {}),
      };
      this.capabilities[cap] = {
        status: "available",
        checkedAt,
        lastCompleteAt: checkedAt,
        ...(result?.note ? { message: result.note } : {}),
      };
    } catch (e) {
      if (isFenceError(e)) throw e;
      this.assertLease();
      const message = describe(e);
      const status = e instanceof ProviderReadError ? e.capabilityStatus : "error";
      const transient = e instanceof ProviderReadError && e.transient;
      if (transient) this.transient.set(cap, e.retryAfterMs);
      this.results[cap] = { status: "failed", message };
      this.capabilities[cap] = {
        status,
        message,
        checkedAt,
        ...(lastCompleteAt ? { lastCompleteAt } : {}),
        ...(transient ? waitFrom(e.retryAfterMs) : {}),
      };
      await this.log(status === "error" ? "error" : "warn", `${cap}: ${message}`, {
        console: `${cap}: ${status} (${errorClass(e)})`,
      });
    }
  }

  private async complete(): Promise<SyncOutcome> {
    this.assertLease();
    const failed = Object.values(this.results).filter((r) => r.status === "failed");
    const incomplete = Object.entries(this.results).filter(
      ([, r]) => r.status === "partial" || r.status === "skipped",
    );
    const inventoryFailed = this.results.inventory?.status === "failed";
    const status: SyncOutcome["status"] =
      failed.length === 0 && incomplete.length === 0
        ? "succeeded"
        : inventoryFailed && failed.length === Object.keys(this.results).length
          ? "failed"
          : "partial";
    this.stats.api_requests = this.provider.requestCount;
    const connStatus =
      status === "succeeded" ? "active" : status === "partial" ? "degraded" : "error";
    const parts: string[] = [];
    if (failed.length > 0)
      parts.push(
        `${failed.length} capabilit${failed.length === 1 ? "y" : "ies"} unavailable: ${Object.entries(
          this.results,
        )
          .filter(([, r]) => r.status === "failed")
          .map(([k]) => k)
          .join(", ")}`,
      );
    if (incomplete.length > 0)
      parts.push(
        `${incomplete.length} capabilit${incomplete.length === 1 ? "y" : "ies"} incomplete: ${incomplete
          .map(([k]) => k)
          .join(", ")}`,
      );
    const message = parts.length === 0 ? null : parts.join("; ");
    await this.finishConnection(connStatus, message, status !== "failed");
    if (status === "failed")
      await this.notify(
        "sync_failed",
        "high",
        `Sync failed for ${this.connection.display_name}`,
        message,
        `sync-failed:${this.job.id}`,
        "connections.view",
        "/connections",
      );
    await this.log("info", `Sync finished: ${status}`, { console: `finished: ${status}` });
    const waits = [...this.transient.values()].filter((v): v is number => v !== null);
    return {
      status,
      capabilityResults: this.results,
      stats: this.stats,
      errorSummary: message,
      ...(this.transient.size > 0
        ? {
            followUp: {
              capabilities: [...this.transient.keys()],
              retryAfterMs: waits.length ? Math.max(...waits) : null,
            },
          }
        : {}),
    };
  }

  private async fail(message: string): Promise<SyncOutcome> {
    this.assertLease();
    if (this.connection)
      await this.notify(
        "sync_failed",
        "high",
        `Sync failed for ${this.connection.display_name}`,
        message,
        `sync-failed:${this.job.id}`,
        "connections.view",
        "/connections",
      ).catch(() => {});
    return {
      status: "failed",
      capabilityResults: this.results,
      stats: this.stats,
      errorSummary: message.slice(0, 2000),
    };
  }

  // ---------------------------------------------------------------------------------------
  // Context
  // ---------------------------------------------------------------------------------------

  private async loadContext() {
    this.connection = must(
      await this.db
        .from("cloud_connections")
        .select("*")
        .eq("id", this.job.connection_id)
        .eq("organization_id", this.job.organization_id)
        .eq("client_id", this.job.client_id)
        .single(),
      "Connection not found",
    );
    if (this.connection.is_synthetic)
      throw new StageError("Synthetic connections are never synchronized");
    if (this.connection.status === "disabled") throw new StageError("Connection is disabled");
    if (this.connection.provider !== this.provider.id)
      throw new StageError("The provider adapter does not match the connection's provider");
    this.org = must(
      await this.db.from("organizations").select("*").eq("id", this.job.organization_id).single(),
      "Organization not found",
    );
  }

  private async discoverSubscriptions() {
    const discovered = await this.provider.discoverSubscriptions();
    const tenant = this.connection.external_tenant_id?.toLowerCase();
    const visible = discovered.filter(
      (s) => !tenant || !s.tenantId || s.tenantId.toLowerCase() === tenant,
    );
    if (visible.length > 0) {
      const rows: TablesInsert<"cloud_subscriptions">[] = visible.map((s) => ({
        ...this.scope,
        connection_id: this.connection.id,
        provider: this.provider.id,
        external_id: s.externalId,
        display_name: s.displayName.slice(0, 200),
        state: s.state,
        offer_type: s.offerType,
      }));
      // is_selected is not sent, so user choices survive re-discovery.
      must(
        await this.db
          .from("cloud_subscriptions")
          .upsert(rows, { onConflict: "connection_id,external_id" }),
        "Saving subscriptions failed",
      );
    }
    const all = must(
      await this.db
        .from("cloud_subscriptions")
        .select("*")
        .eq("organization_id", this.job.organization_id)
        .eq("connection_id", this.connection.id),
      "Loading subscriptions failed",
    );
    const seen = new Set(visible.map((s) => s.externalId));
    this.subscriptions = all.filter(
      (s) =>
        s.is_selected &&
        seen.has(s.external_id.toLowerCase()) &&
        !/^disabled$/i.test(s.state ?? ""),
    );
    this.stats.subscriptions = this.subscriptions.length;
    // C1-14: a selected subscription that is not read in this run (Disabled in Azure, or no
    // longer returned by discovery: access removed, moved or deleted) makes every capability of
    // the run partial. Nothing of it is requested, deleted, resolved or retired.
    const selected = all.filter((s) => s.is_selected);
    const excluded = selected.filter((s) => !this.subscriptions.includes(s));
    this.stats.subscriptions_not_read = excluded.length;
    if (selected.length === 0)
      this.scopeNote = "No subscription is selected for this connection, so nothing was read";
    else if (excluded.length > 0) {
      const why = (s: Tables<"cloud_subscriptions">) =>
        !seen.has(s.external_id.toLowerCase())
          ? `"${s.display_name}" was not returned by Azure's subscription list (for example access removed, moved or deleted)`
          : `"${s.display_name}" is Disabled in Azure`;
      this.scopeNote =
        `${excluded.length} of ${selected.length} selected subscriptions not read: ` +
        `${excluded.slice(0, 5).map(why).join("; ")}${excluded.length > 5 ? "; …" : ""}. ` +
        "Stored data is kept unchanged";
    }
    // Only a connection whose inventory was never recorded starts as "unknown". A run that does
    // not read inventory keeps the last inventory record: it carries the time of the latest
    // inventory read, which decides what stored evidence is current (CX-R2-02), and the
    // inventory's last complete time (freshness).
    if (
      !(this.connection.capabilities as Partial<Record<Capability, CapabilityStatus>> | null)
        ?.inventory
    )
      this.capabilities.inventory ??= { status: "unknown" };
    await this.db
      .from("cloud_connections")
      .update({ last_validated_at: this.now.toISOString() })
      .eq("id", this.connection.id)
      .eq("organization_id", this.job.organization_id);
    if (visible.length === 0)
      await this.log(
        "warn",
        "The service principal can sign in but has no access to any subscription. Assign the Reader role.",
        { console: "subscriptions: none visible to the service principal" },
      );
  }

  private subByExternal() {
    return new Map(this.subscriptions.map((s) => [s.external_id.toLowerCase(), s]));
  }

  /**
   * Which of these resources Azure Resource Manager confirmed deleted (`deleted_at` is only set
   * from ARM evidence, see confirmDeletions). Affirmative evidence for closing their findings and
   * recommendations (F-12).
   */
  private async confirmedDeletedIds(ids: readonly (string | null)[]): Promise<Set<string>> {
    const wanted = [...new Set(ids.filter((id): id is string => id != null))];
    const out = new Set<string>();
    for (const part of chunk(wanted, 200))
      for (const row of must(
        await this.db
          .from("resources")
          .select("id")
          .eq("organization_id", this.job.organization_id)
          .not("deleted_at", "is", null)
          .in("id", part),
        "Loading deleted resources failed",
      ))
        out.add(row.id);
    return out;
  }

  private async loadStoredResources() {
    // C1-14: only resources of subscriptions read in this run. Those of a subscription that is
    // not read (Disabled, no longer visible) are neither requested from Azure nor re-evaluated.
    const inScope = this.subscriptions.map((s) => s.id);
    const rows = inScope.length
      ? await this.selectAll<Tables<"resources">>((from, to) =>
          this.db
            .from("resources")
            .select("*")
            .eq("organization_id", this.job.organization_id)
            .eq("connection_id", this.connection.id)
            .in("subscription_id", inScope)
            .is("deleted_at", null)
            .order("id")
            .range(from, to),
        )
      : [];
    // CX-R2-02: stored documents are history. One is current evidence only if the connection's
    // most recent inventory read returned it (`last_seen_at` is stamped with that read's time,
    // complete or not). One that read did not return, because it was incomplete, failed or
    // Azure omitted it, is treated as not returned since that read: never evaluated, its
    // evidence not requested. Nothing stored changes, and nothing is deleted, resolved or passed.
    const previous = (this.connection.capabilities ?? {}) as Partial<
      Record<Capability, CapabilityStatus>
    >;
    const inventory = this.capabilities.inventory ?? previous.inventory;
    const lastRead =
      inventory?.source === "connection_check" || !inventory?.checkedAt
        ? null
        : Date.parse(inventory.checkedAt);
    this.resources = rows.map((r) => {
      const x = m.toResource(r);
      const seen = Date.parse(x.lastSeenAt);
      if (x.missingSince || lastRead === null || Number.isNaN(lastRead)) return x;
      if (Number.isNaN(seen) || seen < lastRead)
        return { ...x, missingSince: new Date(lastRead).toISOString() };
      return x;
    });
    await this.loadRelationships();
  }

  /**
   * Resources that are current evidence in this run (CX-R2-02, CX-R3-02): returned by the
   * latest inventory read. One kept but not returned (`missingSince`) is history: no rule
   * evaluates it, no evidence is requested for it, and nothing is resolved from its absence.
   * Security and recommendations decide this here, the same way.
   */
  private currentResources(): Resource[] {
    return this.resources.filter((r) => !r.missingSince);
  }

  private async loadRelationships() {
    const ids = new Set(this.resources.map((r) => r.id));
    const rows = await this.selectAll<Tables<"resource_relationships">>((from, to) =>
      this.db
        .from("resource_relationships")
        .select("*")
        .eq("organization_id", this.job.organization_id)
        .eq("client_id", this.job.client_id)
        .order("id")
        .range(from, to),
    );
    this.relationships = rows
      .filter((r) => ids.has(r.source_resource_id) || ids.has(r.target_resource_id))
      .map(m.toRelationship);
  }

  /**
   * Reads every row (F-502): the Data API returns at most 1,000 rows per request, so a read
   * pages until a short page. The query must end with a unique sort key.
   */
  private selectAll<T>(
    page: (
      from: number,
      to: number,
    ) => PromiseLike<{ data: T[] | null; error: { message: string; code?: string } | null }>,
    what = "Read",
  ): Promise<T[]> {
    return readAll(what, page, (error) => must({ data: null, error }, what) as never);
  }

  /** Which days of a scope's cost are known, from its selected subscriptions (F-13, F-24). */
  private async coverageOf(clientId: string | null, subscriptionId: string | null) {
    const rows = await this.selectAll<
      Pick<
        Tables<"cloud_subscriptions">,
        "id" | "is_selected" | "cost_history_from" | "cost_complete_at"
      >
    >((from, to) => {
      let q = this.db
        .from("cloud_subscriptions")
        .select("id, is_selected, cost_history_from, cost_complete_at")
        .eq("organization_id", this.job.organization_id);
      if (clientId) q = q.eq("client_id", clientId);
      return q.order("id").range(from, to);
    }, "Loading cost coverage");
    return costCoverage(
      rows.map((s) => ({
        id: s.id,
        isSelected: s.is_selected,
        costHistoryFrom: s.cost_history_from,
        costCompleteAt: s.cost_complete_at,
      })),
      subscriptionId,
    );
  }

  /** Every group of `cost_summary` (ordered by key and currency); an error fails the stage. */
  private costSummary(
    what: string,
    args: Database["public"]["Functions"]["cost_summary"]["Args"],
  ): Promise<Database["public"]["Functions"]["cost_summary"]["Returns"]> {
    return this.selectAll((from, to) => this.db.rpc("cost_summary", args).range(from, to), what);
  }

  // ---------------------------------------------------------------------------------------
  // Inventory
  // ---------------------------------------------------------------------------------------

  private async syncInventory(): Promise<number | StageResult> {
    if (this.subscriptions.length === 0) {
      this.inventoryComplete = false;
      return 0;
    }
    const subs = this.subByExternal();
    const graph = await this.provider.readInventory(this.subscriptions.map((s) => s.external_id));
    this.inventoryComplete = graph.complete;
    let partial: string | undefined = graph.reason
      ? `${partialText("The inventory snapshot", graph.reason)}; no deletions were inferred`
      : undefined;

    const normalized: NormalizedResource[] = graph.rows.filter((n) =>
      subs.has(n.subscriptionExternalId),
    );

    const existingRows = await this.selectAll<Tables<"resources">>((from, to) =>
      this.db
        .from("resources")
        .select("*")
        .eq("organization_id", this.job.organization_id)
        .eq("connection_id", this.connection.id)
        .order("id")
        .range(from, to),
    );
    const existing = new Map(existingRows.map((r) => [r.external_id_key, r]));
    const firstSync = !this.connection.last_successful_sync_at;

    const [rulesRows] = await Promise.all([
      this.db
        .from("classification_rules")
        .select("*")
        .eq("organization_id", this.job.organization_id)
        .or(`client_id.is.null,client_id.eq.${this.job.client_id}`),
    ]);
    const rules = sortRules(must(rulesRows, "Loading classification rules failed").map(m.toRule));

    const nowIso = this.now.toISOString();
    const upserts: TablesInsert<"resources">[] = [];
    const changes: TablesInsert<"resource_changes">[] = [];
    const seenKeys = new Set<string>();

    for (const n of normalized) {
      const key = this.provider.resourceKey(n.externalId);
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      const sub = subs.get(n.subscriptionExternalId)!;
      const prev = existing.get(key);
      const base = {
        clientId: this.job.client_id,
        name: n.name,
        resourceGroup: n.resourceGroup,
        subscriptionId: sub.id,
        tags: n.tags,
        projectId: prev?.project_id ?? null,
        projectSource: (prev?.project_source ?? "none") as Resource["projectSource"],
        environmentId: prev?.environment_id ?? null,
        environmentSource: (prev?.environment_source ?? "none") as Resource["environmentSource"],
      };
      const cls = classifyResource(base, rules, {
        id: sub.id,
        externalId: sub.external_id,
        displayName: sub.display_name,
      });
      const row: TablesInsert<"resources"> = {
        id: prev?.id ?? randomUUID(),
        ...this.scope,
        connection_id: this.connection.id,
        subscription_id: sub.id,
        provider: this.provider.id,
        external_id: n.externalId,
        name: n.name.slice(0, 260),
        provider_type: n.providerType,
        category: n.category,
        region: n.region,
        resource_group: n.resourceGroup,
        sku: n.sku,
        kind: n.kind,
        status: n.status,
        health_state: prev?.health_state ?? "unknown",
        health_checked_at: prev?.health_checked_at ?? null,
        tags: n.tags as JsonValue,
        properties: n.properties as JsonValue,
        config_hash: n.configHash,
        project_id: cls.projectId,
        project_source: cls.projectSource,
        environment_id: cls.environmentId,
        environment_source: cls.environmentSource,
        first_seen_at: prev?.first_seen_at ?? nowIso,
        last_seen_at: nowIso,
        last_synced_at: nowIso,
        deleted_at: null,
        missing_since: null,
      };
      upserts.push(row);

      const change = (
        type: TablesInsert<"resource_changes">["change_type"],
        summary: string,
        diff: unknown[] = [],
      ) =>
        changes.push({
          ...this.scope,
          resource_id: row.id!,
          resource_name: row.name,
          resource_type: row.provider_type,
          change_type: type,
          summary: summary.slice(0, 500),
          diff: diff as JsonValue,
          detected_at: nowIso,
          source: "sync",
          sync_job_id: this.job.id,
        });
      if (!prev) {
        if (!firstSync) change("created", `${n.name} was created`);
      } else if (prev.deleted_at) {
        change("created", `${n.name} reappeared`);
      } else if (prev.config_hash !== n.configHash || prev.status !== n.status) {
        const cmp = compareSnapshots(
          {
            tags: (prev.tags ?? {}) as Record<string, string>,
            properties: prev.properties,
            status: prev.status,
          },
          { tags: n.tags, properties: n.properties, status: n.status },
        );
        if (cmp.tagChanges.length)
          change("tags_changed", `Tags changed on ${n.name}`, cmp.tagChanges);
        if (cmp.configChanges.length)
          change(
            "config_changed",
            `Configuration changed on ${n.name}`,
            cmp.configChanges.slice(0, 50),
          );
        if (cmp.statusChange)
          change(
            "status_changed",
            `${n.name} status: ${cmp.statusChange.before ?? "unknown"} → ${cmp.statusChange.after ?? "unknown"}`,
            [cmp.statusChange],
          );
      }
    }

    // Deletions are inferred only from a complete snapshot, and only once Azure Resource
    // Manager confirms them: Resource Graph silently omits what the caller may not read and
    // can lag behind ARM (F-12).
    let gone: Tables<"resources">[] = [];
    let firstMissing: Tables<"resources">[] = [];
    if (this.inventoryComplete) {
      const queried = new Set(this.subscriptions.map((s) => s.id));
      const missing = existingRows.filter(
        (r) =>
          !r.deleted_at &&
          queried.has(r.subscription_id) &&
          !seenKeys.has(r.external_id_key ?? r.external_id.toLowerCase()),
      );
      const confirmed = await this.confirmDeletions(missing);
      gone = confirmed.gone;
      firstMissing = [...confirmed.pending, ...confirmed.uncertain].filter((r) => !r.missing_since);
      for (const r of gone)
        changes.push({
          ...this.scope,
          resource_id: r.id,
          resource_name: r.name,
          resource_type: r.provider_type,
          change_type: "deleted",
          summary: `${r.name} was deleted`,
          diff: [],
          detected_at: nowIso,
          source: "sync",
          sync_job_id: this.job.id,
        });
      this.stats.resources_deleted = gone.length;
      this.stats.resources_unconfirmed = confirmed.pending.length + confirmed.uncertain.length;
      if (confirmed.uncertain.length > 0)
        partial ??= `Azure Resource Manager could not confirm whether ${confirmed.uncertain.length} resource(s) missing from the inventory were deleted; they are kept`;
    }

    // F-505: the snapshot is staged, then resource writes, deletion decisions and change
    // events are committed in one database transaction. A failure at any point leaves the
    // previous baseline, so the next sync recomputes every change exactly once.
    await this.commitInventory(upserts, changes, gone, firstMissing, nowIso);
    this.stats.changes = changes.length;

    // CX-R1-01: what Azure did not return is kept, and security rules must know it was not
    // returned, whether or not the inventory was complete.
    const read = new Set(this.subscriptions.map((s) => s.id));
    const goneIds = new Set(gone.map((r) => r.id));
    this.notReturned = existingRows
      .filter(
        (r) =>
          !r.deleted_at &&
          !goneIds.has(r.id) &&
          read.has(r.subscription_id) &&
          !seenKeys.has(r.external_id_key ?? r.external_id.toLowerCase()),
      )
      .map((r) => m.toResource({ ...r, missing_since: r.missing_since ?? nowIso }));

    this.resources = upserts.map((r) =>
      m.toResource({
        ...r,
        external_id_key: this.provider.resourceKey(r.external_id),
      } as unknown as Tables<"resources">),
    );
    await this.syncRelationships(graph.relationships);
    this.stats.resources = this.resources.length;
    return { count: this.resources.length, partial };
  }

  /** Stages the inventory snapshot and commits it atomically (F-505). */
  private async commitInventory(
    upserts: TablesInsert<"resources">[],
    changes: TablesInsert<"resource_changes">[],
    gone: Tables<"resources">[],
    firstMissing: Tables<"resources">[],
    nowIso: string,
  ) {
    must(
      await this.db.rpc("sync_stage_reset", { p_job_id: this.job.id }),
      "Preparing the inventory snapshot failed",
    );
    for (const part of chunk(upserts, 200))
      must(
        await this.db.rpc("sync_stage_rows", {
          p_job_id: this.job.id,
          p_kind: "resource",
          p_rows: part as unknown as JsonValue,
        }),
        "Saving resources failed",
      );
    for (const part of chunk(changes, 500))
      must(
        await this.db.rpc("sync_stage_rows", {
          p_job_id: this.job.id,
          p_kind: "change",
          p_rows: part as unknown as JsonValue,
        }),
        "Saving changes failed",
      );
    must(
      await this.db.rpc("sync_commit_inventory", {
        p_job_id: this.job.id,
        p_now: nowIso,
        p_deleted: gone.map((r) => r.id),
        p_missing: firstMissing.map((r) => r.id),
      }),
      "Committing the inventory snapshot failed",
    );
  }

  /**
   * Splits resources absent from a complete Resource Graph snapshot into confirmed deletions,
   * resources ARM still lists or that need a second observation (`pending`), and resources
   * whose state ARM could not establish (`uncertain`: permission or transient failures).
   * - resource group answered "not found" → every resource in it is deleted;
   * - a top-level resource ARM no longer lists in its group → deleted;
   * - a child resource whose top-level parent is no longer listed → deleted;
   * - a child resource whose parent is still listed, and a subscription-level resource → kept
   *   with `missing_since` ("not returned since"), never deleted: ARM listings need not include
   *   child resources, and Resource Graph's absence is not evidence (F-12, CX-VREM2-01). Repeated
   *   absence is not evidence either.
   */
  private async confirmDeletions(missing: Tables<"resources">[]) {
    const gone: Tables<"resources">[] = [];
    const pending: Tables<"resources">[] = [];
    const uncertain: Tables<"resources">[] = [];
    const externalBySub = new Map(this.subscriptions.map((s) => [s.id, s.external_id]));
    const groups = new Map<string, Tables<"resources">[]>();
    for (const r of missing) {
      const k = `${r.subscription_id}|${(r.resource_group ?? "").toLowerCase()}`;
      groups.set(k, [...(groups.get(k) ?? []), r]);
    }
    for (const rows of groups.values()) {
      this.assertLease();
      const first = rows[0]!;
      const sub = externalBySub.get(first.subscription_id);
      if (!sub || !first.resource_group) {
        // Subscription-level resources: no ARM listing confirms their absence (F-12).
        pending.push(...rows);
        continue;
      }
      let listed: Set<string> | null;
      try {
        listed = await this.provider.listContainerResourceKeys(sub, first.resource_group);
      } catch (e) {
        if (isFenceError(e)) throw e;
        uncertain.push(...rows);
        continue;
      }
      for (const r of rows) {
        const key = this.provider.resourceKey(r.external_id);
        const top = this.provider.topLevelKey(key);
        if (listed === null) gone.push(r);
        else if (listed.has(key)) pending.push(r);
        else if (key === top || !listed.has(top)) gone.push(r);
        else pending.push(r);
      }
    }
    return { gone, pending, uncertain };
  }

  private async syncRelationships(refs: readonly RelationshipRef[]) {
    // Targets may live in other connections of the same client.
    const clientRows = await this.selectAll<Pick<Tables<"resources">, "id" | "external_id_key">>(
      (from, to) =>
        this.db
          .from("resources")
          .select("id, external_id_key")
          .eq("organization_id", this.job.organization_id)
          .eq("client_id", this.job.client_id)
          .is("deleted_at", null)
          .order("id")
          .range(from, to),
    );
    const idByKey = new Map(clientRows.map((r) => [r.external_id_key, r.id]));
    const own = new Set(this.resources.map((r) => r.id));

    const wanted = new Map<string, TablesInsert<"resource_relationships">>();
    {
      for (const ref of refs) {
        const source = idByKey.get(this.provider.resourceKey(ref.sourceExternalId));
        const target = idByKey.get(this.provider.resourceKey(ref.targetExternalId));
        if (!source || !target || source === target || !(own.has(source) || own.has(target)))
          continue;
        const k = `${source}|${target}|${ref.type}`;
        if (!wanted.has(k))
          wanted.set(k, {
            ...this.scope,
            source_resource_id: source,
            target_resource_id: target,
            relation_type: ref.type,
            origin: ref.origin,
            evidence: ref.evidence.slice(0, 500),
          });
      }
    }

    const existing = await this.selectAll<Tables<"resource_relationships">>((from, to) =>
      this.db
        .from("resource_relationships")
        .select("*")
        .eq("organization_id", this.job.organization_id)
        .eq("client_id", this.job.client_id)
        .order("id")
        .range(from, to),
    );
    const stale = existing.filter(
      (r) =>
        r.origin !== "manual" &&
        own.has(r.source_resource_id) &&
        !wanted.has(`${r.source_resource_id}|${r.target_resource_id}|${r.relation_type}`),
    );
    for (const part of chunk(stale, 100))
      must(
        await this.db
          .from("resource_relationships")
          .delete()
          .eq("organization_id", this.job.organization_id)
          .in(
            "id",
            part.map((r) => r.id),
          ),
        "Removing relationships failed",
      );
    for (const part of chunk([...wanted.values()], 500))
      must(
        await this.db.from("resource_relationships").upsert(part, {
          onConflict: "source_resource_id,target_resource_id,relation_type",
          ignoreDuplicates: true,
        }),
        "Saving relationships failed",
      );
    this.stats.relationships = wanted.size;
    await this.loadRelationships();
  }

  // ---------------------------------------------------------------------------------------
  // Resource Health
  // ---------------------------------------------------------------------------------------

  private async syncHealth(): Promise<number | StageResult> {
    if (this.subscriptions.length === 0) return 0;
    const graph = await this.provider.readResourceHealth(
      this.subscriptions.map((s) => s.external_id),
    );
    for (const sig of graph.rows)
      this.healthByResource.set(this.provider.resourceKey(sig.targetResourceId), sig);
    const nowIso = this.now.toISOString();
    const toState = (s: HealthSignal["state"]): HealthState =>
      s === "available"
        ? "healthy"
        : s === "degraded"
          ? "warning"
          : s === "unavailable"
            ? "unhealthy"
            : "unknown";

    // Only an actual signal refreshes a resource's health and its check time. Resources
    // without a signal keep their last state and timestamp (so their age stays visible), and
    // types the source does not cover are "unknown" (F-12 addendum).
    const byState = new Map<HealthState, string[]>();
    const notCovered: string[] = [];
    const newlyUnhealthy: Resource[] = [];
    const signalled = new Set<string>();
    let expectedWithoutSignal = 0;
    for (const r of this.resources) {
      const sig = this.healthByResource.get(this.provider.resourceKey(r.externalId));
      if (!sig) {
        if (!reportsHealth(r.providerType)) {
          if (r.healthState !== "unknown") notCovered.push(r.id);
          r.healthState = "unknown";
        } else expectedWithoutSignal++;
        continue;
      }
      const state = toState(sig.state);
      signalled.add(r.id);
      if (state === "unhealthy" && r.healthState !== "unhealthy") newlyUnhealthy.push(r);
      r.healthState = state;
      const list = byState.get(state) ?? [];
      list.push(r.id);
      byState.set(state, list);
    }
    for (const [state, ids] of byState)
      for (const part of chunk(ids, 100))
        must(
          await this.db
            .from("resources")
            .update({ health_state: state, health_checked_at: nowIso })
            .eq("organization_id", this.job.organization_id)
            .eq("connection_id", this.connection.id)
            .in("id", part),
          "Saving health failed",
        );
    for (const part of chunk(notCovered, 100))
      must(
        await this.db
          .from("resources")
          .update({ health_state: "unknown" })
          .eq("organization_id", this.job.organization_id)
          .eq("connection_id", this.connection.id)
          .in("id", part),
        "Saving health failed",
      );

    // Events: one open event per non-available status; resolved when the resource recovers.
    const resourceByKey = new Map(
      this.resources.map((r) => [this.provider.resourceKey(r.externalId), r]),
    );
    const events: TablesInsert<"health_events">[] = [];
    for (const sig of this.healthByResource.values()) {
      const r = resourceByKey.get(this.provider.resourceKey(sig.targetResourceId));
      if (!r || sig.state === "available" || sig.state === "unknown") continue;
      events.push({
        ...this.scope,
        subscription_id: r.subscriptionId,
        resource_id: r.id,
        source: "resource_health",
        external_id: `${sig.externalId}|${sig.occurredAt ?? ""}`.slice(0, 300),
        health_state: sig.state,
        title: `${r.name} is ${sig.state}`,
        summary: sig.summary,
        impacted_service: r.providerType,
        impacted_region: r.region,
        started_at: sig.occurredAt ?? nowIso,
        resolved_at: null,
        last_observed_at: nowIso,
      });
    }
    for (const part of chunk(events, 200))
      must(
        await this.db
          .from("health_events")
          .upsert(part, { onConflict: "organization_id,client_id,source,external_id" }),
        "Saving health events failed",
      );
    // Events are resolved only by a current "available" signal, never by absence.
    const healthy = new Set(
      this.resources
        .filter((r) => signalled.has(r.id) && r.healthState === "healthy")
        .map((r) => r.id),
    );
    const open = await this.selectAll<Pick<Tables<"health_events">, "id" | "resource_id">>(
      (from, to) =>
        this.db
          .from("health_events")
          .select("id, resource_id")
          .eq("organization_id", this.job.organization_id)
          .eq("client_id", this.job.client_id)
          .eq("source", "resource_health")
          .is("resolved_at", null)
          .order("id")
          .range(from, to),
      "Loading health events",
    );
    const recovered = open
      .filter((e) => e.resource_id && healthy.has(e.resource_id))
      .map((e) => e.id);
    for (const part of chunk(recovered, 100))
      await this.db
        .from("health_events")
        .update({ resolved_at: nowIso, health_state: "available" })
        .eq("organization_id", this.job.organization_id)
        .in("id", part);

    for (const r of newlyUnhealthy.slice(0, 20))
      await this.notify(
        "resource_health",
        "high",
        `${r.name} is unavailable`,
        "Azure Resource Health reports the resource as unavailable.",
        `health:${r.id}:${this.today}`,
        "monitoring.view",
        `/inventory/${r.id}`,
      );
    this.stats.health_signals = this.healthByResource.size;
    this.stats.health_without_signal = expectedWithoutSignal;
    return {
      count: this.healthByResource.size,
      partial: graph.reason
        ? `${partialText("The Resource Health result", graph.reason)}; resources without a signal keep their last known state`
        : expectedWithoutSignal > 0
          ? `Resource Health reported no status for ${expectedWithoutSignal} resource(s) it covers; they keep their last known state`
          : undefined,
      // CB-14: access worked, but an empty answer is not "healthy".
      ...(this.healthByResource.size === 0 && !graph.reason
        ? {
            note: "Access works, but Azure published no Resource Health status for these resources; their health is shown as unknown, not as healthy",
          }
        : {}),
    };
  }

  /**
   * Azure Service Health events for the connection's subscriptions (F-14): service issues,
   * planned maintenance, health and security advisories, one row per event and subscription.
   * An event without a readable start time is not recorded (reported instead). Open events
   * that Azure no longer reports are resolved only from a complete result.
   */
  private async syncServiceHealth(): Promise<number | StageResult> {
    if (this.subscriptions.length === 0) return 0;
    const graph = await this.provider.readServiceHealth(
      this.subscriptions.map((s) => s.external_id),
    );
    const nowIso = this.now.toISOString();
    const subByExternal = new Map(this.subscriptions.map((s) => [s.external_id.toLowerCase(), s]));
    const events: TablesInsert<"health_events">[] = [];
    const reported = new Set<string>();
    let withoutStart = 0;
    for (const sig of graph.rows) {
      const sub = subByExternal.get(sig.subscriptionId);
      if (!sub) continue;
      const externalId = sig.externalId.slice(0, 300);
      reported.add(externalId);
      if (!sig.startedAt) {
        withoutStart++;
        continue;
      }
      const open = serviceHealthOpen(sig, this.now);
      events.push({
        ...this.scope,
        subscription_id: sub.id,
        resource_id: null,
        source: "service_health",
        external_id: externalId,
        // A service issue degrades the service; maintenance and advisories carry no health
        // state of their own. Their kind is in the title.
        health_state: open
          ? sig.eventType === "ServiceIssue"
            ? "degraded"
            : "unknown"
          : "available",
        title: `${SERVICE_HEALTH_LABEL[sig.eventType]}: ${sig.title}`.slice(0, 300),
        summary: sig.summary,
        impacted_service: sig.services.join(", ").slice(0, 300) || null,
        impacted_region: sig.regions.join(", ").slice(0, 300) || null,
        started_at: sig.startedAt,
        resolved_at: open ? null : (sig.mitigatedAt ?? sig.lastUpdatedAt ?? nowIso),
        last_observed_at: nowIso,
      });
    }
    for (const part of chunk(events, 200))
      must(
        await this.db
          .from("health_events")
          .upsert(part, { onConflict: "organization_id,client_id,source,external_id" }),
        "Saving Service Health events failed",
      );
    let closed = 0;
    if (!graph.reason) {
      const open = await this.selectAll<Pick<Tables<"health_events">, "id" | "external_id">>(
        (from, to) =>
          this.db
            .from("health_events")
            .select("id, external_id")
            .eq("organization_id", this.job.organization_id)
            .eq("client_id", this.job.client_id)
            .eq("source", "service_health")
            // CX-R1-03: only events of subscriptions read in this run; those of a subscription
            // not read, or of another connection of the client, are not closed by absence.
            .in(
              "subscription_id",
              this.subscriptions.map((s) => s.id),
            )
            .is("resolved_at", null)
            .order("id")
            .range(from, to),
        "Loading Service Health events",
      );
      const gone = open.filter((e) => !reported.has(e.external_id)).map((e) => e.id);
      closed = gone.length;
      for (const part of chunk(gone, 100))
        must(
          await this.db
            .from("health_events")
            .update({ resolved_at: nowIso, health_state: "available" })
            .eq("organization_id", this.job.organization_id)
            .eq("client_id", this.job.client_id)
            .in("id", part),
          "Resolving Service Health events failed",
        );
    }
    this.stats.service_health_events = events.length;
    this.stats.service_health_closed = closed;
    return {
      count: events.length,
      partial: graph.reason
        ? `${partialText("The Service Health result", graph.reason)}; no event was resolved by absence`
        : withoutStart > 0
          ? `${withoutStart} Service Health event(s) had no readable start time and were not recorded`
          : undefined,
      ...(events.length === 0 && !graph.reason
        ? {
            note: "Azure Resource Graph reported no active Service Health event for these subscriptions (emerging issues are not listed there)",
          }
        : {}),
    };
  }

  // ---------------------------------------------------------------------------------------
  // Microsoft Defender for Cloud and Secure Score (OD-C03-02, OD-C03-03, OD-C03-18)
  // ---------------------------------------------------------------------------------------

  /**
   * Defender for Cloud assessments. Microsoft's state is stored in `provider_status`; the
   * customer's workflow (status, assignee, notes, history of decisions) is never changed by
   * synchronization. Unhealthy and Healthy observations match every non-archived record with
   * the same identity, whether current or marked not returned; positive evidence clears the
   * not-returned and resource-deleted markers. Absence from a complete read marks a record
   * "not returned since"; an incomplete or failed read infers nothing (I-7).
   */
  private async syncDefender(): Promise<number | StageResult> {
    if (this.subscriptions.length === 0) return 0;
    const nowIso = this.now.toISOString();
    const graph = await this.provider.readSecurityAssessments(
      this.subscriptions.map((s) => s.external_id),
    );
    const resourceByKey = new Map(
      this.resources.map((r) => [this.provider.resourceKey(r.externalId), r]),
    );
    const subs = this.subByExternal();
    const existing = await this.selectAll<Tables<"security_findings">>(
      (from, to) =>
        this.db
          .from("security_findings")
          .select("*")
          .eq("organization_id", this.job.organization_id)
          .eq("client_id", this.job.client_id)
          .eq("source", "defender")
          .is("retired_at", null)
          .order("id")
          .range(from, to),
      "Loading Defender findings",
    );
    const byKey = new Map(existing.map((f) => [f.dedupe_key, f]));
    const seen = new Set<string>();
    const upserts = new Map<string, TablesInsert<"security_findings">>();
    // History is written by the table trigger with each change (N-02): "detected" on insert,
    // "provider_state" when Microsoft's state changes or a deletion is confirmed.
    const put = (row: TablesInsert<"security_findings">) => upserts.set(row.id!, row);
    let opened = 0;
    for (const sig of graph.rows) {
      const key = defenderKey(sig.externalId);
      seen.add(key);
      const r = sig.resourceId
        ? resourceByKey.get(this.provider.resourceKey(sig.resourceId))
        : undefined;
      const subExt = this.provider.subscriptionOf(sig.externalId);
      const sub = subExt ? subs.get(subExt) : undefined;
      if (!sub) continue;
      const cur = byKey.get(key);
      const portal =
        sig.portalUrl && /^https:\/\/portal\.azure\.com\//.test(sig.portalUrl)
          ? sig.portalUrl
          : null;
      const provider = {
        title: sig.title,
        severity: sig.severity,
        description: sig.description,
        remediation: sig.remediation,
        portal_url: portal,
        provider_status: "Unhealthy",
        last_observed_at: nowIso,
      } as const;
      if (!cur) {
        const id = randomUUID();
        put({
          id,
          ...this.scope,
          subscription_id: sub.id,
          resource_id: r?.id ?? null,
          rule_id:
            `defender.${sig.externalId.split("/").pop()?.toLowerCase() ?? "assessment"}`.slice(
              0,
              120,
            ),
          source: "defender",
          external_id: sig.externalId,
          provider_identity: sig.externalId.toLowerCase(),
          dedupe_key: key,
          evidence: { source: "Microsoft Defender for Cloud" },
          status: "open",
          first_detected_at: nowIso,
          provider_status_at: nowIso,
          ...provider,
        });
        // The "detected" history event is written by the insert trigger (N-02).
        opened++;
      } else {
        put({
          ...writable(cur),
          ...provider,
          provider_status_at: cur.provider_status === "Unhealthy" ? cur.provider_status_at : nowIso,
          evidence: withoutMarkers(cur.evidence) as JsonValue,
        });
      }
    }
    // Records Microsoft did not return as Unhealthy in a read subscription: ask whether it now
    // reports them Healthy, whether or not they are already marked not returned.
    const read = new Set(this.subscriptions.map((s) => s.id));
    const unreturned = existing.filter(
      (f) =>
        !seen.has(f.dedupe_key) &&
        f.provider_status !== "Healthy" &&
        f.subscription_id != null &&
        read.has(f.subscription_id),
    );
    let closedNote: string | undefined;
    const healthy = new Set<string>();
    if (unreturned.length > 0) {
      try {
        const closed = await this.provider.readClosedSecurityAssessments(
          this.subscriptions.map((s) => s.external_id),
        );
        for (const c of closed.rows) healthy.add(defenderKey(c.externalId));
        if (closed.reason)
          closedNote = `${partialText("The Defender for Cloud healthy-assessment result", closed.reason)}; assessments it did not return keep their state`;
      } catch (e) {
        if (isFenceError(e)) throw e;
        this.assertLease();
        closedNote = `Defender for Cloud healthy assessments could not be read (${errorClass(e)}); no state was changed from them`;
      }
    }
    const deleted = await this.confirmedDeletedIds(unreturned.map((f) => f.resource_id));
    let notReturned = 0;
    for (const f of unreturned) {
      if (healthy.has(f.dedupe_key)) {
        put({
          ...writable(f),
          provider_status: "Healthy",
          provider_status_at: nowIso,
          evidence: withoutMarkers(f.evidence) as JsonValue,
        });
      } else if (f.resource_id != null && deleted.has(f.resource_id)) {
        if (!deletedAt(f.evidence)) {
          put({
            ...writable(f),
            evidence: { ...asRecord(f.evidence), resourceDeletedAt: nowIso } as JsonValue,
          });
        }
      } else if (graph.complete && !notReturnedSince(f.evidence)) {
        notReturned++;
        put({ ...writable(f), evidence: withNotReturned(f.evidence, nowIso) as JsonValue });
      }
    }
    this.stats.defender_not_returned = notReturned;
    for (const part of chunk([...upserts.values()], 200))
      must(
        await this.db
          .from("security_findings")
          .upsert(part, { onConflict: "id", defaultToNull: false }),
        "Saving Defender findings failed",
      );
    this.stats.defender_findings = seen.size;
    this.stats.defender_opened = opened;
    // A new current Defender finding that Microsoft rates High (Defender has no Critical); none
    // when Microsoft provided no severity (OD-C03-02).
    const newHigh = [...upserts.values()].filter(
      (u) => u.first_detected_at === nowIso && u.severity === "high",
    );
    for (const f of newHigh.slice(0, 20))
      await this.notify(
        "security_finding",
        "high",
        f.title!,
        "Microsoft Defender for Cloud reports this assessment as unhealthy (severity High).",
        `finding:${f.id}`,
        "security.view",
        "/security",
      );
    const notes = [
      graph.reason
        ? `${partialText("The Defender for Cloud result", graph.reason)}; findings it did not return are kept`
        : null,
      closedNote ?? null,
    ].filter((n): n is string => n !== null);
    return { count: seen.size, partial: notes.length ? notes.join("; ") : undefined };
  }

  /**
   * Microsoft Secure Score items and their controls (P-19), stored as returned. Controls merge
   * by identity with their own observation time: a complete read of a subscription replaces its
   * controls with the returned set; an incomplete read updates what it returned and keeps the
   * rest as last observed. Nothing is computed, averaged or summed.
   */
  private async syncSecureScore(): Promise<number | StageResult> {
    if (this.subscriptions.length === 0) return 0;
    const nowIso = this.now.toISOString();
    const graph = await this.provider.readSecureScores(
      this.subscriptions.map((s) => s.external_id),
    );
    const subs = this.subByExternal();
    const stored = await this.selectAll<Tables<"secure_scores">>(
      (from, to) =>
        this.db
          .from("secure_scores")
          .select("*")
          .eq("organization_id", this.job.organization_id)
          .eq("client_id", this.job.client_id)
          .order("id")
          .range(from, to),
      "Loading Secure Scores",
    );
    const key = (subscriptionId: string, name: string) => `${subscriptionId}|${name.toLowerCase()}`;
    const storedByKey = new Map(stored.map((s) => [key(s.subscription_id, s.score_name), s]));
    const storedByExternal = new Map(stored.map((s) => [s.external_id.toLowerCase(), s]));
    type Row = TablesInsert<"secure_scores">;
    const rows = new Map<string, Row>();
    const controlsOf = new Map<string, Map<string, Record<string, unknown>>>();
    for (const sig of graph.rows) {
      if (sig.kind !== "score") continue;
      const sub = subs.get(sig.subscriptionId.toLowerCase());
      if (!sub) continue;
      const k = key(sub.id, sig.name);
      const prev = storedByKey.get(k);
      rows.set(sig.externalId.toLowerCase(), {
        ...(prev ? { id: prev.id } : {}),
        ...this.scope,
        subscription_id: sub.id,
        external_id: sig.externalId,
        score_name: sig.name,
        display_name: sig.displayName,
        score_current: sig.current,
        score_max: sig.max,
        percentage: sig.percentage,
        weight: sig.weight,
        observed_at: nowIso,
        not_returned_since: null,
        controls: prev?.controls ?? [],
        controls_complete: false,
      });
    }
    let unplaced = 0;
    for (const sig of graph.rows) {
      if (sig.kind !== "control") continue;
      const parentKey = sig.scoreExternalId.toLowerCase();
      let parent = rows.get(parentKey);
      if (!parent) {
        const prev = storedByExternal.get(parentKey);
        if (!prev) {
          unplaced++;
          continue;
        }
        parent = { ...writableScore(prev) };
        rows.set(parentKey, parent);
      }
      const list = controlsOf.get(parentKey) ?? new Map<string, Record<string, unknown>>();
      list.set(sig.externalId.toLowerCase(), {
        externalId: sig.externalId,
        name: sig.name,
        displayName: sig.displayName,
        current: sig.current,
        max: sig.max,
        percentage: sig.percentage,
        weight: sig.weight,
        healthy: sig.healthy,
        unhealthy: sig.unhealthy,
        notApplicable: sig.notApplicable,
        observedAt: nowIso,
      });
      controlsOf.set(parentKey, list);
    }
    for (const [parentKey, row] of rows) {
      const returned = controlsOf.get(parentKey) ?? new Map<string, Record<string, unknown>>();
      if (graph.complete && row.observed_at === nowIso) {
        // A complete read: the controls are exactly what Microsoft returned now.
        row.controls = [...returned.values()] as JsonValue;
        row.controls_complete = true;
      } else {
        const merged = new Map<string, Record<string, unknown>>();
        for (const c of (Array.isArray(row.controls) ? row.controls : []) as Record<
          string,
          unknown
        >[])
          merged.set(String(c.externalId ?? "").toLowerCase(), c);
        for (const [id, c] of returned) merged.set(id, c);
        row.controls = [...merged.values()] as JsonValue;
        row.controls_complete = false;
      }
    }
    // A complete read that no longer returns a stored item of a read subscription.
    if (graph.complete) {
      const read = new Set(this.subscriptions.map((s) => s.id));
      for (const s of stored)
        if (
          read.has(s.subscription_id) &&
          !rows.has(s.external_id.toLowerCase()) &&
          s.not_returned_since == null
        )
          rows.set(s.external_id.toLowerCase(), {
            ...writableScore(s),
            not_returned_since: nowIso,
          });
    }
    this.stats.secure_score_items = [...rows.values()].filter(
      (r) => r.observed_at === nowIso,
    ).length;
    this.stats.secure_score_unplaced_controls = unplaced;
    const toWrite = [...rows.values()];
    for (const part of chunk(toWrite, 200))
      must(
        await this.db.from("secure_scores").upsert(part, {
          onConflict: "client_id,subscription_id,score_name",
          defaultToNull: false,
        }),
        "Saving Secure Scores failed",
      );
    return {
      count: this.stats.secure_score_items,
      partial: graph.reason
        ? `${partialText("The Secure Score result", graph.reason)}; stored scores and controls it did not return are kept as last observed`
        : undefined,
    };
  }

  /**
   * The cost window of one subscription (F-504). A subscription whose complete history does
   * not reach the initial window (first sync, or an earlier read that failed) is backfilled.
   * Otherwise the window starts at the earliest of: the incremental window, the start of the
   * current month (and of the previous month during the first days of a month, while the
   * previous month can still be restated), and the day before the last complete read, so a
   * gap between runs is always read again.
   */
  private costWindow(sub: Tables<"cloud_subscriptions">) {
    const initialFrom = addDays(this.today, -COST_DAYS_INITIAL);
    const history = sub.cost_history_from;
    const lastComplete = sub.cost_complete_at ? toISODate(new Date(sub.cost_complete_at)) : null;
    if (!history || !lastComplete || history > initialFrom || lastComplete < initialFrom)
      return { from: initialFrom, historyFrom: initialFrom, backfill: true };
    const monthStart = `${this.today.slice(0, 8)}01`;
    const openMonth =
      Number(this.today.slice(8, 10)) <= COST_PREVIOUS_MONTH_DAYS
        ? `${addDays(monthStart, -1).slice(0, 8)}01`
        : monthStart;
    const from = [
      addDays(this.today, -COST_DAYS_INCREMENTAL),
      openMonth,
      addDays(lastComplete, -1),
    ].sort()[0]!;
    return { from, historyFrom: history < from ? history : from, backfill: false };
  }

  private async syncCosts(): Promise<number | StageResult> {
    if (this.subscriptions.length === 0) return 0;
    const to = this.today;
    const resourceByKey = new Map<string, { id: string; region: string | null }>();
    const clientResources = await this.selectAll<
      Pick<Tables<"resources">, "id" | "external_id_key" | "region">
    >((f, t) =>
      this.db
        .from("resources")
        .select("id, external_id_key, region")
        .eq("organization_id", this.job.organization_id)
        .eq("connection_id", this.connection.id)
        .order("id")
        .range(f, t),
    );
    for (const r of clientResources)
      if (r.external_id_key) resourceByKey.set(r.external_id_key, { id: r.id, region: r.region });

    const runStart = this.now.toISOString();
    let total = 0;
    const failed: { name: string; error: unknown }[] = [];
    for (const sub of this.subscriptions) {
      this.assertLease();
      const { from, historyFrom } = this.costWindow(sub);
      let rows;
      try {
        rows = await this.provider.readDailyCosts(sub.external_id, from, to);
      } catch (e) {
        if (isFenceError(e)) throw e;
        failed.push({ name: sub.display_name, error: e });
        await this.log("warn", `Costs for ${sub.display_name}: ${describe(e)}`, {
          console: `costs: one subscription failed (${errorClass(e)})`,
        });
        continue;
      }
      const merged = new Map<string, TablesInsert<"cost_records">>();
      for (const c of rows) {
        const charge = (
          ["usage", "purchase", "refund", "credit", "tax", "mixed"].includes(c.chargeType)
            ? c.chargeType
            : "other"
        ) as TablesInsert<"cost_records">["charge_type"];
        const resKey = c.resourceId ? this.provider.resourceKey(c.resourceId) : null;
        const known = resKey ? resourceByKey.get(resKey) : undefined;
        const dedupe = sha([resKey ?? "", c.serviceName, charge, c.currency].join("|"));
        const k = `${c.usageDate}|${dedupe}`;
        const prev = merged.get(k);
        if (prev) {
          // Charge types mapped to "other" are combined, in exact micro-units.
          prev.cost = (Math.round(Number(prev.cost) * 1e6) + Math.round(c.cost * 1e6)) / 1e6;
          continue;
        }
        merged.set(k, {
          ...this.scope,
          subscription_id: sub.id,
          resource_id: known?.id ?? null,
          resource_external_id: c.resourceId,
          usage_date: c.usageDate,
          service_name: c.serviceName.slice(0, 200),
          meter_category: null,
          // Exact from the ARM id; the region is the inventoried resource's location.
          resource_group: c.resourceId ? this.provider.containerOf(c.resourceId) : null,
          region: known?.region ?? null,
          charge_type: charge,
          cost: c.cost,
          currency: c.currency,
          dedupe_key: dedupe,
          source: "provider",
        });
      }
      // F-02: the window's rows are replaced atomically with the complete result, together
      // with the subscription's coverage (F-504). A failure keeps the previous rows.
      must(
        await this.db.rpc("sync_stage_reset", { p_job_id: this.job.id }),
        "Preparing costs failed",
      );
      for (const part of chunk([...merged.values()], 1000))
        must(
          await this.db.rpc("sync_stage_rows", {
            p_job_id: this.job.id,
            p_kind: "cost",
            p_rows: part as unknown as JsonValue,
          }),
          "Saving costs failed",
        );
      must(
        await this.db.rpc("sync_commit_costs", {
          p_job_id: this.job.id,
          p_subscription_id: sub.id,
          p_from: from,
          p_to: to,
          p_history_from: historyFrom,
          p_now: runStart,
        }),
        "Saving costs failed",
      );
      total += merged.size;
    }
    this.stats.cost_records = total;
    // All subscriptions failed: the stage fails with the (classified) error of the last one.
    if (failed.length > 0 && failed.length === this.subscriptions.length)
      throw failed[failed.length - 1]!.error;
    // F-503: some subscriptions failed. Their previous rows are kept, and the capability (and
    // with it budgets and anomaly detection, which need complete costs) is reported partial.
    if (failed.length > 0)
      return {
        count: total,
        partial: `Costs could not be read for ${failed.length} of ${this.subscriptions.length} subscriptions (${failed
          .slice(0, 5)
          .map((f) => `${f.name}: ${describe(f.error)}`)
          .join("; ")}${failed.length > 5 ? "; …" : ""}); their previous data is kept`,
      };
    return { count: total };
  }

  // ---------------------------------------------------------------------------------------
  // Metrics
  // ---------------------------------------------------------------------------------------

  /**
   * Collects platform metrics for at most MAX_METRIC_RESOURCES resources per run, oldest
   * attempt first, so every resource is covered over successive runs (F-186, O-06).
   *
   * Windows (CB-10): only completed UTC buckets are requested. The hourly window ends at the
   * start of the current hour and the daily window at the start of the current UTC day, and
   * both start on a boundary, so Azure's buckets start on UTC hours and days. A point that does
   * not start on its boundary (F-510), lies outside the requested window or would end after it
   * (a bucket still in progress), or repeats a bucket already read, is not stored. Empty series
   * mean Azure has no data, never zero.
   *
   * Outcome per resource (CB-71, CX-C1-03): `metrics_collected_at` changes only when points
   * were stored. `metrics_status` tells a genuinely empty answer (`no_data`) apart from points
   * Azure returned that could not be used (`rejected`), a temporary failure such as throttling
   * (`deferred`), any other failure (`failed`) and a mix (`partial`). Only `no_data` is evidence
   * of a monitoring gap.
   *
   * Rotation (CX-C1-02): every attempt sets `metrics_attempted_at`, so every resource gets its
   * turn. Deferred resources are read first, but they take at most half of a run's reads, so
   * resources that stay throttled cannot hold back the others.
   *
   * Resources that failed, were rejected or returned errors for some metrics are named in the
   * result and recorded with allowlisted codes and error classes in the job events (CB-11).
   */
  private async syncMetrics(): Promise<number | StageResult> {
    if (this.subscriptions.length === 0) return 0;
    const eligible = this.resources.filter(
      (r) => this.provider.metricSpecs(r.providerType).length > 0,
    );
    const coverage = new Map<string, { attempted: string | null; status: string | null }>();
    for (const part of chunk(
      eligible.map((r) => r.id),
      200,
    )) {
      const rows = must(
        await this.db
          .from("resources")
          .select("id, metrics_attempted_at, metrics_status")
          .eq("organization_id", this.job.organization_id)
          .eq("connection_id", this.connection.id)
          .in("id", part),
        "Loading metric coverage failed",
      );
      for (const row of rows)
        coverage.set(row.id, { attempted: row.metrics_attempted_at, status: row.metrics_status });
    }
    const order = (r: Resource) => coverage.get(r.id)?.attempted ?? "";
    const oldestFirst = (x: Resource, y: Resource) =>
      order(x).localeCompare(order(y)) || x.id.localeCompare(y.id);
    const deferred = eligible
      .filter((r) => coverage.get(r.id)?.status === "deferred")
      .sort(oldestFirst)
      .slice(0, Math.floor(MAX_METRIC_RESOURCES * METRIC_RETRY_SHARE));
    const retryFirst = new Set(deferred.map((r) => r.id));
    const candidates = [
      ...deferred,
      ...eligible
        .filter((r) => !retryFirst.has(r.id))
        .sort(oldestFirst)
        .slice(0, MAX_METRIC_RESOURCES - deferred.length),
    ];
    const windows = metricWindows(this.now, METRIC_DAYS);
    const attemptedAt = this.now.toISOString();
    let points = 0;
    let misaligned = 0;
    let outside = 0;
    let duplicates = 0;
    const outcomes: MetricOutcome[] = [];
    for (const r of candidates) {
      this.assertLease();
      const specs = this.provider.metricSpecs(r.providerType);
      const rows = new Map<string, TablesInsert<"metric_records">>();
      const metricErrors = new Map<string, MetricErrorCode>();
      // Per metric: points Azure returned with a value, and how many of them were usable.
      const returned = new Map<string, number>();
      const accepted = new Map<string, number>();
      // Names Azure rejected for this resource are not asked again in the next window.
      const rejected = new Set<string>();
      let failure: unknown = null;
      try {
        for (const aggregation of ["Average", "Total"] as const) {
          const group = specs.filter((s) => s.aggregation === aggregation);
          if (group.length === 0) continue;
          for (const w of windows) {
            const series = await this.readMetricGroup(
              r.externalId,
              group.map((s) => s.providerName),
              { from: w.from, to: w.to, interval: w.interval, aggregation },
              rejected,
            );
            for (const spec of group) {
              const one = series.get(spec.providerName);
              if (!one || one.errorCode) {
                metricErrors.set(spec.metric, safeMetricErrorCode(one?.errorCode ?? "NotReturned"));
                continue;
              }
              returned.set(spec.metric, (returned.get(spec.metric) ?? 0) + one.points.length);
              for (const p of one.points) {
                const ms = Date.parse(p.timeStamp);
                // F-510: a bucket must start on its interval boundary (UTC).
                if (!Number.isFinite(ms) || ms % w.sizeMs !== 0) {
                  misaligned++;
                  continue;
                }
                // Only complete buckets inside the requested window (CB-10).
                if (ms < w.fromMs || ms + w.sizeMs > w.toMs) {
                  outside++;
                  continue;
                }
                const bucket = new Date(ms).toISOString();
                const key = `${spec.metric}|${w.interval}|${bucket}`;
                if (rows.has(key)) {
                  duplicates++;
                  continue;
                }
                accepted.set(spec.metric, (accepted.get(spec.metric) ?? 0) + 1);
                rows.set(key, {
                  ...this.scope,
                  resource_id: r.id,
                  metric: spec.metric,
                  aggregation: aggregation === "Average" ? "average" : "total",
                  granularity: w.interval,
                  bucket_start: bucket,
                  value: p.value * (spec.scale ?? 1),
                });
              }
            }
          }
        }
      } catch (e) {
        if (isFenceError(e)) throw e;
        failure = e;
      }
      if (!failure)
        for (const part of chunk([...rows.values()], 1000))
          must(
            await this.db
              .from("metric_records")
              .upsert(part, { onConflict: "resource_id,metric,granularity,bucket_start" }),
            "Saving metrics failed",
          );
      const stored = failure ? 0 : rows.size;
      points += stored;
      // A metric answered in another grain, or whose returned points were all unusable, is
      // "rejected": Azure did return something, so it is not evidence of "no data".
      const rejectedMetrics = specs
        .map((s) => s.metric)
        .filter(
          (metric) =>
            metricErrors.get(metric) === "IntervalAdjusted" ||
            ((returned.get(metric) ?? 0) > 0 && (accepted.get(metric) ?? 0) === 0),
        );
      for (const metric of rejectedMetrics) metricErrors.delete(metric);
      const erroredAll = specs.every((s) => metricErrors.has(s.metric));
      const transient = failure instanceof ProviderReadError && failure.transient;
      const status: MetricOutcome["status"] = failure
        ? transient
          ? "deferred"
          : "failed"
        : metricErrors.size === 0 && rejectedMetrics.length === 0
          ? stored > 0
            ? "collected"
            : "no_data"
          : stored > 0
            ? "partial"
            : metricErrors.size === 0
              ? "rejected"
              : erroredAll
                ? "failed"
                : "partial";
      outcomes.push({
        resource: r,
        status,
        points: stored,
        failure,
        metricErrors: [...metricErrors].map(([metric, code]) => ({ metric, code })),
        rejectedMetrics,
      });
    }

    // Persist each resource's outcome; grouped by identical update. Every attempt moves the
    // resource back in the rotation, deferred ones included (CX-C1-02).
    const groups = new Map<string, { update: TablesUpdate<"resources">; ids: string[] }>();
    for (const o of outcomes) {
      const update: TablesUpdate<"resources"> = {
        metrics_status: o.status,
        metrics_attempted_at: attemptedAt,
        ...(o.points > 0 ? { metrics_collected_at: attemptedAt } : {}),
      };
      const key = JSON.stringify(update);
      const g = groups.get(key) ?? { update, ids: [] };
      g.ids.push(o.resource.id);
      groups.set(key, g);
    }
    for (const { update, ids } of groups.values())
      for (const part of chunk(ids, 100))
        must(
          await this.db
            .from("resources")
            .update(update)
            .eq("organization_id", this.job.organization_id)
            .eq("connection_id", this.connection.id)
            .in("id", part),
          "Saving metric coverage failed",
        );

    const failed = outcomes.filter((o) => o.failure);
    const withMetricErrors = outcomes.filter((o) => !o.failure && o.metricErrors.length > 0);
    const withRejected = outcomes.filter((o) => !o.failure && o.rejectedMetrics.length > 0);
    const metricText = (o: MetricOutcome) =>
      [
        ...o.metricErrors.map((e) => `${e.metric} (${METRIC_ERROR_TEXT[e.code]})`),
        ...o.rejectedMetrics.map((metric) => `${metric} (points not usable)`),
      ].join(", ");
    // Per-resource diagnostics go to the job's events only, not to the worker's console log.
    // They carry internal ids, the resource's own name and type (already stored as inventory)
    // and allowlisted codes and classes; never provider response text (F-240, CX-C1-01).
    const diagnosed = [...new Set([...failed, ...withMetricErrors, ...withRejected])];
    for (const o of diagnosed.slice(0, 50))
      await this.log(
        o.failure ? "warn" : "info",
        `metrics: ${o.resource.name}: ${o.failure ? describe(o.failure) : `some metrics could not be used: ${metricText(o)}`}`,
        {
          data: {
            capability: "metrics",
            resource_id: o.resource.id,
            resource_name: o.resource.name,
            resource_type: o.resource.providerType,
            outcome: o.status,
            points: o.points,
            ...(o.failure ? { error_class: errorClass(o.failure) } : {}),
            ...(o.metricErrors.length
              ? { metric_errors: o.metricErrors.map((e) => ({ metric: e.metric, code: e.code })) }
              : {}),
            ...(o.rejectedMetrics.length ? { rejected_metrics: o.rejectedMetrics } : {}),
          },
        },
      );
    if (candidates.length > 0 && failed.length === candidates.length) throw longestWait(failed);

    this.stats.metric_points = points;
    this.stats.metric_resources = outcomes.filter((o) => o.points > 0).length;
    this.stats.metric_attempted = outcomes.length;
    this.stats.metric_no_data = outcomes.filter((o) => o.status === "no_data").length;
    this.stats.metric_rejected = outcomes.filter((o) => o.status === "rejected").length;
    this.stats.metric_deferred = outcomes.filter((o) => o.status === "deferred").length;
    this.stats.metric_failed = failed.length;
    this.stats.metric_eligible = eligible.length;
    const notes: string[] = [];
    if (eligible.length > candidates.length)
      notes.push(
        `metrics were read for ${candidates.length} of ${eligible.length} resources this run; the others are read in later runs, oldest first`,
      );
    if (failed.length > 0)
      notes.push(
        `metrics could not be read for ${failed.length} resource(s): ${nameList(failed.map((o) => `${o.resource.name} (${errorClass(o.failure)})`))}`,
      );
    const partly = [...new Set([...withMetricErrors, ...withRejected])];
    if (partly.length > 0)
      notes.push(
        `some metrics could not be used for ${partly.length} resource(s): ${nameList(partly.map((o) => `${o.resource.name}: ${metricText(o)}`))}`,
      );
    if (misaligned > 0)
      notes.push(
        `${misaligned} metric point(s) did not start on a UTC day or hour and were ignored`,
      );
    if (duplicates > 0)
      notes.push(`${duplicates} repeated metric point(s) for the same bucket were ignored`);
    // Points outside the requested complete buckets are counted. They make a metric "rejected"
    // when none of its points was usable; otherwise they are reported in the statistics only.
    this.stats.metric_points_outside_window = outside;
    const transientFailures = failed.filter(
      (o) => o.failure instanceof ProviderReadError && o.failure.transient,
    );
    return {
      count: points,
      partial: notes.length ? notes.join("; ").replace(/^./, (c) => c.toUpperCase()) : undefined,
      ...(transientFailures.length
        ? { transient: { retryAfterMs: longestWait(transientFailures).retryAfterMs } }
        : {}),
    };
  }

  /**
   * Reads one group of metrics. When Azure rejects the combined request as not valid (HTTP
   * 400), for example because one metric is not supported by this resource, each metric is
   * read on its own so the others are still collected, and the rejected ones are reported
   * per metric (CB-11). Rejected names are remembered in `rejected` for this resource.
   */
  private async readMetricGroup(
    externalId: string,
    names: readonly string[],
    query: MetricQuery,
    rejected: Set<string>,
  ): Promise<Map<string, MetricSeries>> {
    const out = new Map<string, MetricSeries>();
    for (const n of names)
      if (rejected.has(n)) out.set(n, { points: [], errorCode: "InvalidRequest" });
    const ask = names.filter((n) => !rejected.has(n));
    if (ask.length === 0) return out;
    try {
      for (const [k, v] of await this.provider.readMetrics(externalId, ask, query))
        out.set(k, {
          points: v.points,
          errorCode: v.errorCode && safeMetricErrorCode(v.errorCode),
        });
      return out;
    } catch (e) {
      if (!(e instanceof ProviderReadError) || !e.invalidRequest || ask.length < 2) throw e;
    }
    for (const n of ask) {
      try {
        const one = (await this.provider.readMetrics(externalId, [n], query)).get(n);
        out.set(
          n,
          one
            ? { points: one.points, errorCode: one.errorCode && safeMetricErrorCode(one.errorCode) }
            : { points: [], errorCode: "NotReturned" },
        );
      } catch (e) {
        if (!(e instanceof ProviderReadError) || !e.invalidRequest) throw e;
        rejected.add(n);
        out.set(n, { points: [], errorCode: "InvalidRequest" });
      }
    }
    return out;
  }

  // ---------------------------------------------------------------------------------------
  // Activity log
  // ---------------------------------------------------------------------------------------

  /**
   * Reads the Activity Log from the last COMPLETE activity read (minus an hour of overlap),
   * so an incomplete run is caught up later instead of being skipped (F-150). Inserts are
   * idempotent; a partial read is reported as partial.
   */
  private async syncActivity(): Promise<number | StageResult> {
    if (this.subscriptions.length === 0) return 0;
    const previous = (this.connection.capabilities ?? {}) as Partial<
      Record<Capability, CapabilityStatus>
    >;
    const lastComplete = previous.activity?.lastCompleteAt ?? null;
    const floor = this.now.getTime() - ACTIVITY_DAYS_MAX * 86_400_000;
    const sinceMs = lastComplete
      ? Date.parse(lastComplete) - 3_600_000
      : this.now.getTime() - ACTIVITY_DAYS_INITIAL * 86_400_000;
    const since = new Date(Math.max(sinceMs, floor));
    const resourceByKey = new Map(
      this.resources.map((r) => [this.provider.resourceKey(r.externalId), r.id]),
    );
    let total = 0;
    let reason: IncompleteReason | undefined;
    for (const sub of this.subscriptions) {
      this.assertLease();
      const read = await this.provider.readActivity(
        sub.external_id,
        since.toISOString(),
        this.now.toISOString(),
      );
      if (!read.complete) reason ??= read.reason;
      const events = read.rows;
      const rows: TablesInsert<"provider_activity_events">[] = events
        // F-152: create, update, delete and action operations are kept (`/action` such as VM
        // start, deallocate, restart or listKeys); only explicit reads are skipped. The
        // endpoint returns every category, not only Administrative: Policy and Recommendation
        // events are stored too (C1, CB-15). Each row is one event; the events of one
        // operation share `correlation_id`.
        .filter((e) => !/\/read$/i.test(e.operationName))
        .map((e) => ({
          ...this.scope,
          connection_id: this.connection.id,
          subscription_id: sub.id,
          resource_id: e.resourceId
            ? (resourceByKey.get(this.provider.resourceKey(e.resourceId)) ?? null)
            : null,
          external_event_id: e.eventDataId.slice(0, 300),
          operation_name: e.operationName.slice(0, 300),
          status: e.status,
          caller: e.caller?.slice(0, 320) ?? null,
          level: e.level,
          category: e.category,
          correlation_id: e.correlationId,
          resource_external_id: e.resourceId,
          event_time: e.eventTimestamp,
        }));
      for (const part of chunk(rows, 500))
        must(
          await this.db.from("provider_activity_events").upsert(part, {
            onConflict: "connection_id,external_event_id",
            ignoreDuplicates: true,
          }),
          "Saving activity failed",
        );
      total += rows.length;
    }
    this.stats.activity_events = total;
    const gap = lastComplete && sinceMs < floor;
    return {
      count: total,
      partial: reason
        ? `${partialText("The Activity Log result", reason)}; the missing events are read again in the next run`
        : gap
          ? "Activity older than the Activity Log retention could not be read since the last complete run"
          : undefined,
    };
  }

  // ---------------------------------------------------------------------------------------
  // Recommendations (CloudLedger rules + Azure Advisor)
  // ---------------------------------------------------------------------------------------

  private async syncRecommendations(): Promise<number | StageResult> {
    const nowIso = this.now.toISOString();
    const [clientRow, connRows, budgetRows, policyRows] = await Promise.all([
      this.db
        .from("clients")
        .select("*")
        .eq("id", this.job.client_id)
        .eq("organization_id", this.job.organization_id)
        .single(),
      this.db
        .from("cloud_connections")
        .select("*")
        .eq("organization_id", this.job.organization_id)
        .eq("client_id", this.job.client_id),
      this.db.from("budgets").select("*").eq("organization_id", this.job.organization_id),
      this.db
        .from("governance_policies")
        .select("*")
        .eq("organization_id", this.job.organization_id),
    ]);
    const client = m.toClient(must(clientRow, "Loading client failed"));
    const ids = this.resources.map((r) => r.id);
    const metricRows: Tables<"metric_records">[] = [];
    for (const part of chunk(ids, 100)) {
      // 100 resources x 14 days x several metrics exceeds one 1,000-row page (F-502).
      metricRows.push(
        ...(await this.selectAll<Tables<"metric_records">>(
          (from, to) =>
            this.db
              .from("metric_records")
              .select("*")
              .eq("organization_id", this.job.organization_id)
              .eq("granularity", "P1D")
              .gte(
                "bucket_start",
                new Date(this.now.getTime() - METRIC_DAYS * 86_400_000).toISOString(),
              )
              .in("resource_id", part)
              .order("id")
              .range(from, to),
          "Loading metrics",
        )),
      );
    }
    const metrics: MetricPoint[] = metricRows.map(m.toMetric);
    // Per resource, currency and service (F-506: every currency is kept; F-06: the service
    // split supports the stopped-VM estimate).
    const breakdown = await this.selectAll(
      (from, to) =>
        this.db
          .rpc("resource_cost_breakdown", {
            p_org: this.job.organization_id,
            p_client: this.job.client_id,
            p_from: addDays(this.today, -30),
            p_to: this.today,
          })
          .range(from, to),
      "Loading resource costs",
    );
    const resourceMonthlyCost = new Map<string, ResourceCost[]>();
    for (const row of breakdown) {
      const list = resourceMonthlyCost.get(row.resource_id) ?? [];
      let entry = list.find((c) => c.currency === row.currency);
      if (!entry) {
        entry = { currency: row.currency, amount: 0, byService: {} };
        list.push(entry);
        resourceMonthlyCost.set(row.resource_id, list);
      }
      const amount = Number(row.amount);
      entry.amount += amount;
      (entry.byService as Record<string, number>)[row.service_name] =
        (entry.byService[row.service_name] ?? 0) + amount;
    }

    // CB-46: only resources whose last metric read returned no usable data count as "without
    // monitoring data"; never-read and failed reads are not evidence of missing data.
    const metricsWithoutData = new Set<string>();
    for (const part of chunk(ids, 200))
      for (const row of must(
        await this.db
          .from("resources")
          .select("id")
          .eq("organization_id", this.job.organization_id)
          .eq("metrics_status", "no_data")
          .in("id", part),
        "Loading metric coverage failed",
      ))
        metricsWithoutData.add(row.id);
    const drafts: RecommendationDraft[] = evaluateRecommendations({
      today: this.today,
      clients: [client],
      // C1-13: this connection's freshness includes what this run has already read.
      connections: must(connRows, "Loading connections failed")
        .map(m.toConnection)
        .map((c) =>
          c.id === this.connection.id
            ? { ...c, capabilities: { ...c.capabilities, ...this.capabilities } }
            : c,
        ),
      // CX-R3-02: stored documents the latest inventory read did not return (for example after
      // it failed) are history; they neither create nor refresh a recommendation.
      resources: this.currentResources(),
      relationships: this.relationships,
      budgets: must(budgetRows, "Loading budgets failed").map(m.toBudget),
      policies: must(policyRows, "Loading policies failed").map(m.toPolicy),
      metrics,
      metricsWithoutData,
      resourceMonthlyCost,
      staleAfterHours: m.toOrganization(this.org).settings.stale_after_hours,
      // CX-R1-06: freshness is judged at the time of this evaluation, not at the start of the
      // run (its stages can take long enough to cross the threshold).
      now: this.deps.now?.() ?? new Date(),
    });
    const evaluatedRules = new Set<string>(RECOMMENDATION_RULES.inventory);
    if (this.results.metrics?.status === "succeeded")
      for (const r of RECOMMENDATION_RULES.metrics) evaluatedRules.add(r);

    // Azure Advisor (its own capability; failures do not discard CloudLedger rules).
    let advisorOk = false;
    let advisorError: unknown = null;
    let advisorReason: IncompleteReason | undefined;
    const advisorInactiveKeys = new Map<
      string,
      { status: AdvisorStatus; externalId: string; ruleId: string }
    >();
    if (this.subscriptions.length === 0) {
      // C1-14: no subscription in scope: Advisor is not asked, and nothing is retired or marked.
      advisorOk = true;
      advisorReason = "no_subscriptions";
    } else
      try {
        const graph = await this.provider.readRecommendations(
          this.subscriptions.map((s) => s.external_id),
        );
        advisorReason = graph.reason;
        // CB-16: what Advisor returned and what was set aside, so a count that differs from the
        // portal can be reconciled from the job statistics.
        this.stats.advisor_rows = graph.rows.length;
        this.stats.advisor_inactive = 0;
        this.stats.advisor_outside_subscriptions = 0;
        // CX-R2-04: resources kept but not returned in this run still identify their Advisor
        // items, so an item's identity does not depend on whether Resource Graph returned it.
        const resourceByKey = new Map(
          [...this.resources, ...this.notReturned].map((r) => [
            this.provider.resourceKey(r.externalId),
            r,
          ]),
        );
        const subs = this.subByExternal();
        for (const a of graph.rows) {
          const r = a.resourceId
            ? resourceByKey.get(this.provider.resourceKey(a.resourceId))
            : undefined;
          const subExt = this.provider.subscriptionOf(a.externalId);
          const sub = subExt ? subs.get(subExt) : undefined;
          if (!sub) {
            this.stats.advisor_outside_subscriptions++;
            continue;
          }
          const concern = advisorConcern(a);
          // CX-R2-04: identity is the resource Advisor names (`resourceMetadata.resourceId`),
          // whether or not CloudLedger holds it; only a recommendation on the subscription
          // itself (or without a resource) is keyed by the subscription.
          const belowSubscription =
            !!a.resourceId && /\/(resourcegroups|providers)\//i.test(a.resourceId);
          const dedupeKey = recommendationKey(
            concern,
            r?.externalId ?? (belowSubscription ? a.resourceId! : sub.external_id),
          );
          // F-185: completed, postponed or dismissed in Advisor → not actionable; never created
          // or reopened from Advisor (security recommendations excepted, see advisorInactive).
          if (advisorInactive(a)) {
            this.stats.advisor_inactive++;
            advisorInactiveKeys.set(dedupeKey, {
              status: a.status!,
              externalId: a.externalId,
              ruleId: `advisor.${a.category.toLowerCase()}`.slice(0, 120),
            });
            continue;
          }
          drafts.push({
            dedupeKey,
            ruleId: `advisor.${a.category.toLowerCase()}`.slice(0, 120),
            concern,
            clientId: this.job.client_id,
            subscriptionId: r?.subscriptionId ?? sub.id,
            resourceId: r?.id ?? null,
            category: advisorCategory(a.category),
            priority: a.impact === "High" ? "high" : a.impact === "Medium" ? "medium" : "low",
            title: a.problem,
            explanation: `Azure Advisor: ${a.problem}.`,
            evidence: {
              impact: a.impact,
              impactedField: a.impactedField,
              advisorStatus: a.status ?? "not reported",
            },
            recommendedAction: a.solution,
            estimatedMonthlySavings: a.savings,
            savingsCurrency: a.savingsCurrency,
            confidence: "medium",
            limitations: a.savings ? "Savings estimated by Azure Advisor." : null,
            sources: ["advisor"],
            externalId: a.externalId,
          });
        }
        advisorOk = true;
      } catch (e) {
        if (isFenceError(e)) throw e;
        advisorError = e;
      }

    const inventory =
      this.capabilities.inventory ??
      (this.connection.capabilities as Partial<Record<Capability, CapabilityStatus>> | null)
        ?.inventory;
    // Whether the resources the rules saw are the client's complete current set: the latest
    // inventory read was complete and every selected subscription was read.
    const resourceSetComplete =
      inventory?.status === "available" &&
      inventory.source !== "connection_check" &&
      !this.scopeNote;
    // CX-R4-03: a client-wide count over the resources (workloads without monitoring data)
    // computed from part of them is not a current result: it is neither created nor refreshed,
    // and the stored item keeps its count and the time of its last complete observation.
    const merged = dedupeRecommendations(drafts).filter(
      (d) => resourceSetComplete || !RESOURCE_SET_RULES.has(d.ruleId),
    );
    const existing = await this.selectAll<Tables<"recommendations">>(
      (from, to) =>
        this.db
          .from("recommendations")
          .select("*")
          .eq("organization_id", this.job.organization_id)
          .eq("client_id", this.job.client_id)
          .order("id")
          .range(from, to),
      "Loading recommendations",
    );
    // CX-R2-04: an item stored under an earlier identity of the same Advisor recommendation
    // (the subscription, used while its resource was not inventoried) is the same item: it is
    // re-keyed in place, keeping its status and history, instead of being duplicated. Matched by
    // Advisor's recommendation id, only for Advisor items of subscriptions read in this run.
    {
      const readSubs = new Set(this.subscriptions.map((s) => s.id));
      const keys = new Set(existing.map((e) => e.dedupe_key));
      const wanted = [
        ...merged
          .filter((d) => d.sources.includes("advisor") && d.externalId)
          .map((d) => ({ key: d.dedupeKey, externalId: d.externalId! })),
        ...[...advisorInactiveKeys].map(([key, v]) => ({ key, externalId: v.externalId })),
      ];
      const wantedKeys = new Set(wanted.map((w) => w.key));
      for (const w of wanted) {
        if (keys.has(w.key)) continue;
        const earlier = existing.find(
          (e) =>
            e.rule_id.startsWith("advisor.") &&
            e.external_id?.toLowerCase() === w.externalId.toLowerCase() &&
            !!e.subscription_id &&
            readSubs.has(e.subscription_id) &&
            !wantedKeys.has(e.dedupe_key),
        );
        if (!earlier) continue;
        keys.delete(earlier.dedupe_key);
        earlier.dedupe_key = w.key;
        keys.add(w.key);
      }
    }
    const byKey = new Map(existing.map((r) => [r.dedupe_key, r]));
    const upserts: TablesInsert<"recommendations">[] = [];
    const history: TablesInsert<"recommendation_history">[] = [];
    const mergedKeys = new Set(merged.map((d) => d.dedupeKey));
    // Advisor recommendations are retired only when Advisor answered completely and no longer
    // lists them (an incomplete Advisor result retires nothing, B2-W1).
    const advisorComplete = advisorOk && !advisorReason;
    // What Advisor returned in this run, active or not.
    const advisorSeen = new Set([
      ...merged.filter((d) => d.sources.includes("advisor")).map((d) => d.dedupeKey),
      ...advisorInactiveKeys.keys(),
    ]);
    // F-153: a CPU-based recommendation is retired only for a resource whose daily CPU
    // history is sufficient to show the condition cleared; missing or partial metrics keep it.
    const cpuEvidence = cpuEvidenceResources(metrics);
    // Only retire recommendations whose resource belongs to this connection (or is client-wide).
    // A CloudLedger rule retires only on its own evaluation of a resource that is current
    // evidence in this run (CX-R3-02: not one kept from an earlier read).
    const own = new Set(this.currentResources().map((r) => r.id));
    const ownSubs = new Set(this.subscriptions.map((s) => s.id));
    /**
     * Whether CloudLedger's own rules evaluated this item's scope on current evidence in this
     * run, so that its absence from this run's drafts shows the condition no longer applies.
     */
    const cloudLedgerEvaluated = (r: Tables<"recommendations">) => {
      if (!evaluatedRules.has(r.rule_id)) return false;
      if (
        CPU_EVIDENCE_RULES.has(r.rule_id) &&
        (r.resource_id == null || !cpuEvidence.has(r.resource_id))
      )
        return false;
      if (r.resource_id) return own.has(r.resource_id);
      if (r.subscription_id && !ownSubs.has(r.subscription_id)) return false;
      // C1-14: rules over the whole client or subscription were evaluated on part of the scope
      // when a selected subscription was not read; their absence proves nothing. CX-R3-02: the
      // same holds for a rule over the client's resources while the latest inventory read was
      // not complete.
      if (this.scopeNote) return false;
      return !RESOURCE_SET_RULES.has(r.rule_id) || resourceSetComplete;
    };
    let advisorUnreturned = 0;
    /**
     * F-12 (CBD-22): when Advisor's read was complete and the item's subscription was read, an
     * Advisor observation Advisor no longer returns is marked "not returned since"; an earlier
     * mark keeps its time.
     */
    const advisorMark = (cur: Tables<"recommendations">): string | undefined => {
      const since = notReturnedSince(cur.evidence);
      if (since || !advisorComplete) return since ?? undefined;
      if (!cur.subscription_id || !ownSubs.has(cur.subscription_id)) return undefined;
      advisorUnreturned++;
      return nowIso;
    };
    for (const d of merged) {
      const cur = byKey.get(d.dedupeKey);
      // CX-R3-03: a source that did not observe the item in this run keeps its part of it.
      // Advisor's absence is never evidence (CBD-22); CloudLedger's counts only when its rule
      // evaluated the item's scope on current evidence. The kept part keeps its rule, its
      // recommendation id and its evidence; the text comes from the source(s) that observed it.
      // CX-R4-02: Advisor reporting the item Completed, Postponed or Dismissed while CloudLedger
      // still raises it is Advisor's observation, recorded in its part; it changes neither the
      // item's status nor its other source.
      const inactive = advisorInactiveKeys.get(d.dedupeKey);
      const carryAdvisor = !!cur && hasSource(cur, "advisor") && !d.sources.includes("advisor");
      const carryCloudLedger =
        !!cur &&
        hasSource(cur, "cloudledger") &&
        !d.sources.includes("cloudledger") &&
        !cloudLedgerEvaluated(cur);
      let provenance: Partial<TablesInsert<"recommendations">> = {};
      if (cur && (carryAdvisor || carryCloudLedger)) {
        const ruleId = carryCloudLedger ? cur.rule_id : d.ruleId;
        const kept = evidenceBySource(cur.evidence, cur.rule_id);
        const parts = evidenceBySource(d.evidence, d.ruleId);
        if (carryAdvisor)
          parts.advisor = inactive
            ? { ...kept.advisor, advisorStatus: inactive.status }
            : (kept.advisor ?? {});
        if (carryCloudLedger) parts.cloudledger = kept.cloudledger ?? {};
        // CX-R4-04: the savings columns hold the current estimate of the sources that observed
        // the item. An estimate of a source that did not is kept in its part as `lastSavings`
        // (amount, currency, when it was observed): history, never the current estimate, never
        // added to another estimate.
        const savedBy = savingsSourceOf(cur);
        const carried: RecommendationSource[] = [
          ...(carryAdvisor ? (["advisor"] as const) : []),
          ...(carryCloudLedger ? (["cloudledger"] as const) : []),
        ];
        for (const source of carried)
          if (savedBy === source && cur.estimated_monthly_savings != null)
            parts[source] = {
              ...parts[source],
              lastSavings: {
                amount: Number(cur.estimated_monthly_savings),
                currency: cur.savings_currency,
                observedAt: cur.last_evaluated_at,
              },
            };
        provenance = {
          rule_id: ruleId,
          sources: [
            ...new Set([
              ...d.sources,
              ...(carryAdvisor ? ["advisor"] : []),
              ...(carryCloudLedger ? ["cloudledger"] : []),
            ]),
          ].sort(),
          external_id:
            d.externalId ??
            (carryAdvisor ? (cur.external_id ?? inactive?.externalId ?? null) : null),
          evidence: composeEvidence(parts, ruleId, {
            savingsSource:
              d.evidence.savingsSource ??
              (d.estimatedMonthlySavings != null ? d.sources[0] : undefined),
            [NOT_RETURNED_KEY]: carryAdvisor && !inactive ? advisorMark(cur) : undefined,
          }) as JsonValue,
        };
      }
      const fields = {
        subscription_id: d.subscriptionId,
        // CX-R2-04: a recommendation whose resource is not held in this run keeps its link.
        resource_id: d.resourceId ?? cur?.resource_id ?? null,
        rule_id: d.ruleId,
        category: d.category,
        priority: d.priority,
        title: d.title.slice(0, 300),
        explanation: d.explanation.slice(0, 4000),
        evidence: d.evidence as JsonValue,
        recommended_action: d.recommendedAction.slice(0, 4000),
        estimated_monthly_savings: d.estimatedMonthlySavings,
        savings_currency: d.estimatedMonthlySavings == null ? null : d.savingsCurrency,
        confidence: d.confidence,
        limitations: d.limitations,
        sources: d.sources,
        external_id: d.externalId ?? null,
        last_evaluated_at: nowIso,
        ...provenance,
      };
      if (!cur) {
        const id = randomUUID();
        upserts.push({
          id,
          ...this.scope,
          ...fields,
          dedupe_key: d.dedupeKey,
          status: "open",
          first_detected_at: nowIso,
        });
        history.push({
          ...this.scope,
          recommendation_id: id,
          event_type: "detected",
          to_status: "open",
        });
      } else if (
        cur.status === "completed" ||
        (cur.status === "dismissed" && cur.provider_status !== null)
      ) {
        // Reopened when it applies again: after a CloudLedger completion, or after Advisor
        // had postponed or dismissed it (a dismissal made in CloudLedger is kept).
        upserts.push({ ...cur, ...fields, status: "open", provider_status: null });
        history.push({
          ...this.scope,
          recommendation_id: cur.id,
          event_type: "reopened",
          from_status: cur.status,
          to_status: "open",
          ...(cur.provider_status ? { note: "Active again in Azure Advisor." } : {}),
        });
      } else {
        upserts.push({ ...cur, ...fields });
      }
    }
    // F-185: an Advisor state of Completed/Postponed/Dismissed closes the matching open
    // recommendation (unless CloudLedger's own rules still raise it), recording the provider
    // state so a later reactivation in Advisor reopens it.
    const providerClosed = new Set<string>();
    for (const [key, { status }] of advisorInactiveKeys) {
      const cur = byKey.get(key);
      if (!cur || mergedKeys.has(key)) continue;
      // CX-R4-05: Advisor's reported state is recorded whatever the item's status; a status the
      // user or an earlier run set is not changed by it.
      const observed = hasSource(cur, "advisor")
        ? (withAdvisorStatus(cur, status) as JsonValue)
        : cur.evidence;
      if (!["open", "acknowledged", "in_progress"].includes(cur.status)) {
        if (JSON.stringify(observed) !== JSON.stringify(cur.evidence))
          upserts.push({ ...cur, evidence: observed });
        continue;
      }
      const to = status === "Completed" ? "completed" : "dismissed";
      providerClosed.add(cur.id);
      upserts.push({
        ...cur,
        status: to,
        provider_status: status,
        evidence: observed,
        last_evaluated_at: nowIso,
      });
      history.push({
        ...this.scope,
        recommendation_id: cur.id,
        event_type: "status_changed",
        from_status: cur.status,
        to_status: to,
        note: `${status} in Azure Advisor.`,
      });
    }
    // Items carrying Advisor's observation that no source raised in this run.
    // CX-R4-05: for every status; an observation never changes the item's status.
    for (const cur of existing) {
      if (providerClosed.has(cur.id) || mergedKeys.has(cur.dedupe_key)) continue;
      if (advisorSeen.has(cur.dedupe_key) || !hasSource(cur, "advisor")) continue;
      // F-12 (CX-VREM2-02, CBD-22): Advisor no longer returning a recommendation is not
      // evidence that it was resolved (Resource Graph omits what the caller may not read, and a
      // visible resource does not prove the Advisor read was authorization-complete). It stays
      // as it is, marked "not returned since"; Completed, Postponed and Dismissed states from
      // Advisor still close it (F-185, above). CX-R1-04: this holds whether or not its resource
      // was returned; only an item of a subscription this run did not read (or of another
      // connection) is left untouched (CX-R1-03). CX-R3-03: this applies to every item carrying
      // Advisor's observation, also one CloudLedger's rule raised too; when CloudLedger's own
      // evaluation shows its part cleared, only that part is removed.
      if (!cur.subscription_id || !ownSubs.has(cur.subscription_id)) continue;
      const mark = notReturnedSince(cur.evidence) ? undefined : advisorMark(cur);
      const cleared = hasSource(cur, "cloudledger") && cloudLedgerEvaluated(cur);
      if (!mark && !cleared) continue;
      let evidence: unknown = cur.evidence;
      let sources = cur.sources;
      if (cleared) {
        const { cloudledger: _cleared, ...parts } = evidenceBySource(cur.evidence, cur.rule_id);
        evidence = composeEvidence(parts, cur.rule_id, itemEvidence(cur.evidence));
        sources = cur.sources.filter((s) => s !== "cloudledger");
      }
      if (mark) evidence = withNotReturned(evidence, mark);
      upserts.push({ ...cur, sources, evidence: evidence as JsonValue });
    }
    // CloudLedger's own items: retired when its rule, evaluated on current evidence for the
    // item's scope, no longer raises them.
    const stale = staleRecommendationIds(
      existing
        .filter((r) => !hasSource(r, "advisor"))
        .map((r) => ({
          id: r.id,
          status: r.status as never,
          dedupeKey: r.dedupe_key,
          ruleId: r.rule_id,
          resourceId: r.resource_id,
        })),
      mergedKeys,
      evaluatedRules,
    );
    for (const id of stale) {
      if (providerClosed.has(id)) continue;
      const cur = existing.find((r) => r.id === id)!;
      if (!cloudLedgerEvaluated(cur)) continue;
      upserts.push({ ...cur, status: "completed", last_evaluated_at: nowIso });
      history.push({
        ...this.scope,
        recommendation_id: id,
        event_type: "auto_resolved",
        from_status: cur.status,
        to_status: "completed",
        note: "The condition no longer applies.",
      });
    }
    withStatusNotes(
      upserts,
      history.map((h) => [h.recommendation_id, h.note]),
    );
    for (const part of chunk(upserts, 200))
      must(
        await this.db
          .from("recommendations")
          .upsert(part, { onConflict: "id", defaultToNull: false }),
        "Saving recommendations failed",
      );
    this.stats.recommendations = merged.length;
    this.stats.advisor_not_returned = advisorUnreturned;
    // Surfaces the Advisor failure (with its original status) after CloudLedger's own
    // recommendations were saved.
    if (!advisorOk) throw advisorError;
    return {
      count: merged.length,
      partial: advisorReason
        ? `${partialText("The Azure Advisor result", advisorReason)}; no Advisor recommendation was retired`
        : undefined,
    };
  }

  // ---------------------------------------------------------------------------------------
  // Budgets and anomalies
  // ---------------------------------------------------------------------------------------

  private async evaluateBudgetsAndAnomalies() {
    if (this.results.costs?.status !== "succeeded") return;
    const budgets = must(
      await this.db
        .from("budgets")
        .select("*")
        .eq("organization_id", this.job.organization_id)
        .eq("active", true)
        .or(`client_id.is.null,client_id.eq.${this.job.client_id}`),
      "Loading budgets failed",
    ).map(m.toBudget);
    for (const b of budgets) {
      const from = addDays(this.today, -400);
      const data = await this.costSummary("Loading budget costs", {
        p_org: this.job.organization_id,
        p_from: from,
        p_to: this.today,
        p_group: "day",
        p_client: b.clientId ?? undefined,
        p_subscription: b.subscriptionId ?? undefined,
        p_project: b.projectId ?? undefined,
        p_environment: b.environmentId ?? undefined,
      });
      // Budgets are single-currency: other currencies are never converted or summed in. The
      // series is dense over the scope's cost coverage: a covered day without records is a
      // confirmed zero (F-13), any other missing day is unknown, never zero (F-24).
      const series = denseDailySeries(
        data.map((r) => ({
          key: r.key,
          label: null,
          currency: r.currency,
          amount: Number(r.amount),
          resourceCount: 0,
        })),
        b.currency,
        from,
        this.today,
        await this.coverageOf(b.clientId, b.subscriptionId),
      );
      const spend = budgetSpend(series, b.period, this.today);
      const status = evaluateBudget(b, spend.spent, spend.forecast);
      const { data: alerted } = await this.db
        .from("budget_alerts")
        .select("threshold")
        .eq("organization_id", this.job.organization_id)
        .eq("budget_id", b.id)
        .eq("period_start", spend.start);
      const crossed = newlyCrossed(
        status,
        (alerted ?? []).map((a) => a.threshold),
      );
      for (const t of crossed) {
        const { error } = await this.db.from("budget_alerts").upsert(
          {
            organization_id: this.job.organization_id,
            budget_id: b.id,
            period_start: spend.start,
            threshold: t,
            actual_amount: Math.round((spend.spent ?? 0) * 100) / 100,
            forecast_amount: spend.forecast == null ? null : Math.round(spend.forecast * 100) / 100,
            currency: b.currency,
          },
          { onConflict: "budget_id,period_start,threshold", ignoreDuplicates: true },
        );
        if (!error)
          await this.notify(
            "budget_threshold",
            t >= 100 ? "high" : "medium",
            `${b.name} reached ${t}% of its budget`,
            `Spent ${Math.round(spend.spent ?? 0)} ${b.currency} of ${b.amount} ${b.currency} this period.`,
            `budget:${b.id}:${spend.start}:${t}`,
            "costs.view",
            "/budgets",
            b.clientId,
          );
      }
    }

    // Client-level daily cost anomalies on the latest complete day, per currency.
    const daily = await this.costSummary("Loading daily costs", {
      p_org: this.job.organization_id,
      p_from: addDays(this.today, -45),
      p_to: this.today,
      p_group: "day",
      p_client: this.job.client_id,
    });
    const rows = daily.map((r) => ({
      key: r.key,
      label: null,
      currency: r.currency,
      amount: Number(r.amount),
      resourceCount: 0,
    }));
    for (const currency of new Set(rows.map((r) => r.currency))) {
      const last = rows
        .filter((r) => r.currency === currency)
        .reduce((a, p) => (p.key > a ? p.key : a), "");
      const series = denseDailySeries(
        rows,
        currency,
        addDays(last, -44),
        last,
        await this.coverageOf(this.job.client_id, null),
      );
      const anomalies = detectAnomalies(series, { key: this.job.client_id, currency }).filter(
        (a) => a.date === last,
      );
      for (const a of anomalies)
        await this.notify(
          "cost_anomaly",
          "medium",
          `Unusual spend on ${a.date}`,
          `${Math.round(a.actual)} ${currency} vs about ${Math.round(a.expected)} ${currency} expected.`,
          `anomaly:${this.job.client_id}:${a.date}:${currency}`,
          "costs.view",
          "/costs",
        );
    }
  }

  // ---------------------------------------------------------------------------------------
  // Bookkeeping
  // ---------------------------------------------------------------------------------------

  private async finishConnection(
    status: "active" | "degraded" | "error",
    message: string | null,
    success = false,
  ) {
    const nowIso = this.now.toISOString();
    const capabilities = {
      ...((this.connection.capabilities ?? {}) as Record<string, unknown>),
      ...this.capabilities,
    };
    await this.db
      .from("cloud_connections")
      .update({
        status,
        status_message: message?.slice(0, 1000) ?? null,
        capabilities: capabilities as JsonValue,
        last_sync_at: nowIso,
        ...(success ? { last_successful_sync_at: nowIso } : {}),
      })
      .eq("id", this.connection.id)
      .eq("organization_id", this.job.organization_id);
    if (success)
      await this.db
        .from("cloud_subscriptions")
        .update({ last_sync_at: nowIso })
        .eq("organization_id", this.job.organization_id)
        .eq("connection_id", this.connection.id)
        .in(
          "id",
          this.subscriptions.map((s) => s.id),
        );
  }

  private async progress(progress: number, stage: string) {
    await this.db
      .from("sync_jobs")
      .update({ progress, stage, heartbeat_at: new Date().toISOString() })
      .eq("id", this.job.id)
      .eq("organization_id", this.job.organization_id);
  }

  /**
   * Records a job event. The event's `message` and `data` are the tenant's own diagnostics,
   * stored under the job's RLS: `data` holds only identifiers, names and allowlisted codes and
   * error classes the engine built itself, never provider response text or secrets (F-240).
   *
   * The worker's console log is a different audience (operators, log storage outside tenant
   * isolation). It receives only `console`, a line built from fixed text, capability names,
   * statuses, error classes and engine-made times: never a resource, subscription or tenant
   * name, nor any message text (CX-C1-R-03). Without `console` nothing is forwarded.
   */
  private async log(
    level: Level,
    message: string,
    opts: { data?: Record<string, Json>; console?: string } = {},
  ) {
    const { data } = opts;
    if (opts.console !== undefined) this.deps.onLog?.(level, opts.console);
    await this.db.from("sync_job_events").insert({
      organization_id: this.job.organization_id,
      job_id: this.job.id,
      level,
      message: message.slice(0, 2000),
      ...(data ? { data: data as JsonValue } : {}),
    });
  }

  private async notify(
    category: string,
    severity: "info" | "low" | "medium" | "high" | "critical",
    title: string,
    body: string | null,
    dedupeKey: string,
    permission: string,
    link: string,
    clientId: string | null = this.job.client_id,
  ) {
    await this.db.rpc("create_notification", {
      p_org: this.job.organization_id,
      p_client: clientId as string,
      p_category: category,
      p_severity: severity,
      p_title: title.slice(0, 200),
      p_body: (body ?? "").slice(0, 1000),
      p_link: link,
      p_dedupe_key: dedupeKey.slice(0, 200),
      p_permission: permission,
    });
  }
}

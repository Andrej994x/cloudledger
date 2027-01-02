import { createHash, randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  IncompleteResultError,
  incompleteText,
  ProviderReadError,
  serviceHealthOpen,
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
  RECORD_CAPABILITY_SOURCES,
  type RecordCapability,
  type RecordRead,
} from "@/lib/cloud/contract";
import { connectionLabel } from "@/lib/domain/connection-name";
import { safeDbCode } from "@/lib/errors/safe";
import * as m from "@/lib/data/mappers";
import { readAll } from "@/lib/data/read-all";
import { budgetSpend, evaluateBudget, newlyCrossed } from "@/lib/domain/budgets";
import { classifyResource, sortRules } from "@/lib/domain/classification";
import { capabilitySummary, PROVIDER_UNSUPPORTED_MESSAGE } from "@/lib/domain/connection-state";
import { compareSnapshots } from "@/lib/domain/config-diff";
import { costCoverage, denseDailySeries } from "@/lib/domain/costs";
import { addDays, toISODate } from "@/lib/domain/dates";
import { hasHealthData } from "@/lib/domain/health";
import { notReturnedSince, withNotReturned, withoutNotReturned } from "@/lib/domain/not-returned";
import {
  ADVISOR_SAVINGS_LIMITATIONS,
  advisorCategoryOf,
  advisorRuleId,
} from "@/lib/domain/advisor";
import { advisorIdentity, advisorIdentityKey } from "@/lib/domain/advisor-identity";
import type {
  Budget,
  Capability,
  CapabilityStatus,
  HealthState,
  Relationship,
  Resource,
  SourceCapability,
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
  followUp?: { capabilities: SourceCapability[]; retryAfterMs: number | null };
  /**
   * The failure cannot go away by repeating the job (credentials definitively rejected by the
   * identity provider), so the worker does not retry it (MT-F2).
   */
  permanent?: boolean;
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
    "impacted_resources",
    "maintenance",
    "defender",
    "secure_score",
    "defender_plans",
    "costs",
    "cost_forecast",
    "metrics",
    "activity",
    "change_history",
    "locks",
    "rbac",
    "policy",
    "monitor_alerts",
    "backup_items",
    "backup_jobs",
    "patch_assessment",
    "advisor",
  ],
  inventory: ["inventory", "resource_health", "service_health"],
  costs: ["costs", "cost_forecast"],
  security: ["defender", "secure_score", "defender_plans"],
  metrics: ["metrics"],
  activity: ["activity"],
  changes: ["change_history"],
  governance: ["locks", "rbac", "policy"],
  monitoring: [
    "monitor_alerts",
    "backup_items",
    "backup_jobs",
    "patch_assessment",
    "impacted_resources",
    "maintenance",
  ],
  validate: [],
};

/**
 * Microsoft quotas shared between connections, by the scope Microsoft documents: Azure Resource
 * Graph throttles per principal (tenant and application), Cost Management's QPU quota applies
 * per tenant. A wait Azure asked one connection for is honoured by the other connections that
 * share the quota (C2–C6 §6; `private.provider_quota_waits`).
 */
type QuotaScope = "resource_graph" | "cost_management";
const QUOTA_SCOPE: Partial<Record<Capability, QuotaScope>> = {
  inventory: "resource_graph",
  resource_health: "resource_graph",
  service_health: "resource_graph",
  impacted_resources: "resource_graph",
  maintenance: "resource_graph",
  defender: "resource_graph",
  secure_score: "resource_graph",
  advisor: "resource_graph",
  change_history: "resource_graph",
  policy: "resource_graph",
  monitor_alerts: "resource_graph",
  backup_items: "resource_graph",
  backup_jobs: "resource_graph",
  patch_assessment: "resource_graph",
  costs: "cost_management",
  cost_forecast: "cost_management",
};

/** Plain names of the record capabilities, for stage messages. */
const RECORD_LABEL: Record<RecordCapability, string> = {
  change_history: "Resource Graph change history",
  locks: "management lock",
  rbac: "role assignment",
  defender_plans: "Defender plan",
  policy: "Azure Policy",
  backup_items: "backup item",
  backup_jobs: "backup job",
  patch_assessment: "patch assessment",
  impacted_resources: "Service Health impacted resource",
  maintenance: "maintenance update",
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

/**
 * Microsoft Entra ID definitively rejected the application credential or the tenant
 * (`AzureAuthError` reasons from `classifyAuthError`). Unreachable or unclassified sign-in
 * failures are not definitive (MT-F2).
 */
function isRejectedCredential(e: unknown): boolean {
  if (!(e instanceof Error) || e.name !== "AzureAuthError") return false;
  const reason = (e as { reason?: unknown }).reason;
  return reason === "invalid_credentials" || reason === "tenant_not_found";
}

/** Order of precedence of a failure that is not temporary: the least specific first. */
const PERMANENT_RANK: Record<string, number> = { error: 0, missing_permission: 1, unsupported: 2 };

/**
 * The failure that stands for a cost read in which every subscription failed (CX-B3-01). It
 * does not depend on the order the subscriptions were read in: a temporary failure wins, with
 * the longest wait Azure asked for (so the follow-up never runs before any of those waits);
 * without one, the least specific permanent failure, so nothing is reported as a narrower
 * restriction than it is. Equal candidates are taken in subscription id order.
 */
function costFailure(failed: readonly { key: string; error: unknown }[]): unknown {
  const ordered = [...failed].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const transient = ordered.filter(
    (f) => f.error instanceof ProviderReadError && f.error.transient,
  );
  if (transient.length) return longestWait(transient.map((f) => ({ failure: f.error })));
  const rank = (e: unknown) =>
    e instanceof ProviderReadError ? (PERMANENT_RANK[e.capabilityStatus] ?? 0) : 0;
  return ordered.reduce((a, b) => (rank(b.error) < rank(a.error) ? b : a)).error;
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
/**
 * Longest Microsoft id stored as a record's identity (the `provider_identity` checks of the V1
 * migrations, in characters). A longer id is not stored: it is counted and named in the stage's
 * result, and the rest of the stage is saved (CX-V1T3-01).
 */
const MAX_DEFENDER_IDENTITY = 1000;
const MAX_ADVISOR_IDENTITY = 2000;
const tooLong = (identity: string, max: number) => [...identity].length > max;
const tooLongNote = (count: number, what: string, max: number) =>
  `${count} ${what} not stored: the Microsoft identifier is longer than ${max.toLocaleString("en-US")} characters`;

/**
 * Record key of a new Defender finding: `defender:<lower-cased assessment id>` when shorter
 * than 300 UTF-16 code units, otherwise a SHA-256 of the id. A prefix is never used, so two
 * distinct long ids cannot share a key (CX-V1-05). Keys stored before that fix were cut with
 * `slice(0, 300)`, to exactly 300 UTF-16 code units; a new plain key is always shorter in the
 * same unit, so it can never equal one of them, whatever characters the id contains
 * (CX-V1T-02, CX-V1T2-01).
 */
function defenderKey(externalId: string) {
  const lower = externalId.toLowerCase();
  const key = `defender:${lower}`;
  return key.length < 300
    ? key
    : `defender:sha256:${createHash("sha256").update(lower, "utf8").digest("hex")}`;
}

/**
 * The identity a Defender finding is matched by: its full assessment id, lower-cased. Rows
 * stored before CX-V1-05 may carry a truncated key, so the key is not used for matching.
 */
function defenderIdentity(f: { external_id: string | null; dedupe_key: string }) {
  return f.external_id ? f.external_id.toLowerCase() : f.dedupe_key;
}

/** A stored row without its generated columns, ready to be written back. */
function writable<T extends { is_current?: unknown }>(row: T): Omit<T, "is_current"> {
  const { is_current: _generated, ...rest } = row;
  return rest;
}

/** A stored recommendation with its Advisor savings read as exact text (`numeric::text`). */
type StoredRecommendation = Tables<"recommendations"> & {
  savings_text: string | null;
  annual_savings_text: string | null;
};
const STORED_RECOMMENDATION =
  "*, savings_text:advisor_savings_amount::text, annual_savings_text:advisor_annual_savings_amount::text";

/**
 * A stored recommendation ready to be written back. The Advisor savings keep their exact stored
 * text: read as a JSON number they could lose digits on the way back (CX-V1-01, CBD-28a).
 */
function writableRecommendation(x: StoredRecommendation) {
  const { savings_text, annual_savings_text, ...row } = writable(x);
  return {
    ...row,
    advisor_savings_amount: savings_text as unknown as number | null,
    advisor_annual_savings_amount: annual_savings_text as unknown as number | null,
  };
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
  /** Subscriptions Azure returned in this run. */
  private listed = 0;
  /** Subscriptions that wait for a choice while none is chosen; then only the list is read. */
  private awaitingChoice = 0;
  /** Why the run did not read every selected subscription (C1-14); null when it did. */
  private scopeNote: string | null = null;
  private healthByResource = new Map<string, HealthSignal>();
  /** Capabilities that failed or are incomplete for a temporary reason (CB-12). */
  private readonly transient = new Map<Capability, number | null>();
  /** Waits Azure asked other connections of the same principal for (scope → ISO time). */
  private quotaWaits: Partial<Record<QuotaScope, string>> = {};
  /** End of a Cost Management wait Azure asked for earlier in this run. */
  private runCostWaitUntil: string | undefined;
  /**
   * End of a Resource Graph throttling wait (HTTP 429) Azure asked this connection for, in this
   * run or a previous one still in force (IV-01). Resource Graph throttles per principal, so
   * while it lasts no other Resource Graph source of this connection is read either.
   */
  private runGraphWaitUntil: string | undefined;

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
      if (!this.saysNothingOfConnection(e)) await this.finishConnection("error", message);
      // MT-F2: Microsoft Entra ID definitively rejected the credential or the tenant. Repeating
      // the job cannot succeed until the credential is corrected, so it is not retried; a
      // transient sign-in failure (unreachable, unclassified) still is.
      return this.fail(message, { permanent: isRejectedCredential(e) });
    }
    // Only the list was asked for, or nobody has chosen a subscription yet: nothing else is read.
    if (this.job.kind === "validate" || this.awaitingChoice > 0) return this.completeListOnly();

    const caps = KIND_CAPABILITIES[this.job.kind] ?? [];
    const stages: [Capability, number, () => Promise<number | void | StageResult>][] = [
      ["inventory", 15, () => this.syncInventory()],
      ["resource_health", 30, () => this.syncHealth()],
      ["service_health", 34, () => this.syncServiceHealth()],
      ["impacted_resources", 36, () => this.syncRecords("impacted_resources")],
      ["maintenance", 38, () => this.syncRecords("maintenance")],
      ["defender", 41, () => this.syncDefender()],
      ["secure_score", 44, () => this.syncSecureScore()],
      ["defender_plans", 46, () => this.syncRecords("defender_plans")],
      ["costs", 50, () => this.syncCosts()],
      ["cost_forecast", 58, () => this.syncForecast()],
      ["metrics", 62, () => this.syncMetrics()],
      ["activity", 72, () => this.syncActivity()],
      ["change_history", 75, () => this.syncRecords("change_history")],
      ["locks", 77, () => this.syncRecords("locks")],
      ["rbac", 79, () => this.syncRecords("rbac")],
      ["policy", 81, () => this.syncRecords("policy")],
      ["monitor_alerts", 83, () => this.syncMonitorAlerts()],
      ["backup_items", 85, () => this.syncRecords("backup_items")],
      ["backup_jobs", 87, () => this.syncRecords("backup_jobs")],
      ["patch_assessment", 89, () => this.syncRecords("patch_assessment")],
      ["advisor", 91, () => this.syncRecommendations()],
    ];
    await this.loadQuotaWaits();
    this.runGraphWaitUntil = this.ownGraphThrottle();
    for (const [cap, pct, fn] of stages) {
      if (!caps.includes(cap)) continue;
      // Capability detection (R10.2): a capability the provider does not implement is
      // recorded as unsupported and never attempted; it does not make the run partial.
      if (!this.provider.capabilities.includes(cap)) {
        this.capabilities[cap] = {
          status: "unsupported",
          message: PROVIDER_UNSUPPORTED_MESSAGE,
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
      await this.evaluateBudgets().catch((e) => {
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
    // Another connection of the same Microsoft principal was asked to wait (shared quota), or,
    // for Cost Management, an earlier stage of this run was (actual cost and forecast share the
    // QPU quota: the forecast is not requested while Microsoft asked to wait).
    const scope = QUOTA_SCOPE[cap];
    const ownCandidate =
      scope === "cost_management"
        ? this.runCostWaitUntil
        : scope === "resource_graph"
          ? this.runGraphWaitUntil
          : undefined;
    const ownUntil =
      ownCandidate && Date.parse(ownCandidate) > Date.now() ? ownCandidate : undefined;
    const sharedUntil = ownUntil ?? (scope ? this.quotaWaits[scope] : undefined);
    const sharedMs = sharedUntil ? Date.parse(sharedUntil) - Date.now() : 0;
    if (sharedMs > 0) {
      const wait = ownUntil
        ? scope === "resource_graph"
          ? `Not read in this run: Azure Resource Graph throttled this connection's identity and asked CloudLedger to wait until ${sharedUntil} (the quota is per identity)`
          : `Not read in this run: Azure Cost Management asked CloudLedger to wait until ${sharedUntil}`
        : scope === "cost_management"
          ? `Not read in this run: Azure Cost Management asked another connection in the same Microsoft Entra tenant to wait until ${sharedUntil} (the quota is per tenant)`
          : `Not read in this run: Azure asked another connection using the same Microsoft identity to wait until ${sharedUntil}`;
      const message = this.scopeNote ? `${wait}; ${this.scopeNote}` : wait;
      this.transient.set(cap, sharedMs);
      this.results[cap] = { status: "skipped", message };
      if (this.scopeNote && previous[cap])
        this.capabilities[cap] = { ...previous[cap]!, status: "partial", message };
      if (!ownUntil) this.stats.shared_quota_skips = (this.stats.shared_quota_skips ?? 0) + 1;
      await this.log("info", `${cap}: ${message}`, {
        console: `${cap}: skipped, shared identity wait`,
      });
      return;
    }
    const requestsBefore = this.provider.requestCount;
    const started = Date.now();
    try {
      await this.runStage(cap, fn, previous, checkedAt, lastCompleteAt);
    } finally {
      this.stats[`requests_${cap}`] = this.provider.requestCount - requestsBefore;
      this.stats[`ms_${cap}`] = Date.now() - started;
    }
    const retryMs = this.transient.get(cap);
    if (scope && retryMs != null && retryMs > 0) {
      const until = new Date(Date.now() + retryMs).toISOString();
      if (scope === "cost_management") this.runCostWaitUntil = until;
      // Only throttling is the principal's quota; a 5xx of one source says nothing about the
      // others, which are still read.
      const throttled = this.capabilities[cap]?.throttled === true;
      if (scope === "resource_graph" && throttled)
        this.runGraphWaitUntil =
          this.runGraphWaitUntil && this.runGraphWaitUntil > until ? this.runGraphWaitUntil : until;
      // Shared with the identity's other connections only for a Resource Graph 429
      // (CX-C2C6-01): a 5xx keeps its own retry handling on this capability and does not hold
      // other connections back.
      if (scope !== "resource_graph" || throttled) await this.recordQuotaWait(scope, retryMs);
    }
  }

  /**
   * A Resource Graph throttling wait recorded on one of this connection's capabilities by an
   * earlier run and still in force (the capabilities keep their own status and data).
   */
  private ownGraphThrottle(): string | undefined {
    const previous = (this.connection.capabilities ?? {}) as Partial<
      Record<Capability, CapabilityStatus>
    >;
    let until: string | undefined;
    for (const [cap, scope] of Object.entries(QUOTA_SCOPE) as [Capability, QuotaScope][]) {
      const p = previous[cap];
      if (scope !== "resource_graph" || !p?.throttled || !p.waitUntil) continue;
      if (Date.parse(p.waitUntil) > Date.now() && (!until || p.waitUntil > until))
        until = p.waitUntil;
    }
    return until;
  }

  /** Loads the waits of other connections sharing a quota; never fails the run. */
  private async loadQuotaWaits() {
    const { data, error } = await this.db.rpc("sync_quota_waits", { p_job_id: this.job.id });
    const fence = fenceErrorFromDb(error);
    if (fence) throw fence;
    if (error || !data || typeof data !== "object") return;
    this.quotaWaits = data as Partial<Record<QuotaScope, string>>;
  }

  /** Shares a wait Azure asked for with the other connections sharing the quota. */
  private async recordQuotaWait(scope: QuotaScope, retryAfterMs: number) {
    const { error } = await this.db.rpc("sync_record_quota_wait", {
      p_job_id: this.job.id,
      p_scope: scope,
      p_until: new Date(Date.now() + retryAfterMs).toISOString(),
    });
    const fence = fenceErrorFromDb(error);
    if (fence) throw fence;
    if (error)
      await this.log("warn", "Could not share a provider wait with connections of this identity", {
        console: "quota: shared wait not recorded",
      });
  }

  private async runStage(
    cap: Capability,
    fn: () => Promise<number | void | StageResult>,
    previous: Partial<Record<Capability, CapabilityStatus>>,
    checkedAt: string,
    lastCompleteAt: string | undefined,
  ) {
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
      const throttled = transient && e instanceof ProviderReadError && e.throttled;
      this.results[cap] = { status: "failed", message };
      this.capabilities[cap] = {
        status,
        message,
        checkedAt,
        ...(lastCompleteAt ? { lastCompleteAt } : {}),
        ...(transient ? waitFrom(e.retryAfterMs) : {}),
        ...(throttled && e.retryAfterMs !== null ? { throttled: true } : {}),
      };
      await this.log(status === "error" ? "error" : "warn", `${cap}: ${message}`, {
        console: `${cap}: ${status} (${errorClass(e)})`,
      });
    }
  }

  /**
   * The end of a run that read only the list of subscriptions. Nothing is known about any source
   * from it, so no capability, "last successful synchronization" or data time changes.
   */
  private async completeListOnly(): Promise<SyncOutcome> {
    this.assertLease();
    this.stats.api_requests = this.provider.requestCount;
    const waits = this.awaitingChoice;
    const c = this.connection;
    // The sign-in and the list worked, which ends an earlier error of either.
    const recovered = c.status === "error" || c.status === "pending";
    // What was known about its sources before that error is still what is known now.
    const known = c.last_successful_sync_at
      ? capabilitySummary((c.capabilities ?? {}) as Partial<Record<Capability, CapabilityStatus>>)
      : null;
    const update: TablesUpdate<"cloud_connections"> = {
      ...(recovered && this.listed > 0 ? { status_message: known?.message ?? null } : {}),
      ...(c.status === "error" ? { status: known?.status ?? "pending" } : {}),
      // Keeps the schedule: a check of the list does not replace a synchronization.
      ...(this.job.kind === "validate" ? {} : { last_sync_at: this.now.toISOString() }),
    };
    if (Object.keys(update).length > 0)
      await this.db
        .from("cloud_connections")
        .update(update)
        .eq("id", c.id)
        .eq("organization_id", this.job.organization_id);
    const note =
      waits > 0
        ? `Only the list of subscriptions was read. ${waits} ${waits === 1 ? "waits" : "wait"} until somebody chooses what to monitor`
        : null;
    await this.log("info", note ?? "The list of subscriptions was read", {
      console: "finished: list of subscriptions only",
    });
    return {
      status: this.job.kind === "validate" ? "succeeded" : "partial",
      capabilityResults: {},
      stats: this.stats,
      errorSummary: note,
    };
  }

  private async complete(): Promise<SyncOutcome> {
    this.assertLease();
    const failed = Object.values(this.results).filter((r) => r.status === "failed");
    const incomplete = Object.entries(this.results).filter(
      ([, r]) => r.status === "partial" || r.status === "skipped",
    );
    const attempted = Object.values(this.results);
    // S-2 (CBD-29): a run in which every capability it attempted failed is a failed run, whatever
    // its kind; before, only a failed inventory could fail a run, so a costs-only retry whose
    // one capability failed was "partial" and counted as a successful synchronization.
    const status: SyncOutcome["status"] =
      failed.length === 0 && incomplete.length === 0
        ? "succeeded"
        : failed.length === attempted.length
          ? "failed"
          : "partial";
    // The last successful synchronization is the last run that read something: a run with no
    // capability stages (validation) or with at least one succeeded or partial capability. A run
    // whose capabilities all failed or were skipped for a provider wait read nothing.
    const readSomething =
      attempted.length === 0 ||
      attempted.some((r) => r.status === "succeeded" || r.status === "partial");
    this.stats.api_requests = this.provider.requestCount;
    // S-3 (CBD-29): the connection reflects the persisted state of all its capabilities, not only
    // the capabilities this job read (a narrow retry must not hide an earlier incomplete read).
    const connection = capabilitySummary({
      ...((this.connection.capabilities ?? {}) as Partial<Record<Capability, CapabilityStatus>>),
      ...this.capabilities,
    });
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
    await this.finishConnection(
      connection.status,
      connection.message,
      status !== "failed" && readSomething,
    );
    if (status === "failed")
      await this.notify(
        "sync_failed",
        "high",
        `Sync failed for ${this.label()}`,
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

  /**
   * A check of the list that did not finish says nothing against a connection: it stopped at its
   * page limit, or Microsoft could not be reached or limited the request while the connection
   * worked before. The job records the failure; the connection keeps its state and message.
   */
  private saysNothingOfConnection(e: unknown): boolean {
    if (this.job.kind !== "validate") return false;
    if (e instanceof IncompleteResultError) return e.reason === "page_limit";
    const temporary =
      (e instanceof ProviderReadError && e.transient) ||
      (e instanceof Error &&
        e.name === "AzureAuthError" &&
        (e as { reason?: unknown }).reason === "unreachable");
    return temporary && ["active", "degraded"].includes(this.connection.status);
  }

  private async fail(message: string, opts: { permanent?: boolean } = {}): Promise<SyncOutcome> {
    this.assertLease();
    if (this.connection)
      await this.notify(
        "sync_failed",
        "high",
        `Sync failed for ${this.label()}`,
        message,
        `sync-failed:${this.job.id}`,
        "connections.view",
        "/connections",
      ).catch(() => {});
    return {
      status: "failed",
      capabilityResults: this.results,
      stats: { ...this.stats, api_requests: this.provider.requestCount },
      errorSummary: message.slice(0, 2000),
      ...(opts.permanent ? { permanent: true } : {}),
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
    this.listed = visible.length;
    const known = new Set((await this.storedSubscriptions()).map((s) => s.external_id));
    if (visible.length > 0) {
      const rows: TablesInsert<"cloud_subscriptions">[] = visible.map((s) => ({
        ...this.scope,
        connection_id: this.connection.id,
        provider: this.provider.id,
        external_id: s.externalId,
        display_name: s.displayName.slice(0, 200),
        state: s.state,
        offer_type: s.offerType,
        tenant_id: s.tenantId?.toLowerCase() ?? null,
      }));
      // is_selected and choice are not sent: a member's choice survives, and the database decides
      // for a new subscription (20261226000100): it waits, or the connection includes new ones.
      must(
        await this.db
          .from("cloud_subscriptions")
          .upsert(rows, { onConflict: "connection_id,external_id" }),
        "Saving subscriptions failed",
      );
    }
    // A stored subscription that Azure now returns with another tenant is not read (as before), and
    // is no longer shown as part of this one.
    for (const s of discovered)
      if (!visible.includes(s) && known.has(s.externalId))
        must(
          await this.db
            .from("cloud_subscriptions")
            .update({ tenant_id: s.tenantId!.toLowerCase() })
            .eq("organization_id", this.job.organization_id)
            .eq("connection_id", this.connection.id)
            .eq("external_id", s.externalId),
          "Saving the tenant of a subscription failed",
        );
    const all = await this.storedSubscriptions();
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
    const waiting = all.filter((s) => s.choice === "waiting");
    if (selected.length === 0) this.awaitingChoice = waiting.length;
    await this.announceSubscriptions(
      waiting,
      all.filter((s) => s.choice === "automatic" && !known.has(s.external_id)),
      known.size > 0,
    );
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

  private storedSubscriptions(): Promise<Tables<"cloud_subscriptions">[]> {
    return this.selectAll<Tables<"cloud_subscriptions">>(
      (from, to) =>
        this.db
          .from("cloud_subscriptions")
          .select("*")
          .eq("organization_id", this.job.organization_id)
          .eq("connection_id", this.connection.id)
          .order("id")
          .range(from, to),
      "Loading subscriptions failed",
    );
  }

  /** The connection in a notice, which can stand beside one of Microsoft Graph with its name. */
  private label(): string {
    return connectionLabel({ displayName: this.connection.display_name, provider: "azure" });
  }

  /**
   * Tells those who manage the connection about subscriptions that wait for a choice, and about
   * new ones it monitors without asking. The first is keyed by what waits, so it is said once and
   * again only when that changes.
   */
  private async announceSubscriptions(
    waiting: readonly Tables<"cloud_subscriptions">[],
    included: readonly Tables<"cloud_subscriptions">[],
    chosenBefore: boolean,
  ) {
    const say = (list: typeof waiting, title: string, body: string, key: string) =>
      this.notify(
        "infrastructure_change",
        "medium",
        title,
        `${this.label()}: ${nameList(list.map((s) => s.display_name))}. ${body}`,
        `${key}:${this.connection.id}:${sha(list.map((s) => s.id).join())}`,
        "connections.manage",
        `/connections?connection=${this.connection.id}`,
      );
    const n = (list: typeof waiting) =>
      `${list.length} Azure subscription${list.length === 1 ? "" : "s"}`;
    if (waiting.length > 0)
      await say(
        waiting,
        `${n(waiting)} found and not monitored`,
        "Nothing is read from them until somebody chooses them under Subscriptions of the connection.",
        "subscriptions-waiting",
      );
    if (included.length > 0 && chosenBefore)
      await say(
        included,
        `${n(included)} added to monitoring`,
        "This connection monitors new subscriptions automatically. They can be excluded under its Subscriptions.",
        "subscriptions-included",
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
    const rows = await this.perSubscription((ids) =>
      this.selectAll<Tables<"resources">>((from, to) =>
        this.db
          .from("resources")
          .select("*")
          .eq("organization_id", this.job.organization_id)
          .eq("connection_id", this.connection.id)
          .in("subscription_id", ids)
          .is("deleted_at", null)
          .order("id")
          .range(from, to),
      ),
    );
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
   * Runs one request for a limited number of the connection's subscriptions at a time: each id
   * stands in the address of the request, and the Data API refuses one that is too long.
   */
  private async perSubscription<T>(run: (ids: string[]) => Promise<T[]>): Promise<T[]> {
    const out: T[] = [];
    for (const part of chunk(this.subscriptions, 100))
      out.push(...(await run(part.map((s) => s.id))));
    return out;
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

    // Every rule: a rule beyond the first 1,000 would silently classify nothing (L-04).
    const rulesRows = await this.selectAll<Tables<"classification_rules">>(
      (from, to) =>
        this.db
          .from("classification_rules")
          .select("*")
          .eq("organization_id", this.job.organization_id)
          .or(`client_id.is.null,client_id.eq.${this.job.client_id}`)
          .order("id")
          .range(from, to),
      "Loading classification rules failed",
    );
    const rules = sortRules(rulesRows.map(m.toRule));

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

    // Only an actual signal refreshes a resource's health and its check time, for every resource
    // type (OD-C03-13). Resources without a signal keep their last Microsoft state and timestamp
    // (so their age stays visible); one Microsoft never returned a status for is "unknown"
    // (F-12 addendum).
    const byState = new Map<HealthState, string[]>();
    const notCovered: string[] = [];
    const newlyUnhealthy: Resource[] = [];
    const signalled = new Set<string>();
    let expectedWithoutSignal = 0;
    for (const r of this.resources) {
      const sig = this.healthByResource.get(this.provider.resourceKey(r.externalId));
      if (!sig) {
        if (!hasHealthData(r)) {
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
          ? `Resource Health returned no status for ${expectedWithoutSignal} resource(s) it reported on earlier; they keep their last known state`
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
        // Complete lists as Microsoft returned them; the columns have no length limit (D-3).
        impacted_service: sig.services.join(", ") || null,
        impacted_region: sig.regions.join(", ") || null,
        // Microsoft's own fields, as returned (C5: events vs maintenance windows).
        event_type: sig.eventType,
        provider_status: sig.status,
        impact_end_at: sig.mitigatedAt,
        provider_updated_at: sig.lastUpdatedAt,
        started_at: sig.startedAt,
        // Neither an update nor our read is a provider mitigation timestamp.
        resolved_at:
          !open && sig.mitigatedAt && Date.parse(sig.mitigatedAt) <= this.now.getTime()
            ? sig.mitigatedAt
            : null,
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
      const open = await this.perSubscription((ids) =>
        this.selectAll<Pick<Tables<"health_events">, "id" | "external_id">>(
          (from, to) =>
            this.db
              .from("health_events")
              .select("id, external_id")
              .eq("organization_id", this.job.organization_id)
              .eq("client_id", this.job.client_id)
              .eq("source", "service_health")
              // CX-R1-03: only events of subscriptions read in this run; those of a subscription
              // not read, or of another connection of the client, are not closed by absence.
              .in("subscription_id", ids)
              .is("resolved_at", null)
              .neq("health_state", "available")
              .order("id")
              .range(from, to),
          "Loading Service Health events",
        ),
      );
      const gone = open.filter((e) => !reported.has(e.external_id)).map((e) => e.id);
      closed = gone.length;
      for (const part of chunk(gone, 100))
        must(
          await this.db
            .from("health_events")
            .update({ health_state: "available" })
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
    const byIdentity = new Map(existing.map((f) => [defenderIdentity(f), f]));
    const seen = new Set<string>();
    const upserts = new Map<string, TablesInsert<"security_findings">>();
    // History is written by the table trigger with each change (N-02): "detected" on insert,
    // "provider_state" when Microsoft's state changes or a deletion is confirmed.
    const put = (row: TablesInsert<"security_findings">) => upserts.set(row.id!, row);
    let opened = 0;
    let overLong = 0;
    for (const sig of graph.rows) {
      const identity = sig.externalId.toLowerCase();
      // Not stored, so this read is not complete for absence: no record is marked not returned
      // in this run (I-7, CX-V1T4-01).
      if (tooLong(identity, MAX_DEFENDER_IDENTITY)) {
        overLong++;
        continue;
      }
      seen.add(identity);
      const r = sig.resourceId
        ? resourceByKey.get(this.provider.resourceKey(sig.resourceId))
        : undefined;
      const subExt = this.provider.subscriptionOf(sig.externalId);
      const sub = subExt ? subs.get(subExt) : undefined;
      if (!sub) continue;
      const cur = byIdentity.get(identity);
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
          provider_identity: identity,
          dedupe_key: defenderKey(sig.externalId),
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
        !seen.has(defenderIdentity(f)) &&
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
        for (const c of closed.rows) healthy.add(c.externalId.toLowerCase());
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
      if (healthy.has(defenderIdentity(f))) {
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
      } else if (graph.complete && overLong === 0 && !notReturnedSince(f.evidence)) {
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
      overLong
        ? tooLongNote(overLong, "Defender for Cloud assessment(s) were", MAX_DEFENDER_IDENTITY)
        : null,
    ].filter((n): n is string => n !== null);
    this.stats.defender_identity_too_long = overLong;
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
    const failed: { key: string; name: string; error: unknown }[] = [];
    for (const sub of this.subscriptions) {
      this.assertLease();
      const { from, historyFrom } = this.costWindow(sub);
      let rows;
      try {
        rows = await this.provider.readDailyCosts(sub.external_id, from, to);
      } catch (e) {
        if (isFenceError(e)) throw e;
        failed.push({ key: sub.id, name: sub.display_name, error: e });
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
    // Reported in subscription id order, so the result does not depend on the read order.
    failed.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    // All subscriptions failed: the stage fails with the failure that keeps every retry
    // obligation, a temporary one with the longest wait Azure asked for (CX-B3-01).
    if (failed.length > 0 && failed.length === this.subscriptions.length) throw costFailure(failed);
    // F-503: some subscriptions failed. Their previous rows are kept, and the capability (and
    // with it budget evaluation, which needs complete costs) is reported partial. A temporary
    // failure (throttling, timeout) carries the longest wait Azure asked for, so the costs get
    // a follow-up like a failure of every subscription would (MT-F1, CB-12).
    const transientFailed = failed
      .map((f) => ({ failure: f.error }))
      .filter((f) => f.failure instanceof ProviderReadError && f.failure.transient);
    if (failed.length > 0)
      return {
        ...(transientFailed.length
          ? { transient: { retryAfterMs: longestWait(transientFailed).retryAfterMs } }
          : {}),
        count: total,
        partial: `Costs could not be read for ${failed.length} of ${this.subscriptions.length} subscriptions (${failed
          .slice(0, 5)
          .map((f) => `${f.name}: ${describe(f.error)}`)
          .join("; ")}${failed.length > 5 ? "; …" : ""}); their previous data is kept`,
      };
    return { count: total };
  }

  // ---------------------------------------------------------------------------------------
  // C3: Microsoft Cost Management forecast (P-21, OD-AZ-14)
  // ---------------------------------------------------------------------------------------

  /**
   * Microsoft's daily forecast from today to the end of the current month, per subscription.
   * Values, dates, currencies and CostStatus are stored as returned, apart from actual costs
   * (never summed with them). A complete read replaces the subscription's forecast atomically;
   * a failed read keeps the previous forecast and never touches actual costs.
   */
  private async syncForecast(): Promise<number | StageResult> {
    if (this.subscriptions.length === 0) return 0;
    const from = this.today;
    const d = new Date(`${this.today}T00:00:00Z`);
    const to = toISODate(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)));
    const retrievedAt = this.now.toISOString();
    let total = 0;
    let empty = 0;
    const failed: { key: string; name: string; error: unknown }[] = [];
    // Microsoft asks callers to read a forecast at most once a day (P-21): a subscription whose
    // forecast was already read successfully today (UTC), with or without rows, is not read
    // again; its stored forecast, with its own retrieval time, stays as it is (IV-04).
    const dayStart = Date.parse(`${this.today}T00:00:00Z`);
    const readToday = new Set(
      this.subscriptions
        .filter((x) => x.forecast_read_at && Date.parse(x.forecast_read_at) >= dayStart)
        .map((x) => x.id),
    );
    for (const sub of this.subscriptions) {
      this.assertLease();
      if (readToday.has(sub.id)) continue;
      let rows;
      try {
        rows = await this.provider.readCostForecast(sub.external_id, from, to);
      } catch (e) {
        if (isFenceError(e)) throw e;
        failed.push({ key: sub.id, name: sub.display_name, error: e });
        await this.log("warn", `Forecast for ${sub.display_name}: ${describe(e)}`, {
          console: `cost_forecast: one subscription failed (${errorClass(e)})`,
        });
        continue;
      }
      if (rows.length === 0) empty++;
      must(
        await this.db.rpc("sync_stage_reset", { p_job_id: this.job.id }),
        "Preparing the forecast failed",
      );
      const staged = rows.map((r) => ({
        subscription_id: sub.id,
        usage_date: r.usageDate,
        cost: r.cost,
        currency: r.currency,
        cost_status: r.costStatus,
      }));
      for (const part of chunk(staged, 1000))
        must(
          await this.db.rpc("sync_stage_rows", {
            p_job_id: this.job.id,
            p_kind: "cost_forecast",
            p_rows: part as unknown as JsonValue,
          }),
          "Saving the forecast failed",
        );
      must(
        await this.db.rpc("sync_commit_cost_forecast", {
          p_job_id: this.job.id,
          p_subscription_id: sub.id,
          p_now: retrievedAt,
        }),
        "Saving the forecast failed",
      );
      total += staged.length;
    }
    this.stats.cost_forecast_rows = total;
    failed.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    if (failed.length > 0 && failed.length === this.subscriptions.length) throw costFailure(failed);
    const transientFailed = failed
      .map((f) => ({ failure: f.error }))
      .filter((f) => f.failure instanceof ProviderReadError && f.failure.transient);
    if (failed.length > 0)
      return {
        ...(transientFailed.length
          ? { transient: { retryAfterMs: longestWait(transientFailed).retryAfterMs } }
          : {}),
        count: total,
        partial: `The forecast could not be read for ${failed.length} of ${this.subscriptions.length} subscriptions (${failed
          .slice(0, 5)
          .map((f) => `${f.name}: ${describe(f.error)}`)
          .join("; ")}${failed.length > 5 ? "; …" : ""}); their previous forecast is kept`,
      };
    const notes = [
      empty > 0
        ? `Microsoft returned no forecast rows for ${empty} of ${this.subscriptions.length} subscriptions`
        : null,
      readToday.size > 0
        ? `the forecast of ${readToday.size} of ${this.subscriptions.length} subscriptions was already read today and is kept (Microsoft asks for at most one read a day)`
        : null,
    ].filter((x): x is string => !!x);
    return { count: total, ...(notes.length ? { note: notes.join("; ") } : {}) };
  }

  // ---------------------------------------------------------------------------------------
  // C2, C4, C5: Microsoft record sources (provider_records)
  // ---------------------------------------------------------------------------------------

  /**
   * Reads one record capability and commits each of its sources atomically. Resource Graph
   * capabilities are read for all selected subscriptions at once; ARM lists one subscription
   * at a time, so a refused subscription does not hide the others. A complete read marks stored
   * snapshot records of the read subscriptions that were not returned (`not_returned_since`);
   * absence is never deletion, resolution, recovery or protection. An incomplete read, a row
   * that could not be recognized or a failed subscription marks nothing.
   */
  private async syncRecords(cap: RecordCapability): Promise<number | StageResult> {
    if (this.subscriptions.length === 0) return 0;
    const sources = RECORD_CAPABILITY_SOURCES[cap];
    const label = RECORD_LABEL[cap];
    const observedAt = this.now.toISOString();
    const subByExternal = new Map(this.subscriptions.map((s) => [s.external_id.toLowerCase(), s]));
    const reads: { subs: Tables<"cloud_subscriptions">[]; read: RecordRead }[] = [];
    const failed: { key: string; name: string; error: unknown }[] = [];
    if (this.provider.recordReadScope(cap) === "batch") {
      reads.push({
        subs: this.subscriptions,
        read: await this.provider.readProviderRecords(
          cap,
          this.subscriptions.map((s) => s.external_id),
        ),
      });
    } else {
      for (const sub of this.subscriptions) {
        this.assertLease();
        try {
          reads.push({
            subs: [sub],
            read: await this.provider.readProviderRecords(cap, [sub.external_id]),
          });
        } catch (e) {
          if (isFenceError(e)) throw e;
          failed.push({ key: sub.id, name: sub.display_name, error: e });
          await this.log("warn", `${label} records for ${sub.display_name}: ${describe(e)}`, {
            console: `${cap}: one subscription failed (${errorClass(e)})`,
          });
        }
      }
      failed.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
      if (failed.length === this.subscriptions.length) throw costFailure(failed);
    }
    let total = 0;
    let skipped = 0;
    let outside = 0;
    let reason: IncompleteReason | undefined;
    let marked = 0;
    for (const { subs, read } of reads) {
      this.assertLease();
      const allowed = new Set(subs.map((s) => s.id));
      const rows: Record<string, unknown>[] = [];
      for (const r of read.rows) {
        const sub = subByExternal.get(r.subscriptionId.toLowerCase());
        if (!sub || !allowed.has(sub.id)) {
          outside++;
          continue;
        }
        rows.push({
          source: r.source,
          subscription_id: sub.id,
          external_id: r.externalId,
          external_key: r.externalKey,
          resource_key: r.resourceId
            ? this.provider.resourceKey(r.resourceId).slice(0, 1000)
            : null,
          title: r.title,
          state: r.state,
          provider_time: r.providerTime,
          data: r.data,
        });
      }
      must(
        await this.db.rpc("sync_stage_reset", { p_job_id: this.job.id }),
        `Preparing ${label} records failed`,
      );
      for (const part of chunk(rows, 500))
        must(
          await this.db.rpc("sync_stage_rows", {
            p_job_id: this.job.id,
            p_kind: "provider_record",
            p_rows: part as unknown as JsonValue,
          }),
          `Saving ${label} records failed`,
        );
      const complete = read.complete && read.skipped === 0;
      for (const source of sources) {
        const out = must(
          await this.db.rpc("sync_commit_provider_records", {
            p_job_id: this.job.id,
            p_source: source,
            p_subscription_ids: subs.map((s) => s.id),
            p_complete: complete,
            p_now: observedAt,
          }),
          `Saving ${label} records failed`,
        ) as { not_returned?: number };
        marked += out.not_returned ?? 0;
      }
      total += rows.length;
      skipped += read.skipped;
      if (!read.complete) reason ??= read.reason;
    }
    this.stats[`${cap}_records`] = total;
    if (marked) this.stats[`${cap}_not_returned`] = marked;
    const partial: string[] = [];
    if (reason)
      partial.push(
        `${partialText(`The ${label} result`, reason)}; no record was marked as not returned`,
      );
    if (skipped > 0)
      partial.push(
        `${skipped} ${label} record(s) returned by Microsoft could not be read; no record was marked as not returned`,
      );
    if (outside > 0) partial.push(`${outside} ${label} record(s) named a subscription not read`);
    const transientFailed = failed
      .map((f) => ({ failure: f.error }))
      .filter((f) => f.failure instanceof ProviderReadError && f.failure.transient);
    if (failed.length > 0)
      partial.push(
        `${label} records could not be read for ${failed.length} of ${this.subscriptions.length} subscriptions (${failed
          .slice(0, 5)
          .map((f) => `${f.name}: ${describe(f.error)}`)
          .join("; ")}${failed.length > 5 ? "; …" : ""}); their previous records are kept`,
      );
    if (partial.length)
      return {
        count: total,
        partial: partial.join("; "),
        ...(transientFailed.length
          ? { transient: { retryAfterMs: longestWait(transientFailed).retryAfterMs } }
          : {}),
      };
    return {
      count: total,
      ...(total === 0
        ? { note: `Microsoft returned no ${label} records for these subscriptions` }
        : {}),
    };
  }

  // ---------------------------------------------------------------------------------------
  // C5: Azure Monitor fired alerts (Action Center)
  // ---------------------------------------------------------------------------------------

  /**
   * Fired alerts (Resource Graph `alertsmanagementresources`). Microsoft's monitor condition and
   * alert state are stored as returned; the customer's workflow (status, assignee, history) is
   * never changed by synchronization. An alert no longer returned by a complete read is marked
   * `not_returned_since` (Microsoft keeps alerts 30 days), never resolved.
   */
  private async syncMonitorAlerts(): Promise<number | StageResult> {
    if (this.subscriptions.length === 0) return 0;
    const read = await this.provider.readMonitorAlerts(
      this.subscriptions.map((s) => s.external_id),
    );
    const observedAt = this.now.toISOString();
    const subByExternal = new Map(this.subscriptions.map((s) => [s.external_id.toLowerCase(), s]));
    const known = new Set(
      (
        await this.perSubscription((ids) =>
          this.selectAll<Pick<Tables<"monitor_alerts">, "external_key">>(
            (f, t) =>
              this.db
                .from("monitor_alerts")
                .select("external_key")
                .eq("organization_id", this.job.organization_id)
                .eq("client_id", this.job.client_id)
                .in("subscription_id", ids)
                .order("id")
                .range(f, t),
            "Loading alerts",
          ),
        )
      ).map((a) => a.external_key),
    );
    const rows: Record<string, unknown>[] = [];
    const fresh: { name: string; severity: string | null; key: string }[] = [];
    let outside = 0;
    for (const a of read.rows) {
      const sub = subByExternal.get(a.subscriptionId);
      if (!sub) {
        outside++;
        continue;
      }
      const key = a.externalId.toLowerCase();
      rows.push({
        subscription_id: sub.id,
        external_id: a.externalId,
        external_key: key,
        name: a.name,
        severity: a.severity,
        signal_type: a.signalType,
        monitor_condition: a.monitorCondition,
        alert_state: a.alertState,
        monitor_service: a.monitorService,
        target_resource_key: a.targetResourceId
          ? this.provider.resourceKey(a.targetResourceId).slice(0, 1000)
          : null,
        target_resource_name: a.targetResourceName,
        target_resource_type: a.targetResourceType,
        target_resource_group: a.targetResourceGroup,
        alert_rule: a.alertRule,
        description: a.description,
        started_at: a.startedAt,
        last_modified_at: a.lastModifiedAt,
        condition_resolved_at: a.conditionResolvedAt,
        last_modified_by: a.lastModifiedBy,
      });
      if (!known.has(key) && a.monitorCondition === "Fired")
        fresh.push({ name: a.name ?? "Azure Monitor alert", severity: a.severity, key });
    }
    must(
      await this.db.rpc("sync_stage_reset", { p_job_id: this.job.id }),
      "Preparing alerts failed",
    );
    for (const part of chunk(rows, 500))
      must(
        await this.db.rpc("sync_stage_rows", {
          p_job_id: this.job.id,
          p_kind: "monitor_alert",
          p_rows: part as unknown as JsonValue,
        }),
        "Saving alerts failed",
      );
    const complete = read.complete && read.skipped === 0;
    const out = must(
      await this.db.rpc("sync_commit_monitor_alerts", {
        p_job_id: this.job.id,
        p_subscription_ids: this.subscriptions.map((s) => s.id),
        p_complete: complete,
        p_now: observedAt,
      }),
      "Saving alerts failed",
    ) as { not_returned?: number };
    this.stats.monitor_alerts = rows.length;
    if (out.not_returned) this.stats.monitor_alerts_not_returned = out.not_returned;
    // Workflow notification for newly observed fired alerts with Microsoft severity Sev0 or
    // Sev1 (the severity is Microsoft's; CloudLedger adds none).
    for (const a of fresh
      .filter((x) => x.severity === "Sev0" || x.severity === "Sev1")
      .slice(0, 20))
      await this.notify(
        "monitor_alert",
        a.severity === "Sev0" ? "critical" : "high",
        `Azure Monitor alert fired: ${a.name}`,
        `Microsoft severity ${a.severity}. Review it in Monitoring or the Action Center.`,
        `monitor_alert:${sha(a.key)}`,
        "monitoring.view",
        "/monitoring?tab=alerts",
      ).catch((e) => {
        if (isFenceError(e)) throw e;
      });
    const partial: string[] = [];
    if (!read.complete && read.reason)
      partial.push(
        `${partialText("The Azure Monitor alert result", read.reason)}; no alert was marked as not returned`,
      );
    if (read.skipped > 0)
      partial.push(
        `${read.skipped} alert(s) returned by Microsoft could not be read; no alert was marked as not returned`,
      );
    if (outside > 0) partial.push(`${outside} alert(s) named a subscription not read`);
    if (partial.length) return { count: rows.length, partial: partial.join("; ") };
    return {
      count: rows.length,
      ...(rows.length === 0
        ? {
            note: "Azure Monitor reported no fired alert for these subscriptions (Microsoft keeps alerts for 30 days)",
          }
        : {}),
    };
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
   * Rotation (CX-C1-02, CX-V1T-01): resources are read strictly by oldest attempt, deferred
   * ones included, and every attempt sets `metrics_attempted_at`, so every resource gets its
   * turn and a resource that stays throttled cannot hold back the others.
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
    // Strictly the oldest attempt first, deferred resources included: every attempt moves a
    // resource to the back, so one that keeps failing, with or without a provider wait, can
    // never hold back the others (CX-C1-02, CX-V1T-01). Resources not reached keep their older
    // attempt and come first in the next run.
    const order = (r: Resource) => coverage.get(r.id)?.attempted ?? "";
    const candidates = [...eligible]
      .sort((x, y) => order(x).localeCompare(order(y)) || x.id.localeCompare(y.id))
      .slice(0, MAX_METRIC_RESOURCES);
    const windows = metricWindows(this.now, METRIC_DAYS);
    const attemptedAt = this.now.toISOString();
    let points = 0;
    let misaligned = 0;
    let outside = 0;
    let duplicates = 0;
    const outcomes: MetricOutcome[] = [];
    // Resources left unread because Azure asked the run to wait (CX-V1-04).
    let notReadAfterWait = 0;
    for (const [index, r] of candidates.entries()) {
      this.assertLease();
      const specs = this.provider.metricSpecs(r.providerType, r.properties);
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
      // Azure asked to wait: no further metric request in this run. The remaining resources
      // keep their earlier status and stay in the rotation; the wait is recorded below and
      // carried into the follow-up (CX-R4-01, CX-V1-04).
      if (
        failure instanceof ProviderReadError &&
        failure.transient &&
        failure.retryAfterMs !== null
      ) {
        notReadAfterWait = candidates.length - index - 1;
        break;
      }
    }
    this.stats.metric_not_read_after_wait = notReadAfterWait;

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
    if (notReadAfterWait > 0)
      notes.push(
        `Azure asked CloudLedger to wait, so ${notReadAfterWait} resource(s) were not read in this run`,
      );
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
  // Recommendations: Azure Advisor records (V1 product contract)
  // ---------------------------------------------------------------------------------------

  /**
   * One record per Azure Advisor recommendation id (OD-C03-04). Every returned row is stored as
   * returned, active or not, also from an incomplete read (I-7). Advisor's state goes to its own
   * columns and never changes the customer's workflow (OD-C03-18). Absence is recorded only
   * after a complete read of a subscription read in this run (CBD-22), a deletion only when ARM
   * confirms it (F-12). Savings estimates are stored individually, as the exact values Advisor
   * returned (CBD-28a); nothing is summed.
   */
  private async syncRecommendations(): Promise<number | StageResult> {
    // C1-14: no subscription in scope: Advisor is not asked, and nothing is marked.
    if (this.subscriptions.length === 0)
      return { count: 0, partial: partialText("The Azure Advisor result", "no_subscriptions") };
    const nowIso = this.now.toISOString();
    const graph = await this.provider.readRecommendations(
      this.subscriptions.map((s) => s.external_id),
    );
    const subs = this.subByExternal();
    // CX-R2-04: resources kept but not returned in this run still link their Advisor records.
    const resourceByKey = new Map(
      [...this.resources, ...this.notReturned].map((r) => [
        this.provider.resourceKey(r.externalId),
        r,
      ]),
    );
    const existing = await this.selectAll<StoredRecommendation>(
      (from, to) =>
        this.db
          .from("recommendations")
          .select(STORED_RECOMMENDATION)
          .eq("organization_id", this.job.organization_id)
          .eq("client_id", this.job.client_id)
          .is("retired_at", null)
          .order("id")
          .range(from, to),
      "Loading recommendations",
    );
    const byKey = new Map(existing.map((r) => [r.dedupe_key, r]));
    const seen = new Set<string>();
    const upserts = new Map<string, TablesInsert<"recommendations">>();
    // History is written by the table trigger with each change (N-02): "detected" on insert,
    // "provider_state" when Advisor's state changes or a deletion is confirmed.
    const put = (row: TablesInsert<"recommendations">) => upserts.set(row.id!, row);
    let unverified = 0;
    let unusable = 0;
    let opened = 0;
    let overLong = 0;
    for (const a of graph.rows) {
      const subExt = this.provider.subscriptionOf(a.externalId);
      const sub = subExt ? subs.get(subExt) : undefined;
      const identity = sub ? advisorIdentity(a.externalId, sub.external_id) : null;
      if (!sub || !identity) {
        unverified++;
        continue;
      }
      // Not stored, so this read is not complete for absence (I-7, CX-V1T4-01).
      if (tooLong(identity, MAX_ADVISOR_IDENTITY)) {
        overLong++;
        continue;
      }
      const key = advisorIdentityKey(identity);
      if (seen.has(key)) continue;
      seen.add(key);
      unusable += a.savingsUnusable.length;
      const r = a.resourceId
        ? resourceByKey.get(this.provider.resourceKey(a.resourceId))
        : undefined;
      const cur = byKey.get(key);
      const withSavings = a.savingsAmount !== null || a.annualSavingsAmount !== null;
      const returned = {
        subscription_id: sub.id,
        // CX-R2-04: a record whose resource is not held in this run keeps its link.
        resource_id: r?.id ?? cur?.resource_id ?? null,
        rule_id: advisorRuleId(a.category),
        category: advisorCategoryOf(a.category),
        priority: a.impact ? (a.impact.toLowerCase() as "high" | "medium" | "low") : null,
        title: (a.problem ?? "Azure Advisor recommendation").slice(0, 300),
        explanation: a.problem,
        recommended_action: a.solution,
        // Exact decimal text, stored as `numeric` without passing through a number.
        advisor_savings_amount: a.savingsAmount as unknown as number | null,
        advisor_annual_savings_amount: a.annualSavingsAmount as unknown as number | null,
        savings_currency: withSavings ? a.savingsCurrency : null,
        estimated_monthly_savings: null,
        confidence: null,
        limitations: withSavings ? ADVISOR_SAVINGS_LIMITATIONS : null,
        sources: ["advisor"],
        external_id: a.externalId,
        provider_identity: identity,
        provider_status: a.status,
        // Fresh evidence: returned again, so not "not returned" and not deleted.
        evidence: {
          source: "Azure Advisor",
          impact: a.raw.impact,
          category: a.raw.category,
          recommendationStatus: a.raw.recommendationStatus,
          impactedField: a.impactedField,
          ...(a.savingsReturned.length ? { advisorSavings: a.savingsReturned } : {}),
          ...(a.savingsUnusable.length ? { savingsUnusable: a.savingsUnusable } : {}),
        } as unknown as JsonValue,
        last_evaluated_at: nowIso,
      } satisfies Partial<TablesInsert<"recommendations">>;
      if (!cur) {
        opened++;
        put({
          id: randomUUID(),
          ...this.scope,
          ...returned,
          provider_status_at: nowIso,
          dedupe_key: key,
          status: "open",
          first_detected_at: nowIso,
        });
      } else {
        put({
          ...writableRecommendation(cur),
          ...returned,
          provider_status_at:
            cur.provider_status === a.status ? (cur.provider_status_at ?? nowIso) : nowIso,
        });
      }
    }
    // Records of a read subscription Advisor did not return.
    const read = new Set(this.subscriptions.map((s) => s.id));
    const unreturned = existing.filter(
      (x) => !seen.has(x.dedupe_key) && x.subscription_id != null && read.has(x.subscription_id),
    );
    const deleted = await this.confirmedDeletedIds(unreturned.map((x) => x.resource_id));
    let notReturned = 0;
    for (const x of unreturned) {
      if (x.resource_id != null && deleted.has(x.resource_id)) {
        if (!deletedAt(x.evidence))
          put({
            ...writableRecommendation(x),
            evidence: { ...asRecord(x.evidence), resourceDeletedAt: nowIso } as JsonValue,
          });
      } else if (graph.complete && overLong === 0 && !notReturnedSince(x.evidence)) {
        notReturned++;
        put({
          ...writableRecommendation(x),
          evidence: withNotReturned(x.evidence, nowIso) as JsonValue,
        });
      }
    }
    for (const part of chunk([...upserts.values()], 200))
      must(
        await this.db
          .from("recommendations")
          .upsert(part, { onConflict: "id", defaultToNull: false }),
        "Saving recommendations failed",
      );
    // CB-16: what Advisor returned and what was set aside, so a count that differs from the
    // portal can be reconciled from the job statistics.
    this.stats.advisor_rows = graph.rows.length;
    this.stats.advisor_records = seen.size;
    this.stats.advisor_opened = opened;
    this.stats.advisor_unverified_identity = unverified;
    this.stats.advisor_savings_unusable = unusable;
    this.stats.advisor_not_returned = notReturned;
    this.stats.advisor_identity_too_long = overLong;
    const notes = [
      graph.reason
        ? `${partialText("The Azure Advisor result", graph.reason)}; recommendations it did not return keep their state`
        : null,
      overLong
        ? tooLongNote(overLong, "Azure Advisor recommendation(s) were", MAX_ADVISOR_IDENTITY)
        : null,
    ].filter((n): n is string => n !== null);
    return { count: seen.size, partial: notes.length ? notes.join("; ") : undefined };
  }

  // ---------------------------------------------------------------------------------------
  // Budgets (actual spend only; forecasts and anomaly detection retired, product contract PC-1, PC-10)
  // ---------------------------------------------------------------------------------------

  private async evaluateBudgets() {
    if (this.results.costs?.status !== "succeeded") return;
    // Every budget: one beyond the first 1,000 would never warn (L-04).
    const budgets = (
      await this.selectAll<Tables<"budgets">>(
        (from, to) =>
          this.db
            .from("budgets")
            .select("*")
            .eq("organization_id", this.job.organization_id)
            .eq("active", true)
            .or(`client_id.is.null,client_id.eq.${this.job.client_id}`)
            .order("id")
            .range(from, to),
        "Loading budgets failed",
      )
    ).map(m.toBudget);
    const from = addDays(this.today, -400);
    // Budgets of one scope have the same costs, read once for all of them.
    const read = async (b: Budget) => ({
      coverage: await this.coverageOf(b.clientId, b.subscriptionId),
      data: await this.costSummary("Loading budget costs", {
        p_org: this.job.organization_id,
        p_from: from,
        p_to: this.today,
        p_group: "day",
        p_client: b.clientId ?? undefined,
        p_subscription: b.subscriptionId ?? undefined,
        p_project: b.projectId ?? undefined,
        p_environment: b.environmentId ?? undefined,
      }),
    });
    const scopes = new Map<string, ReturnType<typeof read>>();
    for (const b of budgets) {
      const scope = [b.clientId, b.subscriptionId, b.projectId, b.environmentId].join("|");
      const known = scopes.get(scope) ?? read(b);
      scopes.set(scope, known);
      const { data, coverage } = await known;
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
        coverage,
      );
      const spend = budgetSpend(series, b.period, this.today);
      const status = evaluateBudget(b, spend.spent);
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
            forecast_amount: null,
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
        // Keeps the schedule: a check of the list does not replace a synchronization.
        ...(this.job.kind === "validate" ? {} : { last_sync_at: nowIso }),
        ...(success ? { last_successful_sync_at: nowIso } : {}),
      })
      .eq("id", this.connection.id)
      .eq("organization_id", this.job.organization_id);
    if (success)
      await this.perSubscription(async (ids) => {
        await this.db
          .from("cloud_subscriptions")
          .update({ last_sync_at: nowIso })
          .eq("organization_id", this.job.organization_id)
          .eq("connection_id", this.connection.id)
          .in("id", ids);
        return [];
      });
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

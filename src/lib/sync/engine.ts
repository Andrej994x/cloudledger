import { createHash, randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  armKey,
  extractAzureRelationships,
  normalizeAzureResource,
  type ArmResource,
  type NormalizedResource,
} from "@/lib/cloud/normalization/azure";
import { RG_QUERIES, type AzureReader } from "@/lib/cloud/providers/azure/client";
import { AzureApiError } from "@/lib/cloud/providers/azure/transport";
import { safeDbCode } from "@/lib/errors/safe";
import * as m from "@/lib/data/mappers";
import { budgetSpend, evaluateBudget, newlyCrossed } from "@/lib/domain/budgets";
import { classifyResource, sortRules } from "@/lib/domain/classification";
import { compareSnapshots } from "@/lib/domain/config-diff";
import { detectAnomalies, denseDailySeries } from "@/lib/domain/costs";
import { addDays, toISODate } from "@/lib/domain/dates";
import { reportsHealth } from "@/lib/domain/health";
import {
  advisorCategory,
  advisorConcern,
  dedupeRecommendations,
  evaluateRecommendations,
  RECOMMENDATION_RULES,
  recommendationKey,
  staleRecommendationIds,
  type RecommendationDraft,
} from "@/lib/domain/recommendations";
import {
  evaluateResources,
  postureStats,
  reconcileFindings,
  type Evaluation,
} from "@/lib/domain/security-rules";
import type {
  Capability,
  CapabilityStatus,
  HealthState,
  MetricPoint,
  Relationship,
  Resource,
} from "@/lib/domain/types";
import type { Database, Json, Tables, TablesInsert } from "@/types/database";
import {
  METRIC_SPECS,
  parseAdvisorRow,
  parseDefenderRow,
  parseHealthRow,
  type HealthSignal,
} from "./azure-signals";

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
 * - The Azure reader is read-only by construction (see ArmTransport).
 */

type Db = SupabaseClient<Database>;
type JobRow = Tables<"sync_jobs">;
type Level = "info" | "warn" | "error";
type JsonValue = NonNullable<Json>;

export interface SyncDeps {
  db: Db;
  reader: AzureReader;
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
    { status: "succeeded" | "skipped" | "failed"; message?: string; count?: number }
  >;
  stats: Record<string, number>;
  errorSummary: string | null;
}

const COST_DAYS_INITIAL = 90;
const COST_DAYS_INCREMENTAL = 10;
const METRIC_DAYS = 14;
const MAX_METRIC_RESOURCES = 200;
const ACTIVITY_DAYS_INITIAL = 7;

const KIND_CAPABILITIES: Record<string, readonly Capability[]> = {
  full: ["inventory", "resource_health", "security", "costs", "metrics", "activity", "advisor"],
  inventory: ["inventory", "resource_health"],
  costs: ["costs"],
  security: ["security"],
  metrics: ["metrics"],
  activity: ["activity"],
  validate: [],
};

class StageError extends Error {}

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
  if (e instanceof AzureApiError) return e.message;
  if (e instanceof StageError) return e.message;
  if (e instanceof Error && e.name === "AzureAuthError") return e.message;
  return "Unexpected error";
}

export async function runSyncJob(job: JobRow, deps: SyncDeps): Promise<SyncOutcome> {
  return new SyncRun(job, deps).run();
}

class SyncRun {
  private readonly db: Db;
  private readonly reader: AzureReader;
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
  private relationships: Relationship[] = [];
  private inventoryComplete = false;
  private healthByResource = new Map<string, HealthSignal>();
  private evaluations: Evaluation[] = [];

  constructor(
    private readonly job: JobRow,
    private readonly deps: SyncDeps,
  ) {
    this.db = deps.db;
    this.reader = deps.reader;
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
    const caps = KIND_CAPABILITIES[this.job.kind] ?? [];

    // Credentials and subscription discovery gate everything else.
    await this.progress(5, "subscriptions");
    try {
      await this.discoverSubscriptions();
    } catch (e) {
      if (isFenceError(e)) throw e;
      this.assertLease();
      const message = describe(e);
      await this.log("error", `Could not list subscriptions: ${message}`);
      await this.finishConnection("error", message);
      return this.fail(message);
    }
    if (this.job.kind === "validate") return this.complete();

    const stages: [Capability, number, () => Promise<number | void>][] = [
      ["inventory", 15, () => this.syncInventory()],
      ["resource_health", 35, () => this.syncHealth()],
      ["security", 45, () => this.syncSecurity()],
      ["costs", 55, () => this.syncCosts()],
      ["metrics", 70, () => this.syncMetrics()],
      ["activity", 82, () => this.syncActivity()],
      ["advisor", 88, () => this.syncRecommendations()],
    ];
    for (const [cap, pct, fn] of stages) {
      if (!caps.includes(cap)) continue;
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
        return this.log("warn", `Budget evaluation failed: ${describe(e)}`);
      });
    }
    if (caps.includes("inventory") && this.results.inventory?.status === "failed") {
      // Without inventory nothing else is trustworthy for this run.
    }
    return this.complete();
  }

  private async stage(cap: Capability, fn: () => Promise<number | void>) {
    const checkedAt = this.now.toISOString();
    try {
      const count = await fn();
      this.results[cap] = { status: "succeeded", ...(typeof count === "number" ? { count } : {}) };
      this.capabilities[cap] = { status: "available", checkedAt };
    } catch (e) {
      if (isFenceError(e)) throw e;
      this.assertLease();
      const message = describe(e);
      const status = e instanceof AzureApiError ? e.capabilityStatus : "error";
      this.results[cap] = { status: "failed", message };
      this.capabilities[cap] = { status, message, checkedAt };
      await this.log(status === "error" ? "error" : "warn", `${cap}: ${message}`);
    }
  }

  private async complete(): Promise<SyncOutcome> {
    this.assertLease();
    const failed = Object.values(this.results).filter((r) => r.status === "failed");
    const inventoryFailed = this.results.inventory?.status === "failed";
    const status: SyncOutcome["status"] =
      failed.length === 0
        ? "succeeded"
        : inventoryFailed && failed.length === Object.keys(this.results).length
          ? "failed"
          : "partial";
    this.stats.api_requests = this.reader.requestCount;
    const connStatus =
      status === "succeeded" ? "active" : status === "partial" ? "degraded" : "error";
    const message =
      failed.length === 0
        ? null
        : `${failed.length} capabilit${failed.length === 1 ? "y" : "ies"} unavailable: ${Object.entries(
            this.results,
          )
            .filter(([, r]) => r.status === "failed")
            .map(([k]) => k)
            .join(", ")}`;
    await this.finishConnection(connStatus, message, status !== "failed");
    if (status === "failed")
      await this.notify(
        "sync_failed",
        "high",
        `Sync failed for ${this.connection.display_name}`,
        message,
        `sync-failed:${this.job.id}`,
        "connections.view",
        "/app/connections",
      );
    await this.log("info", `Sync finished: ${status}`);
    return { status, capabilityResults: this.results, stats: this.stats, errorSummary: message };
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
        "/app/connections",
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
    this.org = must(
      await this.db.from("organizations").select("*").eq("id", this.job.organization_id).single(),
      "Organization not found",
    );
  }

  private async discoverSubscriptions() {
    const discovered = await this.reader.listSubscriptions();
    const tenant = this.connection.external_tenant_id?.toLowerCase();
    const visible = discovered.filter(
      (s) => !tenant || !s.tenantId || s.tenantId.toLowerCase() === tenant,
    );
    if (visible.length > 0) {
      const rows: TablesInsert<"cloud_subscriptions">[] = visible.map((s) => ({
        ...this.scope,
        connection_id: this.connection.id,
        provider: "azure",
        external_id: s.subscriptionId,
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
    const seen = new Set(visible.map((s) => s.subscriptionId));
    this.subscriptions = all.filter(
      (s) =>
        s.is_selected &&
        seen.has(s.external_id.toLowerCase()) &&
        !/^disabled$/i.test(s.state ?? ""),
    );
    this.stats.subscriptions = this.subscriptions.length;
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
      );
  }

  private subByExternal() {
    return new Map(this.subscriptions.map((s) => [s.external_id.toLowerCase(), s]));
  }

  private async loadStoredResources() {
    const rows = await this.selectAll<Tables<"resources">>((from, to) =>
      this.db
        .from("resources")
        .select("*")
        .eq("organization_id", this.job.organization_id)
        .eq("connection_id", this.connection.id)
        .is("deleted_at", null)
        .range(from, to),
    );
    this.resources = rows.map((r) => m.toResource(r));
    await this.loadRelationships();
  }

  private async loadRelationships() {
    const ids = new Set(this.resources.map((r) => r.id));
    const rows = await this.selectAll<Tables<"resource_relationships">>((from, to) =>
      this.db
        .from("resource_relationships")
        .select("*")
        .eq("organization_id", this.job.organization_id)
        .eq("client_id", this.job.client_id)
        .range(from, to),
    );
    this.relationships = rows
      .filter((r) => ids.has(r.source_resource_id) || ids.has(r.target_resource_id))
      .map(m.toRelationship);
  }

  private async selectAll<T>(
    page: (
      from: number,
      to: number,
    ) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
    size = 1000,
  ): Promise<T[]> {
    const out: T[] = [];
    for (let from = 0; ; from += size) {
      const res = await page(from, from + size - 1);
      const rows = must(res, "Read failed");
      out.push(...rows);
      if (rows.length < size) return out;
    }
  }

  // ---------------------------------------------------------------------------------------
  // Inventory
  // ---------------------------------------------------------------------------------------

  private async syncInventory(): Promise<number> {
    if (this.subscriptions.length === 0) {
      this.inventoryComplete = false;
      return 0;
    }
    const subs = this.subByExternal();
    const { rows: docs, truncated } = await this.reader.resourceGraph<ArmResource>(
      RG_QUERIES.resources,
      this.subscriptions.map((s) => s.external_id),
    );
    this.inventoryComplete = !truncated;
    if (truncated)
      await this.log(
        "warn",
        "Inventory was truncated at the per-sync limit; deletions are not inferred this run.",
      );

    const normalized: NormalizedResource[] = [];
    for (const d of docs) {
      if (!d?.id || !d.type) continue;
      for (const n of normalizeAzureResource(d))
        if (subs.has(n.subscriptionExternalId)) normalized.push(n);
    }

    const existingRows = await this.selectAll<Tables<"resources">>((from, to) =>
      this.db
        .from("resources")
        .select("*")
        .eq("organization_id", this.job.organization_id)
        .eq("connection_id", this.connection.id)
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
      const key = armKey(n.externalId);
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
        provider: "azure",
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

    for (const part of chunk(upserts, 200))
      must(
        await this.db.from("resources").upsert(part, { onConflict: "id", defaultToNull: false }),
        "Saving resources failed",
      );

    // Deletions are only inferred from a complete snapshot of the queried subscriptions.
    if (this.inventoryComplete) {
      const queried = new Set(this.subscriptions.map((s) => s.id));
      const gone = existingRows.filter(
        (r) =>
          !r.deleted_at &&
          queried.has(r.subscription_id) &&
          !seenKeys.has(r.external_id_key ?? r.external_id.toLowerCase()),
      );
      for (const part of chunk(gone, 100)) {
        must(
          await this.db
            .from("resources")
            .update({ deleted_at: nowIso })
            .eq("organization_id", this.job.organization_id)
            .eq("connection_id", this.connection.id)
            .in(
              "id",
              part.map((r) => r.id),
            ),
          "Marking deleted resources failed",
        );
      }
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
    }

    for (const part of chunk(changes, 500))
      must(
        await this.db.from("resource_changes").insert(part, { defaultToNull: false }),
        "Saving changes failed",
      );
    this.stats.changes = changes.length;

    this.resources = upserts.map((r) =>
      m.toResource({
        ...r,
        external_id_key: armKey(r.external_id),
      } as unknown as Tables<"resources">),
    );
    await this.syncRelationships(docs);
    this.stats.resources = this.resources.length;
    return this.resources.length;
  }

  private async syncRelationships(docs: ArmResource[]) {
    // Targets may live in other connections of the same client.
    const clientRows = await this.selectAll<Pick<Tables<"resources">, "id" | "external_id_key">>(
      (from, to) =>
        this.db
          .from("resources")
          .select("id, external_id_key")
          .eq("organization_id", this.job.organization_id)
          .eq("client_id", this.job.client_id)
          .is("deleted_at", null)
          .range(from, to),
    );
    const idByKey = new Map(clientRows.map((r) => [r.external_id_key, r.id]));
    const own = new Set(this.resources.map((r) => r.id));

    const wanted = new Map<string, TablesInsert<"resource_relationships">>();
    for (const d of docs) {
      if (!d?.id || !d.type) continue;
      for (const ref of extractAzureRelationships(d)) {
        const source = idByKey.get(armKey(ref.sourceExternalId));
        const target = idByKey.get(armKey(ref.targetExternalId));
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

  private async syncHealth(): Promise<number> {
    if (this.subscriptions.length === 0) return 0;
    const { rows } = await this.reader.resourceGraph(
      RG_QUERIES.health,
      this.subscriptions.map((s) => s.external_id),
    );
    for (const row of rows) {
      const sig = parseHealthRow(row as { id?: unknown; properties?: unknown });
      if (sig) this.healthByResource.set(armKey(sig.targetResourceId), sig);
    }
    const nowIso = this.now.toISOString();
    const toState = (s: HealthSignal["state"]): HealthState =>
      s === "available"
        ? "healthy"
        : s === "degraded"
          ? "warning"
          : s === "unavailable"
            ? "unhealthy"
            : "unknown";

    const byState = new Map<HealthState, string[]>();
    const newlyUnhealthy: Resource[] = [];
    for (const r of this.resources) {
      const sig = this.healthByResource.get(armKey(r.externalId));
      // Types Resource Health does not cover stay "unknown" rather than "healthy".
      const state: HealthState = sig
        ? toState(sig.state)
        : reportsHealth(r.providerType)
          ? r.healthState
          : "unknown";
      if (sig && state === "unhealthy" && r.healthState !== "unhealthy") newlyUnhealthy.push(r);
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

    // Events: one open event per non-available status; resolved when the resource recovers.
    const resourceByKey = new Map(this.resources.map((r) => [armKey(r.externalId), r]));
    const events: TablesInsert<"health_events">[] = [];
    for (const sig of this.healthByResource.values()) {
      const r = resourceByKey.get(armKey(sig.targetResourceId));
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
          .upsert(part, { onConflict: "organization_id,source,external_id" }),
        "Saving health events failed",
      );
    const healthy = new Set(
      this.resources.filter((r) => r.healthState === "healthy").map((r) => r.id),
    );
    const open = must(
      await this.db
        .from("health_events")
        .select("id, resource_id")
        .eq("organization_id", this.job.organization_id)
        .eq("client_id", this.job.client_id)
        .eq("source", "resource_health")
        .is("resolved_at", null),
      "Loading health events failed",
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
        `/app/inventory/${r.id}`,
      );
    this.stats.health_signals = this.healthByResource.size;
    return this.healthByResource.size;
  }

  // ---------------------------------------------------------------------------------------
  // Security posture (CloudLedger rules + Defender for Cloud)
  // ---------------------------------------------------------------------------------------

  private async syncSecurity(): Promise<number> {
    const nowIso = this.now.toISOString();
    let opened = 0;

    // CloudLedger configuration rules need a complete inventory to resolve anything.
    this.evaluations = evaluateResources(this.resources, this.relationships);
    Object.assign(this.stats, postureStats(this.evaluations));
    if (this.inventoryComplete || this.results.inventory === undefined) {
      const existing = must(
        await this.db
          .from("security_findings")
          .select("*")
          .eq("organization_id", this.job.organization_id)
          .eq("client_id", this.job.client_id)
          .eq("source", "cloudledger"),
        "Loading findings failed",
      );
      const byKey = new Map(existing.map((f) => [f.dedupe_key, f]));
      const actions = reconcileFindings(
        this.evaluations,
        new Map(existing.map((f) => [f.dedupe_key, { id: f.id, status: f.status as never }])),
        this.connection.external_tenant_id,
      );
      const byId = new Map(existing.map((f) => [f.id, f]));
      const upserts: TablesInsert<"security_findings">[] = [];
      const history: TablesInsert<"security_finding_history">[] = [];
      const newSevere: { id: string; title: string; resource: string | null }[] = [];
      for (const a of actions) {
        if (a.kind === "create") {
          const id = randomUUID();
          const d = a.draft;
          upserts.push({
            id,
            ...this.scope,
            subscription_id: d.subscriptionId,
            resource_id: d.resourceId,
            rule_id: d.ruleId,
            source: "cloudledger",
            dedupe_key: d.dedupeKey,
            title: d.title,
            severity: d.severity,
            description: d.description,
            evidence: d.evidence as JsonValue,
            risk: d.risk,
            remediation: d.remediation,
            portal_url: d.portalUrl,
            status: "open",
            first_detected_at: nowIso,
            last_observed_at: nowIso,
          });
          history.push({
            ...this.scope,
            finding_id: id,
            event_type: "detected",
            to_status: "open",
          });
          opened++;
          if (d.severity === "critical" || d.severity === "high")
            newSevere.push({
              id,
              title: d.title,
              resource: this.resources.find((r) => r.id === d.resourceId)?.name ?? null,
            });
        } else {
          const cur = byId.get(a.id);
          if (!cur) continue;
          if (a.kind === "observe")
            upserts.push({ ...cur, evidence: a.evidence as JsonValue, last_observed_at: nowIso });
          else if (a.kind === "reopen") {
            upserts.push({
              ...cur,
              evidence: a.evidence as JsonValue,
              last_observed_at: nowIso,
              status: "open",
              resolved_at: null,
            });
            history.push({
              ...this.scope,
              finding_id: cur.id,
              event_type: "reopened",
              from_status: cur.status,
              to_status: "open",
            });
          } else if (a.kind === "resolve") {
            upserts.push({ ...cur, status: "resolved", resolved_at: nowIso });
            history.push({
              ...this.scope,
              finding_id: cur.id,
              event_type: "auto_resolved",
              from_status: cur.status,
              to_status: "resolved",
              note: "Configuration now passes the check.",
            });
          }
        }
      }
      void byKey;
      for (const part of chunk(upserts, 200))
        must(
          await this.db
            .from("security_findings")
            .upsert(part, { onConflict: "id", defaultToNull: false }),
          "Saving findings failed",
        );
      for (const part of chunk(history, 500))
        must(
          await this.db.from("security_finding_history").insert(part, { defaultToNull: false }),
          "Saving finding history failed",
        );
      for (const f of newSevere.slice(0, 20))
        await this.notify(
          "security_finding",
          "high",
          f.title,
          f.resource ? `Detected on ${f.resource}.` : null,
          `finding:${f.id}`,
          "security.view",
          "/app/security",
        );
    }

    // Defender for Cloud is optional: failure here is reported as its own message but does not
    // invalidate the CloudLedger evaluation above.
    try {
      opened += await this.syncDefender(nowIso);
    } catch (e) {
      if (isFenceError(e)) throw e;
      const message = describe(e);
      await this.log("warn", `Defender for Cloud assessments unavailable: ${message}`);
      this.stats.defender_unavailable = 1;
    }
    this.stats.findings_opened = opened;
    return this.evaluations.length;
  }

  private async syncDefender(nowIso: string): Promise<number> {
    if (this.subscriptions.length === 0) return 0;
    const { rows } = await this.reader.resourceGraph(
      RG_QUERIES.defender,
      this.subscriptions.map((s) => s.external_id),
    );
    const resourceByKey = new Map(this.resources.map((r) => [armKey(r.externalId), r]));
    const subs = this.subByExternal();
    const existing = must(
      await this.db
        .from("security_findings")
        .select("*")
        .eq("organization_id", this.job.organization_id)
        .eq("client_id", this.job.client_id)
        .eq("source", "defender"),
      "Loading Defender findings failed",
    );
    const byKey = new Map(existing.map((f) => [f.dedupe_key, f]));
    const seen = new Set<string>();
    const upserts: TablesInsert<"security_findings">[] = [];
    const history: TablesInsert<"security_finding_history">[] = [];
    let opened = 0;
    for (const row of rows) {
      const sig = parseDefenderRow(row as { id?: unknown; properties?: unknown });
      if (!sig) continue;
      const key = `defender:${sig.externalId.toLowerCase()}`.slice(0, 300);
      seen.add(key);
      const r = sig.resourceId ? resourceByKey.get(armKey(sig.resourceId)) : undefined;
      const subExt = sig.externalId.match(/^\/subscriptions\/([0-9a-f-]{36})/i)?.[1]?.toLowerCase();
      const sub = subExt ? subs.get(subExt) : undefined;
      if (!sub) continue;
      const cur = byKey.get(key);
      const portal =
        sig.portalUrl && /^https:\/\/portal\.azure\.com\//.test(sig.portalUrl)
          ? sig.portalUrl
          : null;
      if (!cur) {
        const id = randomUUID();
        upserts.push({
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
          dedupe_key: key,
          title: sig.title,
          severity: sig.severity,
          description: sig.description,
          remediation: sig.remediation,
          portal_url: portal,
          evidence: { source: "Microsoft Defender for Cloud" },
          status: "open",
          first_detected_at: nowIso,
          last_observed_at: nowIso,
        });
        history.push({ ...this.scope, finding_id: id, event_type: "detected", to_status: "open" });
        opened++;
      } else if (cur.status === "resolved") {
        upserts.push({ ...cur, status: "open", resolved_at: null, last_observed_at: nowIso });
        history.push({
          ...this.scope,
          finding_id: cur.id,
          event_type: "reopened",
          from_status: "resolved",
          to_status: "open",
        });
      } else {
        upserts.push({
          ...cur,
          last_observed_at: nowIso,
          title: sig.title,
          severity: sig.severity,
        });
      }
    }
    const queried = new Set(this.subscriptions.map((s) => s.id));
    for (const f of existing)
      if (
        !seen.has(f.dedupe_key) &&
        f.subscription_id &&
        queried.has(f.subscription_id) &&
        ["open", "acknowledged", "in_progress"].includes(f.status)
      ) {
        upserts.push({ ...f, status: "resolved", resolved_at: nowIso });
        history.push({
          ...this.scope,
          finding_id: f.id,
          event_type: "auto_resolved",
          from_status: f.status,
          to_status: "resolved",
          note: "No longer reported by Defender for Cloud.",
        });
      }
    for (const part of chunk(upserts, 200))
      must(
        await this.db
          .from("security_findings")
          .upsert(part, { onConflict: "id", defaultToNull: false }),
        "Saving Defender findings failed",
      );
    for (const part of chunk(history, 500))
      must(
        await this.db.from("security_finding_history").insert(part, { defaultToNull: false }),
        "Saving finding history failed",
      );
    this.stats.defender_findings = seen.size;
    return opened;
  }

  // ---------------------------------------------------------------------------------------
  // Costs
  // ---------------------------------------------------------------------------------------

  private async syncCosts(): Promise<number> {
    const days = this.connection.last_successful_sync_at
      ? COST_DAYS_INCREMENTAL
      : COST_DAYS_INITIAL;
    const from = addDays(this.today, -days);
    const to = this.today;
    const resourceByKey = new Map<string, string>();
    const clientResources = await this.selectAll<
      Pick<Tables<"resources">, "id" | "external_id_key">
    >((f, t) =>
      this.db
        .from("resources")
        .select("id, external_id_key")
        .eq("organization_id", this.job.organization_id)
        .eq("connection_id", this.connection.id)
        .range(f, t),
    );
    for (const r of clientResources)
      if (r.external_id_key) resourceByKey.set(r.external_id_key, r.id);

    const runStart = this.now.toISOString();
    let total = 0;
    let failures = 0;
    let lastError: unknown = null;
    for (const sub of this.subscriptions) {
      this.assertLease();
      let rows;
      try {
        rows = await this.reader.dailyCosts(sub.external_id, from, to);
      } catch (e) {
        if (isFenceError(e)) throw e;
        failures++;
        lastError = e;
        await this.log("warn", `Costs for ${sub.display_name}: ${describe(e)}`);
        continue;
      }
      // Aggregate identical keys (Cost Management can split rows by hidden dimensions).
      const merged = new Map<string, TablesInsert<"cost_records">>();
      for (const c of rows) {
        const charge = (
          ["usage", "purchase", "refund", "credit", "tax"].includes(c.chargeType)
            ? c.chargeType
            : "other"
        ) as TablesInsert<"cost_records">["charge_type"];
        const resKey = c.resourceId ? armKey(c.resourceId) : null;
        const dedupe = sha(
          [
            resKey ?? "",
            c.serviceName,
            c.meterCategory ?? "",
            (c.resourceGroup ?? "").toLowerCase(),
            c.region ?? "",
            charge,
            c.currency,
          ].join("|"),
        );
        const k = `${c.usageDate}|${dedupe}`;
        const prev = merged.get(k);
        if (prev) {
          prev.cost = Number(prev.cost) + c.cost;
          continue;
        }
        merged.set(k, {
          ...this.scope,
          subscription_id: sub.id,
          resource_id: resKey ? (resourceByKey.get(resKey) ?? null) : null,
          resource_external_id: c.resourceId,
          usage_date: c.usageDate,
          service_name: c.serviceName.slice(0, 200),
          meter_category: c.meterCategory,
          resource_group: c.resourceGroup,
          region: c.region,
          charge_type: charge,
          cost: c.cost,
          currency: c.currency,
          dedupe_key: dedupe,
          source: "provider",
          ingested_at: runStart,
        });
      }
      for (const part of chunk([...merged.values()], 500))
        must(
          await this.db
            .from("cost_records")
            .upsert(part, { onConflict: "subscription_id,usage_date,dedupe_key" }),
          "Saving costs failed",
        );
      // Rows Azure no longer reports for the refreshed window were restated away.
      must(
        await this.db
          .from("cost_records")
          .delete()
          .eq("organization_id", this.job.organization_id)
          .eq("subscription_id", sub.id)
          .gte("usage_date", from)
          .lte("usage_date", to)
          .lt("ingested_at", runStart),
        "Pruning restated costs failed",
      );
      total += merged.size;
    }
    if (failures > 0 && failures === this.subscriptions.length && lastError) throw lastError;
    this.stats.cost_records = total;
    return total;
  }

  // ---------------------------------------------------------------------------------------
  // Metrics
  // ---------------------------------------------------------------------------------------

  private async syncMetrics(): Promise<number> {
    const candidates = this.resources
      .filter((r) => METRIC_SPECS[r.providerType.toLowerCase()])
      .slice(0, MAX_METRIC_RESOURCES);
    if (
      this.resources.filter((r) => METRIC_SPECS[r.providerType.toLowerCase()]).length >
      MAX_METRIC_RESOURCES
    )
      await this.log("warn", `Metrics limited to ${MAX_METRIC_RESOURCES} resources per sync.`);
    const end = this.now.toISOString();
    const dailyFrom = new Date(this.now.getTime() - METRIC_DAYS * 86_400_000).toISOString();
    const hourlyFrom = new Date(this.now.getTime() - 48 * 3_600_000).toISOString();
    let points = 0;
    let failures = 0;
    let lastError: unknown = null;
    for (const r of candidates) {
      this.assertLease();
      const specs = METRIC_SPECS[r.providerType.toLowerCase()]!;
      const rows: TablesInsert<"metric_records">[] = [];
      try {
        for (const aggregation of ["Average", "Total"] as const) {
          const group = specs.filter((s) => s.aggregation === aggregation);
          if (group.length === 0) continue;
          for (const [interval, from] of [
            ["P1D", dailyFrom],
            ["PT1H", hourlyFrom],
          ] as const) {
            const series = await this.reader.metrics(
              r.externalId,
              group.map((s) => s.azureName),
              { from, to: end, interval, aggregation },
            );
            for (const spec of group)
              for (const p of series.get(spec.azureName) ?? [])
                rows.push({
                  ...this.scope,
                  resource_id: r.id,
                  metric: spec.metric,
                  aggregation: aggregation === "Average" ? "average" : "total",
                  granularity: interval,
                  bucket_start: p.timeStamp,
                  value: p.value * (spec.scale ?? 1),
                });
          }
        }
      } catch (e) {
        if (isFenceError(e)) throw e;
        failures++;
        lastError = e;
        continue;
      }
      for (const part of chunk(rows, 1000))
        must(
          await this.db
            .from("metric_records")
            .upsert(part, { onConflict: "resource_id,metric,granularity,bucket_start" }),
          "Saving metrics failed",
        );
      points += rows.length;
    }
    if (candidates.length > 0 && failures === candidates.length && lastError) throw lastError;
    if (failures > 0) await this.log("warn", `Metrics unavailable for ${failures} resource(s).`);
    this.stats.metric_points = points;
    return points;
  }

  // ---------------------------------------------------------------------------------------
  // Activity log
  // ---------------------------------------------------------------------------------------

  private async syncActivity(): Promise<number> {
    const since = this.connection.last_successful_sync_at
      ? new Date(
          Math.max(
            Date.parse(this.connection.last_successful_sync_at) - 3_600_000,
            this.now.getTime() - 7 * 86_400_000,
          ),
        )
      : new Date(this.now.getTime() - ACTIVITY_DAYS_INITIAL * 86_400_000);
    const resourceByKey = new Map(this.resources.map((r) => [armKey(r.externalId), r.id]));
    let total = 0;
    for (const sub of this.subscriptions) {
      const events = await this.reader.activityLog(
        sub.external_id,
        since.toISOString(),
        this.now.toISOString(),
      );
      const rows: TablesInsert<"provider_activity_events">[] = events
        // Read operations are noise for change tracking.
        .filter(
          (e) =>
            (!/\/read$/i.test(e.operationName) && !/\/action$/i.test(e.operationName)) ||
            /delete|write/i.test(e.operationName),
        )
        .map((e) => ({
          ...this.scope,
          connection_id: this.connection.id,
          subscription_id: sub.id,
          resource_id: e.resourceId ? (resourceByKey.get(armKey(e.resourceId)) ?? null) : null,
          external_event_id: e.eventDataId.slice(0, 300),
          operation_name: e.operationName.slice(0, 300),
          status: e.status,
          caller: e.caller?.slice(0, 320) ?? null,
          level: e.level,
          category: e.category,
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
    return total;
  }

  // ---------------------------------------------------------------------------------------
  // Recommendations (CloudLedger rules + Azure Advisor)
  // ---------------------------------------------------------------------------------------

  private async syncRecommendations(): Promise<number> {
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
      metricRows.push(
        ...must(
          await this.db
            .from("metric_records")
            .select("*")
            .eq("organization_id", this.job.organization_id)
            .eq("granularity", "P1D")
            .gte(
              "bucket_start",
              new Date(this.now.getTime() - METRIC_DAYS * 86_400_000).toISOString(),
            )
            .in("resource_id", part),
          "Loading metrics failed",
        ),
      );
    }
    const metrics: MetricPoint[] = metricRows.map(m.toMetric);
    const { data: costByResource } = await this.db.rpc("cost_summary", {
      p_org: this.job.organization_id,
      p_from: addDays(this.today, -30),
      p_to: this.today,
      p_group: "resource",
      p_client: this.job.client_id,
    });
    const resourceMonthlyCost = new Map<string, { amount: number; currency: string }>();
    for (const row of costByResource ?? [])
      if (row.key !== "(unattributed)")
        resourceMonthlyCost.set(row.key, { amount: Number(row.amount), currency: row.currency });

    const drafts: RecommendationDraft[] = evaluateRecommendations({
      today: this.today,
      clients: [client],
      connections: must(connRows, "Loading connections failed").map(m.toConnection),
      resources: this.resources,
      relationships: this.relationships,
      budgets: must(budgetRows, "Loading budgets failed").map(m.toBudget),
      policies: must(policyRows, "Loading policies failed").map(m.toPolicy),
      metrics,
      resourceMonthlyCost,
      staleAfterHours: m.toOrganization(this.org).settings.stale_after_hours,
    });
    const evaluatedRules = new Set<string>(RECOMMENDATION_RULES.inventory);
    if (this.results.metrics?.status === "succeeded")
      for (const r of RECOMMENDATION_RULES.metrics) evaluatedRules.add(r);

    // Azure Advisor (its own capability; failures do not discard CloudLedger rules).
    let advisorOk = false;
    let advisorError: unknown = null;
    try {
      const { rows } = await this.reader.resourceGraph(
        RG_QUERIES.advisor,
        this.subscriptions.map((s) => s.external_id),
      );
      const resourceByKey = new Map(this.resources.map((r) => [armKey(r.externalId), r]));
      const subs = this.subByExternal();
      for (const row of rows) {
        const a = parseAdvisorRow(row as { id?: unknown; properties?: unknown });
        if (!a) continue;
        const r = a.resourceId ? resourceByKey.get(armKey(a.resourceId)) : undefined;
        const subExt = a.externalId.match(/^\/subscriptions\/([0-9a-f-]{36})/i)?.[1]?.toLowerCase();
        const sub = subExt ? subs.get(subExt) : undefined;
        if (!sub) continue;
        const concern = advisorConcern(a);
        drafts.push({
          dedupeKey: recommendationKey(concern, r?.externalId ?? sub.external_id),
          ruleId: `advisor.${a.category.toLowerCase()}`.slice(0, 120),
          concern,
          clientId: this.job.client_id,
          subscriptionId: r?.subscriptionId ?? sub.id,
          resourceId: r?.id ?? null,
          category: advisorCategory(a.category),
          priority: a.impact === "High" ? "high" : a.impact === "Medium" ? "medium" : "low",
          title: a.problem,
          explanation: `Azure Advisor: ${a.problem}.`,
          evidence: { impact: a.impact, impactedField: a.impactedField },
          recommendedAction: a.solution,
          estimatedMonthlySavings: a.savings,
          savingsCurrency: a.savingsCurrency,
          confidence: "medium",
          limitations: a.savings ? "Savings estimated by Azure Advisor." : null,
          sources: ["advisor"],
          externalId: a.externalId,
        });
        evaluatedRules.add(`advisor.${a.category.toLowerCase()}`.slice(0, 120));
      }
      advisorOk = true;
    } catch (e) {
      if (isFenceError(e)) throw e;
      advisorError = e;
    }

    const merged = dedupeRecommendations(drafts);
    const existing = must(
      await this.db
        .from("recommendations")
        .select("*")
        .eq("organization_id", this.job.organization_id)
        .eq("client_id", this.job.client_id),
      "Loading recommendations failed",
    );
    const byKey = new Map(existing.map((r) => [r.dedupe_key, r]));
    const upserts: TablesInsert<"recommendations">[] = [];
    const history: TablesInsert<"recommendation_history">[] = [];
    for (const d of merged) {
      const cur = byKey.get(d.dedupeKey);
      const fields = {
        subscription_id: d.subscriptionId,
        resource_id: d.resourceId,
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
      } else if (cur.status === "completed") {
        upserts.push({ ...cur, ...fields, status: "open" });
        history.push({
          ...this.scope,
          recommendation_id: cur.id,
          event_type: "reopened",
          from_status: "completed",
          to_status: "open",
        });
      } else {
        upserts.push({ ...cur, ...fields });
      }
    }
    // Advisor recommendations are retired only when Advisor answered and no longer lists them.
    for (const r of existing) {
      if (!r.rule_id.startsWith("advisor.")) continue;
      if (advisorOk) evaluatedRules.add(r.rule_id);
      else evaluatedRules.delete(r.rule_id);
    }
    const stale = staleRecommendationIds(
      existing.map((r) => ({
        id: r.id,
        status: r.status as never,
        dedupeKey: r.dedupe_key,
        ruleId: r.rule_id,
      })),
      new Set(merged.map((d) => d.dedupeKey)),
      evaluatedRules,
    );
    // Only retire recommendations whose resource belongs to this connection (or is client-wide).
    const own = new Set(this.resources.map((r) => r.id));
    const ownSubs = new Set(this.subscriptions.map((s) => s.id));
    for (const id of stale) {
      const cur = existing.find((r) => r.id === id)!;
      if (cur.resource_id && !own.has(cur.resource_id)) continue;
      if (!cur.resource_id && cur.subscription_id && !ownSubs.has(cur.subscription_id)) continue;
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
    for (const part of chunk(upserts, 200))
      must(
        await this.db
          .from("recommendations")
          .upsert(part, { onConflict: "id", defaultToNull: false }),
        "Saving recommendations failed",
      );
    for (const part of chunk(history, 500))
      must(
        await this.db.from("recommendation_history").insert(part, { defaultToNull: false }),
        "Saving recommendation history failed",
      );
    this.stats.recommendations = merged.length;
    // Surfaces the Advisor failure (with its original status) after CloudLedger's own
    // recommendations were saved.
    if (!advisorOk) throw advisorError;
    return merged.length;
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
      const { data } = await this.db.rpc("cost_summary", {
        p_org: this.job.organization_id,
        p_from: from,
        p_to: this.today,
        p_group: "day",
        p_client: b.clientId ?? undefined,
        p_subscription: b.subscriptionId ?? undefined,
        p_project: b.projectId ?? undefined,
        p_environment: b.environmentId ?? undefined,
      });
      // Budgets are single-currency: other currencies are never converted or summed in.
      const series = (data ?? [])
        .filter((r) => r.currency === b.currency)
        .map((r) => ({ date: r.key, amount: Number(r.amount) }));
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
            "/app/budgets",
            b.clientId,
          );
      }
    }

    // Client-level daily cost anomalies on the latest complete day, per currency.
    const { data: daily } = await this.db.rpc("cost_summary", {
      p_org: this.job.organization_id,
      p_from: addDays(this.today, -45),
      p_to: this.today,
      p_group: "day",
      p_client: this.job.client_id,
    });
    const rows = (daily ?? []).map((r) => ({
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
      const series = denseDailySeries(rows, currency, addDays(last, -44), last);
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
          "/app/costs",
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

  private async log(level: Level, message: string) {
    this.deps.onLog?.(level, message);
    await this.db.from("sync_job_events").insert({
      organization_id: this.job.organization_id,
      job_id: this.job.id,
      level,
      message: message.slice(0, 2000),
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

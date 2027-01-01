import { summarizeCosts, type CostContext } from "@/lib/domain/cost-aggregate";
import type {
  MonitorAlert,
  ProviderRecord,
  ProviderRecordView,
  AppNotification,
  AuditEntry,
  Budget,
  Finding,
  HistoryEntry,
  NotificationPreference,
  Page,
  Recommendation,
  ReportLogEntry,
  SavedView,
  SavedViewPage,
  Resource,
  SyncStateOverview,
} from "@/lib/domain/types";
import type { DemoDataset } from "@/lib/demo";
import {
  demoCredentialAlerts,
  demoDirectoryCounts,
  demoDirectoryNames,
  demoDirectorySearch,
} from "@/lib/demo/directory";
import {
  demoApplicationSearch,
  demoAzureIdentities,
  demoChecks,
  demoDirectoryChanges,
  demoFindings,
  demoRelations,
} from "@/lib/demo/directory-relations";
import {
  APPLICATION_LISTS,
  type DirectoryObjectType,
  type DirectoryQuery,
} from "@/lib/domain/directory";
import type { DirectoryChangeQuery } from "@/lib/domain/directory-changes";
import { latestNumbers } from "@/lib/domain/directory-read-numbers";
import type { RelationKind, RelationQuery } from "@/lib/domain/directory-relations";
import {
  DemoActionUnavailableError,
  UNASSIGNED,
  sanitizeSearch,
  type ActivityQuery,
  type AlertQuery,
  type AlertUpdate,
  type ProviderRecordQuery,
  type AuditQuery,
  type BudgetInput,
  type ChangeQuery,
  type DirectoryFindingQuery,
  type EstateRepository,
  type Facet,
  type FacetRefinement,
  type FindingQuery,
  type FindingUpdate,
  type HealthEventQuery,
  type MetricQuery,
  type NotificationQuery,
  type RecommendationQuery,
  type RecommendationUpdate,
  type ReportQuery,
  type ResourceQuery,
  type SyncJobQuery,
} from "./repository";
import { syncStatesOf } from "./sync-states";
import { inView } from "@/lib/domain/provider-state";

/**
 * Browser-local, read-mostly repository for the public demo.
 *
 * The deterministic dataset is never mutated. The few safe interactions the demo allows
 * (finding/recommendation status, budget edits, notification read state, manual
 * classification, report log) are stored as an overlay in localStorage and can be wiped
 * with "Reset demo". Nothing here performs a network request.
 */

export interface DemoOverlay {
  v: 1;
  findings: Record<string, Partial<Pick<Finding, "status" | "assignedTo" | "resolvedAt">>>;
  findingHistory: Record<string, HistoryEntry[]>;
  recommendations: Record<string, Partial<Pick<Recommendation, "status" | "assignedTo">>>;
  recommendationHistory: Record<string, HistoryEntry[]>;
  budgets: Record<string, Budget | null>;
  notificationsRead: Record<string, string>;
  preferences: NotificationPreference[] | null;
  classification: Record<
    string,
    Partial<Pick<Resource, "projectId" | "environmentId" | "projectSource" | "environmentSource">>
  >;
  reports: ReportLogEntry[];
  audit: AuditEntry[];
  /** Saved views created in this browser (F-17). */
  savedViews: SavedView[];
  /** Workflow of Azure Monitor alerts (C5); Microsoft's fields are never changed. */
  alerts?: Record<string, Partial<Pick<MonitorAlert, "status" | "assignedTo" | "statusChangedAt">>>;
  alertHistory?: Record<string, HistoryEntry[]>;
}

export const emptyOverlay = (): DemoOverlay => ({
  v: 1,
  findings: {},
  findingHistory: {},
  recommendations: {},
  recommendationHistory: {},
  budgets: {},
  notificationsRead: {},
  preferences: null,
  classification: {},
  reports: [],
  audit: [],
  savedViews: [],
  alerts: {},
  alertHistory: {},
});

export interface OverlayStore {
  load(): DemoOverlay;
  save(overlay: DemoOverlay): void;
}

export const STORAGE_KEY = "cloudledger.demo.overlay.v1";

/** localStorage-backed overlay; tolerates unavailable or corrupted storage. */
export const browserOverlayStore: OverlayStore = {
  load() {
    try {
      if (typeof window === "undefined") return emptyOverlay();
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return emptyOverlay();
      const parsed = JSON.parse(raw) as Partial<DemoOverlay>;
      if (parsed?.v !== 1) return emptyOverlay();
      const overlay = { ...emptyOverlay(), ...parsed };
      if (!Array.isArray(overlay.savedViews)) overlay.savedViews = [];
      return overlay;
    } catch {
      return emptyOverlay();
    }
  },
  save(overlay) {
    try {
      if (typeof window !== "undefined")
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(overlay));
    } catch {
      // Storage full or blocked: the demo keeps working for this page view.
    }
  },
};

export function memoryOverlayStore(initial: DemoOverlay = emptyOverlay()): OverlayStore {
  let state = initial;
  return {
    load: () => state,
    save: (o) => {
      state = o;
    },
  };
}

const ACTIVE_FINDING = new Set(["open", "acknowledged", "in_progress"]);

function paginate<T>(rows: T[], page = 1, pageSize = 50): Page<T> {
  const size = Math.min(Math.max(pageSize, 1), 500);
  const start = (Math.max(page, 1) - 1) * size;
  return { rows: rows.slice(start, start + size), total: rows.length };
}

const norm = (s: string | null | undefined) => (s ?? "").toLowerCase();

function inRecordView(notReturnedSince: string | null, view: ProviderRecordView = "current") {
  return view === "all" || (view === "current") === (notReturnedSince === null);
}

const byTimeDesc = (a: string | null, b: string | null) =>
  a === b ? 0 : a === null ? 1 : b === null ? -1 : b.localeCompare(a);

/** Whether a resource lies in a subscription / project / environment scope (G-01). */
function inScope(
  r:
    | { subscriptionId: string | null; projectId: string | null; environmentId: string | null }
    | undefined,
  scope: FacetRefinement | undefined,
): boolean {
  if (!scope || !(scope.subscriptionId || scope.projectId || scope.environmentId)) return true;
  if (!r) return false;
  return (
    (!scope.subscriptionId || r.subscriptionId === scope.subscriptionId) &&
    (!scope.projectId || r.projectId === scope.projectId) &&
    (!scope.environmentId || r.environmentId === scope.environmentId)
  );
}

/** A stable sort: records with the same value keep their order, the newest first. */
function sortedBy<T>(rows: readonly T[], value: (r: T) => string, dir: "asc" | "desc"): T[] {
  const sign = dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const [x, y] = [value(a), value(b)];
    return x === y ? 0 : x < y ? -sign : sign;
  });
}

export class DemoRepository implements EstateRepository {
  readonly mode = "demo" as const;
  private overlay: DemoOverlay;
  private readonly resourcesById: Map<string, Resource>;

  constructor(
    private readonly data: DemoDataset,
    private readonly store: OverlayStore = browserOverlayStore,
  ) {
    this.overlay = store.load();
    this.resourcesById = new Map(data.resources.map((r) => [r.id, r]));
  }

  private costContext(): CostContext {
    return {
      clients: new Map(this.data.clients.map((c) => [c.id, c])),
      subscriptions: new Map(this.data.subscriptions.map((s) => [s.id, s])),
      // includes manual re-classification from the overlay
      resources: new Map(this.allResources().map((r) => [r.id, r])),
      projects: new Map(this.data.projects.map((p) => [p.id, p])),
      environments: new Map(this.data.environments.map((e) => [e.id, e])),
    };
  }

  // ------------------------------------------------------------------ helpers
  private persist(mutate: (o: DemoOverlay) => void) {
    const next = structuredClone(this.overlay);
    mutate(next);
    this.overlay = next;
    this.store.save(next);
  }

  private now() {
    return new Date().toISOString();
  }

  private actor() {
    return (
      this.data.members.find((m) => m.userId === this.data.currentUserId)?.fullName ?? "Demo User"
    );
  }

  private audit(
    action: string,
    targetType: string,
    targetId: string | null,
    clientId: string | null,
    metadata: Record<string, unknown>,
  ) {
    return {
      id: crypto.randomUUID(),
      actorLabel: this.actor(),
      action,
      targetType,
      targetId,
      clientId,
      metadata: { ...metadata, demo: true },
      createdAt: this.now(),
    } satisfies AuditEntry;
  }

  private resource(id: string): Resource {
    const base = this.resourcesById.get(id)!;
    const o = this.overlay.classification[id];
    return o ? { ...base, ...o } : base;
  }

  private allResources(): Resource[] {
    return this.data.resources.map((r) => this.resource(r.id));
  }

  private finding(f: Finding): Finding {
    const o = this.overlay.findings[f.id];
    return o ? { ...f, ...o } : f;
  }

  private recommendation(r: Recommendation): Recommendation {
    const o = this.overlay.recommendations[r.id];
    return o ? { ...r, ...o } : r;
  }

  private budgets(): Budget[] {
    const base = this.data.budgets
      .filter((b) => this.overlay.budgets[b.id] !== null)
      .map((b) => this.overlay.budgets[b.id] ?? b);
    const added = Object.values(this.overlay.budgets).filter(
      (b): b is Budget => !!b && !this.data.budgets.some((x) => x.id === b.id),
    );
    return [...base, ...added];
  }

  // ------------------------------------------------------------------ reference data
  async listClients(opts?: { includeArchived?: boolean }) {
    return this.data.clients.filter((c) => opts?.includeArchived || !c.archivedAt);
  }
  async listConnections(clientId?: string | null) {
    return this.data.connections.filter((c) => !clientId || c.clientId === clientId);
  }
  private inClient<T extends { clientId: string }>(rows: readonly T[], clientId?: string | null) {
    return rows.filter((r) => !clientId || r.clientId === clientId);
  }
  async listGraphConnections(clientId?: string | null) {
    return this.inClient(this.data.graphConnections, clientId);
  }
  async directoryReadNumbers(connectionId: string) {
    return latestNumbers(
      this.data.syncJobs
        .filter((j) => j.connectionId === connectionId && j.finishedAt)
        .sort((a, b) => b.finishedAt!.localeCompare(a.finishedAt!))
        .map((j) => ({
          id: j.id,
          finishedAt: j.finishedAt!,
          capabilityResults: j.capabilityResults,
          returned: new Map(
            Object.entries(j.capabilityResults).flatMap(([k, r]) =>
              r.count === undefined ? [] : [[k, r.count] as const],
            ),
          ),
        })),
    );
  }
  async directoryCounts(clientId?: string | null) {
    return demoDirectoryCounts(
      this.inClient(this.data.graphConnections, clientId),
      this.data.directoryObjects,
    );
  }
  async listCredentialAlerts(clientId?: string | null) {
    return demoCredentialAlerts(
      this.inClient(this.data.directoryObjects, clientId),
      Date.now(),
      this.data.organization.settings.credential_alert_days,
    );
  }
  async searchDirectory(q: DirectoryQuery) {
    if (!this.data.graphConnections.some((c) => c.id === q.connectionId)) return null;
    const rows = demoDirectorySearch(
      this.data.directoryObjects,
      q,
      Date.now(),
      this.data.organization.settings.credential_alert_days,
    );
    return paginate(rows, q.page, q.pageSize);
  }
  async directoryNames(clientId: string, objectIds: readonly string[]) {
    return demoDirectoryNames(this.data.directoryObjects, clientId, objectIds);
  }
  async getDirectoryObject(connectionId: string, type: DirectoryObjectType, objectId: string) {
    return (
      this.data.directoryObjects.find(
        (o) =>
          o.connectionId === connectionId &&
          o.type === type &&
          o.objectId === objectId.toLowerCase(),
      ) ?? null
    );
  }
  async searchApplications(search: string, limit = 8) {
    return demoApplicationSearch(this.data, search, limit);
  }
  async directoryRelations<K extends RelationKind>(q: RelationQuery<K>) {
    if (!this.data.graphConnections.some((c) => c.id === q.connectionId)) return null;
    return paginate(demoRelations(this.data, q), q.page, q.pageSize);
  }
  async azureIdentities(clientId: string, resourceIds: readonly string[]) {
    return demoAzureIdentities(this.data.directoryObjects, clientId, resourceIds);
  }
  async directoryChecks(clientId?: string | null) {
    return demoChecks(
      this.data,
      this.inClient(this.data.graphConnections, clientId),
      Date.now(),
      this.data.organization.settings.credential_alert_days,
    );
  }
  async expiredApplications(q: { clientId?: string | null; page: number; pageSize: number }) {
    const rows = this.inClient(this.data.graphConnections, q.clientId).flatMap((c) =>
      APPLICATION_LISTS.flatMap((type) =>
        demoDirectorySearch(
          this.data.directoryObjects,
          { connectionId: c.id, type, filter: "expired" },
          Date.now(),
        ),
      ),
    );
    return paginate(rows, q.page, q.pageSize);
  }
  async directoryFindings(q: DirectoryFindingQuery) {
    const rows = demoFindings(
      this.data,
      q,
      Date.now(),
      this.data.organization.settings.credential_alert_days,
    );
    return paginate(rows, q.page, q.pageSize);
  }
  async listDirectoryChanges(q: DirectoryChangeQuery) {
    return paginate(demoDirectoryChanges(this.data.directoryChanges, q), q.page, q.pageSize);
  }
  async listSubscriptions(clientId?: string | null) {
    return this.data.subscriptions.filter((s) => !clientId || s.clientId === clientId);
  }
  async listEnvironments() {
    return [...this.data.environments].sort((a, b) => a.sortOrder - b.sortOrder);
  }
  async listProjects(clientId?: string | null) {
    return this.data.projects.filter((p) => !clientId || p.clientId === clientId);
  }

  // ------------------------------------------------------------------ inventory
  async listResources(q: ResourceQuery): Promise<Page<Resource>> {
    const search = norm(sanitizeSearch(q.search));
    const inSet = (values: readonly string[] | undefined, v: string | null) =>
      !values?.length || values.includes(v ?? UNASSIGNED);
    const ids = q.ids ? new Set(q.ids.slice(0, 500)) : null;
    const keys = q.externalKeys
      ? new Set(q.externalKeys.slice(0, 100).map((k) => k.toLowerCase()))
      : null;
    let rows = this.allResources().filter((r) => {
      if (ids && !ids.has(r.id)) return false;
      if (keys && !keys.has(r.externalId.toLowerCase())) return false;
      if (!q.includeDeleted && r.deletedAt) return false;
      if (q.clientId && r.clientId !== q.clientId) return false;
      if (q.subscriptionId && r.subscriptionId !== q.subscriptionId) return false;
      if (q.categories?.length && !q.categories.includes(r.category)) return false;
      if (q.providerTypes?.length && !q.providerTypes.includes(r.providerType)) return false;
      if (q.regions?.length && !q.regions.includes(r.region ?? "(none)")) return false;
      if (q.resourceGroups?.length && !q.resourceGroups.includes(norm(r.resourceGroup) || "(none)"))
        return false;
      if (q.healthStates?.length && !q.healthStates.includes(r.healthState)) return false;
      if (q.healthReported && r.healthCheckedAt == null) return false;
      if (!inSet(q.environmentIds, r.environmentId)) return false;
      if (!inSet(q.projectIds, r.projectId)) return false;
      if (q.tag?.key) {
        const key = Object.keys(r.tags).find((k) => k.toLowerCase() === q.tag!.key.toLowerCase());
        if (!key) return false;
        if (q.tag.value && norm(r.tags[key]) !== norm(q.tag.value)) return false;
      }
      if (search) {
        // Same columns as LiveRepository; each is matched on its own (ILIKE semantics).
        const fields = [r.name, r.resourceGroup, r.providerType, r.region, r.sku];
        if (!fields.some((f) => norm(f).includes(search))) return false;
      }
      return true;
    });
    const sort = q.sort ?? { field: "name", direction: "asc" };
    const dir = sort.direction === "asc" ? 1 : -1;
    rows = rows.sort((a, b) => {
      const av = String(a[sort.field] ?? "");
      const bv = String(b[sort.field] ?? "");
      return (
        av.localeCompare(bv, undefined, { sensitivity: "base", numeric: true }) * dir ||
        a.id.localeCompare(b.id)
      );
    });
    return paginate(rows, q.page, q.pageSize);
  }

  async getResource(id: string) {
    return this.resourcesById.has(id) ? this.resource(id) : null;
  }

  async resourceFacets(clientId?: string | null, refine: FacetRefinement = {}): Promise<Facet[]> {
    const counts = new Map<string, Facet>();
    const add = (facet: Facet["facet"], value: string) => {
      const k = `${facet}\u0000${value}`;
      const f = counts.get(k) ?? { facet, value, count: 0 };
      f.count++;
      counts.set(k, f);
    };
    for (const r of this.allResources()) {
      if (r.deletedAt || (clientId && r.clientId !== clientId)) continue;
      if (refine.subscriptionId && r.subscriptionId !== refine.subscriptionId) continue;
      if (refine.projectId && r.projectId !== refine.projectId) continue;
      if (refine.environmentId && r.environmentId !== refine.environmentId) continue;
      add("category", r.category);
      add("region", r.region ?? "(none)");
      add("provider_type", r.providerType);
      add("health_state", r.healthState);
      add("resource_group", norm(r.resourceGroup) || "(none)");
    }
    return [...counts.values()];
  }

  async getTopology(scope: { clientId: string; subscriptionId?: string | null }) {
    const resources = this.allResources().filter(
      (r) =>
        !r.deletedAt &&
        r.clientId === scope.clientId &&
        (!scope.subscriptionId || r.subscriptionId === scope.subscriptionId),
    );
    const ids = new Set(resources.map((r) => r.id));
    const relationships = this.data.relationships.filter(
      (x) => ids.has(x.sourceId) && ids.has(x.targetId),
    );
    return { resources, relationships };
  }

  async listRelationshipsFor(resourceId: string) {
    const relationships = this.data.relationships.filter(
      (x) => x.sourceId === resourceId || x.targetId === resourceId,
    );
    const relatedIds = new Set(relationships.flatMap((x) => [x.sourceId, x.targetId]));
    relatedIds.delete(resourceId);
    return { relationships, related: [...relatedIds].map((id) => this.resource(id)) };
  }

  // ------------------------------------------------------------------ costs & budgets
  async costSummary(q: Parameters<EstateRepository["costSummary"]>[0]) {
    return summarizeCosts(this.data.costs, this.costContext(), q);
  }

  async resourceDailyCosts(resourceId: string, from: string, to: string) {
    const byDay = new Map<string, { amount: number; currency: string }>();
    for (const c of this.data.costs) {
      if (c.resourceId !== resourceId || c.usageDate < from || c.usageDate > to) continue;
      const k = `${c.usageDate}|${c.currency}`;
      const prev = byDay.get(k);
      byDay.set(k, { amount: (prev?.amount ?? 0) + c.cost, currency: c.currency });
    }
    return [...byDay.entries()]
      .map(([k, v]) => ({
        key: k.split("|")[0]!,
        label: null,
        currency: v.currency,
        amount: v.amount,
        resourceCount: 1,
      }))
      .sort((a, b) => a.key.localeCompare(b.key));
  }

  async listBudgets(clientId?: string | null) {
    return this.budgets().filter((b) => !clientId || b.clientId === clientId);
  }

  async listBudgetAlerts(budgetId?: string | null) {
    return this.data.budgetAlerts
      .filter((a) => !budgetId || a.budgetId === budgetId)
      .sort((a, b) => b.triggeredAt.localeCompare(a.triggeredAt));
  }

  async saveBudget(input: BudgetInput): Promise<Budget> {
    const existing = input.id ? this.budgets().find((b) => b.id === input.id) : undefined;
    const budget: Budget = {
      ...input,
      id: input.id ?? crypto.randomUUID(),
      createdAt: existing?.createdAt ?? this.now(),
    };
    this.persist((o) => {
      o.budgets[budget.id] = budget;
      o.audit.unshift(
        this.audit(
          existing ? "budget.updated" : "budget.created",
          "budget",
          budget.id,
          budget.clientId,
          { name: budget.name, amount: budget.amount, thresholds: budget.thresholds },
        ),
      );
    });
    return budget;
  }

  async deleteBudget(id: string) {
    const b = this.budgets().find((x) => x.id === id);
    this.persist((o) => {
      o.budgets[id] = null;
      o.audit.unshift(
        this.audit("budget.deleted", "budget", id, b?.clientId ?? null, { name: b?.name }),
      );
    });
  }

  // ------------------------------------------------------------------ security
  async listFindings(q: FindingQuery) {
    return this.data.findings
      .map((f) => this.finding(f))
      .filter(
        (f) =>
          (!q.clientId || f.clientId === q.clientId) &&
          (!q.resourceId || f.resourceId === q.resourceId) &&
          (!q.statuses?.length || q.statuses.includes(f.status)) &&
          (!q.severities?.length || (f.severity !== null && q.severities.includes(f.severity))) &&
          (!q.sources?.length || q.sources.includes(f.source)) &&
          inView(f, q.view ?? "current"),
      );
  }

  async listSecureScores(clientId: string | null) {
    return this.data.secureScores.filter((s) => !clientId || s.clientId === clientId);
  }

  async getFindingHistory(findingId: string) {
    return [
      ...(this.data.findingHistory[findingId] ?? []),
      ...(this.overlay.findingHistory[findingId] ?? []),
    ].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async updateFinding(findingId: string, update: FindingUpdate) {
    const current = this.data.findings.find((f) => f.id === findingId);
    if (!current) throw new Error("Finding not found");
    const before = this.finding(current);
    const now = this.now();
    this.persist((o) => {
      const patch = { ...(o.findings[findingId] ?? {}) };
      const history = o.findingHistory[findingId] ?? [];
      if (update.status && update.status !== before.status) {
        patch.status = update.status;
        patch.resolvedAt = update.status === "resolved" ? now : null;
        history.push({
          id: crypto.randomUUID(),
          eventType:
            before.status === "resolved" && ACTIVE_FINDING.has(update.status)
              ? "reopened"
              : "status_changed",
          fromStatus: before.status,
          toStatus: update.status,
          note: update.note ?? null,
          actorLabel: this.actor(),
          createdAt: now,
        });
        o.audit.unshift(
          this.audit("finding.status_changed", "security_finding", findingId, current.clientId, {
            from: before.status,
            to: update.status,
          }),
        );
      } else if (update.note) {
        history.push({
          id: crypto.randomUUID(),
          eventType: "note",
          fromStatus: null,
          toStatus: null,
          note: update.note,
          actorLabel: this.actor(),
          createdAt: now,
        });
      }
      if (update.assignedTo !== undefined) {
        patch.assignedTo = update.assignedTo;
        const who =
          this.data.members.find((m) => m.userId === update.assignedTo)?.fullName ?? "nobody";
        history.push({
          id: crypto.randomUUID(),
          eventType: "assigned",
          fromStatus: null,
          toStatus: null,
          note: `Assigned to ${who}`,
          actorLabel: this.actor(),
          createdAt: now,
        });
      }
      o.findings[findingId] = patch;
      o.findingHistory[findingId] = history;
    });
  }

  // ------------------------------------------------------------------ recommendations
  async listRecommendations(q: RecommendationQuery) {
    return this.data.recommendations
      .map((r) => this.recommendation(r))
      .filter(
        (r) =>
          (!q.clientId || r.clientId === q.clientId) &&
          (!q.resourceId || r.resourceId === q.resourceId) &&
          (!q.statuses?.length || q.statuses.includes(r.status)) &&
          (!q.categories?.length || (r.category !== null && q.categories.includes(r.category))) &&
          (!q.impacts?.length || (r.impact !== null && q.impacts.includes(r.impact))) &&
          (!q.providerIdentity || r.providerIdentity === q.providerIdentity) &&
          inView(r, q.view ?? (q.providerIdentity ? "all" : "current")),
      );
  }

  async getRecommendationHistory(id: string) {
    return [
      ...(this.data.recommendationHistory[id] ?? []),
      ...(this.overlay.recommendationHistory[id] ?? []),
    ].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async updateRecommendation(id: string, update: RecommendationUpdate) {
    const current = this.data.recommendations.find((r) => r.id === id);
    if (!current) throw new Error("Recommendation not found");
    const before = this.recommendation(current);
    const now = this.now();
    this.persist((o) => {
      const patch = { ...(o.recommendations[id] ?? {}) };
      const history = o.recommendationHistory[id] ?? [];
      if (update.status && update.status !== before.status) {
        patch.status = update.status;
        history.push({
          id: crypto.randomUUID(),
          eventType: "status_changed",
          fromStatus: before.status,
          toStatus: update.status,
          note: update.note ?? null,
          actorLabel: this.actor(),
          createdAt: now,
        });
        o.audit.unshift(
          this.audit("recommendation.status_changed", "recommendation", id, current.clientId, {
            from: before.status,
            to: update.status,
          }),
        );
      } else if (update.note) {
        history.push({
          id: crypto.randomUUID(),
          eventType: "note",
          fromStatus: null,
          toStatus: null,
          note: update.note,
          actorLabel: this.actor(),
          createdAt: now,
        });
      }
      if (update.assignedTo !== undefined) patch.assignedTo = update.assignedTo;
      o.recommendations[id] = patch;
      o.recommendationHistory[id] = history;
    });
  }

  // ------------------------------------------------------------------ monitoring
  async getMetrics(q: MetricQuery) {
    return this.data.metrics.filter(
      (m) =>
        m.resourceId === q.resourceId &&
        q.metrics.includes(m.metric) &&
        m.granularity === q.granularity &&
        m.t >= q.from &&
        m.t <= q.to,
    );
  }

  async latestMetricTimes(clientId?: string | null) {
    const out = new Map<string, string>();
    for (const m of this.data.metrics) {
      if (clientId && this.resourcesById.get(m.resourceId)?.clientId !== clientId) continue;
      const prev = out.get(m.resourceId);
      if (!prev || m.t > prev) out.set(m.resourceId, m.t);
    }
    return out;
  }

  async listHealthEvents(q: HealthEventQuery) {
    return this.data.healthEvents
      .filter(
        (h) =>
          (!q.clientId || h.clientId === q.clientId) &&
          (!q.resourceId || h.resourceId === q.resourceId) &&
          (!q.activeOnly ||
            (!h.resolvedAt && !(h.source === "service_health" && h.healthState === "available"))),
      )
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .slice(0, q.limit);
  }

  // ------------------------------------------------------------------ C2–C6 records
  async listProviderRecords(q: ProviderRecordQuery): Promise<ProviderRecord[]> {
    const key = q.resourceKey?.toLowerCase() ?? null;
    return this.data.providerRecords
      .filter(
        (r) =>
          q.sources.includes(r.source) &&
          (!q.clientId || r.clientId === q.clientId) &&
          (!q.subscriptionId || r.subscriptionId === q.subscriptionId) &&
          (!key || r.resourceKey === key) &&
          inRecordView(r.notReturnedSince, q.view) &&
          (!q.from || (r.providerTime !== null && r.providerTime.slice(0, 10) >= q.from)) &&
          (!q.to || (r.providerTime !== null && r.providerTime.slice(0, 10) <= q.to)),
      )
      .sort((a, b) => byTimeDesc(a.providerTime, b.providerTime) || a.id.localeCompare(b.id));
  }

  async listCostForecast(clientId: string | null) {
    return this.data.forecast.filter((f) => !clientId || f.clientId === clientId);
  }

  private alert(a: MonitorAlert): MonitorAlert {
    const o = this.overlay.alerts?.[a.id];
    return o ? { ...a, ...o } : a;
  }

  async listMonitorAlerts(q: AlertQuery) {
    const key = q.resourceKey?.toLowerCase() ?? null;
    return this.data.monitorAlerts
      .map((a) => this.alert(a))
      .filter(
        (a) =>
          (!q.clientId || a.clientId === q.clientId) &&
          (!key || a.targetResourceKey === key) &&
          (!q.statuses?.length || q.statuses.includes(a.status)) &&
          inRecordView(a.notReturnedSince, q.view),
      )
      .sort((a, b) => byTimeDesc(a.startedAt, b.startedAt) || a.id.localeCompare(b.id));
  }

  async getMonitorAlertHistory(alertId: string) {
    return [
      ...(this.data.alertHistory[alertId] ?? []),
      ...(this.overlay.alertHistory?.[alertId] ?? []),
    ].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async updateMonitorAlert(alertId: string, update: AlertUpdate) {
    const current = this.data.monitorAlerts.find((a) => a.id === alertId);
    if (!current) throw new Error("Alert not found");
    const before = this.alert(current);
    const now = this.now();
    this.persist((o) => {
      o.alerts ??= {};
      o.alertHistory ??= {};
      const patch = { ...(o.alerts[alertId] ?? {}) };
      const history = o.alertHistory[alertId] ?? [];
      if (update.status && update.status !== before.status) {
        patch.status = update.status;
        patch.statusChangedAt = now;
        history.push({
          id: crypto.randomUUID(),
          eventType: "status_changed",
          fromStatus: before.status,
          toStatus: update.status,
          note: update.note ?? null,
          actorLabel: this.actor(),
          createdAt: now,
        });
        o.audit.unshift(
          this.audit("monitor_alert.status_changed", "monitor_alert", alertId, current.clientId, {
            from: before.status,
            to: update.status,
          }),
        );
      } else if (update.note) {
        history.push({
          id: crypto.randomUUID(),
          eventType: "note",
          fromStatus: null,
          toStatus: null,
          note: update.note,
          actorLabel: this.actor(),
          createdAt: now,
        });
      }
      if (update.assignedTo !== undefined) {
        patch.assignedTo = update.assignedTo;
        const who =
          this.data.members.find((m) => m.userId === update.assignedTo)?.fullName ?? "nobody";
        history.push({
          id: crypto.randomUUID(),
          eventType: "assigned",
          fromStatus: null,
          toStatus: null,
          note: `Assigned to ${who}`,
          actorLabel: this.actor(),
          createdAt: now,
        });
      }
      o.alerts[alertId] = patch;
      o.alertHistory[alertId] = history;
    });
  }

  async listActivityLog(q: ActivityQuery) {
    const search = norm(sanitizeSearch(q.search));
    const rows = this.data.activityLog
      .filter(
        (e) =>
          (!q.clientId || e.clientId === q.clientId) &&
          (!q.resourceId || e.resourceId === q.resourceId) &&
          (!q.subscriptionId || e.subscriptionId === q.subscriptionId) &&
          (!q.from || e.eventTime.slice(0, 10) >= q.from) &&
          (!q.to || e.eventTime.slice(0, 10) <= q.to) &&
          (!search ||
            norm(
              `${e.operationName} ${e.caller ?? ""} ${e.resourceExternalId ?? ""} ${e.correlationId ?? ""}`,
            ).includes(search)),
      )
      .sort((a, b) => b.eventTime.localeCompare(a.eventTime) || a.id.localeCompare(b.id));
    return paginate(rows, q.page, q.pageSize);
  }

  // ------------------------------------------------------------------ changes
  async listChanges(q: ChangeQuery) {
    const search = norm(sanitizeSearch(q.search));
    const rows = this.data.changes.filter(
      (c) =>
        (!q.clientId || c.clientId === q.clientId) &&
        (!q.resourceId || c.resourceId === q.resourceId) &&
        inScope(c.resourceId ? this.resourcesById.get(c.resourceId) : undefined, q.scope) &&
        (!q.changeTypes?.length || q.changeTypes.includes(c.changeType)) &&
        (!q.from || c.detectedAt.slice(0, 10) >= q.from) &&
        (!q.to || c.detectedAt.slice(0, 10) <= q.to) &&
        (!search || norm(`${c.resourceName} ${c.summary} ${c.actor ?? ""}`).includes(search)),
    );
    return paginate(rows, q.page, q.pageSize);
  }

  // ------------------------------------------------------------------ synchronization
  async listSyncJobs(q: SyncJobQuery) {
    const rows = this.data.syncJobs
      .filter(
        (j) =>
          (!q.clientId || j.clientId === q.clientId) &&
          (!q.connectionId || j.connectionId === q.connectionId) &&
          (!q.statuses?.length || q.statuses.includes(j.status)) &&
          (!q.kinds?.length || q.kinds.includes(j.kind)),
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const names = new Map(
      [...this.data.connections, ...this.data.graphConnections].map((c) => [c.id, c.displayName]),
    );
    const { field, direction } = q.sort ?? { field: "createdAt", direction: "desc" };
    return paginate(
      sortedBy(
        rows,
        (j) => (field === "connection" ? (names.get(j.connectionId) ?? "") : j[field]),
        direction,
      ),
      q.page,
      q.pageSize ?? 25,
    );
  }

  /** The same rules as connection_sync_states, over the in-memory jobs. */
  async getSyncStates(clientId?: string | null): Promise<SyncStateOverview> {
    return syncStatesOf(
      this.inClient([...this.data.connections, ...this.data.graphConnections], clientId).map(
        (c) => c.id,
      ),
      this.data.syncJobs,
    );
  }

  async requestSync(): Promise<string> {
    throw new DemoActionUnavailableError("Starting a synchronization");
  }
  async chooseSubscriptions(): Promise<void> {
    throw new DemoActionUnavailableError("Changing monitored subscriptions");
  }

  // ------------------------------------------------------------------ governance & classification
  async listPolicies() {
    return this.data.policies;
  }
  async savePolicy(): Promise<void> {
    throw new DemoActionUnavailableError("Editing governance policies");
  }
  async listClassificationRules() {
    return this.data.classificationRules;
  }
  async saveClassificationRule(): Promise<void> {
    throw new DemoActionUnavailableError("Editing classification rules");
  }
  async deleteClassificationRule(): Promise<void> {
    throw new DemoActionUnavailableError("Deleting classification rules");
  }
  async applyClassification(): Promise<number> {
    throw new DemoActionUnavailableError("Re-applying classification rules");
  }

  async setResourceClassification(
    resourceId: string,
    patch: { projectId?: string | null; environmentId?: string | null },
  ) {
    const r = this.resourcesById.get(resourceId);
    if (!r) throw new Error("Resource not found");
    if (
      patch.projectId &&
      this.data.projects.find((p) => p.id === patch.projectId)?.clientId !== r.clientId
    ) {
      throw new Error("The project belongs to a different client.");
    }
    this.persist((o) => {
      const cur = { ...(o.classification[resourceId] ?? {}) };
      if (patch.projectId !== undefined) {
        cur.projectId = patch.projectId;
        cur.projectSource = patch.projectId ? "manual" : "none";
      }
      if (patch.environmentId !== undefined) {
        cur.environmentId = patch.environmentId;
        cur.environmentSource = patch.environmentId ? "manual" : "none";
      }
      o.classification[resourceId] = cur;
      o.audit.unshift(
        this.audit("resource.classified", "resource", resourceId, r.clientId, { ...patch }),
      );
    });
  }

  // ------------------------------------------------------------------ clients & projects
  async saveClient(): Promise<never> {
    throw new DemoActionUnavailableError("Creating or editing clients");
  }
  async archiveClient(): Promise<void> {
    throw new DemoActionUnavailableError("Archiving clients");
  }
  async saveProject(): Promise<never> {
    throw new DemoActionUnavailableError("Creating or editing projects");
  }

  // ------------------------------------------------------------------ notifications
  async listNotifications(q: NotificationQuery = {}): Promise<Page<AppNotification>> {
    const rows = this.data.notifications
      .map((n) =>
        this.overlay.notificationsRead[n.id] && !n.readAt
          ? { ...n, readAt: this.overlay.notificationsRead[n.id]! }
          : n,
      )
      .filter(
        (n) =>
          (!q.unreadOnly || !n.readAt) &&
          (!q.categories?.length || q.categories.includes(n.category)),
      );
    return paginate(rows, q.page, q.pageSize ?? 25);
  }

  async markNotificationsRead(ids: readonly string[] | "all") {
    const now = this.now();
    const targets = ids === "all" ? this.data.notifications.map((n) => n.id) : ids;
    this.persist((o) => {
      for (const id of targets) o.notificationsRead[id] ??= now;
    });
  }

  async getNotificationPreferences() {
    return this.overlay.preferences ?? this.data.notificationPreferences;
  }

  async saveNotificationPreferences(prefs: readonly NotificationPreference[]) {
    this.persist((o) => {
      o.preferences = [...prefs];
    });
  }

  // ------------------------------------------------------------------ audit & reports
  async listAuditLogs(q: AuditQuery) {
    const rows = [...this.overlay.audit, ...this.data.auditLogs].filter(
      (a) => (!q.clientId || a.clientId === q.clientId) && (!q.action || a.action === q.action),
    );
    return paginate(rows, q.page, q.pageSize);
  }

  // ------------------------------------------------------------------ saved views
  async listSavedViews(page: SavedViewPage) {
    return this.overlay.savedViews
      .filter((v) => v.page === page)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async createSavedView(input: { page: SavedViewPage; name: string; state: unknown }) {
    const view: SavedView = { ...input, id: crypto.randomUUID(), createdAt: this.now() };
    this.persist((o) => {
      o.savedViews = [...o.savedViews, view];
    });
    return view;
  }

  async updateSavedView(id: string, patch: { name?: string; state?: unknown }) {
    if (!this.overlay.savedViews.some((v) => v.id === id))
      throw new Error("This saved view no longer exists.");
    this.persist((o) => {
      o.savedViews = o.savedViews.map((v) =>
        v.id === id
          ? {
              ...v,
              ...(patch.name !== undefined ? { name: patch.name } : {}),
              ...(patch.state !== undefined ? { state: patch.state } : {}),
            }
          : v,
      );
    });
  }

  async deleteSavedView(id: string) {
    if (!this.overlay.savedViews.some((v) => v.id === id))
      throw new Error("This saved view no longer exists.");
    this.persist((o) => {
      o.savedViews = o.savedViews.filter((v) => v.id !== id);
    });
  }

  async listReports(q: ReportQuery = {}) {
    const names = new Map(
      (await this.listClients({ includeArchived: true })).map((c) => [c.id, c.name]),
    );
    const { field, direction } = q.sort ?? { field: "generatedAt", direction: "desc" };
    return paginate(
      sortedBy(
        [...this.overlay.reports, ...this.data.reports],
        (r) =>
          field === "client"
            ? r.clientId
              ? (names.get(r.clientId) ?? "")
              : "\uffff"
            : r[field === "period" ? "dateFrom" : field],
        direction,
      ),
      q.page,
      q.pageSize ?? 25,
    );
  }

  async recordReport(entry: Parameters<EstateRepository["recordReport"]>[0]) {
    const { scope, ...rest } = entry;
    const report: ReportLogEntry = {
      ...rest,
      subscriptionId: scope?.subscriptionId ?? null,
      projectId: scope?.projectId ?? null,
      environmentId: scope?.environmentId ?? null,
      connectionId: scope?.connectionId ?? null,
      id: crypto.randomUUID(),
      generatedAt: this.now(),
      generatedBy: this.actor(),
    };
    this.persist((o) => {
      o.reports.unshift(report);
      o.audit.unshift(
        this.audit("report.generated", "report", report.id, report.clientId, {
          type: report.reportType,
          format: report.format,
          scope: scope ?? {},
        }),
      );
    });
  }

  // ------------------------------------------------------------------ organization
  async listMembers() {
    return this.data.members;
  }
  async listInvitations() {
    return this.data.invitations;
  }
  async updateOrganization(): Promise<void> {
    throw new DemoActionUnavailableError("Changing organization settings");
  }
  async updateMember(): Promise<void> {
    throw new DemoActionUnavailableError("Changing member roles");
  }
  async removeMember(): Promise<void> {
    throw new DemoActionUnavailableError("Removing members");
  }
  async createInvitation(): Promise<never> {
    throw new DemoActionUnavailableError("Inviting members");
  }
  async revokeInvitation(): Promise<void> {
    throw new DemoActionUnavailableError("Revoking invitations");
  }
  async updateProfile(): Promise<void> {
    throw new DemoActionUnavailableError("Editing the profile");
  }
}

import type { ArmResource } from "@/lib/cloud/normalization/azure";
import {
  RG_QUERIES,
  type ActivityEvent,
  type AzureReader,
  type CostQueryRow,
  type MetricSeries,
  type ReadResult,
} from "@/lib/cloud/providers/azure/client";
import type { IncompleteReason, RequestOptions } from "@/lib/cloud/providers/azure/transport";
import { SOURCE_QUERIES } from "@/lib/cloud/providers/azure/sources";
import type { ForecastRow } from "@/lib/cloud/contract";
import { addDays, toISODate } from "@/lib/domain/dates";

/**
 * Scripted Azure reader and ARM fixtures shared by the sync integration tests (B2-W1, B2-W2).
 * Each test points the fixtures at its own subscription id with `setSubscription`, so tests
 * sharing an organization do not observe each other's rows. (Findings were unique per
 * organization until N-01; `client-scoped-dedupe.test.ts` covers one estate in two clients.)
 */

export const TENANT = "abcdef01-2345-4678-9abc-def012345678";
let SUB = "10000000-0000-4000-8000-000000000001";
export function setSubscription(id: string) {
  SUB = id;
}
export const currentSubscription = () => SUB;
export const TODAY = toISODate(new Date());
export const rg = (name: string) => `/subscriptions/${SUB}/resourceGroups/${name}`;
export const vm = (name: string, group = "rg-app"): ArmResource => ({
  id: `${rg(group)}/providers/Microsoft.Compute/virtualMachines/${name}`,
  name,
  type: "Microsoft.Compute/virtualMachines",
  location: "westeurope",
  resourceGroup: group,
  subscriptionId: SUB,
  tags: {},
  properties: { provisioningState: "Succeeded" },
});
export const sqlServer = (): ArmResource => ({
  id: `${rg("rg-data")}/providers/Microsoft.Sql/servers/sql1`,
  name: "sql1",
  type: "Microsoft.Sql/servers",
  location: "westeurope",
  resourceGroup: "rg-data",
  subscriptionId: SUB,
  tags: {},
  properties: {},
});
export const sqlDb = (): ArmResource => ({
  ...sqlServer(),
  id: `${sqlServer().id}/databases/db1`,
  name: "sql1/db1",
  type: "Microsoft.Sql/servers/databases",
});
export const availability = (d: ArmResource, state = "Available") => ({
  id: `${d.id}/providers/Microsoft.ResourceHealth/availabilityStatuses/current`,
  properties: { availabilityState: state },
});
/** A row of the Healthy/NotApplicable assessment query for `assessment(d, n)` (F-12). */
export const closedAssessment = (d: ArmResource, n: string, code = "Healthy") => ({
  id: `${d.id}/providers/Microsoft.Security/assessments/${n}`,
  code,
});
export const assessment = (d: ArmResource, n: string) => ({
  id: `${d.id}/providers/Microsoft.Security/assessments/${n}`,
  properties: {
    displayName: `Defender ${n}`,
    metadata: { severity: "High" },
    resourceDetails: { Id: d.id },
  },
});
export const advice = (d: ArmResource, n: string) => ({
  id: `${d.id}/providers/Microsoft.Advisor/recommendations/${n}`,
  properties: {
    category: "HighAvailability",
    impact: "Medium",
    shortDescription: { problem: `Advisor ${n}`, solution: "Do it" },
    resourceMetadata: { resourceId: d.id },
  },
});

export class ScriptedReader implements AzureReader {
  requestCount = 0;
  /** The Entra tenant the subscriptions report (the connection's tenant). */
  tenantId = TENANT;
  /** What Resource Graph returns for the inventory query. */
  graph: ArmResource[] = [];
  graphReason: IncompleteReason | null = null;
  /** Thrown by the inventory query instead of answering (a failed inventory read). */
  graphError: Error | null = null;
  /** What ARM lists per resource group (null = group not found; Error = thrown). */
  arm = new Map<string, ArmResource[] | null | Error>();
  health: unknown[] | null = null;
  healthReason: IncompleteReason | null = null;
  defender: unknown[] | Error = [];
  defenderReason: IncompleteReason | null = null;
  /** Rows of the Healthy/NotApplicable assessment query (F-12), or an Error. */
  defenderClosed: unknown[] | Error = [];
  defenderClosedReason: IncompleteReason | null = null;
  /** Secure Score rows (`securityresources`: id, type, name, subscriptionId, properties). */
  secureScores: unknown[] | Error = [];
  secureScoresReason: IncompleteReason | null = null;
  /** Advisor rows, or an Error thrown instead of answering (a failed read). */
  advisor: unknown[] | Error = [];
  advisorReason: IncompleteReason | null = null;
  /** Rows of the Service Health query (F-14); an Error is thrown. */
  serviceHealth: unknown[] | Error = [];
  serviceHealthReason: IncompleteReason | null = null;
  costs: CostQueryRow[] | Error = [];
  activity: ReadResult<ActivityEvent> = { rows: [], complete: true };
  activityWindows: string[] = [];
  metricError: string | null = null;
  metricCalls = new Set<string>();

  /** Further subscriptions discovered besides the current one (cost tests). */
  extraSubscriptions: string[] = [];
  /** Azure's `state` per subscription id (C1-14); "Enabled" when not set. */
  subscriptionStates = new Map<string, string>();
  /** Subscriptions subscription discovery no longer returns (access removed, moved). */
  hiddenSubscriptions = new Set<string>();
  /**
   * C1-14: Resource Graph answers only for the subscriptions in the request, like Azure. Off by
   * default so earlier tests keep their fixtures. An empty request then returns no rows.
   */
  scopeFilter = false;
  /** Every Resource Graph request: [query, subscriptions]. */
  graphCalls: [string, string[]][] = [];
  /** Per-subscription cost answers; falls back to `costs`. */
  costsBySub = new Map<string, CostQueryRow[] | Error>();
  /** Every cost window requested: [subscription, from, to]. */
  costWindows: [string, string, string][] = [];
  /** C2–C6 Resource Graph sources by `SOURCE_QUERIES` key (rows, or an Error thrown). */
  sources = new Map<keyof typeof SOURCE_QUERIES, unknown[] | Error>();
  sourceReasons = new Map<keyof typeof SOURCE_QUERIES, IncompleteReason>();
  /** C2–C6 ARM lists by lower-cased path (rows, or an Error thrown); unlisted → empty. */
  armLists = new Map<string, unknown[] | Error>();
  armListCalls: string[] = [];
  /** Forecast rows per subscription (falls back to `forecast`); an Error is thrown. */
  forecast: ForecastRow[] | Error = [];
  forecastBySub = new Map<string, ForecastRow[] | Error>();
  forecastWindows: [string, string, string][] = [];

  async listSubscriptions() {
    this.requestCount++;
    return [SUB, ...this.extraSubscriptions]
      .map((id, i) => ({
        subscriptionId: id,
        displayName: i === 0 ? "Sub" : `Sub ${i + 1}`,
        state: this.subscriptionStates.get(id) ?? "Enabled",
        offerType: null,
        tenantId: this.tenantId,
      }))
      .filter((s) => !this.hiddenSubscriptions.has(s.subscriptionId));
  }

  async resourceGraph<T>(
    query: string,
    subs: readonly string[] = [],
    _maxRows?: number,
    _maxPages?: number,
    _opts?: RequestOptions,
  ): Promise<ReadResult<T>> {
    this.requestCount++;
    this.graphCalls.push([query, [...subs]]);
    const inScope = (row: unknown) => {
      if (!this.scopeFilter) return true;
      const id = (row as { id?: unknown }).id;
      return (
        typeof id === "string" &&
        subs.some((s) => id.toLowerCase().startsWith(`/subscriptions/${s.toLowerCase()}/`))
      );
    };
    const pick = (rows: unknown[], reason: IncompleteReason | null): ReadResult<T> => {
      const scoped = rows.filter(inScope) as T[];
      return reason ? { rows: scoped, complete: false, reason } : { rows: scoped, complete: true };
    };
    if (query === RG_QUERIES.resources) {
      if (this.graphError) throw this.graphError;
      return pick(this.graph, this.graphReason);
    }
    if (query === RG_QUERIES.health)
      return pick(
        this.health ??
          this.graph
            .filter((d) => d.type === "Microsoft.Compute/virtualMachines")
            .map((d) => availability(d)),
        this.healthReason,
      );
    if (query === RG_QUERIES.secureScores) {
      if (this.secureScores instanceof Error) throw this.secureScores;
      return pick(this.secureScores, this.secureScoresReason);
    }
    if (query === RG_QUERIES.serviceHealth) {
      if (this.serviceHealth instanceof Error) throw this.serviceHealth;
      return pick(this.serviceHealth, this.serviceHealthReason);
    }
    if (query === RG_QUERIES.defender) {
      if (this.defender instanceof Error) throw this.defender;
      return pick(this.defender, this.defenderReason);
    }
    if (query === RG_QUERIES.defenderClosed) {
      if (this.defenderClosed instanceof Error) throw this.defenderClosed;
      return pick(this.defenderClosed, this.defenderClosedReason);
    }
    const source = (Object.keys(SOURCE_QUERIES) as (keyof typeof SOURCE_QUERIES)[]).find(
      (k) => SOURCE_QUERIES[k] === query,
    );
    if (source) {
      const rows = this.sources.get(source) ?? [];
      if (rows instanceof Error) throw rows;
      return pick(rows, this.sourceReasons.get(source) ?? null);
    }
    if (this.advisor instanceof Error) throw this.advisor;
    return pick(this.advisor, this.advisorReason);
  }

  async armList<T>(path: string): Promise<ReadResult<T>> {
    this.requestCount++;
    this.armListCalls.push(path.toLowerCase());
    const rows = this.armLists.get(path.toLowerCase()) ?? [];
    if (rows instanceof Error) throw rows;
    return { rows: rows as T[], complete: true };
  }

  async costForecast(sub: string, from: string, to: string): Promise<ForecastRow[]> {
    this.requestCount++;
    this.forecastWindows.push([sub, from, to]);
    const answer = this.forecastBySub.get(sub) ?? this.forecast;
    if (answer instanceof Error) throw answer;
    return answer;
  }

  /**
   * Configuration evidence by lower-cased ARM path (without query): an object or array is
   * returned, an Error thrown. An unlisted path that is a resource Resource Graph returns
   * answers with that document (ARM and Resource Graph agree unless a test says otherwise,
   * CX-R2-01); other unlisted paths answer like an empty configuration.
   */
  config = new Map<string, unknown>();
  configCalls: string[] = [];

  async armGet<T>(path: string, _apiVersion?: string, _opts?: RequestOptions): Promise<T> {
    this.requestCount++;
    this.configCalls.push(path.toLowerCase());
    const v = this.config.get(path.toLowerCase());
    if (v instanceof Error) throw v;
    if (v !== undefined) return v as T;
    const doc = this.graph.find((d) => d.id.toLowerCase() === path.toLowerCase());
    return (doc ? structuredClone(doc) : { properties: {} }) as T;
  }

  async resourceGroupResourceIds(_sub: string, group: string) {
    this.requestCount++;
    const listed = this.arm.has(group.toLowerCase())
      ? this.arm.get(group.toLowerCase())!
      : this.graph.filter((d) => d.resourceGroup?.toLowerCase() === group.toLowerCase());
    if (listed instanceof Error) throw listed;
    if (listed === null) return null;
    // ARM lists top-level resources only.
    return new Set(
      listed.filter((d) => d.type.split("/").length === 2).map((d) => d.id.toLowerCase()),
    );
  }

  async dailyCosts(sub: string, from: string, to: string) {
    this.requestCount++;
    this.costWindows.push([sub, from, to]);
    const answer = this.costsBySub.get(sub) ?? this.costs;
    if (answer instanceof Error) throw answer;
    return answer.filter((c) => c.usageDate >= from && c.usageDate <= to);
  }

  async activityLog(_sub: string, from: string) {
    this.requestCount++;
    this.activityWindows.push(from);
    return this.activity;
  }

  async metrics(id: string, names: readonly string[], opts: { interval: string }) {
    this.requestCount++;
    this.metricCalls.add(id.toLowerCase());
    const out = new Map<string, MetricSeries>();
    for (const [i, n] of names.entries())
      out.set(
        n,
        this.metricError && i === 0
          ? // Deliberately any string, as a misbehaving adapter could pass on: the engine must
            // reduce it to an allowlisted code (CX-C1-01).
            { points: [], errorCode: this.metricError as MetricSeries["errorCode"] }
          : {
              points:
                opts.interval === "P1D"
                  ? [{ timeStamp: `${addDays(TODAY, -1)}T00:00:00Z`, value: 1 }]
                  : [],
              errorCode: null,
            },
      );
    return out;
  }
}

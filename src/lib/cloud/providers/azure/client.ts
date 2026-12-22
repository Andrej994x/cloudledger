import type { ArmResource } from "@/lib/cloud/normalization/azure";
import type {
  ActivityEvent,
  CostQueryRow,
  ForecastRow,
  MetricSeries,
  MetricSeriesPoint,
  ReadResult,
} from "@/lib/cloud/contract";
import { parseForecastRows } from "./sources";
import {
  ArmTransport,
  AzureApiError,
  IncompleteResultError,
  type IncompleteReason,
  type RequestOptions,
} from "./transport";

/**
 * Typed, read-only Azure Resource Manager operations used by the synchronization engine.
 * Every call goes through ArmTransport, which rejects anything that is not a read.
 *
 * API versions are pinned so response shapes do not change underneath the normalizers.
 */

export const API_VERSIONS = {
  subscriptions: "2022-12-01",
  resourceGraph: "2022-10-01",
  costManagement: "2023-11-01",
  activityLog: "2015-04-01",
  metrics: "2023-10-01",
  resources: "2021-04-01",
} as const;

/** A provider listing with explicit completeness (F-12, F-150, F-256). */

export type { ActivityEvent, CostQueryRow, MetricSeries, MetricSeriesPoint, ReadResult };

export interface AzureSubscription {
  subscriptionId: string;
  displayName: string;
  state: string | null;
  offerType: string | null;
  tenantId: string | null;
}

/** Interface implemented by the real client and by test fakes. */
export interface AzureReader {
  listSubscriptions(): Promise<AzureSubscription[]>;
  resourceGraph<T = Record<string, unknown>>(
    query: string,
    subscriptionIds: readonly string[],
    maxRows?: number,
    maxPages?: number,
    opts?: RequestOptions,
  ): Promise<ReadResult<T>>;
  /** Throws IncompleteResultError unless the full result was read and well-formed (F-02). */
  dailyCosts(subscriptionId: string, from: string, to: string): Promise<CostQueryRow[]>;
  activityLog(subscriptionId: string, from: string, to: string): Promise<ReadResult<ActivityEvent>>;
  /**
   * Lower-cased ids of the resources Azure Resource Manager lists in a resource group, or
   * `null` when ARM answers that the group does not exist. Complete, or throws (F-12).
   */
  resourceGroupResourceIds(
    subscriptionId: string,
    resourceGroup: string,
  ): Promise<Set<string> | null>;
  metrics(
    resourceId: string,
    metricNames: readonly string[],
    opts: {
      from: string;
      to: string;
      interval: "PT1H" | "P1D";
      aggregation: "Average" | "Total" | "Maximum";
    },
  ): Promise<Map<string, MetricSeries>>;
  /**
   * One ARM resource or sub-resource (GET only, through the read-only transport). Used for
   * configuration evidence Resource Graph does not return (F-15).
   */
  armGet<T = Record<string, unknown>>(
    path: string,
    apiVersion: string,
    opts?: RequestOptions,
  ): Promise<T>;
  /**
   * A paged ARM list (GET, `nextLink`), e.g. locks, role assignments, Defender plans. A capped,
   * cyclic or malformed listing returns the rows read so far with `complete: false`.
   */
  armList<T = Record<string, unknown>>(
    path: string,
    apiVersion: string,
    operation: string,
    maxPages?: number,
  ): Promise<ReadResult<T>>;
  /**
   * Microsoft Cost Management forecast of one subscription (POST, read; OD-AZ-14). Complete or
   * throwing; HTTP 204 throws `AzureApiError(204)` (not available), never an empty forecast.
   */
  costForecast(subscriptionId: string, from: string, to: string): Promise<ForecastRow[]>;
  readonly requestCount: number;
}

export const RG_QUERIES = {
  resources: `resources
| project id, name, type, kind, location, resourceGroup, subscriptionId, tags, sku, identity, managedBy, properties`,
  health: `healthresources
| where type =~ 'microsoft.resourcehealth/availabilitystatuses'
| project id, properties`,
  defender: `securityresources
| where type =~ 'microsoft.security/assessments'
| where tostring(properties.status.code) =~ 'Unhealthy'
| project id, name, properties`,
  /**
   * Defender for Cloud assessments reported healthy (F-12, CBD-22). AssessmentStatusCode
   * (Assessments REST API) documents Healthy ("The resource is healthy"), Unhealthy and
   * NotApplicable ("Assessment for this resource did not happen"); only Healthy is evidence that
   * an issue was fixed. Only the id and the code are projected.
   */
  defenderClosed: `securityresources
| where type =~ 'microsoft.security/assessments'
| extend code = tostring(properties.status.code)
| where code =~ 'Healthy'
| project id, code`,
  /**
   * Microsoft Secure Score items and their controls (P-19). Secure Scores – List and Secure
   * Score Controls – List (REST 2020-01-01) document `score.current`, `score.max`,
   * `score.percentage`, `weight`, `displayName` and, for controls, the healthy, unhealthy and
   * not-applicable resource counts; the same `properties` are expected in Resource Graph
   * (NOT VERIFIED live). Values are taken as returned.
   */
  secureScores: `securityresources
| where type in~ ('microsoft.security/securescores', 'microsoft.security/securescores/securescorecontrols')
| project id, type, name, subscriptionId, properties`,
  /**
   * Azure Service Health events of the queried subscriptions (F-14). Microsoft's Resource
   * Graph samples query ServiceHealthResources with type Microsoft.ResourceHealth/events and
   * read properties.EventType, Status, Title, Summary, ImpactStartTime and
   * ImpactMitigationTime; the samples convert times with todatetime(tolong(...)), so both
   * forms are accepted. Emerging issues are not subscription-bound and are not available here.
   */
  serviceHealth: `servicehealthresources
| where type =~ 'microsoft.resourcehealth/events'
| extend eventType = tostring(properties.EventType)
| where eventType in ('ServiceIssue', 'PlannedMaintenance', 'HealthAdvisory', 'SecurityAdvisory')
| extend impactStart = coalesce(todatetime(properties.ImpactStartTime), todatetime(tolong(properties.ImpactStartTime))),
    impactMitigation = coalesce(todatetime(properties.ImpactMitigationTime), todatetime(tolong(properties.ImpactMitigationTime))),
    lastUpdate = coalesce(todatetime(properties.LastUpdateTime), todatetime(tolong(properties.LastUpdateTime)))
| project id, name, subscriptionId, eventType, status = tostring(properties.Status),
    title = tostring(properties.Title), summary = tostring(properties.Summary),
    impact = properties.Impact, impactStart, impactMitigation, lastUpdate`,
  advisor: `advisorresources
| where type =~ 'microsoft.advisor/recommendations'
| project id, name, properties`,
} as const;

export class AzureReadClient implements AzureReader {
  constructor(private readonly http: ArmTransport) {}

  get requestCount() {
    return this.http.requests;
  }

  async listSubscriptions(): Promise<AzureSubscription[]> {
    const out: AzureSubscription[] = [];
    const url = ArmTransport.url("/subscriptions", { "api-version": API_VERSIONS.subscriptions });
    for await (const page of this.http.pages<Record<string, unknown>>(url, "subscription list")) {
      for (const s of page) {
        const policies = (s.subscriptionPolicies ?? {}) as Record<string, unknown>;
        out.push({
          subscriptionId: String(s.subscriptionId).toLowerCase(),
          displayName: String(s.displayName ?? s.subscriptionId),
          state: typeof s.state === "string" ? s.state : null,
          offerType: typeof policies.quotaId === "string" ? policies.quotaId : null,
          tenantId: typeof s.tenantId === "string" ? s.tenantId : null,
        });
      }
    }
    return out;
  }

  async resourceGraph<T = Record<string, unknown>>(
    query: string,
    subscriptionIds: readonly string[],
    maxRows = 50_000,
    maxPages = 1000,
    opts: RequestOptions = {},
  ): Promise<ReadResult<T>> {
    // C1-14: a request without subscriptions reads nothing. Its empty answer is never a
    // complete result (no deletion, resolution or retirement may follow from it).
    if (subscriptionIds.length === 0)
      return { rows: [], complete: false, reason: "no_subscriptions" };
    const rows: T[] = [];
    let reason: IncompleteReason | undefined;
    const url = ArmTransport.url("/providers/Microsoft.ResourceGraph/resources", {
      "api-version": API_VERSIONS.resourceGraph,
    });
    // Resource Graph accepts up to 1000 subscriptions per request. Results only cover what
    // the caller may read, without any indication (Microsoft); callers must not infer
    // deletion from absence alone (F-12).
    for (let i = 0; i < subscriptionIds.length; i += 1000) {
      const batch = subscriptionIds.slice(i, i + 1000);
      const seen = new Set<string>();
      let batchRows = 0;
      let skipToken: string | undefined;
      for (let page = 0; ; page++) {
        if (page >= maxPages) {
          reason ??= "page_limit";
          break;
        }
        const res: {
          data?: unknown;
          $skipToken?: unknown;
          resultTruncated?: unknown;
          totalRecords?: unknown;
        } | null = await this.http.request(
          "POST",
          url,
          {
            subscriptions: batch,
            query,
            options: {
              resultFormat: "objectArray",
              $top: 1000,
              ...(skipToken ? { $skipToken: skipToken } : {}),
            },
          },
          opts,
        );
        if (!res || !Array.isArray(res.data))
          throw new IncompleteResultError("malformed", "Resource Graph");
        rows.push(...(res.data as T[]));
        batchRows += res.data.length;
        if (rows.length >= maxRows)
          return { rows: rows.slice(0, maxRows), complete: false, reason: "row_limit" };
        const next = typeof res.$skipToken === "string" && res.$skipToken ? res.$skipToken : null;
        if (!next) {
          // Documented truncation signals: resultTruncated, or fewer rows than totalRecords.
          const truncated = res.resultTruncated === true || res.resultTruncated === "true";
          const total = typeof res.totalRecords === "number" ? res.totalRecords : null;
          if (truncated || (total !== null && batchRows < total)) reason ??= "result_truncated";
          break;
        }
        if (seen.has(next)) {
          reason ??= "repeated_token";
          break;
        }
        seen.add(next);
        skipToken = next;
      }
    }
    return reason ? { rows, complete: false, reason } : { rows, complete: true };
  }

  /**
   * Daily ActualCost of one subscription, complete or throwing (F-01, F-02, F-03, F-156).
   *
   * The Cost Management Query API accepts at most two group-by clauses (Microsoft, Query -
   * Usage, 2023-11-01). Two queries are therefore made: by (ResourceId, ServiceName) and by
   * (ResourceId, ChargeType). Per resource, day and currency they must have the same total,
   * otherwise the read is treated as incomplete. They are joined exactly: with a single
   * service the charge-type split applies to it, with a single charge type the service split
   * does; when both have several values the split is not available and the service amounts
   * are kept with charge type `mixed` (never guessed). HTTP 204 ("Resource is not
   * available") throws `AzureApiError(204)`, reported as unsupported, never as zero cost.
   */
  async dailyCosts(subscriptionId: string, from: string, to: string): Promise<CostQueryRow[]> {
    const byService = await this.costQuery(subscriptionId, from, to, "ServiceName");
    const byCharge = await this.costQuery(subscriptionId, from, to, "ChargeType");
    return joinCostQueries(byService, byCharge);
  }

  private async costQuery(
    subscriptionId: string,
    from: string,
    to: string,
    dimension: "ServiceName" | "ChargeType",
  ): Promise<GroupedCost[]> {
    let url: URL | null = ArmTransport.url(
      `/subscriptions/${subscriptionId}/providers/Microsoft.CostManagement/query`,
      { "api-version": API_VERSIONS.costManagement },
    );
    const body = {
      type: "ActualCost",
      timeframe: "Custom",
      timePeriod: { from: `${from}T00:00:00Z`, to: `${to}T23:59:59Z` },
      dataset: {
        granularity: "Daily",
        aggregation: { totalCost: { name: "Cost", function: "Sum" } },
        grouping: [
          { type: "Dimension", name: "ResourceId" },
          { type: "Dimension", name: dimension },
        ],
      },
    };
    const out: GroupedCost[] = [];
    const seen = new Set<string>();
    for (let page = 0; url; page++) {
      // A capped, cyclic or malformed result must never be treated as complete: the caller
      // prunes restated rows only after a complete read (F-02).
      if (page >= 200) throw new IncompleteResultError("page_limit", "Cost Management");
      if (seen.has(url.toString()))
        throw new IncompleteResultError("repeated_token", "Cost Management");
      seen.add(url.toString());
      const res: {
        properties?: { columns?: unknown; rows?: unknown; nextLink?: string | null };
      } | null = await this.http.request("POST", url, body);
      // Documented HTTP 204: the scope has no cost data available (F-156).
      if (res === null) throw new AzureApiError(204, "NoContent");
      const props: { columns?: unknown; rows?: unknown; nextLink?: string | null } | undefined =
        res.properties;
      if (!props || !Array.isArray(props.columns) || !Array.isArray(props.rows))
        throw new IncompleteResultError("malformed", "Cost Management");
      out.push(
        ...parseCostRows(props.columns as { name: string }[], props.rows as unknown[][], dimension),
      );
      url = props.nextLink ? ArmTransport.url(props.nextLink) : null;
    }
    return out;
  }

  async activityLog(
    subscriptionId: string,
    from: string,
    to: string,
    maxPages = 500,
  ): Promise<ReadResult<ActivityEvent>> {
    const url = ArmTransport.url(
      `/subscriptions/${subscriptionId}/providers/Microsoft.Insights/eventtypes/management/values`,
      {
        "api-version": API_VERSIONS.activityLog,
        $filter: `eventTimestamp ge '${from}' and eventTimestamp le '${to}'`,
        // `category` is not in the documented $select list ("Activity Logs - List"), but Azure
        // returns it (stored events carry Administrative, Policy and Recommendation; C1, CB-15).
        // `correlationId` groups the events of one operation (Activity Log schema).
        $select:
          "eventDataId,correlationId,operationName,status,caller,level,category,resourceId,eventTimestamp",
      },
    );
    const out: ActivityEvent[] = [];
    const localized = (v: unknown) =>
      v && typeof v === "object" && "value" in v ? String((v as { value: unknown }).value) : null;
    try {
      for await (const page of this.http.pages<Record<string, unknown>>(
        url,
        "Activity Log",
        maxPages,
      )) {
        for (const e of page) {
          if (typeof e.eventDataId !== "string" || typeof e.eventTimestamp !== "string") continue;
          out.push({
            eventDataId: e.eventDataId,
            operationName: localized(e.operationName) ?? "Unknown operation",
            status: localized(e.status),
            caller: typeof e.caller === "string" ? e.caller : null,
            level: typeof e.level === "string" ? e.level : null,
            category: localized(e.category),
            correlationId:
              typeof e.correlationId === "string" && e.correlationId.length <= 100
                ? e.correlationId
                : null,
            resourceId: typeof e.resourceId === "string" ? e.resourceId : null,
            eventTimestamp: e.eventTimestamp,
          });
        }
      }
    } catch (e) {
      // Events read so far are kept (inserts are idempotent); the result is marked partial.
      if (e instanceof IncompleteResultError)
        return { rows: out, complete: false, reason: e.reason };
      throw e;
    }
    return { rows: out, complete: true };
  }

  async armGet<T = Record<string, unknown>>(
    path: string,
    apiVersion: string,
    opts: RequestOptions = {},
  ): Promise<T> {
    return this.http.request<T>(
      "GET",
      ArmTransport.url(path, { "api-version": apiVersion }),
      undefined,
      opts,
    );
  }

  async armList<T = Record<string, unknown>>(
    path: string,
    apiVersion: string,
    operation: string,
    maxPages = 100,
  ): Promise<ReadResult<T>> {
    const rows: T[] = [];
    try {
      for await (const page of this.http.pages<T>(
        ArmTransport.url(path, { "api-version": apiVersion }),
        operation,
        maxPages,
      ))
        rows.push(...page);
    } catch (e) {
      if (e instanceof IncompleteResultError) return { rows, complete: false, reason: e.reason };
      throw e;
    }
    return { rows, complete: true };
  }

  /**
   * Daily forecast (Microsoft "Forecast - Usage", 2023-11-01) for `from`..`to`. Actual cost is
   * not included (`includeActualCost: false`), so forecast and actual stay separate.
   */
  async costForecast(subscriptionId: string, from: string, to: string): Promise<ForecastRow[]> {
    let url: URL | null = ArmTransport.url(
      `/subscriptions/${subscriptionId}/providers/Microsoft.CostManagement/forecast`,
      { "api-version": API_VERSIONS.costManagement },
    );
    const body = {
      type: "ActualCost",
      timeframe: "Custom",
      timePeriod: { from: `${from}T00:00:00Z`, to: `${to}T23:59:59Z` },
      dataset: {
        granularity: "Daily",
        aggregation: { totalCost: { name: "Cost", function: "Sum" } },
      },
      includeActualCost: false,
      includeFreshPartialCost: false,
    };
    const out: ForecastRow[] = [];
    const seen = new Set<string>();
    for (let page = 0; url; page++) {
      if (page >= 50) throw new IncompleteResultError("page_limit", "Cost Management forecast");
      if (seen.has(url.toString()))
        throw new IncompleteResultError("repeated_token", "Cost Management forecast");
      seen.add(url.toString());
      const res: {
        properties?: { columns?: unknown; rows?: unknown; nextLink?: string | null };
      } | null = await this.http.request("POST", url, body);
      if (res === null) throw new AzureApiError(204, "NoContent");
      const props: { columns?: unknown; rows?: unknown; nextLink?: string | null } | undefined =
        res.properties;
      if (!props || !Array.isArray(props.columns) || !Array.isArray(props.rows))
        throw new IncompleteResultError("malformed", "Cost Management forecast");
      out.push(
        ...parseForecastRows(props.columns as { name: string }[], props.rows as unknown[][]),
      );
      url = props.nextLink ? ArmTransport.url(props.nextLink) : null;
    }
    return out;
  }

  async resourceGroupResourceIds(
    subscriptionId: string,
    resourceGroup: string,
  ): Promise<Set<string> | null> {
    const rg = `/subscriptions/${subscriptionId}/resourceGroups/${encodeURIComponent(resourceGroup)}`;
    try {
      await this.http.request(
        "GET",
        ArmTransport.url(rg, { "api-version": API_VERSIONS.resources }),
      );
    } catch (e) {
      // Only an explicit "not found" proves the group is gone; 403 and every other failure
      // stay uncertain and are thrown to the caller.
      if (e instanceof AzureApiError && e.status === 404 && e.code === "ResourceGroupNotFound")
        return null;
      throw e;
    }
    const out = new Set<string>();
    const url = ArmTransport.url(`${rg}/resources`, { "api-version": API_VERSIONS.resources });
    for await (const page of this.http.pages<{ id?: unknown }>(url, "resource list"))
      for (const r of page) if (typeof r.id === "string") out.add(r.id.toLowerCase());
    return out;
  }

  async metrics(
    resourceId: string,
    metricNames: readonly string[],
    opts: {
      from: string;
      to: string;
      interval: "PT1H" | "P1D";
      aggregation: "Average" | "Total" | "Maximum";
    },
  ): Promise<Map<string, MetricSeries>> {
    const url = ArmTransport.url(`${resourceId}/providers/Microsoft.Insights/metrics`, {
      "api-version": API_VERSIONS.metrics,
      metricnames: metricNames.join(","),
      timespan: `${opts.from}/${opts.to}`,
      interval: opts.interval,
      aggregation: opts.aggregation,
    });
    const res: {
      interval?: unknown;
      value?: {
        name?: { value?: string };
        errorCode?: unknown;
        timeseries?: { data?: Record<string, unknown>[] }[];
      }[];
    } | null = await this.http.request("GET", url);
    if (!res || !Array.isArray(res.value)) throw new IncompleteResultError("malformed", "metrics");
    const key = opts.aggregation.toLowerCase();
    const out = new Map<string, MetricSeries>();
    // Azure adjusts the grain only when asked to (AutoAdjustTimegrain, default false: "Metrics -
    // List"). A response in another grain would be stored as the wrong bucket size, so none of
    // its points are used (CB-10).
    if (typeof res.interval === "string" && !sameDuration(res.interval, opts.interval)) {
      for (const name of metricNames) out.set(name, { points: [], errorCode: "IntervalAdjusted" });
      return out;
    }
    for (const m of res.value) {
      const name = m.name?.value;
      if (!name) continue;
      // Per-metric failure inside an HTTP 200 answer (documented `errorCode`, F-186). Azure's
      // code is provider text and is not kept: only that the metric failed (CX-C1-01).
      if (m.errorCode !== undefined && m.errorCode !== null && m.errorCode !== "Success") {
        out.set(name, { points: [], errorCode: "ProviderError" });
        continue;
      }
      const points: MetricSeriesPoint[] = [];
      for (const ts of m.timeseries ?? [])
        for (const d of ts.data ?? []) {
          const v = d[key];
          // Missing buckets mean "no data", never zero.
          if (typeof v === "number" && typeof d.timeStamp === "string")
            points.push({ timeStamp: d.timeStamp, value: v });
        }
      out.set(name, { points, errorCode: null });
    }
    for (const name of metricNames)
      if (!out.has(name)) out.set(name, { points: [], errorCode: "NotReturned" });
    return out;
  }
}

/**
 * Whether two ISO 8601 durations of days, hours, minutes and seconds are equal, so an
 * equivalent spelling such as PT60M for PT1H is not taken for a changed grain (C1-08). A
 * duration that cannot be parsed is not equal.
 */
export function sameDuration(a: string, b: string): boolean {
  const seconds = (d: string): number | null => {
    const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(d);
    if (!m || d === "P" || d.endsWith("T")) return null;
    const [, days, hours, minutes, secs] = m;
    return (
      Number(days ?? 0) * 86_400 +
      Number(hours ?? 0) * 3_600 +
      Number(minutes ?? 0) * 60 +
      Number(secs ?? 0)
    );
  };
  const x = seconds(a);
  return x !== null && x === seconds(b);
}

/** Parses Cost Management column/row tables by column name (column order is not fixed). */
/** One row of a two-dimension cost query: (date, resource, `value` of the second dimension). */
export interface GroupedCost {
  usageDate: string;
  resourceId: string | null;
  value: string | null;
  cost: number;
  currency: string;
}

const MICRO = 1_000_000;

/** A cost amount as Azure returns it (JSON number or numeric string); null if not one (F-03). */
function costValue(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && /^\s*[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?\s*$/.test(v)) {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * Parses a Cost Management query page. Every row must carry a numeric amount, a date and a
 * three-letter currency, and the required columns must be present: anything else throws
 * `malformed`, so a missing amount is never read as zero and no row is silently dropped
 * (F-02, F-03).
 */
export function parseCostRows(
  columns: readonly { name: string }[],
  rows: readonly unknown[][],
  dimension: "ServiceName" | "ChargeType",
): GroupedCost[] {
  const idx = (name: string) =>
    columns.findIndex(
      (c) => typeof c?.name === "string" && c.name.toLowerCase() === name.toLowerCase(),
    );
  const cCost = [idx("Cost"), idx("PreTaxCost"), idx("totalCost")].find((i) => i >= 0) ?? -1;
  const cDate = idx("UsageDate");
  const cRes = idx("ResourceId");
  const cDim = idx(dimension);
  const cCur = idx("Currency");
  if (cCost < 0 || cDate < 0 || cCur < 0 || cRes < 0 || cDim < 0)
    throw new IncompleteResultError("malformed", "Cost Management");
  const out: GroupedCost[] = [];
  for (const row of rows) {
    if (!Array.isArray(row)) throw new IncompleteResultError("malformed", "Cost Management");
    const cost = costValue(row[cCost]);
    const currency = typeof row[cCur] === "string" ? row[cCur].trim().toUpperCase() : "";
    const rawDate = String(row[cDate] ?? "");
    const date = /^\d{8}$/.test(rawDate)
      ? `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}`
      : /^\d{4}-\d{2}-\d{2}/.test(rawDate)
        ? rawDate.slice(0, 10)
        : "";
    if (cost === null || !/^[A-Z]{3}$/.test(currency) || !date)
      throw new IncompleteResultError("malformed", "Cost Management");
    const str = (i: number) =>
      row[i] != null && String(row[i]).trim() !== "" ? String(row[i]) : null;
    out.push({ usageDate: date, resourceId: str(cRes), value: str(cDim), cost, currency });
  }
  return out;
}

/** Sums amounts in integer micro-units, so totals compare exactly at six decimals. */
const micros = (n: number) => Math.round(n * MICRO);

/**
 * Joins the (ResourceId, ServiceName) and (ResourceId, ChargeType) results (F-01). Both must
 * have the same total per resource, day and currency, or the read is `inconsistent`.
 */
export function joinCostQueries(
  byService: readonly GroupedCost[],
  byCharge: readonly GroupedCost[],
): CostQueryRow[] {
  type Cell = { services: Map<string, number>; charges: Map<string, number> };
  const cells = new Map<
    string,
    Cell & { date: string; resourceId: string | null; currency: string }
  >();
  const cell = (c: GroupedCost) => {
    const key = `${c.usageDate}|${(c.resourceId ?? "").toLowerCase()}|${c.currency}`;
    let x = cells.get(key);
    if (!x) {
      x = {
        date: c.usageDate,
        resourceId: c.resourceId,
        currency: c.currency,
        services: new Map(),
        charges: new Map(),
      };
      cells.set(key, x);
    }
    return x;
  };
  for (const c of byService) {
    const x = cell(c);
    const k = c.value ?? "Unassigned";
    x.services.set(k, (x.services.get(k) ?? 0) + micros(c.cost));
  }
  for (const c of byCharge) {
    const x = cell(c);
    const k = (c.value ?? "unknown").toLowerCase();
    x.charges.set(k, (x.charges.get(k) ?? 0) + micros(c.cost));
  }
  const out: CostQueryRow[] = [];
  for (const x of cells.values()) {
    const total = (m: Map<string, number>) => [...m.values()].reduce((a, b) => a + b, 0);
    // Rounding to micro-units can differ by at most one unit per summed row.
    const tolerance = x.services.size + x.charges.size;
    if (Math.abs(total(x.services) - total(x.charges)) > tolerance)
      throw new IncompleteResultError("inconsistent", "Cost Management");
    const base = { usageDate: x.date, resourceId: x.resourceId, currency: x.currency };
    if (x.services.size === 1) {
      const [serviceName] = x.services.keys();
      for (const [chargeType, m] of x.charges)
        out.push({ ...base, serviceName: serviceName!, chargeType, cost: m / MICRO });
    } else if (x.charges.size === 1) {
      const [chargeType] = x.charges.keys();
      for (const [serviceName, m] of x.services)
        out.push({ ...base, serviceName, chargeType: chargeType!, cost: m / MICRO });
    } else {
      for (const [serviceName, m] of x.services)
        out.push({ ...base, serviceName, chargeType: "mixed", cost: m / MICRO });
    }
  }
  return out;
}

export type { ArmResource };

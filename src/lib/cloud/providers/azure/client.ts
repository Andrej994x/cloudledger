import type { ArmResource } from "@/lib/cloud/normalization/azure";
import {
  ArmTransport,
  AzureApiError,
  IncompleteResultError,
  type IncompleteReason,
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
export interface ReadResult<T> {
  rows: T[];
  complete: boolean;
  reason?: IncompleteReason;
}

export interface AzureSubscription {
  subscriptionId: string;
  displayName: string;
  state: string | null;
  offerType: string | null;
  tenantId: string | null;
}

export interface CostQueryRow {
  usageDate: string; // YYYY-MM-DD
  resourceId: string | null;
  serviceName: string;
  meterCategory: string | null;
  resourceGroup: string | null;
  region: string | null;
  chargeType: string;
  cost: number;
  currency: string;
}

export interface ActivityEvent {
  eventDataId: string;
  operationName: string;
  status: string | null;
  caller: string | null;
  level: string | null;
  category: string | null;
  resourceId: string | null;
  eventTimestamp: string;
}

export interface MetricSeriesPoint {
  timeStamp: string;
  value: number;
}

/**
 * One requested metric. `errorCode` is Azure's per-metric error (Azure can answer HTTP 200
 * with an error for a single metric, F-186); `"NotReturned"` when the metric was missing from
 * the response. Empty `points` with no error means Azure has no data for the window.
 */
export interface MetricSeries {
  points: MetricSeriesPoint[];
  errorCode: string | null;
}

/** Interface implemented by the real client and by test fakes. */
export interface AzureReader {
  listSubscriptions(): Promise<AzureSubscription[]>;
  resourceGraph<T = Record<string, unknown>>(
    query: string,
    subscriptionIds: readonly string[],
    maxRows?: number,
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
  ): Promise<ReadResult<T>> {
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
        } | null = await this.http.request("POST", url, {
          subscriptions: batch,
          query,
          options: {
            resultFormat: "objectArray",
            $top: 1000,
            ...(skipToken ? { $skipToken: skipToken } : {}),
          },
        });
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

  async dailyCosts(subscriptionId: string, from: string, to: string): Promise<CostQueryRow[]> {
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
          { type: "Dimension", name: "ServiceName" },
          { type: "Dimension", name: "MeterCategory" },
          { type: "Dimension", name: "ResourceGroupName" },
          { type: "Dimension", name: "ResourceLocation" },
          { type: "Dimension", name: "ChargeType" },
        ],
      },
    };
    const out: CostQueryRow[] = [];
    const seen = new Set<string>();
    for (let page = 0; url; page++) {
      // A capped, cyclic or malformed result must never be treated as complete: the caller
      // prunes restated rows only after a complete read (F-02).
      if (page >= 200) throw new IncompleteResultError("page_limit", "Cost Management");
      if (seen.has(url.toString()))
        throw new IncompleteResultError("repeated_token", "Cost Management");
      seen.add(url.toString());
      const res: {
        properties?: {
          columns?: unknown;
          rows?: unknown;
          nextLink?: string | null;
        };
      } | null = await this.http.request("POST", url, body);
      const props: { columns?: unknown; rows?: unknown; nextLink?: string | null } | undefined =
        res?.properties;
      if (!props || !Array.isArray(props.columns) || !Array.isArray(props.rows))
        throw new IncompleteResultError("malformed", "Cost Management");
      out.push(...parseCostRows(props.columns as { name: string }[], props.rows as unknown[][]));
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
        $select: "eventDataId,operationName,status,caller,level,category,resourceId,eventTimestamp",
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
      value?: {
        name?: { value?: string };
        errorCode?: unknown;
        timeseries?: { data?: Record<string, unknown>[] }[];
      }[];
    } | null = await this.http.request("GET", url);
    if (!res || !Array.isArray(res.value)) throw new IncompleteResultError("malformed", "metrics");
    const key = opts.aggregation.toLowerCase();
    const out = new Map<string, MetricSeries>();
    for (const m of res.value) {
      const name = m.name?.value;
      if (!name) continue;
      // Per-metric failure inside an HTTP 200 answer (documented `errorCode`, F-186).
      const code = typeof m.errorCode === "string" ? m.errorCode : null;
      if (code && code !== "Success") {
        out.set(name, { points: [], errorCode: code.slice(0, 64) });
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

/** Parses Cost Management column/row tables by column name (column order is not fixed). */
export function parseCostRows(columns: readonly { name: string }[], rows: readonly unknown[][]) {
  const idx = (name: string) =>
    columns.findIndex((c) => c.name.toLowerCase() === name.toLowerCase());
  const cCost = idx("Cost") >= 0 ? idx("Cost") : idx("PreTaxCost");
  const cDate = idx("UsageDate");
  const cRes = idx("ResourceId");
  const cSvc = idx("ServiceName");
  const cMeter = idx("MeterCategory");
  const cRg = idx("ResourceGroupName");
  const cLoc = idx("ResourceLocation");
  const cCharge = idx("ChargeType");
  const cCur = idx("Currency");
  const out: CostQueryRow[] = [];
  if (cCost < 0 || cDate < 0 || cCur < 0) return out;
  for (const row of rows) {
    const cost = Number(row[cCost]);
    const rawDate = String(row[cDate] ?? "");
    const currency = String(row[cCur] ?? "").toUpperCase();
    if (!Number.isFinite(cost) || !/^[A-Z]{3}$/.test(currency)) continue;
    const date = /^\d{8}$/.test(rawDate)
      ? `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}`
      : rawDate.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const str = (i: number) => (i >= 0 && row[i] != null && row[i] !== "" ? String(row[i]) : null);
    out.push({
      usageDate: date,
      resourceId: str(cRes),
      serviceName: str(cSvc) ?? "Unassigned",
      meterCategory: str(cMeter),
      resourceGroup: str(cRg),
      region: str(cLoc)?.toLowerCase() ?? null,
      chargeType: (str(cCharge) ?? "Usage").toLowerCase(),
      cost,
      currency,
    });
  }
  return out;
}

export type { ArmResource };

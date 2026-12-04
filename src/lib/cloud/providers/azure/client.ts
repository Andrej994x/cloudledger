import type { ArmResource } from "@/lib/cloud/normalization/azure";
import { ArmTransport } from "./transport";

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
} as const;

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

/** Interface implemented by the real client and by test fakes. */
export interface AzureReader {
  listSubscriptions(): Promise<AzureSubscription[]>;
  resourceGraph<T = Record<string, unknown>>(
    query: string,
    subscriptionIds: readonly string[],
    maxRows?: number,
  ): Promise<{ rows: T[]; truncated: boolean }>;
  dailyCosts(subscriptionId: string, from: string, to: string): Promise<CostQueryRow[]>;
  activityLog(subscriptionId: string, from: string, to: string): Promise<ActivityEvent[]>;
  metrics(
    resourceId: string,
    metricNames: readonly string[],
    opts: {
      from: string;
      to: string;
      interval: "PT1H" | "P1D";
      aggregation: "Average" | "Total" | "Maximum";
    },
  ): Promise<Map<string, MetricSeriesPoint[]>>;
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
    for await (const page of this.http.pages<Record<string, unknown>>(url)) {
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
  ): Promise<{ rows: T[]; truncated: boolean }> {
    const rows: T[] = [];
    const url = ArmTransport.url("/providers/Microsoft.ResourceGraph/resources", {
      "api-version": API_VERSIONS.resourceGraph,
    });
    // Resource Graph accepts up to 1000 subscriptions per request.
    for (let i = 0; i < subscriptionIds.length; i += 1000) {
      const batch = subscriptionIds.slice(i, i + 1000);
      let skipToken: string | undefined;
      do {
        const res: { data?: T[]; $skipToken?: string } = await this.http.request("POST", url, {
          subscriptions: batch,
          query,
          options: {
            resultFormat: "objectArray",
            $top: 1000,
            ...(skipToken ? { $skipToken: skipToken } : {}),
          },
        });
        rows.push(...(res.data ?? []));
        skipToken = res.$skipToken;
        if (rows.length >= maxRows) return { rows: rows.slice(0, maxRows), truncated: true };
      } while (skipToken);
    }
    return { rows, truncated: false };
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
    let guard = 0;
    while (url && guard++ < 200) {
      const res: {
        properties?: {
          columns?: { name: string }[];
          rows?: unknown[][];
          nextLink?: string | null;
        };
      } = await this.http.request("POST", url, body);
      out.push(...parseCostRows(res.properties?.columns ?? [], res.properties?.rows ?? []));
      url = res.properties?.nextLink ? ArmTransport.url(res.properties.nextLink) : null;
    }
    return out;
  }

  async activityLog(subscriptionId: string, from: string, to: string): Promise<ActivityEvent[]> {
    const url = ArmTransport.url(
      `/subscriptions/${subscriptionId}/providers/Microsoft.Insights/eventtypes/management/values`,
      {
        "api-version": API_VERSIONS.activityLog,
        $filter: `eventTimestamp ge '${from}' and eventTimestamp le '${to}'`,
        $select: "eventDataId,operationName,status,caller,level,category,resourceId,eventTimestamp",
      },
    );
    const out: ActivityEvent[] = [];
    for await (const page of this.http.pages<Record<string, unknown>>(url)) {
      for (const e of page) {
        const localized = (v: unknown) =>
          v && typeof v === "object" && "value" in v
            ? String((v as { value: unknown }).value)
            : null;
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
      if (out.length >= 5000) break;
    }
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
  ): Promise<Map<string, MetricSeriesPoint[]>> {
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
        timeseries?: { data?: Record<string, unknown>[] }[];
      }[];
    } = await this.http.request("GET", url);
    const key = opts.aggregation.toLowerCase();
    const out = new Map<string, MetricSeriesPoint[]>();
    for (const m of res.value ?? []) {
      const name = m.name?.value;
      if (!name) continue;
      const points: MetricSeriesPoint[] = [];
      for (const ts of m.timeseries ?? [])
        for (const d of ts.data ?? []) {
          const v = d[key];
          // Missing buckets mean "no data", never zero.
          if (typeof v === "number" && typeof d.timeStamp === "string")
            points.push({ timeStamp: d.timeStamp, value: v });
        }
      out.set(name, points);
    }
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

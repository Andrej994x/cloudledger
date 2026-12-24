"use client";

import { useMemo, type ReactNode } from "react";
import { TimeSeriesChart } from "@/components/shared/charts";
import { CurrencyAmounts } from "@/components/shared/money";
import { DataUnavailable, LoadingBlock } from "@/components/shared/states";
import { useRepoQuery, useSubscriptions } from "@/lib/data/hooks";
import { useScope } from "@/lib/data/scope-context";
import { useNow } from "@/lib/data/use-now";
import { toISODate } from "@/lib/domain/dates";
import { forecastDaily, monthEnd, summarizeForecast } from "@/lib/domain/forecast";
import { formatCurrency, formatDate } from "@/lib/domain/format";
import { sourceReadsText } from "@/lib/domain/read-status";
import { CONNECTIONS_FAILED, useConnectionsLookup } from "./connections-lookup";
import { readDetails } from "./read-details";
import { useSourceReads } from "./source-reads";

/** Attribution shown wherever a forecast appears. */
export const FORECAST_SOURCE =
  "Microsoft Cost Management forecast (actual cost excluded), as last read; CloudLedger does not forecast and never adds it to actual cost.";

/**
 * Microsoft's forecast for the top-bar scope. A forecast is per subscription: in a project or
 * environment scope it is not available (Microsoft does not forecast per project).
 */
export function useForecast(
  opts: {
    clientId?: string | null;
    subscriptionId?: string | null;
    /** The page narrows to a project or environment (defaults to the top-bar scope). */
    narrowed?: boolean;
  } = {},
) {
  const scope = useScope();
  const clientId = opts.clientId === undefined ? scope.clientId : opts.clientId;
  const subscriptionId =
    opts.subscriptionId === undefined ? scope.subscriptionId : opts.subscriptionId;
  const now = useNow();
  const today = toISODate(now);
  const query = useRepoQuery(["forecast", clientId], (r) => r.listCostForecast(clientId));
  const { data: subscriptions = [] } = useSubscriptions(clientId);
  const connections = useConnectionsLookup(clientId);
  const reads = useSourceReads(connections.connections, "cost_forecast");
  const subs = useMemo(() => (subscriptionId ? new Set([subscriptionId]) : null), [subscriptionId]);
  const range = { from: today, to: monthEnd(today) };
  const summary = query.data ? summarizeForecast(query.data, range, subs) : null;
  const selected = subscriptionId
    ? 1
    : subscriptions.filter((s) => s.isSelected && s.state !== "Disabled").length;
  return {
    points: query.data ?? [],
    subs,
    summary,
    range,
    selected,
    connections,
    /** The forecast read of each connection: state, times and the unchanged message. */
    reads,
    byProjectOrEnvironment: opts.narrowed ?? !!(scope.projectId || scope.environmentId),
    // Why a forecast is missing is known only once the connections were read (D-1).
    isLoading: !query.error && (query.isLoading || connections.state === "loading"),
    error: query.error,
  };
}

/** Why a forecast is missing, from each connection's forecast read state. */
function forecastMissingText(f: ReturnType<typeof useForecast>): string {
  if (f.byProjectOrEnvironment)
    return "Microsoft forecasts per subscription; there is no forecast for a project or environment scope.";
  if (f.isLoading) return "Loading…";
  if (f.error)
    return "The stored forecast could not be loaded. Reload the page to try again; this does not mean that Microsoft returned none.";
  if (f.connections.state === "failed") return CONNECTIONS_FAILED;
  if (!f.reads.length) return "No cloud connection in this scope.";
  return (
    sourceReadsText(f.reads) ??
    "Microsoft returned no forecast for the rest of this month in the latest complete read."
  );
}

/** "View details" of the forecast reads, when they explain the value (UX-FORECAST-TEXT). */
export function forecastDetails(f: ReturnType<typeof useForecast>): ReactNode | undefined {
  if (f.byProjectOrEnvironment || f.isLoading || f.error || f.connections.state === "failed")
    return undefined;
  return readDetails(f.reads, "Cost forecast");
}

/** Value and hint for a stat tile: Microsoft's forecast for the remaining days of this month. */
export function ForecastTileValue({ forecast: f }: { forecast: ReturnType<typeof useForecast> }) {
  if (f.byProjectOrEnvironment || !f.summary || Object.keys(f.summary.totals).length === 0)
    return <span className="text-base text-muted-foreground">Not available</span>;
  return <CurrencyAmounts totals={f.summary.totals} compact />;
}

export function forecastTileHint(f: ReturnType<typeof useForecast>): string {
  if (f.byProjectOrEnvironment || !f.summary || Object.keys(f.summary.totals).length === 0)
    return forecastMissingText(f);
  const s = f.summary;
  const coverage =
    f.selected > 0 && s.subscriptions < f.selected
      ? ` Forecast returned for ${s.subscriptions} of ${f.selected} subscriptions.`
      : "";
  // Why some of it is missing or old, as the reads say; nothing when all are current.
  const reads = sourceReadsText(f.reads);
  return `Microsoft forecast ${formatDate(s.firstDay)}–${formatDate(s.lastDay)}, read ${formatDate(s.retrievedAt, { time: true })}. Separate from actual cost.${coverage}${reads ? ` ${reads}` : ""}`;
}

/** Microsoft's daily forecast chart for one currency, shown apart from the actual cost chart. */
export function ForecastChart({
  forecast: f,
  currency,
}: {
  forecast: ReturnType<typeof useForecast>;
  currency: string | null | undefined;
}) {
  if (f.isLoading) return <LoadingBlock rows={3} />;
  if (f.byProjectOrEnvironment || !currency || !f.summary || !(currency in f.summary.totals))
    return (
      <DataUnavailable
        title="Forecast not available"
        reason={forecastMissingText(f)}
        details={forecastDetails(f)}
      />
    );
  const data = forecastDaily(f.points, currency, f.subs).filter(
    (p) => p.date >= f.range.from && p.date <= f.range.to,
  );
  return (
    <>
      <TimeSeriesChart
        kind="line"
        data={data}
        series={[{ key: "amount", label: `Microsoft forecast (${currency})`, color: 3 }]}
        format={(v) => formatCurrency(v, currency)}
        height={200}
        summary={`Microsoft's daily cost forecast in ${currency} from ${f.range.from} to ${f.range.to}.`}
      />
      <p className="mt-2 text-xs text-muted-foreground">{FORECAST_SOURCE}</p>
    </>
  );
}

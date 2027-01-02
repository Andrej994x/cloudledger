"use client";

import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  type TooltipContentProps,
} from "recharts";
import Link from "next/link";
import { formatCompact, formatShortDate } from "@/lib/domain/format";
import { cn } from "@/lib/utils";

/**
 * Chart primitives. Rules (see docs/ARCHITECTURE.md › Charts):
 * - categorical colors come from --chart-1…8 in fixed order and follow the entity, not rank;
 * - one y-axis per chart, never dual axes;
 * - a legend whenever there are two or more series;
 * - every chart has a hover tooltip and an accessible text summary.
 */

export const CHART_COLORS = Array.from({ length: 8 }, (_, i) => `var(--chart-${i + 1})`);

export interface Series {
  key: string;
  label: string;
  /** Index into the categorical palette (keep it stable per entity). */
  color?: number;
}

const axisProps = {
  stroke: "var(--chart-axis)",
  tick: { fill: "var(--chart-ink)", fontSize: 11 },
  tickLine: false,
  axisLine: false,
} as const;

function ChartTooltip({
  active,
  payload,
  label,
  format,
  labelFormat,
}: Partial<TooltipContentProps<number, string>> & {
  format: (v: number) => string;
  labelFormat?: (l: string) => string;
}) {
  if (!active || !payload?.length) return null;
  return (
    <div className="min-w-36 rounded-md border bg-popover px-3 py-2 text-xs shadow-md">
      <p className="mb-1 font-medium">{labelFormat ? labelFormat(String(label)) : label}</p>
      <ul className="space-y-0.5">
        {payload.map((p) => (
          <li key={String(p.dataKey)} className="flex items-center gap-2">
            <span aria-hidden className="size-2 rounded-full" style={{ background: p.color }} />
            <span className="text-muted-foreground">{p.name}</span>
            <span className="ml-auto font-medium tabular-nums">
              {p.value == null ? "No data" : format(Number(p.value))}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Legend({ series, className }: { series: Series[]; className?: string }) {
  if (series.length < 2) return null;
  return (
    <ul className={cn("flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground", className)}>
      {series.map((s, i) => (
        <li key={s.key} className="flex items-center gap-1.5">
          <span
            aria-hidden
            className="size-2.5 rounded-sm"
            style={{ background: CHART_COLORS[(s.color ?? i) % 8] }}
          />
          {s.label}
        </li>
      ))}
    </ul>
  );
}

export function TimeSeriesChart({
  data,
  series,
  xKey = "date",
  format,
  kind = "area",
  stacked,
  height = 260,
  summary,
  referenceY,
  referenceLabel,
}: {
  /** A null value is unknown: drawn as a gap, never as zero (F-24). */
  data: Record<string, number | string | null>[];
  series: Series[];
  xKey?: string;
  format: (v: number) => string;
  kind?: "area" | "line" | "bar";
  stacked?: boolean;
  height?: number;
  /** Plain-language summary for screen readers. */
  summary: string;
  referenceY?: number;
  referenceLabel?: string;
}) {
  const color = (s: Series, i: number) => CHART_COLORS[(s.color ?? i) % 8]!;
  const common = {
    data,
    margin: { top: 8, right: 8, bottom: 0, left: 0 },
    // The drawing is hidden from assistive technology (the figure caption carries its summary
    // and pages offer the data as a table), so it must not be focusable either (F-16).
    accessibilityLayer: false,
  };
  const x = (
    <XAxis
      dataKey={xKey}
      {...axisProps}
      tickFormatter={(v: string) => (/^\d{4}-\d{2}-\d{2}/.test(v) ? formatShortDate(v) : v)}
      minTickGap={24}
    />
  );
  const y = <YAxis {...axisProps} width={56} tickFormatter={(v: number) => formatCompact(v)} />;
  const grid = <CartesianGrid stroke="var(--chart-grid)" vertical={false} />;
  const tip = (
    <Tooltip
      cursor={
        kind === "bar" ? { fill: "var(--muted)", opacity: 0.6 } : { stroke: "var(--chart-axis)" }
      }
      content={(p) => (
        <ChartTooltip
          {...(p as TooltipContentProps<number, string>)}
          format={format}
          labelFormat={(l) => (/^\d{4}-\d{2}-\d{2}/.test(l) ? formatShortDate(l) : l)}
        />
      )}
    />
  );
  const ref =
    referenceY != null ? (
      <ReferenceLine
        y={referenceY}
        stroke="var(--chart-ink)"
        strokeDasharray="4 4"
        label={{
          value: referenceLabel,
          position: "insideTopRight",
          fill: "var(--chart-ink)",
          fontSize: 11,
        }}
      />
    ) : null;

  return (
    <figure className="w-full min-w-0">
      <figcaption className="sr-only">{summary}</figcaption>
      {/* Clipped: after a resize the chart keeps its old width until it is drawn again. */}
      <div style={{ height }} className="overflow-x-clip" aria-hidden>
        <ResponsiveContainer width="100%" height="100%">
          {kind === "bar" ? (
            <BarChart {...common} barCategoryGap="20%">
              {grid}
              {x}
              {y}
              {tip}
              {ref}
              {series.map((s, i) => (
                <Bar
                  key={s.key}
                  dataKey={s.key}
                  name={s.label}
                  fill={color(s, i)}
                  stackId={stacked ? "a" : undefined}
                  radius={stacked && i < series.length - 1 ? 0 : [4, 4, 0, 0]}
                  stroke="var(--card)"
                  strokeWidth={stacked ? 1 : 0}
                  maxBarSize={36}
                />
              ))}
            </BarChart>
          ) : kind === "line" ? (
            <LineChart {...common}>
              {grid}
              {x}
              {y}
              {tip}
              {ref}
              {series.map((s, i) => (
                <Line
                  key={s.key}
                  type="monotone"
                  dataKey={s.key}
                  name={s.label}
                  stroke={color(s, i)}
                  strokeWidth={2}
                  dot={false}
                  activeDot={{ r: 4, stroke: "var(--card)", strokeWidth: 2 }}
                  connectNulls={false}
                />
              ))}
            </LineChart>
          ) : (
            <AreaChart {...common}>
              {grid}
              {x}
              {y}
              {tip}
              {ref}
              {series.map((s, i) => (
                <Area
                  key={s.key}
                  type="monotone"
                  dataKey={s.key}
                  name={s.label}
                  stroke={color(s, i)}
                  fill={color(s, i)}
                  fillOpacity={stacked ? 0.55 : 0.12}
                  strokeWidth={2}
                  stackId={stacked ? "a" : undefined}
                  activeDot={{ r: 4, stroke: "var(--card)", strokeWidth: 2 }}
                />
              ))}
            </AreaChart>
          )}
        </ResponsiveContainer>
      </div>
      <Legend series={series} className="mt-2" />
    </figure>
  );
}

/** Ranked horizontal bars rendered in HTML (readable labels, no overlap, keyboard-friendly). */
export function BarList({
  items,
  format,
  colorIndex = 0,
  emptyLabel = "No data",
}: {
  items: { key: string; label: string; value: number; href?: string; hint?: string }[];
  format: (v: number) => string;
  colorIndex?: number;
  emptyLabel?: string;
}) {
  if (items.length === 0) return <p className="text-sm text-muted-foreground">{emptyLabel}</p>;
  const max = Math.max(...items.map((i) => Math.abs(i.value)), 1);
  return (
    <ul className="space-y-2.5">
      {items.map((item) => {
        const body = (
          <>
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="min-w-0 wrap-anywhere">
                {item.label}
                {item.hint && (
                  <span className="ml-1.5 text-xs text-muted-foreground">{item.hint}</span>
                )}
              </span>
              <span className="shrink-0 font-medium tabular-nums">{format(item.value)}</span>
            </div>
            <div className="mt-1 h-1.5 rounded-full bg-muted">
              <div
                className="h-1.5 rounded-full"
                style={{
                  width: `${Math.max(2, (Math.abs(item.value) / max) * 100)}%`,
                  background: CHART_COLORS[colorIndex % 8],
                }}
              />
            </div>
          </>
        );
        return (
          <li key={item.key}>
            {item.href ? (
              <Link
                href={item.href}
                className="block rounded-sm hover:opacity-80 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                {body}
              </Link>
            ) : (
              body
            )}
          </li>
        );
      })}
    </ul>
  );
}

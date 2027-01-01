"use client";

import { useState, type ReactNode } from "react";
import { Info } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Segmented, SegmentedItem } from "@/components/ui/segmented";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { SourceStateBadge } from "@/features/shared/capability-read-state";
import { DetailLine } from "@/features/shared/read-details";
import { useNow } from "@/lib/data/use-now";
import { formatDate, formatNumber, relativeTime } from "@/lib/domain/format";
import type { SourceReadState } from "@/lib/domain/read-status";
import { DATA_STATE_WORD } from "@/lib/domain/service-status";
import type { SourceCapability } from "@/lib/domain/types";

/** One data source (Azure) or data set (Microsoft Graph) of a connection, as it was last read. */
export interface SourceLine {
  id: SourceCapability;
  label: string;
  state: SourceReadState;
  /** Why the latest attempt did not complete, in one sentence. */
  reason: string | null;
  /** What the latest read returned: null when none is recorded, undefined while it is loading. */
  count: number | null | "not_loaded" | undefined;
  /** What the count counts. */
  unit: string;
  /** Said with the count where another page shows a different number. */
  countNote?: string;
  lastCompleteAt: string | null;
  /** A later read with limits, which is not a complete one. */
  limitedAt?: string | null;
  lastAttemptAt: string | null;
  /** The latest sync left it out. */
  skipped: boolean;
  /** When an automatic retry may start. */
  retryAt: string | null;
  /** What else is recorded about it. */
  note: string | null;
  /** Stored messages, unchanged. */
  messages: string[];
}

/** What needs a look first; the sources never read come last. */
const ORDER: readonly SourceReadState[] = [
  "unavailable",
  "partial",
  "outdated",
  "stale",
  "limited",
  "complete",
  "not_read",
];

/** A filter only helps where the list is longer than a screen shows. */
const FILTER_FROM = 8;

export function SourcesTable({
  lines,
  noun,
  staleAfterHours,
}: {
  lines: readonly SourceLine[];
  noun: "source" | "data set";
  staleAfterHours: number;
}) {
  const [chosen, setChosen] = useState<SourceReadState | "all">("all");
  const count = (s: SourceReadState) => lines.filter((l) => l.state === s).length;
  const states = DATA_STATE_WORD.filter(([s]) => count(s) > 0);
  // The state chosen before can be gone after a sync.
  const state = chosen !== "all" && count(chosen) > 0 ? chosen : "all";
  const shown = ORDER.flatMap((s) =>
    state === "all" || state === s ? lines.filter((l) => l.state === s) : [],
  );
  return (
    <div className="grid gap-3">
      {lines.length >= FILTER_FROM && states.length > 1 && (
        <Segmented
          aria-label={`Filter ${noun}s by status`}
          value={state}
          onValueChange={(v) => setChosen(v as SourceReadState | "all")}
          className="justify-self-start"
        >
          <SegmentedItem value="all">All ({lines.length})</SegmentedItem>
          {states.map(([s, word]) => (
            <SegmentedItem key={s} value={s}>
              <span className="first-letter:uppercase">{word}</span>&nbsp;({count(s)})
            </SegmentedItem>
          ))}
        </Segmented>
      )}
      <Table>
        {/* On a narrow panel every row names its own values. */}
        <TableHeader className="hidden @lg:table-header-group">
          <TableRow>
            <TableHead className="first:pl-0">
              {noun === "data set" ? "Data set" : "Data source"}
            </TableHead>
            <TableHead>Status</TableHead>
            <TableHead className="text-right">Records</TableHead>
            <TableHead>Last complete read</TableHead>
            <TableHead className="w-8 last:pr-0">
              <span className="sr-only">Details</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {shown.map((l) => (
            <Row key={l.id} line={l} />
          ))}
        </TableBody>
      </Table>
      <p className="text-xs text-muted-foreground">
        Records: what the latest read returned. Stale: no complete read in the last{" "}
        {staleAfterHours} hours (organization setting); the stored data stays visible.
      </p>
    </div>
  );
}

function Records({ line: l }: { line: SourceLine }) {
  if (l.count === undefined) return <>…</>;
  if (l.count === "not_loaded") return <span className="text-muted-foreground">Not loaded</span>;
  if (l.count === null) return <span className="text-muted-foreground">—</span>;
  return <>{formatNumber(l.count)}</>;
}

function Row({ line: l }: { line: SourceLine }) {
  const now = useNow();
  const read: ReactNode = l.limitedAt ? (
    <span title={`${formatDate(l.limitedAt, { time: true })} UTC`}>
      {relativeTime(l.limitedAt, now)}, with limits
    </span>
  ) : l.lastCompleteAt ? (
    <span title={`${formatDate(l.lastCompleteAt, { time: true })} UTC`}>
      {relativeTime(l.lastCompleteAt, now)}
    </span>
  ) : (
    <span className="text-muted-foreground">
      {l.state === "complete" || l.state === "stale" || l.state === "outdated"
        ? "Time not recorded"
        : "None yet"}
    </span>
  );
  // The badge says "stale" and "not read yet" by itself.
  const why = l.state === "complete" || l.state === "not_read" ? null : l.reason;
  return (
    <TableRow data-testid={`source-${l.id}`}>
      <TableCell className="min-w-0 py-2 align-top whitespace-normal first:pl-0">
        <p className="wrap-anywhere">{l.label}</p>
        <p className="my-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground @lg:hidden">
          <SourceStateBadge state={l.state} />
          <span>
            {typeof l.count === "number" && (
              <>
                <Records line={l} /> {l.count === 1 ? "record" : "records"} ·{" "}
              </>
            )}
            {l.limitedAt ? "Last read" : "Last complete read"}: {read}
          </span>
        </p>
        {why && <p className="text-xs wrap-anywhere text-muted-foreground">{why}</p>}
        {l.skipped && <p className="text-xs text-muted-foreground">Not part of the latest sync</p>}
        {l.retryAt && (
          <p className="text-xs text-muted-foreground">
            Retried automatically, not before {formatDate(l.retryAt, { time: true })} UTC
          </p>
        )}
      </TableCell>
      <TableCell className="hidden py-2 align-top @lg:table-cell">
        <SourceStateBadge state={l.state} />
      </TableCell>
      <TableCell className="hidden py-2 text-right align-top tabular-nums @lg:table-cell">
        <Records line={l} />
      </TableCell>
      <TableCell className="hidden py-2 align-top @lg:table-cell">{read}</TableCell>
      <TableCell className="py-1 text-right align-top last:pr-0">
        <LineDetails line={l} />
      </TableCell>
    </TableRow>
  );
}

function LineDetails({ line: l }: { line: SourceLine }) {
  const time = (iso: string | null, none: string) =>
    iso ? `${formatDate(iso, { time: true })} UTC` : none;
  return (
    <Popover>
      <PopoverTrigger
        aria-label={`View details: ${l.label}`}
        className="inline-flex size-7 items-center justify-center rounded text-primary hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none pointer-coarse:size-9"
      >
        <Info aria-hidden className="size-4" />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-96 text-sm" aria-label={l.label}>
        <p className="mb-2 font-medium">{l.label}</p>
        <dl className="grid gap-1.5 text-xs">
          {l.limitedAt && <DetailLine label="Read with limits">{time(l.limitedAt, "")}</DetailLine>}
          <DetailLine label="Last complete read">
            {time(l.lastCompleteAt, l.state === "not_read" ? "None yet" : "None recorded")}
          </DetailLine>
          <DetailLine label="Last attempt">{time(l.lastAttemptAt, "None recorded")}</DetailLine>
          <DetailLine label="Latest read">
            {l.count === undefined || l.count === "not_loaded"
              ? "Not loaded"
              : l.count === null
                ? "Number of records not recorded"
                : `${formatNumber(l.count)} ${l.unit}`}
          </DetailLine>
          {l.messages.length > 0 && (
            <DetailLine label="Technical message">
              {l.messages.map((m) => (
                <span
                  key={m}
                  className="mb-1 block font-mono text-[11px] leading-relaxed"
                  data-testid="read-message"
                >
                  {m}
                </span>
              ))}
            </DetailLine>
          )}
        </dl>
        {(l.countNote ?? l.note) && (
          <div className="mt-2 grid gap-1 border-t pt-2 text-xs text-muted-foreground">
            {l.countNote && <p>{l.countNote}</p>}
            {l.note && <p>{l.note}</p>}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

"use client";

import { useState } from "react";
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
import { AboutData, SourceStateBadge } from "@/features/shared/capability-read-state";
import { DetailLine } from "@/features/shared/read-details";
import { useNow } from "@/lib/data/use-now";
import { formatDate, formatNumber, relativeTime } from "@/lib/domain/format";
import { SOURCE_READ_LABEL, type SourceReadState } from "@/lib/domain/read-status";
import { DATA_STATE_WORD } from "@/lib/domain/service-status";
import type { SourceCapability } from "@/lib/domain/types";

/** How many records the latest read returned, or the word that stands where no number is known. */
export type RecordCount =
  | {
      value: number;
      /** Records can be missing from the answer, so there are at least that many. */
      minimum?: boolean;
      /** The read the number is from, when a later one returned none. */
      earlier?: string | null;
    }
  | { value: null; text: string; why: string };

/** One data source (Azure) or data set (Microsoft Graph) of a connection, as it was last read. */
export interface SourceLine {
  id: SourceCapability;
  label: string;
  state: SourceReadState;
  /** Why the latest attempt did not complete, in one sentence. */
  reason: string | null;
  records: RecordCount;
  /** What the records are. */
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

const WORD = Object.fromEntries(
  DATA_STATE_WORD.map(([s, word]) => [s, word[0]!.toUpperCase() + word.slice(1)]),
) as Record<SourceReadState, string>;

/**
 * One line for each source: what it is, its state, how many records and when it was read. Why a
 * state is what it is, and every other date, stand in the details of the line.
 */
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
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        {lines.length >= FILTER_FROM && states.length > 1 ? (
          <Segmented
            aria-label={`Filter ${noun}s by status`}
            value={state}
            onValueChange={(v) => setChosen(v as SourceReadState | "all")}
          >
            <SegmentedItem value="all">All ({lines.length})</SegmentedItem>
            {states.map(([s]) => (
              <SegmentedItem key={s} value={s}>
                {WORD[s]} ({count(s)})
              </SegmentedItem>
            ))}
          </Segmented>
        ) : (
          <span className="text-xs text-muted-foreground">
            {lines.length} {noun}s
          </span>
        )}
        <AboutData
          title={noun === "data set" ? "Data sets" : "Data sources"}
          text={
            <>
              <p>
                <b>Records</b>: what the latest read returned. “At least”: records can be missing
                from that answer.
                {lines.some((l) => l.records.value === null && l.records.text === "No access") &&
                  " Your role does not include their number."}
              </p>
              <p>
                <b>Last read</b>: when the stored data was read.
              </p>
              <p>
                <b>{WORD.stale}</b>: no complete read in the last {staleAfterHours} hours
                (organization setting). <b>{WORD.outdated}</b>: a later attempt did not complete.
                The stored data stays visible in both cases.
              </p>
            </>
          }
        />
      </div>
      <Table>
        {/* On a narrow panel every row names its own values. */}
        <TableHeader className="hidden @lg:table-header-group">
          <TableRow>
            <TableHead className="first:pl-0">
              {noun === "data set" ? "Data set" : "Data source"}
            </TableHead>
            <TableHead>Status</TableHead>
            <TableHead className="text-right">Records</TableHead>
            <TableHead>Last read</TableHead>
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
    </div>
  );
}

/** "41", "At least 27" or "None so far": a zero stands only for a complete, empty answer. */
const numberText = (r: Extract<RecordCount, { value: number }>) =>
  !r.minimum
    ? formatNumber(r.value)
    : r.value
      ? `At least ${formatNumber(r.value)}`
      : "None so far";

function Records({ line: { records: r } }: { line: SourceLine }) {
  if (r.value === null) return <span className="text-muted-foreground">{r.text}</span>;
  return (
    <>
      {numberText(r)}
      {r.earlier && <span className="text-xs text-muted-foreground"> (earlier read)</span>}
    </>
  );
}

/** The same in the line of a narrow panel; null where the state beside it says it already. */
function recordsLine({ records: r, state }: SourceLine): string | null {
  if (r.value === null)
    return state === "not_read" || state === "unavailable" || r.text === "—"
      ? null
      : `Records: ${r.text === "…" ? r.text : r.text.toLowerCase()}`;
  const text =
    r.minimum && !r.value
      ? "No records so far"
      : `${numberText(r)} ${r.value === 1 ? "record" : "records"}`;
  return r.earlier ? `${text} (earlier read)` : text;
}

/** The same in full, for the details. */
function recordsDetail({ records: r, unit }: SourceLine): string {
  if (r.value === null) return r.why;
  const text = r.minimum && !r.value ? `No ${unit} so far` : `${numberText(r)} ${unit}`;
  return r.earlier ? `Did not complete. Read of ${r.earlier}: ${text}` : text;
}

/**
 * When the stored data was read. A read in part or with limits counts here as well: the state
 * beside it says so, and the last complete one stands in the details.
 */
function LastRead({ line: l }: { line: SourceLine }) {
  const now = useNow();
  const at = l.limitedAt ?? (l.state === "partial" ? l.lastAttemptAt : l.lastCompleteAt);
  if (at)
    return <span title={`${formatDate(at, { time: true })} UTC`}>{relativeTime(at, now)}</span>;
  return (
    <span className="text-muted-foreground">
      {l.state === "not_read" || l.state === "unavailable" ? "None yet" : "Time not recorded"}
    </span>
  );
}

function Row({ line: l }: { line: SourceLine }) {
  const badge = <SourceStateBadge state={l.state} word={WORD[l.state]} why={l.reason} />;
  const records = recordsLine(l);
  return (
    <TableRow data-testid={`source-${l.id}`}>
      <TableCell className="min-w-0 py-1.5 whitespace-normal first:pl-0">
        <p className="wrap-anywhere">{l.label}</p>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground @lg:hidden">
          {badge}
          <span>
            {records && `${records} · `}
            {l.state === "not_read" || l.state === "unavailable" ? null : <LastRead line={l} />}
          </span>
        </p>
      </TableCell>
      <TableCell className="hidden py-1.5 @lg:table-cell">{badge}</TableCell>
      <TableCell className="hidden py-1.5 text-right tabular-nums @lg:table-cell">
        <Records line={l} />
      </TableCell>
      <TableCell className="hidden py-1.5 @lg:table-cell">
        <LastRead line={l} />
      </TableCell>
      <TableCell className="py-1 text-right last:pr-0">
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
        <p className="font-medium">{l.label}</p>
        {l.reason && <p className="mt-1 text-xs wrap-anywhere">{l.reason}</p>}
        <dl className="mt-2 grid gap-1.5 text-xs">
          <DetailLine label="Status">{SOURCE_READ_LABEL[l.state]}</DetailLine>
          <DetailLine label="Records">{recordsDetail(l)}</DetailLine>
          {l.limitedAt && <DetailLine label="Read with limits">{time(l.limitedAt, "")}</DetailLine>}
          <DetailLine label="Last complete read">
            {time(
              l.lastCompleteAt,
              l.state === "complete" || l.state === "stale" || l.state === "outdated"
                ? "Time not recorded"
                : "None yet",
            )}
          </DetailLine>
          <DetailLine label="Last attempt">{time(l.lastAttemptAt, "None recorded")}</DetailLine>
          {l.skipped && <DetailLine label="Latest sync">Did not include it</DetailLine>}
          {l.retryAt && (
            <DetailLine label="Automatic retry">Not before {time(l.retryAt, "")}</DetailLine>
          )}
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
        {((l.records.value !== null && l.countNote) || l.note) && (
          <div className="mt-2 grid gap-1 border-t pt-2 text-xs text-muted-foreground">
            {l.records.value !== null && l.countNote && <p>{l.countNote}</p>}
            {l.note && <p>{l.note}</p>}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

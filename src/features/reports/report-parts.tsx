"use client";

import { AlertTriangle, RefreshCw } from "lucide-react";
import type { ReactNode } from "react";
import { errorText } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { TableScroll } from "@/components/ui/table";
import { PagedResults } from "@/components/shared/pagination";
import { usePagedItems } from "@/lib/use-page";
import { cn } from "@/lib/utils";
import { tileCount } from "@/features/shared/tile-count";
import type { CsvColumn } from "@/lib/domain/csv";
import { formatNumber } from "@/lib/domain/format";
import { sourceReads, sourceReadsText } from "@/lib/domain/read-status";
import type { Capability, Connection, Subscription } from "@/lib/domain/types";
import type { ReportParams } from "./report-types";

/**
 * Parts every report is built from (O-3). A report is read away from the app, printed or as a
 * PDF, so a section never disappears: one that is loading, could not be loaded, or has no data
 * because its source was not read says exactly that, in text that also prints.
 */

/** Rows offered as the CSV download for a report, alongside the printable view. */
export interface ReportCsv {
  name: string;
  rows: readonly unknown[];
  columns: CsvColumn<unknown>[];
  /** Why the report covers only part of the data; the CSV is then named `…-partial`. */
  partial?: string | null;
}

export interface Built {
  body: ReactNode;
  csv: ReportCsv | null;
  /** Shown above the report when it covers only part of the data (F-402). */
  partial?: string | null;
  /** A section is still loading: the report is not ready to be printed. */
  pending?: boolean;
  /** Titles of the sections that could not be loaded, also named above the report. */
  missing?: string[];
}

/** One section with its own query. */
export interface Extra {
  node: ReactNode;
  pending: boolean;
  missing: string | null;
}

/** The parts of a query a section needs. */
export interface SectionQuery<T> {
  data: T | undefined;
  error: unknown;
  refetch: () => unknown;
}

export function Section({
  title,
  children,
  note,
}: {
  title: string;
  children: ReactNode;
  note?: string;
}) {
  return (
    <section className="break-inside-avoid-page border-t pt-5">
      <h2 className="text-base font-semibold">{title}</h2>
      {note && <p className="mt-0.5 text-xs text-muted-foreground">{note}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

/**
 * On the screen a long table has pages like every list; on paper all its rows are there, because
 * the rows of the other pages are only hidden from the screen.
 */
export function SimpleTable<T>({
  rows,
  columns,
  limit = 200,
  empty = "None",
}: {
  rows: readonly T[];
  columns: { header: string; cell: (r: T) => ReactNode; className?: string }[];
  limit?: number;
  empty?: string;
}) {
  const listed = rows.slice(0, limit);
  const { visible, pagination } = usePagedItems(listed, "rows");
  const first = (pagination.page - 1) * pagination.pageSize;
  if (!rows.length) return <p className="text-sm text-muted-foreground">{empty}</p>;
  return (
    <>
      <PagedResults pagination={pagination} footerClassName="border-t px-0">
        <TableScroll>
          <table className="w-full text-left text-xs">
            <thead className="border-b text-muted-foreground">
              <tr>
                {columns.map((c) => (
                  <th
                    key={c.header}
                    scope="col"
                    className={`py-1.5 pr-3 font-medium ${c.className ?? ""}`}
                  >
                    {c.header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y">
              {listed.map((r, i) => (
                <tr
                  key={i}
                  className={cn(
                    "break-inside-avoid",
                    (i < first || i >= first + visible.length) && "hidden print:table-row",
                  )}
                >
                  {columns.map((c) => (
                    <td key={c.header} className={`py-1.5 pr-3 align-top ${c.className ?? ""}`}>
                      {c.cell(r)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      </PagedResults>
      {rows.length > limit && (
        <p className="mt-2 text-xs text-muted-foreground">
          The report lists {limit} of {formatNumber(rows.length)} rows. The CSV download contains
          all of them.
        </p>
      )}
    </>
  );
}

function NotLoaded({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const { message, code } = errorText(error);
  return (
    <div
      data-testid="report-section-unavailable"
      className="flex items-start gap-2.5 rounded-lg border border-warning/40 bg-warning/5 p-3 text-sm"
    >
      <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
      <div className="min-w-0 space-y-1">
        <p className="font-medium">This section could not be loaded</p>
        <p className="text-muted-foreground">
          It is missing from this report. This does not mean that there is nothing to report.
        </p>
        <p className="text-xs wrap-anywhere text-muted-foreground">
          {message}
          {code && ` Error code ${code}.`}
        </p>
        <Button size="sm" variant="outline" onClick={onRetry} className="no-print mt-1">
          <RefreshCw aria-hidden /> Try again
        </Button>
      </div>
    </div>
  );
}

/** A section with its own query: its content, or that it is loading or could not be loaded. */
export function sectionOf<T>(
  q: SectionQuery<T>,
  title: string,
  render: (data: T) => ReactNode,
): Extra {
  // Data already loaded stays usable when a later refresh fails.
  if (q.data !== undefined) return { node: render(q.data), pending: false, missing: null };
  if (q.error)
    return {
      node: (
        <Section title={title}>
          <NotLoaded error={q.error} onRetry={() => void q.refetch()} />
        </Section>
      ),
      pending: false,
      missing: title,
    };
  return {
    node: (
      <Section title={title}>
        <p role="status" className="text-sm text-muted-foreground">
          This section has not finished loading.
        </p>
      </Section>
    ),
    pending: true,
    missing: null,
  };
}

/** The report's own data could not be loaded: it says so instead of loading forever. */
export function notLoaded(q: SectionQuery<unknown>, title: string): Built | null {
  if (!q.error) return null;
  const { node } = sectionOf({ ...q, data: undefined }, title, () => null);
  return { csv: null, body: node, missing: [title] };
}

/** A report followed by the sections that have their own query. */
export function withSections(base: Built | null, ...extra: Extra[]): Built | null {
  return (
    base && {
      ...base,
      body: (
        <>
          {base.body}
          {extra.map((x, i) => (
            <div key={i} className="contents">
              {x.node}
            </div>
          ))}
        </>
      ),
      pending: !!base.pending || extra.some((x) => x.pending),
      missing: [
        ...(base.missing ?? []),
        ...extra.map((x) => x.missing).filter((x): x is string => x !== null),
      ],
    }
  );
}

/** Names the sections a report does not contain, above it. */
export function missingNotice(missing: readonly string[] | undefined): string | null {
  if (!missing?.length) return null;
  return `Not in this report, because ${missing.length === 1 ? "it" : "they"} could not be loaded: ${missing.join("; ")}.`;
}

/** The connections that read a report's scope: the subscription's own, or all of the client. */
export function reportConnections(
  connections: readonly Connection[],
  subscriptions: readonly Pick<Subscription, "id" | "connectionId">[],
  p: Pick<ReportParams, "subscription">,
): Connection[] {
  const own = p.subscription
    ? subscriptions.find((s) => s.id === p.subscription)?.connectionId
    : null;
  return own ? connections.filter((c) => c.id === own) : [...connections];
}

export interface ReportRead {
  /** Every connection read the source completely at least once: no rows is Microsoft's answer. */
  confirmed: boolean;
  /** What to know about the read, or null when it is complete and current. */
  note: string | null;
  /** The text of an empty list: `none` only when that is confirmed. */
  empty: (none: string) => string;
  /** A count of the source's records, or why there is none; never 0 for an unread source. */
  count: (n: number, hint: string) => { value: string; hint: string };
}

/** The read of one source behind a report. */
export function reportRead(
  connections: readonly Connection[],
  capability: Capability,
  at: { now: Date; staleAfterHours: number },
): ReportRead {
  const reads = sourceReads(connections, capability, at.now, at.staleAfterHours);
  const confirmed = reads.length > 0 && reads.every((r) => r.hasCompleteRead);
  const note = reads.length ? sourceReadsText(reads) : "No cloud connection in this scope.";
  return {
    confirmed,
    note,
    empty: (none) => (confirmed || !note ? none : note),
    count: (n, hint) => {
      const t = tileCount(n, capability, { state: "ready", connections }, "", null, at);
      const counted = /^\d/.test(t.value ?? "");
      return {
        value: t.value ?? "Not available",
        hint: counted ? [hint, t.hint].filter(Boolean).join(". ") : (t.hint ?? hint),
      };
    },
  };
}

export function csv<T>(name: string, rows: readonly T[], columns: CsvColumn<T>[]): ReportCsv {
  return { name, rows, columns: columns as CsvColumn<unknown>[] };
}

/**
 * CSV of a source's records. Without records and without a complete read the file holds one row
 * that says why, because an empty file would read as "none".
 */
export function csvOfSource<T>(
  name: string,
  rows: readonly T[],
  columns: CsvColumn<T>[],
  read: Pick<ReportRead, "confirmed" | "note">,
): ReportCsv {
  if (rows.length || read.confirmed || !read.note) return csv(name, rows, columns);
  return csv<null>(
    name,
    [null],
    [
      ...columns.map((c) => ({ header: c.header, value: () => "" })),
      { header: "Data", value: () => read.note! },
    ],
  );
}

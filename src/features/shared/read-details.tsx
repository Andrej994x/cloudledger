"use client";

import { Info } from "lucide-react";
import type { ReactNode } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useNow } from "@/lib/data/use-now";
import { formatDate, relativeTime } from "@/lib/domain/format";
import { CAPABILITY_SHORT } from "@/lib/domain/freshness";
import { SOURCE_READ_LABEL, type SourceRead } from "@/lib/domain/read-status";
import { cn } from "@/lib/utils";

/**
 * "View details": the technical side of a short message (C7.3). The page shows one plain
 * sentence; the stored message with its HTTP status and Microsoft's code, and the times of the
 * last attempt and the last complete read, open on request and are never shortened or reworded.
 */
export function DetailsPopover({
  children,
  label = "View details",
  title,
  className,
}: {
  children: ReactNode;
  label?: string;
  /** Names the control for screen readers when several stand on one page. */
  title: string;
  className?: string;
}) {
  return (
    <Popover>
      <PopoverTrigger
        aria-label={`${label}: ${title}`}
        className={cn(
          "inline-flex items-center gap-1 rounded-sm text-xs font-medium text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none print:hidden pointer-coarse:min-h-8",
          className,
        )}
      >
        <Info aria-hidden className="size-3.5 shrink-0" />
        {label}
      </PopoverTrigger>
      <PopoverContent className="w-96 text-sm" aria-label={title}>
        {children}
      </PopoverContent>
    </Popover>
  );
}

/**
 * A stored text that may be long or technical: its readable form in the row, cut to two lines,
 * and the original under "View details" when anything was reworded or cut (C7.3).
 */
export function StoredText({
  text,
  original,
  title,
  className,
}: {
  text: string | null;
  original: string | null;
  title: string;
  className?: string;
}) {
  if (!text) return null;
  return (
    <span className={cn("block", className)}>
      <span className="line-clamp-2 wrap-anywhere">{text}</span>
      {original && (original !== text || text.length > 110) && (
        <DetailsPopover title={title}>
          <p className="font-mono text-xs leading-relaxed wrap-anywhere">{original}</p>
        </DetailsPopover>
      )}
    </span>
  );
}

/** One label and value of the details; "Not recorded" stands for a time that is not stored. */
export function DetailLine({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[7.5rem_minmax(0,1fr)] gap-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="wrap-anywhere">{children}</dd>
    </div>
  );
}

function When({ iso, none }: { iso: string | null; none: string }) {
  const now = useNow();
  if (!iso) return <span className="text-muted-foreground">{none}</span>;
  return (
    <>
      {formatDate(iso, { time: true })} UTC{" "}
      <span className="text-muted-foreground">({relativeTime(iso, now)})</span>
    </>
  );
}

/** Attempt, last complete read and the unchanged message of each source read. */
export function SourceReadList({
  reads,
  by = "connection",
}: {
  reads: readonly SourceRead[];
  /** "source" when all belong to one connection, whose name then is not repeated. */
  by?: "connection" | "source";
}) {
  return (
    <ul className="divide-y">
      {reads.map((r) => (
        <li key={`${r.connectionId}|${r.capability}`} className="py-2.5 first:pt-0 last:pb-0">
          {by === "source" ? (
            <p className="mb-1 font-medium first-letter:uppercase">
              {CAPABILITY_SHORT[r.capability]}
            </p>
          ) : (
            <p className="mb-1 font-medium wrap-anywhere">
              {r.connection}
              <span className="font-normal text-muted-foreground">
                {" "}
                · {CAPABILITY_SHORT[r.capability]}
              </span>
            </p>
          )}
          <dl className="grid gap-1 text-xs">
            <DetailLine label="State">{SOURCE_READ_LABEL[r.state]}</DetailLine>
            <DetailLine label="Last attempt">
              <When iso={r.lastAttemptAt} none={r.state === "not_read" ? "None" : "Not recorded"} />
            </DetailLine>
            <DetailLine label="Last complete read">
              <When iso={r.lastCompleteAt} none="None yet" />
            </DetailLine>
            {r.message && (
              <DetailLine label="Technical message">
                <span className="font-mono text-[11px] leading-relaxed" data-testid="read-message">
                  {r.message}
                </span>
              </DetailLine>
            )}
          </dl>
        </li>
      ))}
    </ul>
  );
}

/** The reads that leave something to explain, or undefined: then a tile has no details at all. */
export function readDetails(
  reads: readonly SourceRead[] | undefined,
  title: string,
): ReactNode | undefined {
  return reads?.some((r) => r.state !== "complete") ? (
    <ReadDetails reads={reads} title={title} />
  ) : undefined;
}

/** "View details" for the reads behind a value; nothing when there is nothing to explain. */
export function ReadDetails({
  reads,
  title,
  className,
}: {
  reads: readonly SourceRead[] | undefined;
  title: string;
  className?: string;
}) {
  const open = (reads ?? []).filter((r) => r.state !== "complete");
  if (!open.length) return null;
  return (
    <DetailsPopover title={title} className={className}>
      <SourceReadList reads={open} />
    </DetailsPopover>
  );
}

"use client";

import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  CircleDashed,
  CircleHelp,
  Clock,
  ExternalLink,
  Info,
  type LucideIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { useRepoQuery } from "@/lib/data/hooks";
import { useNow } from "@/lib/data/use-now";
import { useWorkspace } from "@/lib/data/workspace-context";
import { formatDate, relativeTime } from "@/lib/domain/format";
import {
  SOURCE_READ_LABEL,
  sourceReads,
  type SourceRead,
  type SourceReadState,
} from "@/lib/domain/read-status";
import type { Capability } from "@/lib/domain/types";
import {
  CONNECTIONS_FAILED,
  connectionsLookup,
  type ConnectionsLookup,
} from "./connections-lookup";
import { DetailsPopover, SourceReadList } from "./read-details";

const STATE_STYLE: Record<
  SourceReadState,
  { variant: "success" | "warning" | "danger" | "muted"; icon: LucideIcon }
> = {
  complete: { variant: "success", icon: CheckCircle2 },
  limited: { variant: "muted", icon: Info },
  outdated: { variant: "warning", icon: AlertTriangle },
  stale: { variant: "warning", icon: Clock },
  partial: { variant: "warning", icon: CircleDashed },
  unavailable: { variant: "danger", icon: Ban },
  not_read: { variant: "muted", icon: CircleHelp },
};

/** `word` is a shorter one for a narrow column; the full label and `why` are then its tooltip. */
export function SourceStateBadge({
  state,
  word,
  why,
}: {
  state: SourceReadState;
  word?: string;
  why?: string | null;
}) {
  const { variant, icon: Icon } = STATE_STYLE[state];
  return (
    <Badge
      variant={variant}
      data-testid="source-state"
      title={word && [SOURCE_READ_LABEL[state], why].filter(Boolean).join(". ")}
    >
      <Icon aria-hidden />
      {word ?? SOURCE_READ_LABEL[state]}
    </Badge>
  );
}

/** Rows listed before "Show all"; the ones with something to explain come first. */
const FIRST = 3;

export interface StateSource {
  capability: Capability;
  /** Microsoft source name, for example "Azure Advisor". */
  provider: string;
}

/** Reads of one connection that say the same: several sources of a page then take one row. */
interface ReadGroup {
  key: string;
  providers: string[];
  connection: string;
  state: SourceReadState;
  reason: string | null;
  lastAttemptAt: string | null;
  lastCompleteAt: string | null;
  hasCompleteRead: boolean;
  reads: SourceRead[];
}

const oldestOf = (times: readonly (string | null)[]): string | null =>
  times.filter((t): t is string => !!t).sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null;

const shownTime = (at: string | null) => at && formatDate(at, { time: true });

function groupReads(sources: readonly { provider: string; reads: SourceRead[] }[]): ReadGroup[] {
  const groups = new Map<string, ReadGroup>();
  for (const { provider, reads } of sources)
    for (const r of reads) {
      const key = [r.connectionId, r.state, r.reason].join("|");
      const g = groups.get(key);
      if (!g) {
        groups.set(key, { ...r, key, providers: [provider], reads: [r] });
        continue;
      }
      if (!g.providers.includes(provider)) g.providers.push(provider);
      g.reads.push(r);
      // One time for all of them only when it is the same; each has its own under the details.
      if (shownTime(g.lastAttemptAt) !== shownTime(r.lastAttemptAt)) g.lastAttemptAt = null;
      g.lastCompleteAt = oldestOf([g.lastCompleteAt, r.lastCompleteAt]);
      g.hasCompleteRead &&= r.hasCompleteRead;
    }
  return [...groups.values()];
}

/**
 * N10, N13 and C7.3: the state of the reads behind the records of a page, for each connection in
 * scope: a word for the state, when it was last read completely and, apart from that, when a
 * later attempt did not complete and why. It never claims that a scope is complete beyond that.
 * The stored message with Microsoft's code is under "View details", and what the source contains
 * and leaves out under "About this data".
 */
export function CapabilityReadState({
  capability,
  provider,
  also = NO_SOURCES,
  clientId,
  connections: given,
  onlyWhenComplete = false,
  about,
  aboutHref,
}: StateSource & {
  /** Further sources of the same page; those in the same state share one row. */
  also?: readonly StateSource[];
  clientId: string | null;
  /** Connections already loaded by the page; read here otherwise. */
  connections?: ConnectionsLookup;
  /** Another notice on the page explains reads that did not complete or are stale. */
  onlyWhenComplete?: boolean;
  /** What the source contains and what it does not say. */
  about?: ReactNode;
  /** Microsoft's documentation of the source. */
  aboutHref?: string;
}) {
  const loaded = useRepoQuery(
    ["connections", "read-state", clientId],
    (r) => r.listConnections(clientId),
    { enabled: !given },
  );
  const { organization } = useWorkspace();
  const now = useNow();
  const lookup = given ?? connectionsLookup(loaded);
  const [all, setAll] = useState(false);
  const staleAfterHours = organization.settings.stale_after_hours;
  const sources = [{ capability, provider }, ...also];
  const groups = groupReads(
    sources.map((s) => ({
      provider: s.provider,
      reads: sourceReads(lookup.connections, s.capability, now, staleAfterHours),
    })),
  );
  const info = about && <AboutData title={provider} text={about} href={aboutHref} />;
  if (lookup.state === "failed")
    return (
      <p className="mb-3 text-xs text-muted-foreground" data-testid={`read-state-${capability}`}>
        {provider} read state unknown: {CONNECTIONS_FAILED} {info}
      </p>
    );
  if (!groups.length || (onlyWhenComplete && groups.some((g) => g.state !== "complete")))
    return info ? <div className="mb-3 flex justify-end">{info}</div> : null;
  const open = groups.filter((g) => g.state !== "complete");
  const complete = groups.filter((g) => g.state === "complete");
  // Several complete reads take one line, with the oldest of them. A read with something to
  // explain always keeps its own row.
  const folded = complete.length > 1 && complete.every((g) => g.lastCompleteAt) ? complete : [];
  const rows = folded.length ? open : [...open, ...complete];
  const shown = all ? rows : rows.slice(0, FIRST);
  // With several sources one connection can take several rows.
  const noun = also.length ? "reads" : "connections";
  return (
    <div
      className="mb-3 flex flex-wrap items-start justify-between gap-x-4 rounded-md border bg-surface-muted px-3 py-1.5 text-xs"
      data-testid={`read-state-${capability}`}
    >
      <div className="min-w-0 flex-1 basis-72">
        <ul className="space-y-1" aria-label={`${provider} read state`}>
          {shown.map((g) => (
            <ReadGroupRow key={g.key} group={g} staleAfterHours={staleAfterHours} />
          ))}
          {folded.length > 0 && <CompleteReadsRow groups={folded} />}
        </ul>
        {rows.length > FIRST && (
          <button
            type="button"
            className="mt-1 min-h-6 text-xs font-medium text-primary hover:underline print:hidden"
            aria-expanded={all}
            onClick={() => setAll((v) => !v)}
          >
            {all
              ? `Show fewer ${noun}`
              : folded.length
                ? `Show all ${open.length} ${noun} not read completely or stale`
                : `Show all ${rows.length} ${noun} (${open.length} not read completely or stale)`}
          </button>
        )}
      </div>
      {info}
    </div>
  );
}

const NO_SOURCES: readonly StateSource[] = [];

/** What a source contains and what it does not say, with Microsoft's documentation. */
export function AboutData({
  title,
  text,
  href,
}: {
  title: string;
  text: ReactNode;
  href?: string;
}) {
  return (
    <DetailsPopover title={title} label="About this data" className="font-normal">
      <p className="mb-1 font-medium">{title}</p>
      <div className="space-y-2 text-muted-foreground">{text}</div>
      {href && (
        <a
          href={href}
          target="_blank"
          rel="noreferrer noopener"
          className="mt-2 inline-flex items-center gap-1 text-primary underline"
        >
          Microsoft documentation <ExternalLink aria-hidden className="size-3" />
        </a>
      )}
    </DetailsPopover>
  );
}

/** Connections whose last read was complete and is not stale, as one line. */
function CompleteReadsRow({ groups }: { groups: readonly ReadGroup[] }) {
  const now = useNow();
  const oldest = oldestOf(groups.map((g) => g.lastCompleteAt))!;
  const providers = [...new Set(groups.flatMap((g) => g.providers))].join(", ");
  const connections = new Set(groups.flatMap((g) => g.reads.map((r) => r.connectionId))).size;
  return (
    <li className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
      <SourceStateBadge state="complete" />
      <span className="min-w-0 font-medium wrap-anywhere">
        {providers}{" "}
        <span className="font-normal text-muted-foreground">
          · {connections} connection{connections === 1 ? "" : "s"}
        </span>
      </span>
      <span className="text-muted-foreground" title={`${formatDate(oldest, { time: true })} UTC`}>
        Oldest complete read {relativeTime(oldest, now)}
      </span>
      <DetailsPopover title={`${providers}, ${connections} connections`}>
        <SourceReadList reads={groups.flatMap((g) => g.reads)} />
      </DetailsPopover>
    </li>
  );
}

function ReadGroupRow({
  group: g,
  staleAfterHours,
}: {
  group: ReadGroup;
  staleAfterHours: number;
}) {
  const now = useNow();
  const providers = g.providers.join(", ");
  return (
    <li className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
      <SourceStateBadge state={g.state} />
      <span className="min-w-0 font-medium wrap-anywhere">
        {providers} <span className="font-normal text-muted-foreground">· {g.connection}</span>
      </span>
      {g.state !== "not_read" && (
        <span
          className={g.state === "stale" ? "font-medium text-warning" : "text-muted-foreground"}
          title={
            g.state === "stale"
              ? `Older than the ${staleAfterHours}-hour threshold set in the organization settings`
              : undefined
          }
        >
          {g.lastCompleteAt
            ? `Last complete read ${formatDate(g.lastCompleteAt, { time: true })} (${relativeTime(g.lastCompleteAt, now)})`
            : g.hasCompleteRead
              ? "Last complete read: time not recorded"
              : "No complete read yet"}
        </span>
      )}
      {g.reason && (
        <span className="text-muted-foreground">
          Last attempt{g.lastAttemptAt ? ` ${formatDate(g.lastAttemptAt, { time: true })}` : ""}:{" "}
          {g.reason}
        </span>
      )}
      {(g.reads.length > 1 || g.reads.some((r) => r.message)) && (
        <DetailsPopover title={`${providers}, ${g.connection}`}>
          <SourceReadList reads={g.reads} by={g.reads.length > 1 ? "source" : "connection"} />
        </DetailsPopover>
      )}
    </li>
  );
}

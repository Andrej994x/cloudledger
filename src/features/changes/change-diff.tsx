"use client";

import { Info } from "lucide-react";
import type { ReactNode } from "react";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { Fact, Facts, TechnicalDetails } from "@/features/shared/record-panel";
import { formatDate } from "@/lib/domain/format";
import { redactAt } from "@/lib/domain/redact";
import { typeLabel } from "@/lib/domain/resource-types";
import type { Change, DiffEntry } from "@/lib/domain/types";

const SHORT = 60;

/** A stored value as text, secrets replaced; also where it was stored before a rule existed. */
export function valueText(path: string, v: unknown): string | null {
  if (v === undefined || v === null) return null;
  const safe = redactAt(path, v);
  return typeof safe === "string" ? safe : JSON.stringify(safe);
}

/**
 * A value short enough for a table row, or null for a long, structured or multi-line one: the
 * row then says that the property changed, and the value is in the details.
 */
export function shortValue(text: string | null): string | null {
  if (text === null) return "not set";
  const t = text.trim();
  if (!t) return "empty";
  return t.length <= SHORT && !/[\n{[]/.test(t) ? t : null;
}

/** `properties.siteConfig.minTlsVersion` → `siteConfig.minTlsVersion`. */
export function shortPath(path: string): string {
  return path.replace(/^properties\./, "");
}

export interface ValueChange {
  path: string;
  before: string | null;
  after: string | null;
  /** Microsoft's or CloudLedger's word for the change of this property, when there is one. */
  kind?: string | null;
}

/** One property of a table row: its name and, when short, its value before and after. */
export function ValueChangeLine({ change: c }: { change: ValueChange }) {
  const before = shortValue(c.before);
  const after = shortValue(c.after);
  return (
    <li className="wrap-anywhere">
      <span className="font-mono">{shortPath(c.path)}</span>{" "}
      {before !== null && after !== null ? (
        <>
          <del className="text-danger">{before}</del>
          <span aria-hidden> → </span>
          <span className="sr-only"> changed to </span>
          <ins className="text-success no-underline">{after}</ins>
        </>
      ) : (
        <span className="text-muted-foreground">changed; values in details</span>
      )}
    </li>
  );
}

/** Before and after in full, as stored, each in its own block. */
export function ValueChangeList({ changes }: { changes: readonly ValueChange[] }) {
  return (
    <ul className="space-y-4">
      {changes.map((c) => (
        <li key={c.path} className="min-w-0">
          <p className="font-mono text-xs font-medium wrap-anywhere">{c.path}</p>
          {c.kind && <p className="text-xs text-muted-foreground">{c.kind}</p>}
          <dl className="mt-1.5 grid gap-2 sm:grid-cols-2">
            {(
              [
                ["Before", c.before],
                ["After", c.after],
              ] as const
            ).map(([label, value]) => (
              <div key={label} className="min-w-0">
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="mt-0.5 rounded-md border bg-surface-muted p-2 font-mono text-xs wrap-anywhere whitespace-pre-wrap">
                  {value === null ? (
                    <span className="font-sans text-muted-foreground">Not set</span>
                  ) : value.trim() === "" ? (
                    <span className="font-sans text-muted-foreground">Empty text</span>
                  ) : (
                    pretty(value)
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </li>
      ))}
    </ul>
  );
}

/** JSON on separate lines; any other text as it is. */
function pretty(text: string): string {
  if (!/^\s*[[{]/.test(text)) return text;
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

/**
 * "View details" of a change, with room for long values: what changed first, then when, by whom
 * and where that is known from. IDs come last.
 */
export function ChangeDetails({
  title,
  source,
  children,
}: {
  title: string;
  /** Who recorded it, and how the values are shown. */
  source: string;
  children: ReactNode;
}) {
  return (
    <Sheet>
      <SheetTrigger
        aria-label={`View details: ${title}`}
        className="inline-flex items-center gap-1 rounded-sm text-xs font-medium text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none print:hidden pointer-coarse:min-h-8"
      >
        <Info aria-hidden className="size-3.5 shrink-0" />
        View details
      </SheetTrigger>
      <SheetContent className="sm:max-w-2xl lg:max-w-3xl">
        <SheetHeader>
          <SheetTitle className="wrap-anywhere">{title}</SheetTitle>
          <SheetDescription>{source}</SheetDescription>
        </SheetHeader>
        <SheetBody className="space-y-5">{children}</SheetBody>
      </SheetContent>
    </Sheet>
  );
}

/** Before → after of a change CloudLedger detected: short in the row, in full in the details. */
export function ChangeDiff({
  diff,
  title = "Detected change",
  initial = 1,
  facts,
  resourceId,
}: {
  diff: readonly DiffEntry[];
  title?: string;
  initial?: number;
  /** When, by whom and where: `Fact`s for the details. */
  facts?: ReactNode;
  /** Microsoft's ID of the resource. */
  resourceId?: string | null;
}) {
  if (diff.length === 0) return null;
  const changes = diff.map((d) => ({
    path: d.path,
    before: valueText(d.path, d.before),
    after: valueText(d.path, d.after),
  }));
  return (
    <div className="mt-0.5 flex flex-wrap items-baseline gap-x-3 text-xs">
      <ul className="min-w-0 space-y-0.5">
        {changes.slice(0, initial).map((c) => (
          <ValueChangeLine key={c.path} change={c} />
        ))}
      </ul>
      {changes.length > initial && (
        <p className="text-muted-foreground">
          and {changes.length - initial} more propert
          {changes.length - initial === 1 ? "y" : "ies"}
        </p>
      )}
      <ChangeDetails
        title={title}
        source="Detected by CloudLedger from two inventory snapshots. Values are as stored; secrets are replaced."
      >
        <section className="space-y-3">
          <h3 className="text-sm font-semibold">Property changes ({changes.length})</h3>
          <ValueChangeList changes={changes} />
        </section>
        {facts && <Facts>{facts}</Facts>}
        {resourceId && <TechnicalDetails ids={[["Resource ID", resourceId]]} />}
      </ChangeDetails>
    </div>
  );
}

export const CHANGE_TYPE_LABELS = {
  created: "Created",
  deleted: "Deleted",
  config_changed: "Configuration",
  tags_changed: "Tags",
  status_changed: "Status",
  classification_changed: "Classification",
  finding_opened: "Finding opened",
  finding_resolved: "Finding resolved",
} as const;

export const CHANGE_SOURCE_LABELS = {
  sync: "Detected by sync",
  activity_log: "Azure Activity Log",
  user: "CloudLedger user",
} as const;

/** When a change was detected and what is known about who made it. */
export function DetectedFacts({ change: c, client }: { change: Change; client?: string }) {
  return (
    <>
      <Fact label="Kind of change">{CHANGE_TYPE_LABELS[c.changeType]}</Fact>
      {c.resourceType && (
        <Fact label="Resource type">
          <span title={c.resourceType}>{typeLabel(c.resourceType)}</span>
        </Fact>
      )}
      <Fact label="Detected">{formatDate(c.detectedAt, { time: true })} UTC</Fact>
      {c.providerEventAt && (
        <Fact label="Changed (Microsoft)">{formatDate(c.providerEventAt, { time: true })} UTC</Fact>
      )}
      <Fact label="Actor">{c.actor ?? "Not reported"}</Fact>
      <Fact label="Source">{CHANGE_SOURCE_LABELS[c.source]}</Fact>
      {client && <Fact label="Client">{client}</Fact>}
    </>
  );
}

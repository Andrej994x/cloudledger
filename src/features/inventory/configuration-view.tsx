"use client";

import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { CopyId } from "@/components/shared/copy-id";
import { armName } from "@/features/shared/provider-records";
import { formatDate, formatNumber } from "@/lib/domain/format";
import { REDACTED } from "@/lib/domain/redact";

/**
 * The stored properties of a resource as labels and values. It is given the already sanitized
 * snapshot, the same object the raw view prints, so neither shows more than the other.
 */

type Entry = [name: string, value: unknown];

const isGroup = (v: unknown): v is Record<string, unknown> | unknown[] =>
  !!v && typeof v === "object" && Object.keys(v).length > 0;

/** `minimumTlsVersion` reads "Minimum tls version"; Microsoft's own spelling is in the title. */
export function propertyLabel(name: string): string {
  // A name that holds more than letters and digits is a key somebody chose: shown as it is.
  if (!/^[A-Za-z][A-Za-z0-9]*$/.test(name)) return name;
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(" ")
    .map((w) => (/^[A-Z0-9]{2,}$/.test(w) ? w : w.toLowerCase()));
  const text = words.join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|\+00:00)$/;

function Value({ name, value }: { name: string; value: unknown }) {
  const faint = (text: string) => <span className="text-muted-foreground">{text}</span>;
  if (value === null || value === undefined) return faint("Not set");
  if (value === "") return faint("Empty text");
  if (value === true) return "Yes";
  if (value === false) return "No";
  if (Array.isArray(value)) return faint("Empty list");
  if (typeof value === "object") return faint("Nothing set");
  if (typeof value !== "string") return String(value);
  if (value === REDACTED) return faint("Hidden: may hold a secret");
  if (/^\/subscriptions\//i.test(value) && armName(value))
    return <CopyId id={value} text={armName(value)} label={`${propertyLabel(name)} resource ID`} />;
  if (TIME.test(value) && !Number.isNaN(Date.parse(value)))
    return <span title={value}>{formatDate(value, { time: true })} UTC</span>;
  return <span className="whitespace-pre-wrap">{value}</span>;
}

function Values({ entries }: { entries: Entry[] }) {
  return (
    <dl className="grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2 xl:grid-cols-3">
      {entries.map(([name, value]) => (
        <div key={name} className="min-w-0">
          <dt className="text-xs text-muted-foreground" title={name}>
            {propertyLabel(name)}
          </dt>
          <dd className="wrap-anywhere">
            <Value name={name} value={value} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** What an entry of a list is called: its own name, or its number. */
function entryName(value: unknown, i: number): string {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const { name, id } = value as Record<string, unknown>;
    if (typeof name === "string" && name) return name;
    if (typeof id === "string" && armName(id)) return armName(id);
  }
  return `Entry ${formatNumber(i + 1)}`;
}

function Group({ name, value }: { name: string; value: Record<string, unknown> | unknown[] }) {
  const list = Array.isArray(value);
  const plain = list && value.every((v) => !isGroup(v));
  return (
    <details open className="group/part">
      <summary className="flex min-h-8 cursor-pointer list-none items-center gap-1 rounded-sm text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground transition-transform group-open/part:rotate-90"
        />
        <span title={name} className="wrap-anywhere">
          {propertyLabel(name)}
        </span>
        {list && (
          <span className="font-normal text-muted-foreground">({formatNumber(value.length)})</span>
        )}
      </summary>
      <div className="mt-1 mb-2 ml-2 border-l pl-4">
        {plain ? (
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            {value.map((v, i) => (
              <li key={i} className="max-w-full min-w-0 wrap-anywhere">
                <Value name={name} value={v} />
              </li>
            ))}
          </ul>
        ) : (
          <Entries
            entries={
              list
                ? value.map((v, i): Entry => [entryName(v, i), v])
                : (Object.entries(value) as Entry[])
            }
          />
        )}
      </div>
    </details>
  );
}

function Entries({ entries }: { entries: Entry[] }): ReactNode {
  const values = entries.filter(([, v]) => !isGroup(v));
  const groups = entries.filter((e): e is [string, Record<string, unknown> | unknown[]] =>
    isGroup(e[1]),
  );
  return (
    <div className="space-y-2">
      {values.length > 0 && <Values entries={values} />}
      {groups.map(([name, value], i) => (
        // Two entries of a list can have the same name.
        <Group key={`${name}|${i}`} name={name} value={value} />
      ))}
    </div>
  );
}

export function ConfigurationProperties({ properties }: { properties: Record<string, unknown> }) {
  return <Entries entries={Object.entries(properties)} />;
}

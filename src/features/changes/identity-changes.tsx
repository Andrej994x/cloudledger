"use client";

import type { ColumnDef } from "@tanstack/react-table";
import Link from "next/link";
import { useMemo, useState } from "react";
import { DataTable } from "@/components/shared/data-table";
import { ClearFilters, FilterBar, SearchInput } from "@/components/shared/filters";
import { EmptyState, ErrorState, LoadingBlock } from "@/components/shared/states";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { WholeTenantNote } from "@/features/identity/identity-findings";
import { MissingDirectory } from "@/features/identity/missing-directory";
import { DetailsPopover } from "@/features/shared/read-details";
import {
  useClientName,
  useGraphConnections,
  usePagedQuery,
  useDirectoryTitle,
} from "@/lib/data/hooks";
import { useScope } from "@/lib/data/scope-context";
import { useQueryParams } from "@/lib/data/use-query-param";
import { useHref, useWorkspace } from "@/lib/data/workspace-context";
import { RANGE_PRESET_LABELS, rangeFromPreset, type RangePreset } from "@/lib/domain/dates";
import {
  CHANGE_ACTION_LABEL,
  CHANGE_AREA_LABEL,
  DEFAULT_IDENTITY_HISTORY_DAYS,
  DIRECTORY_CHANGE_ACTIONS,
  DIRECTORY_CHANGE_AREAS,
  directoryChangeText,
  fieldLabel,
  fieldValue,
  objectTypeLabel,
  originalValue,
  type DirectoryChange,
  type DirectoryChangeAction,
  type DirectoryChangeArea,
} from "@/lib/domain/directory-changes";
import { objectHref } from "@/lib/domain/directory-findings";
import { formatDate, formatNumber } from "@/lib/domain/format";
import type { GraphConnection } from "@/lib/domain/types";

const ALL = "all";
/** Of the granted permissions only those with a high impact; what the Action Center links to. */
const HIGH_IMPACT = "high_impact";
/** Longest period a person can choose here; the organization can keep more or less. */
type Period = RangePreset | "all";
const PERIODS: Period[] = ["7d", "30d", "90d", "mtd", "last_month", "all"];
const VARIANT: Partial<Record<DirectoryChangeAction, "success" | "warning" | "muted">> = {
  added: "success",
  not_returned: "muted",
  returned_again: "muted",
};
const oneOf = <T extends string>(all: readonly T[], v: string | null): T | null =>
  (all as readonly string[]).includes(v ?? "") ? (v as T) : null;

/** Differences between two complete reads of the connected directories (F-01). */
export function IdentityChanges() {
  const title = useDirectoryTitle();
  const { clientId } = useScope();
  const { organization } = useWorkspace();
  const [params, setParams] = useQueryParams();
  const clientName = useClientName();
  const graph = useGraphConnections(clientId);
  const [period, setPeriod] = useState<Period>("30d");
  const [search, setSearch] = useState("");
  const directories = graph.data ?? [];
  const wanted = params.get("connection");
  const chosen = directories.find((c) => c.id === wanted) ?? null;
  const highImpact = params.get("area") === HIGH_IMPACT;
  const area = highImpact
    ? "granted_permission"
    : oneOf<DirectoryChangeArea>(DIRECTORY_CHANGE_AREAS, params.get("area"));
  const action = oneOf<DirectoryChangeAction>(DIRECTORY_CHANGE_ACTIONS, params.get("action"));
  const objectId = chosen ? params.get("object") : null;
  const range = period === "all" || objectId ? null : rangeFromPreset(period);
  const query = {
    clientId,
    connectionId: chosen?.id ?? null,
    area,
    action,
    objectId,
    highImpact,
    from: range?.from ?? null,
    to: range?.to ?? null,
    search,
  };
  const list = usePagedQuery(
    ["directory", "change-list", query],
    (r, at) => r.listDirectoryChanges({ ...query, ...at }),
    { enabled: !wanted || !!chosen },
  );
  const columns = useColumns(directories, !chosen && directories.length > 1);
  if (graph.error) return <ErrorState error={graph.error} onRetry={() => void graph.refetch()} />;
  if (graph.isLoading) return <LoadingBlock rows={4} />;
  if (wanted && !chosen)
    return (
      <MissingDirectory
        id={wanted}
        onShowAll={() => setParams({ connection: null, object: null })}
      />
    );
  if (!directories.length)
    return (
      <EmptyState
        title="Microsoft Graph is not connected"
        description="Changes of users, groups and applications need a Microsoft Graph connection. Azure works without it."
      />
    );
  const filtered = !!(area || action || search || objectId);
  return (
    <>
      <WholeTenantNote />
      <p className="mb-3 max-w-4xl text-sm text-muted-foreground">
        Differences between two complete reads, kept for{" "}
        {organization.settings.identity_history_days ?? DEFAULT_IDENTITY_HISTORY_DAYS} days.{" "}
        <DetailsPopover label="About this data" title="Changes in Microsoft Entra ID">
          <div className="grid gap-2">
            <p>
              The first complete read of a list is the start; the second one can show changes. A
              change happened at some time between the two reads. One that was undone in between is
              not seen.
            </p>
            <p>
              Who made a change is not read. &quot;No longer returned&quot; does not prove that
              something was deleted, and is written only after two complete reads without it.
            </p>
            <p>
              For people, only the fact that a name or an address changed is kept, not the values.
            </p>
          </div>
        </DetailsPopover>
      </p>
      <FilterBar>
        {!objectId && (
          <Choice
            label="Period"
            value={period}
            onChange={(v) => setPeriod(v as Period)}
            options={PERIODS.map((p) => [
              p,
              p === "all" ? "All that is kept" : RANGE_PRESET_LABELS[p],
            ])}
          />
        )}
        <SearchInput value={search} onChange={setSearch} placeholder="Search name or permission…" />
        {directories.length > 1 && (
          <Choice
            label="Directory"
            className="w-60"
            value={chosen?.id ?? ALL}
            onChange={(v) => setParams({ connection: v === ALL ? null : v, object: null })}
            options={[
              [ALL, `All ${directories.length} directories`],
              ...directories.map((c): [string, string] => [
                c.id,
                `${clientId ? "" : `${clientName(c.clientId)} · `}${title(c)}`,
              ]),
            ]}
          />
        )}
        <Choice
          label="What changed"
          className="w-56"
          value={highImpact ? HIGH_IMPACT : (area ?? ALL)}
          onChange={(v) => setParams({ area: v === ALL ? null : v })}
          options={[
            [ALL, "Everything"],
            ...DIRECTORY_CHANGE_AREAS.map((a): [string, string] => [a, CHANGE_AREA_LABEL[a]]),
            [HIGH_IMPACT, "High-impact permissions"],
          ]}
        />
        <Choice
          label="Kind of change"
          value={action ?? ALL}
          onChange={(v) => setParams({ action: v === ALL ? null : v })}
          options={[
            [ALL, "Every change"],
            ...DIRECTORY_CHANGE_ACTIONS.map((a): [string, string] => [a, CHANGE_ACTION_LABEL[a]]),
          ]}
        />
        <ClearFilters
          active={filtered}
          onClear={() => {
            setSearch("");
            setParams({ area: null, action: null, object: null });
          }}
        />
      </FilterBar>
      {objectId && (
        <p className="mb-3 text-sm">
          Changes of one object{list.rows[0]?.objectName ? `: ${list.rows[0].objectName}` : ""}.{" "}
          <button
            type="button"
            className="font-medium text-primary hover:underline"
            onClick={() => setParams({ object: null })}
          >
            Show all
          </button>
        </p>
      )}
      {list.error ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : (
        <DataTable
          data={list.rows}
          columns={columns}
          isLoading={list.isLoading}
          busy={list.busy}
          getRowId={(c) => c.id}
          pagination={list.pagination}
          caption="Changes in Microsoft Entra ID"
          empty={
            filtered
              ? "No changes match these filters."
              : "No changes between complete reads in this period."
          }
        />
      )}
    </>
  );
}

function Choice({
  label,
  value,
  options,
  onChange,
  className = "w-44",
}: {
  label: string;
  value: string;
  options: readonly (readonly [string, string])[];
  onChange: (v: string) => void;
  className?: string;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className={`h-8 ${className}`} aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map(([v, text]) => (
          <SelectItem key={v} value={v}>
            {text}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function useColumns(
  directories: readonly GraphConnection[],
  withDirectory: boolean,
): ColumnDef<DirectoryChange>[] {
  const title = useDirectoryTitle();
  const href = useHref();
  const clientName = useClientName();
  return useMemo(() => {
    const directory = new Map(directories.map((c) => [c.id, title(c)]));
    return [
      {
        id: "detected",
        header: "Detected",
        cell: ({ row: { original: c } }) => (
          <span
            className="whitespace-nowrap tabular-nums"
            title={`Between ${formatDate(c.readFrom, { time: true })} and ${formatDate(c.detectedAt, { time: true })} UTC`}
          >
            {formatDate(c.detectedAt, { time: true })}
          </span>
        ),
        meta: { className: "w-40 align-top" },
      },
      {
        id: "change",
        header: "Change",
        cell: ({ row: { original: c } }) => (
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={VARIANT[c.action] ?? "outline"}>
                {CHANGE_ACTION_LABEL[c.action]}
              </Badge>
              {c.objectId ? (
                <Link
                  href={href(
                    objectHref({
                      type: c.objectType,
                      connectionId: c.connectionId,
                      objectId: c.objectId,
                    }),
                  )}
                  className="font-medium wrap-anywhere hover:underline"
                >
                  {c.objectName ?? "Name not known"}
                </Link>
              ) : (
                <span className="font-medium">Many at once</span>
              )}
              {c.highImpact && <Badge variant="warning">High impact</Badge>}
            </div>
            <p className="text-sm wrap-anywhere text-muted-foreground">{directoryChangeText(c)}</p>
            <ChangeDetails change={c} />
          </div>
        ),
        meta: { className: "min-w-64 align-top" },
      },
      {
        id: "type",
        header: withDirectory ? "Type and directory" : "Type",
        cell: ({ row: { original: c } }) => (
          <div className="text-xs">
            <p>{objectTypeLabel(c.objectType)}</p>
            {withDirectory && (
              <p className="wrap-anywhere text-muted-foreground">
                {directory.get(c.connectionId) ?? "Directory"} · {clientName(c.clientId)}
              </p>
            )}
          </div>
        ),
        meta: { className: "w-56 align-top" },
      },
    ];
  }, [clientName, directories, title, href, withDirectory]);
}

/** Values before and after, and which members; only where there is more than the line says. */
function ChangeDetails({ change: c }: { change: DirectoryChange }) {
  const d = c.details;
  const fields = Object.entries(d.fields ?? {});
  const members = [
    ["Added", d.addedIds ?? [], d.added ?? 0],
    ["Removed", d.removedIds ?? [], d.removed ?? 0],
  ] as const;
  const federated = [
    ["Issuer", d.issuer],
    ["Subject", d.subject],
    ["Audience", d.audiences?.join(", ")],
  ].filter((x): x is [string, string] => !!x[1]);
  if (!fields.length && !members.some((x) => x[1].length) && !federated.length) return null;
  return (
    <DetailsPopover
      label="Details"
      title={`${c.objectName ?? "Change"}: ${directoryChangeText(c)}`}
    >
      <dl className="grid max-h-80 gap-2 overflow-y-auto text-sm">
        {fields.map(([name, pair]) => (
          <div key={name}>
            <dt className="text-xs text-muted-foreground">{fieldLabel(name)}</dt>
            <dd className="wrap-anywhere">
              {pair
                ? `${fieldValue(name, pair[0])} → ${fieldValue(name, pair[1])}`
                : "Changed. The values of people are not kept."}
              {pair && pair.some((v) => originalValue(name, v)) && (
                <span className="block text-xs text-muted-foreground">
                  Microsoft&apos;s values:{" "}
                  {pair.map((v) => originalValue(name, v) ?? fieldValue(name, v)).join(" → ")}
                </span>
              )}
            </dd>
          </div>
        ))}
        {members.map(([label, ids, count]) =>
          ids.length ? (
            <div key={label}>
              <dt className="text-xs text-muted-foreground">
                {label} ({formatNumber(count)})
              </dt>
              <dd>
                <ul>
                  {ids.map((id) => (
                    <li key={id} className="wrap-anywhere">
                      {c.names[id] ?? (
                        <span className="font-mono text-xs">{id.split(":").at(-1)}</span>
                      )}
                    </li>
                  ))}
                  {count > ids.length && (
                    <li className="text-muted-foreground">
                      {formatNumber(count - ids.length)} more, not kept one by one
                    </li>
                  )}
                </ul>
              </dd>
            </div>
          ) : null,
        )}
        {federated.map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="wrap-anywhere">{value}</dd>
          </div>
        ))}
      </dl>
    </DetailsPopover>
  );
}

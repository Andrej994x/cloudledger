"use client";

import type { ColumnDef } from "@tanstack/react-table";
import Link from "next/link";
import { Fragment, useMemo } from "react";
import { DataUnavailable, EmptyState, LoadingBlock } from "@/components/shared/states";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { clientResourceKey, fetchAllResources, fetchResourcesByKey } from "@/lib/data/fetch-all";
import { useRepoQuery, useClientName } from "@/lib/data/hooks";
import { isRefined, useScope } from "@/lib/data/scope-context";
import { useHref } from "@/lib/data/workspace-context";
import { ARM_SCOPE_LABEL, armScopeLevel } from "@/lib/domain/arm-scope";
import { formatDate } from "@/lib/domain/format";
import { microsoftOriginal, microsoftWords, originalValues } from "@/lib/domain/microsoft-values";
import type {
  Capability,
  ProviderRecord,
  ProviderRecordSource,
  ProviderRecordView,
  Resource,
} from "@/lib/domain/types";
import { sourceReadsText, sourceSubject, type SourceRead } from "@/lib/domain/read-status";
import { CONNECTIONS_FAILED, type ConnectionsLookup } from "./connections-lookup";
import { ReadDetails } from "./read-details";
import { resourceScopeQuery } from "./scope-filter";
import { useSourceReads } from "./source-reads";

/**
 * Shared presentation of C2–C6 Microsoft records (docs/PRODUCT_CONTRACT.md): Microsoft's values
 * are shown as returned and attributed; a record a later complete read did not return is shown
 * as "not returned since", never as deleted, resolved, healthy, compliant or protected; an empty
 * list says whether Microsoft returned nothing, the source was not read yet or it could not be
 * read.
 */

export const RECORD_VIEW_LABEL: Record<ProviderRecordView, string> = {
  current: "Currently returned",
  not_returned: "No longer returned",
  all: "All records",
};

export function RecordViewSelect({
  id,
  value,
  onChange,
}: {
  id: string;
  value: ProviderRecordView;
  onChange: (v: ProviderRecordView) => void;
}) {
  return (
    <div className="flex items-center gap-2">
      <Label htmlFor={id} className="text-sm">
        Show
      </Label>
      <Select value={value} onValueChange={(v) => onChange(v as ProviderRecordView)}>
        <SelectTrigger id={id} className="h-8 w-48">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {(Object.keys(RECORD_VIEW_LABEL) as ProviderRecordView[]).map((v) => (
            <SelectItem key={v} value={v}>
              {RECORD_VIEW_LABEL[v]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

/** Whose record a row is, while the list covers several clients. Empty for one chosen client. */
export function useClientColumn<T extends { clientId: string }>(
  clientId: string | null,
): ColumnDef<T>[] {
  const clientName = useClientName();
  return useMemo(
    () =>
      clientId
        ? []
        : [
            {
              id: "client",
              header: "Client",
              accessorFn: (r) => clientName(r.clientId),
              cell: ({ row }) => (
                <span className="text-xs wrap-anywhere">{clientName(row.original.clientId)}</span>
              ),
              meta: { className: "min-w-28" },
            },
          ],
    [clientId, clientName],
  );
}

/** "Not returned since …": a later complete read did not return the record. */
export function NotReturnedBadge({ since }: { since: string | null }) {
  if (!since) return null;
  return (
    <Badge
      variant="muted"
      title="A later complete Microsoft read did not return this record. It is kept as last observed; this does not mean it was deleted or resolved."
    >
      Not returned since {formatDate(since)}
    </Badge>
  );
}

/** A Microsoft value as returned, or "Not reported" when Microsoft returned none. */
export function MsValue({ value, mono }: { value: unknown; mono?: boolean }) {
  if (value === null || value === undefined || value === "")
    return <span className="text-muted-foreground">Not reported</span>;
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return <span className={mono ? "font-mono text-xs break-all" : undefined}>{text}</span>;
}

/** A state or kind Microsoft returns as one token, in words; its own value is the tooltip. */
export function MsWords({ value }: { value: unknown }) {
  if (typeof value !== "string" || !value) return <MsValue value={value} />;
  return <span title={microsoftOriginal(value)}>{microsoftWords(value)}</span>;
}

/** The same in a badge. */
export function MsBadge({
  value,
  none = "Not reported",
  after,
  ...badge
}: {
  value: string | null | undefined;
  none?: string;
  after?: React.ReactNode;
} & Pick<React.ComponentProps<typeof Badge>, "variant">) {
  return (
    <Badge title={microsoftOriginal(value)} {...badge}>
      {value ? microsoftWords(value) : none}
      {after}
    </Badge>
  );
}

interface OriginalValuesProps {
  values: readonly unknown[];
  /** Words that only this section uses for a value. */
  own?: Readonly<Record<string, string>>;
}

/** Microsoft's own values behind the words, for whoever has no mouse for the tooltips. */
export function OriginalValues({ values, own }: OriginalValuesProps) {
  const shown = originalValues(values, own);
  if (!shown.length) return null;
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-xs">
      <dt className="font-medium">Shown</dt>
      <dd className="font-medium">Microsoft&apos;s value</dd>
      {shown.map((v) => (
        <Fragment key={v.original}>
          <dt>{v.words}</dt>
          <dd className="font-mono wrap-anywhere">{v.original}</dd>
        </Fragment>
      ))}
    </dl>
  );
}

/** What a section says about it, where at least one value is written in other words. */
export function WordsNote(props: OriginalValuesProps) {
  if (!originalValues(props.values, props.own).length) return null;
  return (
    <>
      <p>
        States and kinds are written in words. The CSV export keeps Microsoft&apos;s own values.
      </p>
      <OriginalValues {...props} />
    </>
  );
}

/** Last ARM segment of an id, for display (the full id stays available on hover). */
export function armName(id: string | null | undefined): string {
  if (!id) return "";
  const parts = id.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? id;
}

/** Records of the top-bar scope: client and subscription in the database, project or environment by resource. */
export function useScopedRecordKeys() {
  const scope = useScope();
  const byResource = !!(scope.projectId || scope.environmentId);
  const query = useRepoQuery(
    ["scope-resources", scope.clientId, scope.subscriptionId, scope.projectId, scope.environmentId],
    async (r) =>
      isRefined(scope)
        ? fetchAllResources(r, {
            clientId: scope.clientId,
            includeDeleted: true,
            ...resourceScopeQuery(scope),
          })
        : null,
  );
  const keys = useMemo(
    () =>
      byResource && query.data
        ? new Set(query.data.rows.map((r) => r.externalId.toLowerCase()))
        : null,
    [byResource, query.data],
  );
  return {
    scope,
    refined: isRefined(scope),
    byResource,
    ready: !byResource || !!query.data,
    error: query.error,
    truncated: query.data?.truncated ?? false,
    keep: (row: { resourceKey: string | null }) =>
      !byResource || (row.resourceKey !== null && (keys?.has(row.resourceKey) ?? false)),
    excludedClientLevel: isRefined(scope)
      ? byResource
        ? "Records that concern a subscription, a resource group or a scope above it (not one resource) are not shown in a project or environment scope."
        : null
      : null,
  };
}

export function useProviderRecords(
  key: string,
  sources: readonly ProviderRecordSource[],
  view: ProviderRecordView,
  extra: { resourceKey?: string | null; from?: string | null; to?: string | null } = {},
) {
  const s = useScopedRecordKeys();
  const query = useRepoQuery(
    ["provider-records", key, s.scope.clientId, s.scope.subscriptionId, view, extra],
    (r) =>
      r.listProviderRecords({
        clientId: s.scope.clientId,
        subscriptionId: s.scope.subscriptionId,
        sources,
        view,
        ...extra,
      }),
  );
  const rows = useMemo(
    () => (query.data && s.ready ? query.data.filter((r) => s.keep(r)) : []),
    [query.data, s],
  );
  return { rows, ...scopedQueryState(query, s), refetch: query.refetch, scopeFilter: s };
}

/**
 * Loading and error of a scoped records query (CX-C2C6-02). A failed scope lookup (the
 * resources of a project or environment) or records query ends loading with the error, so the
 * view shows the records as not available instead of loading forever or counting zero.
 */
export function scopedQueryState(
  query: { isLoading: boolean; error: Error | null },
  scope: { ready: boolean; error: Error | null },
) {
  const error = query.error ?? scope.error;
  return { isLoading: !error && (query.isLoading || !scope.ready), error };
}

/**
 * Resolves resource keys to inventory resources (deleted ones included) for links and names.
 * Undefined until the lookup finished, and when it failed: nothing is then known about what the
 * inventory holds.
 */
export function useResourcesByKey(
  keys: readonly (string | null)[],
): Map<string, Resource> | undefined {
  const scope = useScope();
  const unique = useMemo(() => [...new Set(keys.filter((k): k is string => !!k))].sort(), [keys]);
  const query = useRepoQuery(["resources-by-key", scope.clientId, unique], (r) =>
    fetchResourcesByKey(r, unique, scope.clientId),
  );
  return query.data;
}

/**
 * The resource a record concerns: an inventory link when known, its ARM name otherwise. A
 * subscription, resource group or management group is named with its scope type: it is not an
 * inventory resource, so it is never called "Not in inventory" (D-4).
 */
export function ResourceRef({
  clientId,
  resourceKey,
  resources,
  fallback,
}: {
  /** The client of the record: another client can have the same Azure resource. */
  clientId: string;
  resourceKey: string | null;
  /** Undefined: not looked up (yet), so a missing entry says nothing. */
  resources: Map<string, Resource> | undefined;
  fallback?: string | null;
}) {
  const href = useHref();
  if (!resourceKey) return <span className="text-muted-foreground">{fallback ?? "—"}</span>;
  const r = resources?.get(clientResourceKey(clientId, resourceKey));
  if (r)
    return (
      <span className="inline-flex max-w-full flex-wrap items-center gap-1">
        <Link href={href(`/inventory/${r.id}`)} className="min-w-0 font-medium hover:underline">
          {r.name}
        </Link>
        {r.deletedAt && <Badge variant="muted">Deleted from inventory</Badge>}
      </span>
    );
  const level = armScopeLevel(resourceKey);
  if (level !== "resource" && level !== "unknown")
    return (
      <span title={resourceKey} className="inline-flex max-w-full flex-wrap items-center gap-1">
        <span className="min-w-0 font-medium">
          {fallback ?? (armName(resourceKey) || resourceKey)}
        </span>
        <Badge variant="outline">{ARM_SCOPE_LABEL[level]}</Badge>
      </span>
    );
  return (
    <span title={resourceKey} className="inline-flex max-w-full flex-wrap items-center gap-1">
      <span className="min-w-0 font-medium">{fallback ?? armName(resourceKey)}</span>
      {resources && (
        <Badge
          variant="outline"
          title="This resource is not in the CloudLedger inventory (for example deleted before the first synchronization, or outside the selected subscriptions)."
        >
          Not in inventory
        </Badge>
      )}
    </span>
  );
}

/**
 * What an empty list means: Microsoft returned nothing for the subscriptions read, the source
 * was not read yet, or it could not be read (with Microsoft's reason). Never "zero" for an
 * unavailable source. "No cloud connection" only once the connections were read (D-1).
 */
export function RecordsEmpty({
  capability,
  connections,
  source,
  none,
}: {
  capability: Capability;
  connections: ConnectionsLookup;
  /** Microsoft source name, for example "Azure Policy". */
  source: string;
  /** What "Microsoft returned nothing" means for this source. */
  none: string;
}) {
  const reads = useSourceReads(connections.connections, capability);
  if (connections.state === "loading") return <LoadingBlock rows={2} />;
  if (connections.state === "failed")
    return <DataUnavailable title={`${source}: read state unknown`} reason={CONNECTIONS_FAILED} />;
  return <EmptyReads reads={reads} capability={capability} source={source} none={none} />;
}

function EmptyReads({
  reads,
  capability,
  source,
  none,
}: {
  reads: readonly SourceRead[];
  capability: Capability;
  source: string;
  none: string;
}) {
  if (reads.length === 0)
    return (
      <EmptyState
        title="No cloud connection in this scope"
        description="Connect an Azure tenant to read this data."
      />
    );
  if (reads.every((r) => r.state === "not_read"))
    return (
      <EmptyState
        title={`${source} not read yet`}
        description="It is read during the next full synchronization of the connection."
      />
    );
  const complete = reads.filter((r) => r.hasCompleteRead);
  if (complete.length === reads.length)
    return (
      <EmptyState
        title={none}
        description={`As returned by ${source} for the subscriptions read.`}
      />
    );
  // Without a complete read of every connection an empty list is not "none".
  return (
    <DataUnavailable
      title={
        complete.length === 0 && reads.every((r) => r.state === "unavailable")
          ? `${sourceSubject(capability)} currently unavailable`
          : `${sourceSubject(capability)} incomplete`
      }
      reason={
        reads.length === 1
          ? `${reads[0]!.reason ?? "There is no complete read yet."} An empty list here does not mean that there are none.`
          : `${sourceReadsText(reads) ?? ""} An empty list here does not mean that there are none.`
      }
      details={<ReadDetails reads={reads} title={source} />}
    />
  );
}

/** Records grouped by subscription name for exports. */
export function recordCsvBase(
  subscriptionName: (id: string) => string,
): { header: string; value: (r: ProviderRecord) => string }[] {
  return [
    { header: "Subscription", value: (r) => subscriptionName(r.subscriptionId) },
    { header: "Microsoft id", value: (r) => r.externalId },
    { header: "First observed", value: (r) => r.firstObservedAt },
    { header: "Last observed", value: (r) => r.observedAt },
    { header: "Not returned since", value: (r) => r.notReturnedSince ?? "" },
  ];
}

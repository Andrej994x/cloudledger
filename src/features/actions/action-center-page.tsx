"use client";

import { ListChecks } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { SeverityBadge } from "@/components/shared/badges";
import { ClearFilters, FilterBar, MultiFilter, SearchInput } from "@/components/shared/filters";
import { PageHeader } from "@/components/shared/page-header";
import { PagedResults } from "@/components/shared/pagination";
import { EmptyState, ErrorState, LoadingBlock } from "@/components/shared/states";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { DetailsPopover, DirectoryReadList, SourceReadList } from "@/features/shared/read-details";
import { StatePair } from "@/features/shared/state-pair";
import { useClientMap } from "@/lib/data/hooks";
import { useHref } from "@/lib/data/workspace-context";
import type { ActionItem, ActionKind } from "@/lib/domain/action-center";
import {
  hasOlderSources,
  hasUnreadSources,
  noActionsText,
  notInRoleText,
  type ActionCoverage,
} from "@/lib/domain/action-coverage";
import { joinNames } from "@/lib/domain/directory";
import { relativeTime } from "@/lib/domain/format";
import { useScopeFilter } from "@/features/shared/scope-filter";
import { ScopeNotice, WHOLE_TENANT_ITEMS } from "@/features/shared/scope-notice";
import { useActionItems } from "@/features/shared/insights";
import { usePagedItems } from "@/lib/use-page";
import { cn } from "@/lib/utils";
import { ACTION_KIND } from "./action-kind";

const SEVERITY_LABEL = {
  critical: "Critical",
  high: "High",
  medium: "Medium",
  low: "Low",
  info: "Info",
};

/** Microsoft's own order of its severities; items without one come after them. */
const SEVERITY_ORDER = ["critical", "high", "medium", "low", "info"];
const rank = (i: ActionItem) =>
  i.severity === null ? SEVERITY_ORDER.length : SEVERITY_ORDER.indexOf(i.severity);

const SORT = { newest: "Newest first", severity: "Microsoft severity" } as const;
type Sort = keyof typeof SORT;

export function ActionCenterPage() {
  const scope = useScopeFilter();
  const { clientId } = scope.scope;
  const clients = useClientMap();
  const { items, coverage, wholeTenantItems, isLoading, error, refetch } = useActionItems(
    clientId,
    scope,
  );
  const [kinds, setKinds] = useState<string[]>([]);
  const [severities, setSeverities] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<Sort>("newest");
  const all = items ?? [];
  const clientName = (i: ActionItem) => (i.clientId && clients.get(i.clientId)?.name) || null;
  const text = search.trim().toLowerCase();
  const matching = all.filter(
    (i) =>
      (!kinds.length || kinds.includes(i.kind)) &&
      (!severities.length || (i.severity !== null && severities.includes(i.severity))) &&
      (!text ||
        [i.title, i.why, i.detail, i.resourceName, clientName(i)].some((x) =>
          x?.toLowerCase().includes(text),
        )),
  );
  // The list arrives newest first; a stable sort keeps that order within each severity.
  const rows = sort === "severity" ? [...matching].sort((a, b) => rank(a) - rank(b)) : matching;
  const filtered = kinds.length > 0 || severities.length > 0 || !!text;
  const { visible, pagination } = usePagedItems(
    rows,
    JSON.stringify([kinds, severities, text, sort, scope.scope]),
  );

  return (
    <>
      <PageHeader
        title="Action Center"
        description="Open items across Microsoft and CloudLedger."
      />
      <ScopeNotice
        filter={scope}
        note={`Budgets appear only when defined on exactly this scope; Azure connection items only for the connection that reads the selected subscription.${wholeTenantItems ? ` ${WHOLE_TENANT_ITEMS}` : ""}`}
      />
      <FilterBar>
        <SearchInput
          value={search}
          onChange={setSearch}
          label="Search items"
          placeholder="Search item, resource, client…"
        />
        <MultiFilter
          label="Type"
          options={(Object.keys(ACTION_KIND) as ActionKind[]).map((k) => ({
            value: k,
            label: ACTION_KIND[k].label,
            count: all.filter((i) => i.kind === k).length,
          }))}
          selected={kinds}
          onChange={setKinds}
        />
        <MultiFilter
          label="Microsoft severity"
          options={(Object.keys(SEVERITY_LABEL) as (keyof typeof SEVERITY_LABEL)[]).map((s) => ({
            value: s,
            label: SEVERITY_LABEL[s],
            count: all.filter((i) => i.severity === s).length,
          }))}
          selected={severities}
          onChange={setSeverities}
        />
        <Select value={sort} onValueChange={(v) => setSort(v as Sort)}>
          <SelectTrigger size="sm" className="w-auto" aria-label="Order">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(Object.keys(SORT) as Sort[]).map((k) => (
              <SelectItem key={k} value={k}>
                {SORT[k]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <ClearFilters
          active={filtered}
          onClear={() => {
            setKinds([]);
            setSeverities([]);
            setSearch("");
          }}
        />
        <p className="ml-auto text-sm text-muted-foreground tabular-nums">
          {items
            ? filtered
              ? `${rows.length} of ${all.length} items`
              : `${all.length} items`
            : ""}
        </p>
      </FilterBar>
      {coverage && <Coverage coverage={coverage} empty={items?.length === 0} />}
      {error ? (
        <ErrorState error={error} onRetry={refetch} />
      ) : isLoading || !items ? (
        <LoadingBlock rows={8} />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={ListChecks}
          {...(all.length || !coverage
            ? { title: "No items match these filters" }
            : noActionsText(coverage))}
        />
      ) : (
        <PagedResults
          pagination={pagination}
          label="Items"
          className="rounded-lg border bg-card"
          footerClassName="border-t"
        >
          <ul className="divide-y">
            {visible.map((item) => (
              <ActionRow key={item.id} item={item} client={clientId ? null : clientName(item)} />
            ))}
          </ul>
        </PagedResults>
      )}
    </>
  );
}

/** What the list cannot contain: sources without a current complete read, and what the role leaves out. */
function Coverage({ coverage: c, empty }: { coverage: ActionCoverage; empty: boolean }) {
  // An empty list says it in its own text.
  const role = empty ? null : notInRoleText(c);
  const azure = [...c.azure, ...c.older.azure];
  const directories = [...c.directories, ...c.older.directories];
  return (
    <>
      {(hasUnreadSources(c) || hasOlderSources(c)) && (
        <div
          role="status"
          className="mb-3 flex flex-wrap items-center gap-x-3 rounded-lg border border-warning/40 bg-warning/5 px-3 py-1.5 text-sm"
          data-testid="actions-incomplete"
        >
          <span>
            This list may be incomplete:{" "}
            {[
              c.azure.length || c.directories.length
                ? "some Microsoft sources were never read completely"
                : null,
              hasOlderSources(c)
                ? "the data of some sources is old or their latest read failed"
                : null,
              c.notLoaded.length
                ? `expired credentials could not be loaded for ${joinNames(c.notLoaded)}`
                : null,
            ]
              .filter(Boolean)
              .join(", and ")}
            .
          </span>
          {(azure.length > 0 || directories.length > 0) && (
            <DetailsPopover title="Sources without a current complete read">
              <div className="grid gap-2.5">
                {azure.length > 0 && <SourceReadList reads={azure} />}
                {directories.length > 0 && <DirectoryReadList reads={directories} />}
              </div>
            </DetailsPopover>
          )}
        </div>
      )}
      {role && (
        <p className="mb-3 text-xs text-muted-foreground" data-testid="actions-role">
          {role}
        </p>
      )}
    </>
  );
}

/** Kinds whose title, resource and states already say all of `why`. */
const SAID_BY_TITLE = new Set<ActionKind>(["finding", "recommendation", "alert", "budget"]);

function ActionRow({ item, client }: { item: ActionItem; client: string | null }) {
  const href = useHref();
  const { label, icon: Icon } = ACTION_KIND[item.kind];
  return (
    <li className="grid gap-x-4 gap-y-1 px-4 py-2 hover:bg-muted/40 sm:grid-cols-[6.5rem_minmax(0,1fr)] sm:items-center lg:grid-cols-[6.5rem_minmax(0,1fr)_auto]">
      <span className="max-sm:hidden">
        {item.severity ? (
          <SeverityBadge severity={item.severity === "info" ? "informational" : item.severity} />
        ) : (
          <span className="text-xs text-muted-foreground">{label}</span>
        )}
      </span>
      <div className="min-w-0">
        <Link
          href={href(item.href)}
          className="text-sm font-medium wrap-anywhere hover:underline focus-visible:underline"
        >
          {item.title}
        </Link>
        {!SAID_BY_TITLE.has(item.kind) && (
          <p className="text-xs wrap-anywhere text-muted-foreground">{item.why}</p>
        )}
        <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          {item.severity && (
            <SeverityBadge
              severity={item.severity === "info" ? "informational" : item.severity}
              className="sm:hidden"
            />
          )}
          <span className={cn("inline-flex items-center gap-1", !item.severity && "sm:hidden")}>
            <Icon aria-hidden className="size-3.5" />
            {label}
          </span>
          {[item.resourceName, client, item.since && relativeTime(item.since)]
            .filter((x): x is string => !!x)
            .map((x, i) => (
              <span key={i} className="min-w-0 wrap-anywhere">
                <span className={cn(i === 0 && !item.severity && "sm:hidden")}>· </span>
                {x}
              </span>
            ))}
          {(SAID_BY_TITLE.has(item.kind) || (item.detail && item.detail !== item.why)) && (
            <DetailsPopover title={item.title} label="Details">
              <p className="font-medium wrap-anywhere">{item.title}</p>
              <p className="mt-1 wrap-anywhere text-muted-foreground">{item.why}</p>
              {item.detail && item.detail !== item.why && (
                <p className="mt-2 font-mono text-xs leading-relaxed wrap-anywhere whitespace-pre-line">
                  {item.detail}
                </p>
              )}
            </DetailsPopover>
          )}
        </div>
      </div>
      <StatePair
        microsoft={item.microsoft}
        team={item.team}
        className="sm:col-start-2 lg:col-start-3 lg:max-w-96 lg:justify-end"
      />
    </li>
  );
}

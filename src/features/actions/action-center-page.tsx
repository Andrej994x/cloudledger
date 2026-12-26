"use client";

import {
  Activity,
  ArrowRight,
  Cable,
  KeyRound,
  Lightbulb,
  ListChecks,
  PiggyBank,
  RefreshCw,
  ShieldAlert,
  Siren,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { SeverityBadge } from "@/components/shared/badges";
import { FilterBar, MultiFilter } from "@/components/shared/filters";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState, ErrorState, LoadingBlock } from "@/components/shared/states";
import { Card } from "@/components/ui/card";
import { DetailsPopover, SourceReadList } from "@/features/shared/read-details";
import { StatePair } from "@/features/shared/state-pair";
import { useClientMap, useConnections } from "@/lib/data/hooks";
import { useNow } from "@/lib/data/use-now";
import { useHref, useWorkspace } from "@/lib/data/workspace-context";
import type { ActionKind } from "@/lib/domain/action-center";
import { relativeTime } from "@/lib/domain/format";
import { sourceRead, type SourceRead } from "@/lib/domain/read-status";
import { useScopeFilter, type ScopeFilter } from "@/features/shared/scope-filter";
import { ScopeNotice, WHOLE_TENANT_ITEMS } from "@/features/shared/scope-notice";
import { useActionItems } from "@/features/shared/insights";

const KIND: Record<ActionKind, { label: string; icon: LucideIcon }> = {
  finding: { label: "Security finding", icon: ShieldAlert },
  recommendation: { label: "Recommendation", icon: Lightbulb },
  alert: { label: "Azure Monitor alert", icon: Siren },
  budget: { label: "Budget", icon: PiggyBank },
  sync: { label: "Synchronization", icon: RefreshCw },
  connection: { label: "Connection", icon: Cable },
  health: { label: "Health", icon: Activity },
  credential: { label: "Credential", icon: KeyRound },
};

const SEVERITY_LABEL = {
  critical: "Critical",
  high: "High",
  medium: "Medium",
  low: "Low",
  info: "Info",
};

/** Microsoft sources whose records become items; without a complete read an item can be missing. */
const ACTION_SOURCES = [
  "defender",
  "advisor",
  "monitor_alerts",
  "resource_health",
  "service_health",
] as const;

function useUnreadActionSources(clientId: string | null, scope: ScopeFilter): SourceRead[] {
  const connections = useConnections(clientId);
  const { organization } = useWorkspace();
  const now = useNow();
  return (connections.data ?? [])
    .filter(
      (c) =>
        c.status !== "disabled" &&
        (!scope.scope.subscriptionId || c.id === scope.subscriptionConnection),
    )
    .flatMap((c) =>
      ACTION_SOURCES.map((k) => sourceRead(c, k, now, organization.settings.stale_after_hours)),
    )
    .filter((r) => !r.hasCompleteRead);
}

export function ActionCenterPage() {
  const scope = useScopeFilter();
  const { clientId } = scope.scope;
  const href = useHref();
  const clients = useClientMap();
  const { items, wholeTenantItems, isLoading, error, refetch } = useActionItems(clientId, scope);
  const [kinds, setKinds] = useState<string[]>([]);
  const [severities, setSeverities] = useState<string[]>([]);
  const all = items ?? [];
  const unread = useUnreadActionSources(clientId, scope);
  const rows = all.filter(
    (i) =>
      (!kinds.length || kinds.includes(i.kind)) &&
      (!severities.length || (i.severity !== null && severities.includes(i.severity))),
  );

  return (
    <>
      <PageHeader
        title="Action Center"
        description="Current Microsoft records still open in your workflow, budget thresholds crossed, health issues and connection problems, newest first."
      />
      <ScopeNotice
        filter={scope}
        note={`Budgets appear only when defined on exactly this scope; Azure connection items only for the connection that reads the selected subscription.${wholeTenantItems ? ` ${WHOLE_TENANT_ITEMS}` : ""}`}
      />
      <FilterBar>
        <MultiFilter
          label="Type"
          options={(Object.keys(KIND) as ActionKind[]).map((k) => ({
            value: k,
            label: KIND[k].label,
            count: all.filter((i) => i.kind === k).length,
          }))}
          selected={kinds}
          onChange={setKinds}
        />
        <MultiFilter
          label="Microsoft severity or impact"
          options={(Object.keys(SEVERITY_LABEL) as (keyof typeof SEVERITY_LABEL)[]).map((s) => ({
            value: s,
            label: SEVERITY_LABEL[s],
            count: all.filter((i) => i.severity === s).length,
          }))}
          selected={severities}
          onChange={setSeverities}
        />
        <p className="ml-auto text-sm text-muted-foreground">
          {items ? `${rows.length} of ${all.length} items` : ""}
        </p>
      </FilterBar>
      {unread.length > 0 && (
        <div
          role="status"
          className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-warning/40 bg-warning/5 p-3 text-sm"
          data-testid="actions-incomplete"
        >
          <span>
            This list may be incomplete: some Microsoft sources behind it have no complete read.
          </span>
          <DetailsPopover title="Sources without a complete read">
            <SourceReadList reads={unread} />
          </DetailsPopover>
        </div>
      )}
      {error ? (
        <ErrorState error={error} onRetry={refetch} />
      ) : isLoading || !items ? (
        <LoadingBlock rows={8} />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={ListChecks}
          title={
            all.length
              ? "No items match these filters"
              : unread.length
                ? "No open items in the data read so far"
                : "You're all caught up"
          }
          description={
            all.length || unread.length
              ? undefined
              : "No open Microsoft records, crossed budget thresholds, failing syncs or expiring credentials."
          }
        />
      ) : (
        <ul className="space-y-3">
          {rows.map((item) => {
            const Kind = KIND[item.kind];
            const Icon = Kind.icon;
            return (
              <li key={item.id}>
                <Card className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start">
                  <div className="flex items-center gap-2 sm:w-44 sm:shrink-0 sm:flex-col sm:items-start">
                    {item.severity ? (
                      <SeverityBadge
                        severity={item.severity === "info" ? "informational" : item.severity}
                      />
                    ) : null}
                    <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <Icon aria-hidden className="size-3.5" />
                      {Kind.label}
                    </span>
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="font-medium wrap-anywhere">{item.title}</p>
                    <StatePair microsoft={item.microsoft} team={item.team} className="mt-1.5" />
                    <p className="mt-1 text-sm wrap-anywhere text-muted-foreground">{item.why}</p>
                    {item.detail && item.detail !== item.why && (
                      <DetailsPopover title={item.title}>
                        <p className="font-mono text-xs leading-relaxed wrap-anywhere whitespace-pre-line">
                          {item.detail}
                        </p>
                      </DetailsPopover>
                    )}
                    <p className="mt-1 text-xs text-muted-foreground">
                      {item.clientId && !clientId
                        ? `${clients.get(item.clientId)?.name ?? ""} · `
                        : ""}
                      since {relativeTime(item.detectedAt)}
                    </p>
                  </div>
                  <Link
                    href={href(item.href)}
                    className="inline-flex shrink-0 items-center gap-1 self-start text-sm font-medium text-primary hover:underline"
                  >
                    Open <ArrowRight aria-hidden className="size-4" />
                  </Link>
                </Card>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

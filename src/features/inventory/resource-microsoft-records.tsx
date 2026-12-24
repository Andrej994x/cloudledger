"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { ErrorState, LoadingBlock } from "@/components/shared/states";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { AlertMicrosoftState, AlertTeamState } from "@/features/monitoring/monitor-alerts";
import { NotReturnedBadge } from "@/features/shared/provider-records";
import { useRepoQuery } from "@/lib/data/hooks";
import { useCan, useHref } from "@/lib/data/workspace-context";
import { formatDate } from "@/lib/domain/format";
import type { Capability, ProviderRecord, Resource } from "@/lib/domain/types";
import { NothingForResource } from "./nothing-for-resource";

const str = (v: unknown) => (typeof v === "string" ? v : null);

function Block({
  title,
  description,
  children,
  empty,
  resource,
  capability,
}: {
  title: string;
  description: string;
  children: ReactNode;
  empty: boolean;
  resource: Resource;
  /** The source whose read decides whether "no record" is Microsoft's answer. */
  capability: Capability;
}) {
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle className="text-sm">{title}</CardTitle>
          <CardDescription>{description}</CardDescription>
        </div>
      </CardHeader>
      <CardContent>
        {empty ? (
          <NothingForResource
            resource={resource}
            capability={capability}
            none="No record returned by Microsoft for this resource in the latest complete read. This is not a statement about the resource."
          />
        ) : (
          children
        )}
      </CardContent>
    </Card>
  );
}

function Line({ r, children }: { r: ProviderRecord; children: ReactNode }) {
  return (
    <li className="flex flex-wrap items-center gap-2 py-1.5 text-sm">
      {children}
      <NotReturnedBadge since={r.notReturnedSince} />
    </li>
  );
}

/** Parent ids of an ARM resource id: its resource group and subscription. */
function containers(id: string): { group: string | null; subscription: string | null } {
  const m = /^(\/subscriptions\/[^/]+)(\/resourcegroups\/[^/]+)?/i.exec(id);
  return {
    subscription: m?.[1]?.toLowerCase() ?? null,
    group: m?.[2] ? `${m[1]}${m[2]}`.toLowerCase() : null,
  };
}

/**
 * C6: the Microsoft records of one resource (deleted resources included): Azure Monitor alerts,
 * Resource Graph change history, management locks, Azure Policy states, Backup, update
 * assessment, maintenance and Service Health impact, each attributed and as returned.
 */
export function ResourceMicrosoftRecords({ resource: r }: { resource: Resource }) {
  const can = useCan();
  const href = useHref();
  const key = r.externalId.toLowerCase();
  const parents = containers(key);
  const q = useRepoQuery(["resource-records", r.id], async (repo) => {
    const sources = [
      ...(can("changes.view") ? (["resource_change"] as const) : []),
      ...(can("governance.view") ? (["lock", "policy_state"] as const) : []),
      ...(can("monitoring.view")
        ? (["backup_item", "patch_assessment", "maintenance_update", "impacted_resource"] as const)
        : []),
    ];
    const [own, parentLocks, alerts] = await Promise.all([
      repo.listProviderRecords({ clientId: r.clientId, sources, resourceKey: key, view: "all" }),
      can("governance.view")
        ? Promise.all(
            [parents.group, parents.subscription]
              .filter((k): k is string => !!k)
              .map((k) =>
                repo.listProviderRecords({
                  clientId: r.clientId,
                  sources: ["lock"],
                  resourceKey: k,
                  view: "current",
                }),
              ),
          ).then((x) => x.flat())
        : Promise.resolve([]),
      can("monitoring.view")
        ? repo.listMonitorAlerts({ clientId: r.clientId, resourceKey: key, view: "all" })
        : Promise.resolve([]),
    ]);
    return { own, parentLocks, alerts };
  });
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (q.isLoading || !q.data) return <LoadingBlock />;
  const by = (source: ProviderRecord["source"]) => q.data.own.filter((x) => x.source === source);
  const current = (rows: ProviderRecord[]) => rows.filter((x) => !x.notReturnedSince);

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {can("monitoring.view") && (
        <Block
          title="Azure Monitor alerts"
          resource={r}
          capability="monitor_alerts"
          description="Fired alerts targeting this resource, with your team's workflow."
          empty={q.data.alerts.length === 0}
        >
          <ul className="divide-y">
            {q.data.alerts.map((a) => (
              <li key={a.id} className="space-y-1 py-1.5 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline">{a.severity ?? "Severity not reported"}</Badge>
                  <Link
                    href={href(`/monitoring?tab=alerts&alert=${a.id}`)}
                    className="font-medium hover:underline"
                  >
                    {a.name ?? "Unnamed alert"}
                  </Link>
                  <AlertTeamState a={a} />
                  {a.notReturnedSince && (
                    <Badge variant="muted">
                      Not returned since {formatDate(a.notReturnedSince)}
                    </Badge>
                  )}
                </div>
                <AlertMicrosoftState a={a} />
              </li>
            ))}
          </ul>
        </Block>
      )}
      {can("changes.view") && (
        <Block
          title="Azure change history"
          resource={r}
          capability="change_history"
          description="Changes Azure Resource Graph recorded for this resource."
          empty={by("resource_change").length === 0}
        >
          <ul className="divide-y">
            {by("resource_change")
              .slice(0, 15)
              .map((x) => (
                <Line key={x.id} r={x}>
                  <Badge variant="outline">{x.state ?? "Not reported"}</Badge>
                  <span className="tabular-nums">
                    {x.providerTime
                      ? formatDate(x.providerTime, { time: true })
                      : "Time not reported"}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {str(x.data.changedBy) ?? "Actor not reported"}
                  </span>
                </Line>
              ))}
          </ul>
          <Link href={href("/changes?tab=azure")} className="mt-2 inline-block text-xs underline">
            All Azure changes
          </Link>
        </Block>
      )}
      {can("governance.view") && (
        <Block
          title="Management locks"
          resource={r}
          capability="locks"
          description="Locks defined on this resource, and locks defined on its resource group or subscription."
          empty={by("lock").length === 0 && q.data.parentLocks.length === 0}
        >
          <ul className="divide-y">
            {by("lock").map((x) => (
              <Line key={x.id} r={x}>
                <Badge variant="outline">{x.state}</Badge>
                <span>{x.title}</span>
                <span className="text-xs text-muted-foreground">defined on this resource</span>
              </Line>
            ))}
            {q.data.parentLocks.map((x) => (
              <Line key={x.id} r={x}>
                <Badge variant="outline">{x.state}</Badge>
                <span>{x.title}</span>
                <span className="text-xs text-muted-foreground">
                  defined on its{" "}
                  {str(x.data.scopeLevel) === "subscription" ? "subscription" : "resource group"};
                  Microsoft documents that it applies to resources inside
                </span>
              </Line>
            ))}
          </ul>
        </Block>
      )}
      {can("governance.view") && (
        <Block
          title="Azure Policy"
          resource={r}
          capability="policy"
          description="NonCompliant, Error and Conflicting policy state records for this resource."
          empty={current(by("policy_state")).length === 0}
        >
          <ul className="divide-y">
            {current(by("policy_state")).map((x) => (
              <Line key={x.id} r={x}>
                <Badge variant={x.state === "NonCompliant" ? "danger" : "warning"}>{x.state}</Badge>
                <span>{x.title ?? str(x.data.definitionName)}</span>
              </Line>
            ))}
          </ul>
        </Block>
      )}
      {can("monitoring.view") && (
        <Block
          title="Azure Backup"
          resource={r}
          capability="backup_items"
          description="Protected items whose source is this resource (both vault types)."
          empty={by("backup_item").length === 0}
        >
          <ul className="divide-y">
            {by("backup_item").map((x) => (
              <Line key={x.id} r={x}>
                <Badge variant="outline">{x.state ?? "State not reported"}</Badge>
                <span className="text-xs">
                  Last backup {str(x.data.lastBackupStatus) ?? "not reported"}
                  {str(x.data.lastBackupTime)
                    ? ` · ${formatDate(str(x.data.lastBackupTime), { time: true })}`
                    : ""}
                </span>
              </Line>
            ))}
          </ul>
        </Block>
      )}
      {can("monitoring.view") && (
        <Block
          title="Updates and maintenance"
          resource={r}
          capability="patch_assessment"
          description="Update Manager assessment, scheduled maintenance and Service Health impact for this resource."
          empty={
            by("patch_assessment").length +
              by("maintenance_update").length +
              by("impacted_resource").length ===
            0
          }
        >
          <ul className="divide-y">
            {by("patch_assessment").map((x) => (
              <Line key={x.id} r={x}>
                <span>Assessment {x.state ?? "status not reported"}</span>
                <span className="text-xs text-muted-foreground">
                  {Object.entries(
                    (x.data.availablePatchCountByClassification ?? {}) as Record<string, number>,
                  )
                    .map(([k, n]) => `${k} ${n}`)
                    .join(" · ")}
                </span>
              </Line>
            ))}
            {by("maintenance_update").map((x) => (
              <Line key={x.id} r={x}>
                <span>Maintenance {x.state ?? "status not reported"}</span>
                <span className="text-xs text-muted-foreground">
                  {str(x.data.impactType)}
                  {x.providerTime
                    ? ` · not before ${formatDate(x.providerTime, { time: true })}`
                    : ""}
                </span>
              </Line>
            ))}
            {by("impacted_resource").map((x) => (
              <Line key={x.id} r={x}>
                <span>Listed as impacted by Service Health event {str(x.data.trackingId)}</span>
              </Line>
            ))}
          </ul>
        </Block>
      )}
    </div>
  );
}

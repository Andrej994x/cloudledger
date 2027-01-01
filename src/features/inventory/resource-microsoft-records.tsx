"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { ErrorState, LoadingBlock } from "@/components/shared/states";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { AlertMicrosoftState, AlertTeamState } from "@/features/monitoring/monitor-alerts";
import {
  MsBadge,
  MsWords,
  NotReturnedBadge,
  OriginalValues,
} from "@/features/shared/provider-records";
import { AzureChangeDetails } from "@/features/changes/azure-change-history";
import {
  policyAssignmentOf,
  PolicyName,
  PolicyStateDetails,
} from "@/features/governance/azure-policy";
import { CONNECTIONS_FAILED } from "@/features/shared/connections-lookup";
import { DetailsPopover, ReadDetails } from "@/features/shared/read-details";
import { useRepoQuery, useSubscriptions } from "@/lib/data/hooks";
import { useNow } from "@/lib/data/use-now";
import { useCan, useHref, useWorkspace } from "@/lib/data/workspace-context";
import { formatDate, formatNumber, relativeTime } from "@/lib/domain/format";
import { SOURCE_READ_LABEL, sourceRead } from "@/lib/domain/read-status";
import { microsoftWords, originalValues } from "@/lib/domain/microsoft-values";
import type { Capability, ProviderRecord, Resource } from "@/lib/domain/types";
import { useOwnConnection } from "./nothing-for-resource";

/** Changes listed here; the Changes page has all of them. */
const SHOWN_CHANGES = 15;

const str = (v: unknown) => (typeof v === "string" ? v : null);

interface Category {
  title: string;
  description: string;
  /** The source whose read decides whether "no record" is Microsoft's answer. */
  capability: Capability;
  /** Null when no record is stored for this resource. */
  records: ReactNode | null;
  /** Microsoft's values that the records write in words. */
  values?: unknown[];
}

/**
 * The categories without a record, together. A source that was read completely has answered:
 * Microsoft returned none. For any other source it stays unknown, with the reason (C7.3).
 */
function WithoutRecords({
  categories,
  resource: r,
}: {
  categories: readonly Category[];
  resource: Resource;
}) {
  const own = useOwnConnection(r);
  const now = useNow();
  const { organization } = useWorkspace();
  if (own.state === "loading") return <LoadingBlock rows={3} />;
  const connection = own.connections.find((c) => c.status !== "disabled");
  const rows = categories.map((c) => ({
    ...c,
    read: connection
      ? sourceRead(connection, c.capability, now, organization.settings.stale_after_hours)
      : null,
  }));
  const answered = rows.filter((x) => x.read?.hasCompleteRead);
  const unknown = rows.filter((x) => !x.read?.hasCompleteRead);
  const list = "mt-3 grid gap-x-8 text-sm md:grid-cols-2";
  const item = "flex flex-wrap items-baseline justify-between gap-x-3 border-t py-2";
  return (
    <Card>
      <CardContent className="space-y-5 pt-4">
        {answered.length > 0 && (
          <section data-testid="no-records">
            <h3 className="text-sm font-semibold">No records for this resource</h3>
            <p className="text-xs text-muted-foreground">
              Microsoft returned none in the last complete read of these sources. This is not a
              statement about the state of the resource.
            </p>
            <ul className={list}>
              {answered.map(({ title, description, read }) => (
                <li key={title} className={item} title={description}>
                  <span>{title}</span>
                  <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    {read!.state === "stale" && <Badge variant="warning">Stale</Badge>}
                    {/* An older complete read, and an attempt after it that failed. */}
                    {read!.reason && <Badge variant="warning">{SOURCE_READ_LABEL.outdated}</Badge>}
                    {read!.lastCompleteAt
                      ? `Read ${relativeTime(read!.lastCompleteAt, now)}`
                      : "Time of the read not recorded"}
                    {read!.reason && <ReadDetails reads={[read!]} title={title} />}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
        {unknown.length > 0 && (
          <section data-testid="unknown-records">
            <h3 className="text-sm font-semibold">Unknown for this resource</h3>
            <p className="text-xs text-muted-foreground">
              {own.state === "failed"
                ? CONNECTIONS_FAILED
                : connection
                  ? "These sources were not read completely, so records can be missing."
                  : "Its cloud connection is not active, so nothing is read."}
            </p>
            <ul className={list}>
              {unknown.map(({ title, description, read }) => (
                <li key={title} className={item} title={description}>
                  <span>{title}</span>
                  {read && (
                    <span className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                      {SOURCE_READ_LABEL[read.state]}
                      <ReadDetails reads={[read]} title={title} />
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </section>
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
  const subscriptions = useSubscriptions(r.clientId);
  const q = useRepoQuery(["resource-records", r.id], async (repo) => {
    const sources = [
      ...(can("changes.view") ? (["resource_change"] as const) : []),
      ...(can("governance.view") ? (["lock", "policy_state"] as const) : []),
      ...(can("monitoring.view")
        ? (["backup_item", "patch_assessment", "maintenance_update", "impacted_resource"] as const)
        : []),
    ];
    const [own, parentLocks, alerts, assignments] = await Promise.all([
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
      // Names of the assignments behind the policy records.
      can("governance.view")
        ? repo.listProviderRecords({
            clientId: r.clientId,
            sources: ["policy_assignment"],
            view: "all",
          })
        : Promise.resolve([]),
    ]);
    // Another connection of the client can read the same resource; this one shows its own reads.
    const mine = <T extends { subscriptionId: string }>(rows: readonly T[]) =>
      rows.filter((x) => x.subscriptionId === r.subscriptionId);
    return {
      own: mine(own),
      parentLocks: mine(parentLocks),
      alerts: mine(alerts),
      assignments: mine(assignments),
    };
  });
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (q.isLoading || !q.data) return <LoadingBlock />;
  const { alerts, parentLocks, assignments } = q.data;
  const by = (source: ProviderRecord["source"]) => q.data.own.filter((x) => x.source === source);
  const changes = by("resource_change");
  const locks = by("lock");
  const policies = by("policy_state").filter((x) => !x.notReturnedSince);
  const list = (rows: readonly ProviderRecord[], line: (x: ProviderRecord) => ReactNode) =>
    rows.length ? <ul className="divide-y">{rows.map(line)}</ul> : null;
  const subscription =
    subscriptions.data?.find((x) => x.id === r.subscriptionId)?.displayName ?? "Subscription";

  const categories: Category[] = [
    ...(can("monitoring.view")
      ? [
          {
            title: "Azure Monitor alerts",
            capability: "monitor_alerts" as const,
            description: "Fired alerts targeting this resource, with your team's workflow.",
            records: alerts.length ? (
              <ul className="divide-y">
                {alerts.map((a) => (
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
            ) : null,
          },
        ]
      : []),
    ...(can("changes.view")
      ? [
          {
            title: "Azure change history",
            capability: "change_history" as const,
            description: "Changes Azure Resource Graph recorded for this resource.",
            records: changes.length ? (
              <>
                {list(changes.slice(0, SHOWN_CHANGES), (x) => (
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
                    <span className="ml-auto">
                      <AzureChangeDetails record={x} subscription={subscription} />
                    </span>
                  </Line>
                ))}
                <p className="mt-2 text-xs text-muted-foreground">
                  {changes.length > SHOWN_CHANGES &&
                    `The latest ${SHOWN_CHANGES} of ${formatNumber(changes.length)}. `}
                  <Link href={href("/changes?tab=azure")} className="underline">
                    All Azure changes
                  </Link>
                </p>
              </>
            ) : null,
          },
        ]
      : []),
    ...(can("governance.view")
      ? [
          {
            title: "Management locks",
            capability: "locks" as const,
            description:
              "Locks defined on this resource, and locks defined on its resource group or subscription.",
            values: [...locks, ...parentLocks].map((x) => x.state),
            records: list([...locks, ...parentLocks], (x) => (
              <Line key={x.id} r={x}>
                <MsBadge value={x.state} variant="outline" />
                <span>{x.title}</span>
                <span className="text-xs text-muted-foreground">
                  {locks.includes(x)
                    ? "defined on this resource"
                    : `defined on its ${
                        str(x.data.scopeLevel) === "subscription"
                          ? "subscription"
                          : "resource group"
                      }; Microsoft documents that it applies to resources inside`}
                </span>
              </Line>
            )),
          },
          {
            title: "Azure Policy",
            capability: "policy" as const,
            description: "Non-compliant, Error and Conflicting policy records for this resource.",
            records: list(policies, (x) => {
              const assignment = policyAssignmentOf(x, assignments);
              return (
                <Line key={x.id} r={x}>
                  <MsBadge
                    value={x.state}
                    variant={x.state === "NonCompliant" ? "danger" : "warning"}
                  />
                  <div className="min-w-0 flex-1">
                    <PolicyName r={x} />
                    <p className="text-xs text-muted-foreground">Assignment: {assignment.name}</p>
                  </div>
                  <PolicyStateDetails
                    r={x}
                    assignment={assignment.name}
                    enforcement={assignment.enforcement}
                    resource={<span className="font-medium">{r.name}</span>}
                    subscription={subscription}
                  />
                </Line>
              );
            }),
          },
        ]
      : []),
    ...(can("monitoring.view")
      ? [
          {
            title: "Azure Backup",
            capability: "backup_items" as const,
            description: "Protected items whose source is this resource (both vault types).",
            values: by("backup_item").flatMap((x) => [x.state, x.data.lastBackupStatus]),
            records: list(by("backup_item"), (x) => (
              <Line key={x.id} r={x}>
                <MsBadge value={x.state} none="State not reported" variant="outline" />
                <span className="text-xs">
                  Last backup: <MsWords value={x.data.lastBackupStatus} />
                  {str(x.data.lastBackupTime)
                    ? ` · ${formatDate(str(x.data.lastBackupTime), { time: true })}`
                    : ""}
                </span>
              </Line>
            )),
          },
          {
            title: "Update assessment",
            capability: "patch_assessment" as const,
            description: "The latest Azure Update Manager assessment of this machine.",
            values: by("patch_assessment").flatMap((x) => [
              x.state,
              ...Object.keys(x.data.availablePatchCountByClassification ?? {}),
            ]),
            records: list(by("patch_assessment"), (x) => (
              <Line key={x.id} r={x}>
                <span>
                  Assessment: <MsWords value={x.state} />
                </span>
                <span className="text-xs text-muted-foreground">
                  {Object.entries(
                    (x.data.availablePatchCountByClassification ?? {}) as Record<string, number>,
                  )
                    .map(([k, n]) => `${microsoftWords(k)} ${n}`)
                    .join(" · ")}
                </span>
              </Line>
            )),
          },
          {
            title: "Scheduled maintenance",
            capability: "maintenance" as const,
            description: "Maintenance Microsoft scheduled for this resource.",
            values: by("maintenance_update").flatMap((x) => [x.state, x.data.impactType]),
            records: list(by("maintenance_update"), (x) => (
              <Line key={x.id} r={x}>
                <span>
                  Maintenance: <MsWords value={x.state} />
                </span>
                <span className="text-xs text-muted-foreground">
                  {str(x.data.impactType) && <MsWords value={x.data.impactType} />}
                  {x.providerTime
                    ? ` · not before ${formatDate(x.providerTime, { time: true })}`
                    : ""}
                </span>
              </Line>
            )),
          },
          {
            title: "Service Health impact",
            capability: "impacted_resources" as const,
            description: "Azure Service Health events that list this resource as impacted.",
            records: list(by("impacted_resource"), (x) => (
              <Line key={x.id} r={x}>
                <span>Listed as impacted by Service Health event {str(x.data.trackingId)}</span>
              </Line>
            )),
          },
        ]
      : []),
  ];
  const filled = categories.filter((c) => c.records !== null);
  const empty = categories.filter((c) => c.records === null);

  return (
    <div className="space-y-4">
      {filled.length > 0 && (
        <div className="grid items-start gap-4 lg:grid-cols-2">
          {filled.map((c) => (
            <Card key={c.title}>
              <CardHeader>
                <div>
                  <CardTitle className="text-sm">{c.title}</CardTitle>
                  <CardDescription>{c.description}</CardDescription>
                </div>
              </CardHeader>
              <CardContent>
                {c.records}
                {originalValues(c.values ?? []).length > 0 && (
                  <DetailsPopover title={c.title} label="Technical details">
                    <OriginalValues values={c.values ?? []} />
                  </DetailsPopover>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
      {empty.length > 0 && <WithoutRecords categories={empty} resource={r} />}
    </div>
  );
}

"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { ErrorState, LoadingBlock } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { knownSyncState } from "@/features/connections/job-state";
import { ServiceStatusBadge } from "@/features/connections/service-row";
import { useServiceStatus } from "@/features/connections/use-service-status";
import { connectDirectoryPath } from "@/features/connections/connect-path";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { countExpiredApplications, expiredTotals } from "@/lib/data/expired-applications";
import { useGraphConnections, useRepoQuery, useSyncStates } from "@/lib/data/hooks";
import { useScope } from "@/lib/data/scope-context";
import { useNow } from "@/lib/data/use-now";
import { useCan, useHref, useWorkspace } from "@/lib/data/workspace-context";
import { DIRECTORY_LABEL, DIRECTORY_SHORT, joinNames } from "@/lib/domain/directory";
import type { DirectoryKind } from "@/lib/domain/customer-directories";
import { directoryReads, disconnectedText, lastReadText } from "@/lib/domain/directory-read";
import { formatDate, formatNumber } from "@/lib/domain/format";
import type { GraphConnection } from "@/lib/domain/types";
import {
  AddDirectoryButton,
  DirectoryIdentity,
  FoundDirectories,
  useAzureDirectories,
  useCanConnect,
} from "./directories";
import { useAlertDays } from "./directory-view";

/** A few words on a client's optional Microsoft Graph connections, for lists. */
export function graphStatusWord(connections: readonly GraphConnection[]): string {
  const open = connections.filter((c) => c.status !== "disabled");
  if (!connections.length) return "not connected";
  if (!open.length) return "disconnected";
  const attention = open.filter((c) => c.status === "error" || c.status === "degraded").length;
  const unread = open.filter((c) => !c.lastSuccessfulSyncAt).length;
  const [word, n] = attention
    ? ["needs attention", attention]
    : unread
      ? ["not read yet", unread]
      : ["connected", open.length];
  if (open.length === 1) return word;
  return n === open.length
    ? `${word} (${n} directories)`
    : `${word} (${n} of ${open.length} directories)`;
}

/**
 * Client page: every Microsoft Entra directory of this client in one place, with its own state
 * and last read, and those Azure names that are not connected (plan 6.2, 8).
 */
export function ClientIdentityCard({ clientId }: { clientId: string }) {
  const can = useCan();
  const href = useHref();
  const graph = useGraphConnections(clientId);
  const { found, failed, kindOf } = useAzureDirectories(clientId);
  const canConnect = useCanConnect();
  const allowed = can("identity.view");
  return (
    <Card className="lg:col-span-3" data-testid="client-identity">
      <CardHeader>
        <div>
          <CardTitle>Microsoft Entra directories</CardTitle>
        </div>
        {!!graph.data?.length && <AddDirectoryButton clientId={clientId} />}
      </CardHeader>
      <CardContent className="grid gap-5 text-sm">
        {graph.error ? (
          <ErrorState error={graph.error} onRetry={() => void graph.refetch()} />
        ) : !graph.data ? (
          <LoadingBlock rows={2} />
        ) : !graph.data.length ? (
          <p className="text-muted-foreground">
            Microsoft Graph is not connected for this client.{" "}
            {canConnect && (
              <Link
                href={href(connectDirectoryPath(clientId))}
                className="font-medium text-primary hover:underline"
              >
                Connect Microsoft Graph
              </Link>
            )}
          </p>
        ) : (
          graph.data.map((c) => (
            <Directory key={c.id} connection={c} kind={kindOf(c)} allowed={allowed} />
          ))
        )}
        {graph.data && <FoundDirectories found={found} failed={failed} />}
      </CardContent>
    </Card>
  );
}

function Directory({
  connection: c,
  kind,
  allowed,
}: {
  connection: GraphConnection;
  kind: DirectoryKind | null;
  allowed: boolean;
}) {
  const { organization } = useWorkspace();
  const router = useRouter();
  const href = useHref();
  const { setClientId } = useScope();
  const now = useNow();
  const states = useSyncStates(c.clientId);
  const { status } = useServiceStatus(c, knownSyncState(states, c.id));
  const alertDays = useAlertDays();
  const counts = useRepoQuery(
    ["directory", "counts", c.clientId],
    (r) => r.directoryCounts(c.clientId),
    { enabled: allowed },
  );
  const alerts = useRepoQuery(
    ["directory", "alerts", c.clientId],
    (r) => r.listCredentialAlerts(c.clientId),
    { enabled: allowed },
  );
  const reads = directoryReads(c, now, organization.settings.stale_after_hours);
  const lists = counts.data?.get(c.id);
  const note = disconnectedText(c) ?? c.statusMessage;
  const appLists = reads.filter((r) => r.type === "application" || r.type === "service_principal");
  const appsRead = appLists.some((r) => r.hasCompleteRead);
  const allAppsRead = appLists.every((r) => r.hasCompleteRead);
  const due = alerts.data?.filter((a) => a.connectionId === c.id).length;
  const expired = useRepoQuery(
    ["directory", "expired", c.id, ...appLists.map((r) => r.lastCompleteAt)],
    (r) => countExpiredApplications(r, c),
    { enabled: allowed && appsRead },
  );
  const totals = expiredTotals(expired.isError ? "failed" : expired.data, c);
  const anyAge = totals.filter((t) => t.count).map((t) => t.text);
  const unknown = totals.filter((t) => t.count === null).map((t) => DIRECTORY_SHORT[t.type]);
  return (
    <section
      aria-label={c.displayName}
      className="grid gap-2 not-first:border-t not-first:pt-5"
      data-testid={`directory-${c.id}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="grid min-w-0 gap-0.5">
          <h3 className="flex flex-wrap items-center gap-2 font-medium">
            <span className="wrap-anywhere">{c.displayName}</span>
            <ServiceStatusBadge status={status} />
          </h3>
          <p className="text-xs text-muted-foreground">
            <DirectoryIdentity connection={c} kind={kind} />
          </p>
          <p className="text-xs text-muted-foreground">{lastReadText(reads)}</p>
        </div>
        {allowed && (
          <Button
            size="sm"
            variant="outline"
            aria-label={`Open Identity: ${c.displayName}`}
            onClick={() => {
              setClientId(c.clientId);
              router.push(href(`/identity?connection=${c.id}`));
            }}
          >
            Open Identity
          </Button>
        )}
      </div>
      {note && <p className="text-xs wrap-anywhere text-muted-foreground">{note}</p>}
      {allowed ? (
        <>
          <dl className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
            {reads.map((r) => (
              <div key={r.type}>
                <dt className="text-muted-foreground">{DIRECTORY_LABEL[r.type]}</dt>
                <dd className="font-medium tabular-nums">
                  {!r.hasCompleteRead
                    ? r.state === "not_read"
                      ? "Not read yet"
                      : "Unavailable"
                    : counts.isError
                      ? "Not loaded"
                      : lists
                        ? formatNumber(lists[r.type])
                        : "…"}
                </dd>
                {r.hasCompleteRead && (
                  <dd className="text-muted-foreground">as of {formatDate(r.lastCompleteAt)}</dd>
                )}
              </div>
            ))}
          </dl>
          <p className="text-xs text-muted-foreground">
            {!appsRead
              ? "Application credentials: unknown, no complete read."
              : alerts.isError
                ? "Application credentials could not be loaded."
                : due === undefined
                  ? "Loading application credentials…"
                  : `${due} application${due === 1 ? "" : "s"} with a credential that ends within ${alertDays} days or ended in the last ${alertDays} days${allAppsRead ? "" : ", in the lists that were read completely"}.`}
          </p>
          {(anyAge.length > 0 || unknown.length > 0) && (
            <p className="text-xs text-muted-foreground" data-testid="expired-any-age">
              {[
                anyAge.length ? `With an expired credential of any age: ${joinNames(anyAge)}.` : "",
                unknown.length
                  ? `Expired credentials of any age could not be loaded for ${joinNames(unknown)}.`
                  : "",
              ]
                .filter(Boolean)
                .join(" ")}
            </p>
          )}
        </>
      ) : (
        <p className="text-xs text-muted-foreground">
          Your role does not include users, groups and applications.
        </p>
      )}
    </section>
  );
}

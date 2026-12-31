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
import {
  useGraphConnections,
  useRepoQuery,
  useSyncStates,
  useDirectoryTitle,
} from "@/lib/data/hooks";
import { useScope } from "@/lib/data/scope-context";
import { useCan, useHref } from "@/lib/data/workspace-context";
import { DIRECTORY_LABEL } from "@/lib/domain/directory";
import type { DirectoryKind, KindSource } from "@/lib/domain/customer-directories";
import { disconnectedText } from "@/lib/domain/directory-read";
import { formatNumber } from "@/lib/domain/format";
import type { GraphConnection } from "@/lib/domain/types";
import {
  AddDirectoryButton,
  DirectoryIdentity,
  DirectoryTypeBadge,
  FoundDirectories,
  useAzureDirectories,
  useCanConnect,
} from "./directories";
import { ChecksList, useDirectoryChecks } from "./identity-checks";
import { ReadSummary, useDirectoryReads } from "./read-summary";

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
  const { found, failed, kindOf, kindSource } = useAzureDirectories(clientId);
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
            <Directory
              key={c.id}
              connection={c}
              kind={kindOf(c)}
              kindSource={kindSource}
              allowed={allowed}
            />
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
  kindSource,
  allowed,
}: {
  connection: GraphConnection;
  kind: DirectoryKind | null;
  kindSource: KindSource;
  allowed: boolean;
}) {
  const title = useDirectoryTitle();
  const router = useRouter();
  const href = useHref();
  const { setClientId } = useScope();
  const states = useSyncStates(c.clientId);
  const { status } = useServiceStatus(c, knownSyncState(states, c.id));
  const counts = useRepoQuery(
    ["directory", "counts", c.clientId],
    (r) => r.directoryCounts(c.clientId),
    { enabled: allowed },
  );
  const checks = useDirectoryChecks(c.clientId);
  const { lists } = useDirectoryReads(c);
  const stored = counts.data?.get(c.id);
  const note = disconnectedText(c) ?? c.statusMessage;
  return (
    <section
      aria-label={title(c)}
      className="grid gap-3 not-first:border-t not-first:pt-5"
      data-testid={`directory-${c.id}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="grid min-w-0 gap-0.5">
          <h3 className="flex flex-wrap items-center gap-2 font-medium">
            <span className="wrap-anywhere">{title(c)}</span>
            <DirectoryTypeBadge kind={kind} source={kindSource} />
            <ServiceStatusBadge status={status} />
          </h3>
          <p className="text-xs text-muted-foreground">
            <DirectoryIdentity connection={c} />
          </p>
        </div>
        {allowed && (
          <Button
            size="sm"
            variant="outline"
            aria-label={`Open Identity: ${title(c)}`}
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
        <div className="grid gap-x-8 gap-y-3 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <div className="grid content-start gap-2">
            <dl className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
              {lists.map((r) => (
                <div key={r.type}>
                  <dt className="text-muted-foreground">{DIRECTORY_LABEL[r.type]}</dt>
                  <dd className="text-sm font-medium tabular-nums">
                    {!r.hasCompleteRead
                      ? r.state === "not_read"
                        ? "Not read yet"
                        : "Unavailable"
                      : counts.isError
                        ? "Not loaded"
                        : stored
                          ? formatNumber(stored[r.type])
                          : "…"}
                  </dd>
                </div>
              ))}
            </dl>
            <ReadSummary connection={c} />
          </div>
          <ChecksList connection={c} checks={checks} />
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          Your role does not include users, groups and applications.
        </p>
      )}
    </section>
  );
}

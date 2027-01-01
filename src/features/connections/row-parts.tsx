"use client";

import type { ReactNode } from "react";
import { Progress } from "@/components/ui/progress";
import { joinNames } from "@/lib/domain/directory";
import { useWorkspace } from "@/lib/data/workspace-context";
import { syncBlockedReason } from "@/lib/domain/service-status";
import type { Connection, ConnectionSyncState, GraphConnection } from "@/lib/domain/types";
import { CredentialNotice } from "./credential-expiry";
import type { DetailTab } from "./connection-detail";
import { LastSyncText } from "./service-overview";
import { Notice, ServiceStatusBadge, type Fact } from "./service-row";
import type { useServiceStatus } from "./use-service-status";

type Service = ReturnType<typeof useServiceStatus>;
type Open = (tab?: DetailTab) => void;
/** The other service with the same application, and the end of the application's last secret. */
export interface RowCredential {
  partner?: Connection | GraphConnection | null;
  lastSecretEnd?: string | null;
}

/**
 * The parts that Azure and Microsoft Graph have in common, so that both rows say the same thing
 * in the same place: whether the connection works, how the last synchronization ended, and what
 * needs somebody. How many sources or data sets are current is in the details.
 */
export function rowStatus(service: Service) {
  return <ServiceStatusBadge status={service.connection} accessOnly testId="connection-status" />;
}

export function rowFacts(
  { activity, last }: Service,
  sync: ConnectionSyncState | undefined | null,
): Fact[] {
  const running = sync?.active.find((j) => j.status === "running");
  return [
    ...(activity
      ? [
          {
            label: activity.label,
            value: (
              <span className="grid gap-1" data-testid="sync-activity" data-state={activity.state}>
                <span className="wrap-anywhere">{activity.detail ?? activity.label}</span>
                {running && (
                  <Progress
                    value={running.progress}
                    aria-label="Sync progress"
                    className="h-1.5 w-40"
                  />
                )}
              </span>
            ),
          },
        ]
      : []),
    { label: "Last sync", value: <LastSyncText last={last} /> },
  ];
}

/** What is wrong with the connection or its data, each in one line; nothing when all is well. */
export function RowNotices({
  connection: c,
  service: { connection, activity, reads },
  onOpen,
  credential,
  children,
}: {
  connection: Connection | GraphConnection;
  service: Service;
  credential?: RowCredential;
  onOpen: Open;
  children?: ReactNode;
}) {
  const { organization } = useWorkspace();
  const broken = connection.state === "failed" || connection.state === "no_access";
  const missing = reads.reads.some((r) =>
    ["unavailable", "partial", "outdated", "not_read"].includes(r.state),
  );
  const old = reads.reads.some((r) => r.state === "stale");
  // A sync that runs now reads it again.
  const quiet = c.status === "disabled" || broken || !reads.read || activity?.state === "syncing";
  const data = quiet
    ? null
    : missing
      ? "Data incomplete."
      : old
        ? `${reads.allStale ? "Data" : "Some data"} older than ${organization.settings.stale_after_hours} hours.`
        : null;
  // Nothing to repair, and still not the whole: said in plain grey, and only when nothing is wrong.
  const limited = reads.reads.filter((r) => r.state === "limited").map((r) => r.name);
  return (
    <div className="grid min-w-0 gap-1 empty:hidden">
      {children}
      {broken && (
        <Notice
          tone={connection.state === "failed" ? "danger" : "warning"}
          action={{ label: "What to check", onClick: () => onOpen("overview") }}
          data-testid="status-detail"
        >
          {connection.detail}
        </Notice>
      )}
      {data && (
        <Notice
          action={{ label: "See what", onClick: () => onOpen("sources") }}
          data-testid="data-notice"
        >
          {data}
        </Notice>
      )}
      {!quiet && !data && limited.length > 0 && (
        <p className="text-xs text-muted-foreground" data-testid="limits-notice">
          <span className="inline-block first-letter:uppercase">{joinNames(limited)}</span> can be
          incomplete.{" "}
          <button
            type="button"
            onClick={() => onOpen("sources")}
            className="rounded-sm font-medium text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            See why
          </button>
        </p>
      )}
      <CredentialNotice connection={c} {...credential} />
    </div>
  );
}

export function rowSync(
  c: Connection | GraphConnection,
  service: Service,
  sync: ConnectionSyncState | undefined | null,
  requesting: boolean,
  onSync: () => void,
) {
  const state = service.activity?.state;
  return {
    blocked: syncBlockedReason({
      status: service.status.state,
      sync,
      requesting,
      provider: c.provider,
    }),
    active:
      state === "syncing" ? ("running" as const) : state === "queued" ? ("queued" as const) : null,
    // A running or queued one is said by the button; the others last only for a moment.
    explain: sync === null,
    onSync,
  };
}

"use client";

import type { ReactNode } from "react";
import { CopyId } from "@/components/shared/copy-id";
import { SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { SourceStateBadge } from "@/features/shared/capability-read-state";
import { DetailsPopover } from "@/features/shared/read-details";
import { useSubscriptions } from "@/lib/data/hooks";
import { useNow } from "@/lib/data/use-now";
import { useWorkspace } from "@/lib/data/workspace-context";
import {
  azureHealth,
  graphHealth,
  type AccessHealth,
  type AccessState,
} from "@/lib/domain/access-health";
import { connectionStatusMessage } from "@/lib/domain/connection-state";
import { CAPABILITY_OF_TYPE, DIRECTORY_LABEL, DIRECTORY_SHORT } from "@/lib/domain/directory";
import {
  directoryReads,
  directoryReadText,
  disconnectedText,
  type DirectoryRead,
} from "@/lib/domain/directory-read";
import { formatDate } from "@/lib/domain/format";
import { connectionFreshness, type CapabilityFreshness } from "@/lib/domain/freshness";
import { sourceRead, type SourceRead } from "@/lib/domain/read-status";
import { serviceFacts } from "@/lib/domain/service-state";
import { azureReads, graphReads, serviceStatus } from "@/lib/domain/service-status";
import { awaitsChoice, subscriptionCounts } from "@/lib/domain/subscription-choice";
import {
  CAPABILITIES,
  type Connection,
  type ConnectionSyncState,
  type GraphConnection,
} from "@/lib/domain/types";
import { AccessHealthView } from "./access-health";
import { ApplicationSection } from "./application-section";
import {
  CAPABILITY_COUNT_UNIT,
  CAPABILITY_LABELS,
  CONNECTION_CHECK_NOTE,
  SYNC_KIND_LABEL,
} from "./capability-status";
import { ConnectionManagement } from "./connection-management";
import { CredentialExpiry } from "./credential-expiry";
import { CapabilityFreshnessLine } from "./freshness";
import { PermissionCheckView } from "./graph-status";
import { ServiceFactsList } from "./service-facts";
import { StatusText } from "./service-row";
import { SubscriptionChoice } from "./subscription-choice";

export type DetailTab = "overview" | "subscriptions" | "sources" | "access";

export const AUTH_LABEL: Record<Connection["authMethod"], string> = {
  service_principal: "Service principal",
  multi_tenant_consent: "Multi-tenant app consent",
  synthetic: "Synthetic demo data",
};

export interface DetailProps<C extends Connection | GraphConnection> {
  connection: C;
  /** The other service of the same application; undefined while it is not known. */
  partner: Connection | GraphConnection | null | undefined;
  separate: boolean;
  /** Empty while the jobs are not known; `sync` says so. */
  state: ConnectionSyncState;
  sync: ConnectionSyncState | undefined | null;
  manageable: boolean;
  /** Null: the part that matters now. */
  tab: DetailTab | null;
  onTab: (tab: DetailTab) => void;
  onRemoved: () => void;
}

/** Name and service, then one part at a time; the part with work to do opens first. */
function DetailShell({
  title,
  description,
  tabs,
  tab,
  onTab,
}: {
  title: string;
  description: string;
  tabs: { id: DetailTab; label: string; content: ReactNode }[];
  tab: DetailTab;
  onTab: (tab: DetailTab) => void;
}) {
  return (
    <>
      <SheetHeader className="border-b-0 pb-2">
        <SheetTitle className="wrap-anywhere">{title}</SheetTitle>
        <SheetDescription>{description}</SheetDescription>
      </SheetHeader>
      <Tabs
        value={tab}
        onValueChange={(v) => onTab(v as DetailTab)}
        className="flex min-h-0 flex-1 flex-col short:block"
      >
        <TabsList className="shrink-0 px-3">
          {tabs.map((t) => (
            <TabsTrigger key={t.id} value={t.id}>
              {t.label}
            </TabsTrigger>
          ))}
        </TabsList>
        {tabs.map((t) => (
          <TabsContent
            key={t.id}
            value={t.id}
            className="grid min-h-0 content-start gap-6 overflow-y-auto px-5 pt-4 pb-6 text-sm short:overflow-visible"
          >
            {t.content}
          </TabsContent>
        ))}
      </Tabs>
    </>
  );
}

function Detail({ label, value, title }: { label: string; value: ReactNode; title?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground" title={title}>
        {label}
      </dt>
      <dd>{value}</dd>
    </div>
  );
}

/** What the last finished job was and how it ended. */
const lastRun = (c: Connection | GraphConnection, state: ConnectionSyncState) =>
  state.lastFinished ? (
    <>
      {formatDate(state.lastFinished.finishedAt, { time: true })}
      <span className="text-muted-foreground">
        {" "}
        · {SYNC_KIND_LABEL[state.lastFinished.kind]} · {state.lastFinished.status}
      </span>
    </>
  ) : (
    formatDate(c.lastSyncAt, { time: true })
  );

/** The main state and its addition say these already. */
const SAID_ABOVE: ReadonlySet<AccessState> = new Set([
  "ok",
  "partial",
  "not_checked",
  "disconnected",
]);

function Overview({
  connection: c,
  status,
  facts,
  health,
  message,
  state,
}: {
  connection: Connection | GraphConnection;
  status: ReactNode;
  facts: ReactNode;
  health: AccessHealth;
  /** What is recorded about the connection; not repeated when the parts below say it. */
  message: string | null;
  state: ConnectionSyncState;
}) {
  const reading = c.status === "active" || c.status === "degraded";
  return (
    <>
      <div className="grid justify-items-start gap-1.5">{status}</div>
      {message && !reading && message !== health.summary && (
        <p className="wrap-anywhere text-muted-foreground">{message}</p>
      )}
      {reading && c.statusMessage && (
        <DetailsPopover label="Message of the last sync" title="Message of the last sync">
          <p className="max-h-60 overflow-y-auto wrap-anywhere">{c.statusMessage}</p>
        </DetailsPopover>
      )}
      {facts}
      {!SAID_ABOVE.has(health.state) && (
        <AccessHealthView
          service={c.provider === "microsoft_graph" ? "Microsoft Graph" : "Azure"}
          health={health}
        />
      )}
      <dl className="grid grid-cols-2 gap-3">
        <Detail label="Last sync finished" value={lastRun(c, state)} />
        <Detail
          label="Last successful sync"
          title="Complete or partial; see each source's last complete result"
          value={formatDate(c.lastSuccessfulSyncAt, { time: true })}
        />
        <Detail label="Last validated" value={formatDate(c.lastValidatedAt, { time: true })} />
        <Detail label="Connected" value={formatDate(c.createdAt)} />
      </dl>
    </>
  );
}

/** The application, its credential and what can be done with the connection. */
function Access({
  connection: c,
  partner,
  separate,
  manageable,
  onRemoved,
  children,
}: Pick<
  DetailProps<Connection | GraphConnection>,
  "connection" | "partner" | "separate" | "manageable" | "onRemoved"
> & { children?: ReactNode }) {
  return (
    <>
      <dl className="grid gap-3 sm:grid-cols-2">
        <Detail label="Method" value={AUTH_LABEL[c.authMethod]} />
        <Detail
          label="Tenant ID"
          value={
            c.externalTenantId ? <CopyId full id={c.externalTenantId} label="tenant ID" /> : "—"
          }
        />
        <Detail
          label="Application (client) ID"
          value={
            c.applicationId ? <CopyId full id={c.applicationId} label="application ID" /> : "—"
          }
        />
        <Detail
          label="Credential expires"
          value={<CredentialExpiry connection={c} partner={partner} />}
        />
      </dl>
      {children}
      <ApplicationSection connection={c} {...{ partner, separate, manageable }} />
      {manageable && (
        <ConnectionManagement connection={c} partner={partner} onRemoved={onRemoved} />
      )}
      <p className="text-xs text-muted-foreground">
        Read-only. The credential is encrypted (AES-256-GCM) and never shown again.
      </p>
    </>
  );
}

export function AzureDetail({
  connection: c,
  state,
  sync,
  tab,
  onTab,
  ...access
}: DetailProps<Connection>) {
  const subs = useSubscriptions(c.clientId);
  const { organization } = useWorkspace();
  const staleAfterHours = organization.settings.stale_after_hours;
  const now = useNow();
  const freshness = connectionFreshness(c, now, staleAfterHours);
  const sources = CAPABILITIES.map((k) => ({
    read: sourceRead(c, k, now, staleAfterHours),
    freshness: freshness.byCapability[k],
  }));
  const groups = {
    attention: sources.filter((x) => x.read.state !== "complete" && x.read.state !== "not_read"),
    complete: sources.filter((x) => x.read.state === "complete"),
    unread: sources.filter((x) => x.read.state === "not_read"),
  };
  const mine = subs.data?.filter((s) => s.connectionId === c.id);
  // Null while the list is not known, so that "none" is never shown for it.
  const counts = mine ? subscriptionCounts(mine) : null;
  const health = azureHealth(c, counts);
  const choose = !!counts && awaitsChoice(counts) && c.status !== "disabled";
  return (
    <DetailShell
      title={c.displayName}
      description="Azure Infrastructure · read-only"
      tab={tab ?? (choose && access.manageable ? "subscriptions" : "overview")}
      onTab={onTab}
      tabs={[
        {
          id: "overview",
          label: "Overview",
          content: (
            <Overview
              connection={c}
              health={health}
              message={connectionStatusMessage(c)}
              state={state}
              status={
                <StatusText
                  status={serviceStatus(
                    c,
                    {
                      health,
                      reads: azureReads(c, now, staleAfterHours),
                      sync,
                      awaitsChoice: choose,
                    },
                    now,
                  )}
                />
              }
              facts={<ServiceFactsList facts={serviceFacts(c, health)} />}
            />
          ),
        },
        {
          id: "subscriptions",
          label: `Subscriptions${counts ? ` (${counts.total})` : ""}`,
          content: (
            <SubscriptionChoice
              connectionId={c.id}
              clientId={c.clientId}
              state={sync}
              manageable={access.manageable}
            />
          ),
        },
        {
          id: "sources",
          label: "Data sources",
          content: (
            <>
              <p className="text-xs text-muted-foreground">
                Stale after {staleAfterHours} hours without a complete read (organization setting).
              </p>
              <SourceGroup title="Needs attention" sources={groups.attention} {...{ c, state }} />
              <SourceGroup title="Read completely" sources={groups.complete} {...{ c, state }} />
              <SourceGroup
                title="Not read yet"
                sources={groups.unread}
                collapsed={groups.attention.length + groups.complete.length > 0}
                {...{ c, state }}
              />
            </>
          ),
        },
        {
          id: "access",
          label: "Authentication",
          content: <Access connection={c} {...access} />,
        },
      ]}
    />
  );
}

export function GraphDetail({
  connection: c,
  state,
  sync,
  tab,
  onTab,
  ...access
}: DetailProps<GraphConnection>) {
  const now = useNow();
  const { organization } = useWorkspace();
  const staleAfterHours = organization.settings.stale_after_hours;
  const reads = directoryReads(c, now, staleAfterHours);
  const health = graphHealth(c);
  return (
    <DetailShell
      title={c.displayName}
      description="Microsoft Graph · read-only"
      // It has no subscriptions, also when that part was open for an Azure connection.
      tab={tab && tab !== "subscriptions" ? tab : "overview"}
      onTab={onTab}
      tabs={[
        {
          id: "overview",
          label: "Overview",
          content: (
            <Overview
              connection={c}
              health={health}
              message={disconnectedText(c) ?? c.statusMessage}
              state={state}
              status={
                <StatusText
                  status={serviceStatus(
                    c,
                    { health, reads: graphReads(c, now, staleAfterHours), sync },
                    now,
                  )}
                />
              }
              facts={<ServiceFactsList facts={serviceFacts(c, health)} />}
            />
          ),
        },
        {
          id: "sources",
          label: "Lists",
          content: (
            <>
              <p className="text-xs text-muted-foreground">
                Whole tenant. Stale after {staleAfterHours} hours without a complete read
                (organization setting). A failed read keeps the last complete data.
              </p>
              <ul className="grid gap-4 sm:grid-cols-2">
                {reads.map((r) => (
                  <ListRow key={r.type} read={r} connection={c} state={state} />
                ))}
              </ul>
            </>
          ),
        },
        {
          id: "access",
          label: "Authentication",
          content: (
            <Access connection={c} {...access}>
              <PermissionCheckView check={c.permissionCheck} />
            </Access>
          ),
        },
      ]}
    />
  );
}

interface SourceEntry {
  read: SourceRead;
  freshness: CapabilityFreshness | undefined;
}

/** Sources in the same situation; the ones that need nothing are folded, with their number. */
function SourceGroup({
  title,
  sources,
  collapsed = false,
  c,
  state,
}: {
  title: string;
  sources: SourceEntry[];
  collapsed?: boolean;
  c: Connection;
  state: ConnectionSyncState;
}) {
  if (!sources.length) return null;
  const heading = `${title} (${sources.length})`;
  const list = (
    <ul className="mt-2 grid gap-x-6 gap-y-3 sm:grid-cols-2">
      {sources.map((x) => (
        <SourceRow key={x.read.capability} source={x} c={c} state={state} />
      ))}
    </ul>
  );
  return collapsed ? (
    <details>
      <summary className="cursor-pointer text-sm font-medium">{heading}</summary>
      {list}
    </details>
  ) : (
    <div>
      <h3 className="text-sm font-medium">{heading}</h3>
      {list}
    </div>
  );
}

function SourceRow({
  source: { read, freshness },
  c,
  state,
}: {
  source: SourceEntry;
  c: Connection;
  state: ConnectionSyncState;
}) {
  const k = read.capability;
  const cap = c.capabilities[k];
  const own = state.capabilities[k];
  const run = own?.lastRead?.result;
  const skipped = own?.skipped?.result;
  const retry = cap?.status !== "available" ? own?.retry : undefined;
  // Every stored message, unchanged and once.
  const messages = [
    ...new Set([cap?.message, run?.message, skipped?.message].filter((m): m is string => !!m)),
  ];
  return (
    <li className="grid gap-0.5 text-xs text-muted-foreground" data-testid={`source-${k}`}>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-foreground">
        {CAPABILITY_LABELS[k]}
        <SourceStateBadge state={read.state} />
      </p>
      {read.reason && <p>{read.reason}</p>}
      {cap?.source === "connection_check" && <p>{CONNECTION_CHECK_NOTE}</p>}
      <CapabilityFreshnessLine f={freshness} />
      {read.lastAttemptAt && read.lastAttemptAt !== read.lastCompleteAt && (
        <p>Last attempt {formatDate(read.lastAttemptAt, { time: true })}</p>
      )}
      {run?.count != null && (
        <p>
          Last read returned {run.count} {CAPABILITY_COUNT_UNIT[k]}
        </p>
      )}
      {skipped && <p>Not read in the latest run</p>}
      {retry && (
        <p>Automatic retry queued, not before {formatDate(retry.runAfter, { time: true })}</p>
      )}
      {messages.length > 0 && (
        <DetailsPopover title={CAPABILITY_LABELS[k]}>
          <p className="mb-1 font-medium">Technical message</p>
          {messages.map((m) => (
            <p
              key={m}
              className="mb-1.5 font-mono text-xs leading-relaxed wrap-anywhere"
              data-testid="read-message"
            >
              {m}
            </p>
          ))}
        </DetailsPopover>
      )}
    </li>
  );
}

function ListRow({
  read: r,
  connection: c,
  state,
}: {
  read: DirectoryRead;
  connection: GraphConnection;
  state: ConnectionSyncState;
}) {
  const k = CAPABILITY_OF_TYPE[r.type];
  const cap = c.capabilities[k];
  const own = state.capabilities[k];
  const text = directoryReadText(r);
  return (
    <li className="grid gap-0.5 text-xs text-muted-foreground" data-testid={`source-${k}`}>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-foreground">
        {DIRECTORY_LABEL[r.type]}
        <SourceStateBadge state={r.state} />
      </p>
      {text && <p>{text}</p>}
      {cap?.source === "connection_check" && (
        <>
          <p>{CONNECTION_CHECK_NOTE}</p>
          {cap.message && <p>{cap.message}</p>}
        </>
      )}
      {r.lastCompleteAt && (
        <p>Last complete read {formatDate(r.lastCompleteAt, { time: true })} UTC</p>
      )}
      {r.lastAttemptAt && r.lastAttemptAt !== r.lastCompleteAt && (
        <p>Last attempt {formatDate(r.lastAttemptAt, { time: true })} UTC</p>
      )}
      {own?.lastRead?.result.count != null && (
        <p>
          Last read returned {own.lastRead.result.count} {DIRECTORY_SHORT[r.type]}
        </p>
      )}
      {own?.retry && (
        <p>Automatic retry queued, not before {formatDate(own.retry.runAfter, { time: true })}</p>
      )}
      {r.message && (
        <DetailsPopover title={DIRECTORY_LABEL[r.type]}>
          <p className="mb-1 font-medium">Technical message</p>
          <p className="font-mono text-xs leading-relaxed wrap-anywhere">{r.message}</p>
        </DetailsPopover>
      )}
    </li>
  );
}

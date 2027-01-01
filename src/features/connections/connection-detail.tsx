"use client";

import type { ReactNode } from "react";
import { CopyId } from "@/components/shared/copy-id";
import { SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DetailsPopover } from "@/features/shared/read-details";
import { useRepoQuery, useSubscriptions } from "@/lib/data/hooks";
import { useNow } from "@/lib/data/use-now";
import { useCan, useWorkspace } from "@/lib/data/workspace-context";
import {
  azureHealth,
  graphHealth,
  type AccessHealth,
  type AccessState,
} from "@/lib/domain/access-health";
import { connectionStatusMessage } from "@/lib/domain/connection-state";
import { disconnectedText } from "@/lib/domain/directory-read";
import { formatDate } from "@/lib/domain/format";
import { serviceFacts } from "@/lib/domain/service-state";
import { accessConfirmedAt } from "@/lib/domain/service-status";
import type { Connection, ConnectionSyncState, GraphConnection } from "@/lib/domain/types";
import { AccessHealthView } from "./access-health";
import { ApplicationSection } from "./application-section";
import { ConnectionManagement } from "./connection-management";
import { CredentialExpiry } from "./credential-expiry";
import { PermissionCheckView } from "./graph-status";
import { ServiceFactsList } from "./service-facts";
import { ConnectionState, DataState, LastSyncText } from "./service-overview";
import { azureLines, graphLines } from "./source-lines";
import { SourcesTable } from "./sources-table";
import { useServiceStatus } from "./use-service-status";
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
  /** Undefined while the jobs are not known, null when they could not be loaded. */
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

/**
 * The last sync that ended "Succeeded", from the sync history. The stored "last successful" time
 * of a connection also moves after a partial sync, so it does not answer this.
 */
function LastSucceeded({ connection: c }: { connection: Connection | GraphConnection }) {
  const jobs = useRepoQuery(["sync-jobs", "last-succeeded", c.id], (r) =>
    r.listSyncJobs({
      connectionId: c.id,
      statuses: ["succeeded"],
      kinds: ["full", "identity"],
      pageSize: 1,
    }),
  );
  if (jobs.error) return "Not loaded";
  if (!jobs.data) return "…";
  const at = jobs.data.rows[0]?.finishedAt;
  return at ? `${formatDate(at, { time: true })} UTC` : "None in the history";
}

/** The main state and its addition say these already. */
const SAID_ABOVE: ReadonlySet<AccessState> = new Set([
  "ok",
  "partial",
  "not_checked",
  "disconnected",
]);

function Overview({
  connection: c,
  service,
  facts,
  health,
  message,
}: {
  connection: Connection | GraphConnection;
  service: ReturnType<typeof useServiceStatus>;
  facts: ReactNode;
  health: AccessHealth;
  /** What is recorded about the connection; not repeated when the parts below say it. */
  message: string | null;
}) {
  const { connection, activity, last, reads } = service;
  const noun = c.provider === "microsoft_graph" ? "sets" : "sources";
  const confirmed = accessConfirmedAt(c);
  const reading = c.status === "active" || c.status === "degraded";
  return (
    <>
      <div className="grid justify-items-start gap-1.5">
        {/* When the access was confirmed stands below, with the date. */}
        <ConnectionState
          connection={
            connection.detail?.startsWith("Access last confirmed")
              ? { ...connection, detail: null }
              : connection
          }
          activity={activity}
        />
      </div>
      <dl className="grid grid-cols-2 gap-3">
        <Detail label="Last sync" value={<LastSyncText last={last} exact />} />
        <Detail
          label={noun === "sets" ? "Data sets" : "Data sources"}
          value={<DataState {...{ reads, noun }} of={c.displayName} />}
        />
        {(last === "not_loaded" || (last && last.status !== "succeeded")) && (
          <Detail
            label="Last sync with nothing missing"
            title="The last full sync with the result Succeeded"
            value={<LastSucceeded connection={c} />}
          />
        )}
      </dl>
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
        <Detail
          label="Access last confirmed"
          title="Microsoft accepted the sign-in and answered, in a check or in a sync"
          value={confirmed ? `${formatDate(confirmed, { time: true })} UTC` : "Not yet"}
        />
        <Detail label="Added" value={formatDate(c.createdAt)} />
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
        {c.authMethod === "synthetic"
          ? "Synthetic data: no credential is stored and Microsoft is never asked."
          : "Read-only. The credential is encrypted (AES-256-GCM) and never shown again."}
      </p>
    </>
  );
}

export function AzureDetail({
  connection: c,
  sync,
  tab,
  onTab,
  ...access
}: DetailProps<Connection>) {
  const subs = useSubscriptions(c.clientId);
  const { organization } = useWorkspace();
  const staleAfterHours = organization.settings.stale_after_hours;
  const now = useNow();
  const service = useServiceStatus(c, sync, subs.data);
  // Null while the list is not known, so that "none" is never shown for it.
  const { counts, choose } = service;
  const health = azureHealth(c, counts);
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
              service={service}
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
            <SourcesTable
              noun="source"
              lines={azureLines(c, sync, now, staleAfterHours)}
              staleAfterHours={staleAfterHours}
            />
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

/**
 * The data sets of a directory. How many records they have is identity information (C-16): it is
 * asked for only here, and only for a reader who may see the directory.
 */
function DataSets({
  connection: c,
  sync,
  staleAfterHours,
}: {
  connection: GraphConnection;
  sync: ConnectionSyncState | undefined | null;
  staleAfterHours: number;
}) {
  const now = useNow();
  const allowed = useCan()("identity.view");
  const numbers = useRepoQuery(
    // Another synchronization has other numbers; those of the one before are not shown for it.
    ["directory", "read-numbers", c.id, sync?.lastFinished?.id ?? null],
    (r) => r.directoryReadNumbers(c.id),
    { enabled: allowed && sync !== undefined },
  );
  return (
    <SourcesTable
      noun="data set"
      lines={graphLines(
        c,
        sync,
        now,
        staleAfterHours,
        !allowed ? "no_access" : numbers.isError ? "failed" : (numbers.data ?? "loading"),
      )}
      staleAfterHours={staleAfterHours}
    />
  );
}

export function GraphDetail({
  connection: c,
  sync,
  tab,
  onTab,
  ...access
}: DetailProps<GraphConnection>) {
  const { organization } = useWorkspace();
  const staleAfterHours = organization.settings.stale_after_hours;
  const health = graphHealth(c);
  const service = useServiceStatus(c, sync);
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
              service={service}
              facts={<ServiceFactsList facts={serviceFacts(c, health)} />}
            />
          ),
        },
        {
          id: "sources",
          label: "Data sets",
          content: <DataSets connection={c} sync={sync} staleAfterHours={staleAfterHours} />,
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

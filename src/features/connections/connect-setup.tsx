"use client";

import {
  ArrowRight,
  Cloud,
  ContactRound,
  KeyRound,
  KeySquare,
  Layers,
  PencilLine,
} from "lucide-react";
import Link from "next/link";
import { useEffect, type ReactNode } from "react";
import { ErrorState, LoadingBlock } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { shortId } from "@/components/shared/copy-id";
import { HowDetectionWorks, useAzureDirectories } from "@/features/identity/directories";
import { useConnections, useGraphConnections } from "@/lib/data/hooks";
import { useCan } from "@/lib/data/workspace-context";
import { DIRECTORY_KIND_LABEL } from "@/lib/domain/customer-directories";
import { reusableApplications } from "@/lib/domain/shared-application";
import type { Connection, GraphConnection } from "@/lib/domain/types";
import type { See } from "./connect-path";
import { OptionCard } from "./wizard-parts";

/** What the next step connects, and with which application. */
export type Plan =
  | { kind: "azure"; tenant: string | null }
  | { kind: "graph"; tenant: string | null }
  /** One new application for both, or one for each. */
  | { kind: "one" }
  | { kind: "two" }
  /** The other service with the application and stored secret of this connection. */
  | { kind: "stored"; source: string };

/** What was chosen so far. It outlives the step, so going back keeps it. */
export interface Draft {
  see: See | null;
  /** A tenant ID, or `other` for one that is typed in the next step. */
  tenant: string | null;
  /** `one`, `two`, or the connection whose application is used. */
  apps: string | null;
}

type Service = "azure" | "directory";
const OTHER = "other";

/**
 * Step 1: what to connect, and how CloudLedger signs in. Only what this client still needs is
 * asked. Nothing is sent to Microsoft or saved here.
 */
export function ConnectSetup({
  clientId,
  draft,
  onDraft,
  source,
  direct,
  onPlan,
}: {
  clientId: string;
  draft: Draft;
  onDraft: (draft: Draft) => void;
  /** Its application is used right away when it can be. */
  source: string | undefined;
  /** The service is decided; the step is skipped when nothing else is open. */
  direct: boolean;
  onPlan: (plan: Plan) => void;
}) {
  const azure = useConnections(clientId);
  const graph = useGraphConnections(clientId);
  const { nameable, failed, checked } = useAzureDirectories(clientId);
  const identity = useCan()("identity.view");
  const { see, tenant, apps } = draft;
  const set = (patch: Partial<Draft>) => onDraft({ ...draft, ...patch });

  const known =
    !!azure.data &&
    !!graph.data &&
    // Before a directory step is skipped, it has to be known that Azure names none.
    (!direct || see !== "directory" || checked || failed || !identity);
  const azureOn = (azure.data ?? []).filter((c) => c.status !== "disabled");
  const graphOn = (graph.data ?? []).filter((c) => c.status !== "disabled");
  const usable = reusableApplications([...(azure.data ?? []), ...(graph.data ?? [])]);
  const from = source ? usable.find((c) => c.id === source) : undefined;
  // "Azure + Entra ID" for a client that has one of them adds only the missing one.
  const needs: Service[] =
    see === null
      ? []
      : see !== "both"
        ? [see]
        : azureOn.length && !graphOn.length
          ? ["directory"]
          : graphOn.length && !azureOn.length
            ? ["azure"]
            : ["azure", "directory"];
  const only = needs.length === 1 ? needs[0] : null;
  const named = tenant !== null && tenant !== OTHER;
  // A tenant the link named is not asked for again; it is shown and can be changed next.
  const askDirectory = only === "directory" && nameable.length > 0 && !(direct && named);
  const chosenTenant = only === "directory" && !askDirectory && !named ? OTHER : tenant;
  const reusable = only
    ? usable.filter((c) =>
        only === "azure"
          ? c.provider === "microsoft_graph" && (!named || sameId(c.externalTenantId, tenant))
          : c.provider === "azure" && sameId(c.externalTenantId, chosenTenant),
      )
    : [];
  const directoryChosen = only !== "directory" || chosenTenant !== null;
  const askApplication = needs.length === 2 || (directoryChosen && reusable.length > 0);
  const valid =
    apps === "one" ? needs.length === 2 : apps === "two" || reusable.some((c) => c.id === apps);
  const application = askApplication ? (valid ? apps : null) : "two";
  const ownTenant = named ? tenant : null;
  const plan: Plan | null =
    !needs.length || !directoryChosen || !application
      ? null
      : application !== "one" && application !== "two"
        ? { kind: "stored", source: application }
        : needs.length === 2
          ? { kind: application }
          : only === "azure"
            ? { kind: "azure", tenant: ownTenant }
            : { kind: "graph", tenant: ownTenant };

  const ready: Plan | null = !known
    ? null
    : from
      ? { kind: "stored", source: from.id }
      : direct && !askDirectory && !askApplication
        ? plan
        : null;
  const next = ready && JSON.stringify(ready);
  useEffect(() => {
    if (next) onPlan(JSON.parse(next) as Plan);
  }, [next, onPlan]);

  const error = azure.error ?? graph.error;
  // Without both lists it is not known what the client has, so nothing is suggested.
  if (error && !(azure.data && graph.data))
    return (
      <ErrorState
        error={error}
        onRetry={() => void Promise.all([azure.refetch(), graph.refetch()])}
      />
    );
  if (!known || ready) return <LoadingBlock rows={4} />;

  const missing = !needs.length
    ? "Choose a service."
    : !directoryChosen
      ? "Choose a directory."
      : !application
        ? "Choose an App Registration."
        : null;
  const existing = [...(azure.data ?? []), ...(graph.data ?? [])];
  const serviceKnown = direct && !!see && !source;

  return (
    <div className="grid gap-6">
      {source && !from && (
        <p
          role="status"
          className="rounded-md border border-warning/40 bg-warning-soft p-3 text-sm"
        >
          The application you came from cannot be used: it is disconnected, or both services are
          already connected for its tenant.
        </p>
      )}
      {!serviceKnown && (
        <Choice
          title="Services"
          note={existing.length > 0 && <Existing connections={existing} />}
          columns={3}
        >
          <OptionCard
            name="see"
            checked={see === "azure"}
            onSelect={() => set({ see: "azure", apps: null })}
            icon={Cloud}
            title="Azure resources"
            description="Inventory, costs, health and security"
          />
          <OptionCard
            name="see"
            checked={see === "directory"}
            onSelect={() => set({ see: "directory", apps: null })}
            icon={ContactRound}
            title="Microsoft Entra ID"
            description="Users, groups and applications"
          />
          <OptionCard
            name="see"
            checked={see === "both"}
            onSelect={() => set({ see: "both", apps: null })}
            icon={Layers}
            title="Azure + Entra ID"
            description="Two connections, each with its own status"
          />
        </Choice>
      )}
      {see === "both" && only && (
        <p role="status" className="-mt-3 text-sm text-muted-foreground">
          {only === "directory"
            ? "Azure is already connected. Only Microsoft Entra ID is added."
            : "Microsoft Entra ID is already connected. Only Azure is added."}
        </p>
      )}
      {see === "azure" && azureOn.length > 0 && !serviceKnown && (
        <p role="status" className="-mt-3 text-sm text-muted-foreground">
          This adds another Azure connection. To change monitored subscriptions, open the existing
          one.
        </p>
      )}

      {askDirectory && (
        <Choice title="Directory" note={<HowDetectionWorks />} columns={3}>
          {nameable.map((d) => (
            <OptionCard
              key={d.tenantId}
              name="directory"
              checked={tenant === d.tenantId}
              onSelect={() => set({ tenant: d.tenantId, apps: null })}
              icon={ContactRound}
              title={d.name}
              description={
                <>
                  {d.kind === "azure"
                    ? "Tenant of the Azure connection"
                    : `${DIRECTORY_KIND_LABEL[d.kind]}, detected in Azure`}{" "}
                  ·{" "}
                  <span className="font-mono" title={d.tenantId}>
                    {shortId(d.tenantId)}
                  </span>
                </>
              }
            />
          ))}
          <OptionCard
            name="directory"
            checked={tenant === OTHER}
            onSelect={() => set({ tenant: OTHER, apps: null })}
            icon={PencilLine}
            title="Another directory"
            description="Enter its tenant ID in the next step"
          />
        </Choice>
      )}
      {only === "directory" && failed && (
        <p className="text-xs text-muted-foreground">
          Directories named by Azure could not be checked. You can enter a tenant ID next.
        </p>
      )}

      {askApplication && (
        <Choice title="App Registration" columns={2}>
          {needs.length === 2 ? (
            <OptionCard
              name="apps"
              checked={application === "one"}
              onSelect={() => set({ apps: "one" })}
              icon={KeyRound}
              title="One App Registration"
              description="One secret for both, same tenant. If it is exposed or expires, both are affected."
            />
          ) : (
            reusable.map((c) => (
              <OptionCard
                key={c.id}
                name="apps"
                checked={application === c.id}
                onSelect={() => set({ apps: c.id })}
                icon={KeyRound}
                title={`Use the one of ${c.displayName}`}
                description="No secret to enter. If it is exposed or expires, both services are affected."
              />
            ))
          )}
          <OptionCard
            name="apps"
            checked={application === "two"}
            onSelect={() => set({ apps: "two" })}
            icon={KeySquare}
            title={needs.length === 2 ? "Two App Registrations" : "A separate App Registration"}
            description="Separate secrets. An exposed or expired one affects only its own service."
          />
        </Choice>
      )}

      <div className="flex flex-wrap items-center justify-end gap-3 border-t pt-4">
        <p role="status" className="text-xs text-muted-foreground">
          {missing}
        </p>
        <Button type="button" disabled={!plan} onClick={() => plan && onPlan(plan)}>
          Continue <ArrowRight aria-hidden />
        </Button>
      </div>
    </div>
  );
}

const sameId = (a: string | null, b: string | null) =>
  !!a && !!b && a.toLowerCase() === b.toLowerCase();

function Choice({
  title,
  note,
  columns,
  children,
}: {
  title: string;
  note?: ReactNode;
  columns: 2 | 3;
  children: ReactNode;
}) {
  return (
    <fieldset className="min-w-0">
      <legend className="sr-only">{title}</legend>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <h3 aria-hidden className="text-sm font-semibold">
          {title}
        </h3>
        {note}
      </div>
      <div className={`grid gap-3 ${columns === 3 ? "md:grid-cols-3" : "md:grid-cols-2"}`}>
        {children}
      </div>
    </fieldset>
  );
}

/** What the client has already, in one line; each name opens it. */
function Existing({ connections }: { connections: readonly (Connection | GraphConnection)[] }) {
  return (
    <p className="text-xs text-muted-foreground" data-testid="client-has">
      Already added:{" "}
      {connections.map((c, i) => (
        <span key={c.id}>
          {i > 0 && ", "}
          <Link
            href={`/app/connections?connection=${c.id}`}
            className="font-medium text-primary hover:underline"
          >
            {c.displayName}
          </Link>{" "}
          ({c.provider === "microsoft_graph" ? "Microsoft Graph" : "Azure"}
          {c.status === "disabled" && ", disconnected"})
        </span>
      ))}
    </p>
  );
}

"use client";

import {
  ArrowLeft,
  ArrowRight,
  Building2,
  Cloud,
  ContactRound,
  KeyRound,
  KeySquare,
  Layers,
  PencilLine,
  ShieldCheck,
} from "lucide-react";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { ConnectionStatusBadge } from "@/components/shared/badges";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState, ErrorState, LoadingBlock } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { DirectoryIdentity, useAzureDirectories } from "@/features/identity/directories";
import {
  useClients,
  useConnections,
  useGraphConnections,
  useSubscriptions,
} from "@/lib/data/hooks";
import { useScope } from "@/lib/data/scope-context";
import { useCan, useWorkspace } from "@/lib/data/workspace-context";
import { azureHealth, graphHealth } from "@/lib/domain/access-health";
import { AZURE_ROLES } from "@/lib/domain/azure-roles";
import {
  DIRECTORY_KIND_LABEL,
  DISCOVERY_LIMIT,
  foundSource,
  foundStatus,
} from "@/lib/domain/customer-directories";
import { CONSENT_ROLES, joinNames } from "@/lib/domain/directory";
import { reusableApplications } from "@/lib/domain/shared-application";
import { subscriptionCounts } from "@/lib/domain/subscription-choice";
import { AccessHealthLine } from "./access-health";
import {
  connectAzurePath,
  connectBothPath,
  connectDirectoryPath,
  sharedWizardPath,
  type See,
} from "./connect-path";
import { ClientField, GraphPermissionNames, OptionCard } from "./wizard-parts";

type Service = "azure" | "directory";
/** A directory with its own tenant ID, typed in the next step. */
const OTHER = "other";

/**
 * Connections > Add connection (owner request 2026-12-26): the client first, then what to see,
 * then how CloudLedger signs in. Only what this client still needs is asked; what is connected
 * already is shown and stays as it is. Nothing is sent to Microsoft or saved here.
 */
export function ConnectStart({
  initialClientId,
  initialSee,
}: {
  initialClientId?: string;
  initialSee?: See;
}) {
  const { organization } = useWorkspace();
  const can = useCan();
  const { clientId: scoped } = useScope();
  const clients = useClients();
  const [picked, setPicked] = useState(initialClientId ?? scoped ?? "");
  const [see, setSee] = useState<See | null>(initialSee ?? null);
  // Only a client the reader sees; a suggestion for another one is not named.
  const client = clients.data?.find((c) => c.id === picked);

  if (organization.isDemo)
    return (
      <Shell>
        <EmptyState
          icon={Building2}
          title="Not available in a demo workspace"
          description="Demo workspaces only hold synthetic data. Create a real organization to connect a Microsoft tenant."
          action={
            <Button asChild size="sm" variant="outline">
              <Link href="/onboarding">Create an organization</Link>
            </Button>
          }
        />
      </Shell>
    );
  if (!can("connections.manage"))
    return (
      <Shell>
        <EmptyState
          icon={ShieldCheck}
          title="You cannot connect tenants"
          description="Ask an owner or administrator to connect the tenant or to change your role."
        />
      </Shell>
    );
  return (
    <Shell>
      <Card className="max-w-3xl">
        <CardContent className="grid gap-8 pt-6 text-sm">
          <Section number={1} title="Which client?">
            <p className="text-muted-foreground">
              What is read through the connection is shown only to members with access to this
              client.
            </p>
            <div className="max-w-md">
              <ClientField id="start-client" value={client?.id ?? ""} onChange={setPicked} />
            </div>
          </Section>
          {client && (
            // A new client starts over: nothing chosen for one is carried to another.
            <ForClient key={client.id} clientId={client.id} see={see} onSee={setSee} />
          )}
        </CardContent>
      </Card>
    </Shell>
  );
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <>
      <PageHeader
        title="Add connection"
        description="Read-only access to Azure, to a Microsoft Entra directory, or to both. CloudLedger only reads and never changes anything there."
        actions={
          <Button asChild size="sm" variant="ghost">
            <Link href="/app/connections">
              <ArrowLeft aria-hidden /> Connections
            </Link>
          </Button>
        }
      />
      {children}
    </>
  );
}

function Section({
  number,
  title,
  children,
}: {
  number: number;
  title: string;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={`start-${number}`} className="grid gap-3">
      <h2 id={`start-${number}`} className="text-base font-semibold">
        {number}. {title}
      </h2>
      {children}
    </section>
  );
}

function ForClient({
  clientId,
  see,
  onSee,
}: {
  clientId: string;
  see: See | null;
  onSee: (see: See) => void;
}) {
  const azure = useConnections(clientId);
  const graph = useGraphConnections(clientId);
  const subscriptions = useSubscriptions(clientId);
  const { nameable, failed, kindOf } = useAzureDirectories(clientId);
  const [tenant, setTenant] = useState<string | null>(null);
  const [apps, setApps] = useState<string | null>(null);

  const error = azure.error ?? graph.error;
  // Without both lists it is not known what the client has, so nothing is suggested.
  if (error && !(azure.data && graph.data))
    return (
      <ErrorState
        error={error}
        onRetry={() => void Promise.all([azure.refetch(), graph.refetch()])}
      />
    );
  if (!azure.data || !graph.data) return <LoadingBlock rows={4} />;

  const azureOn = azure.data.filter((c) => c.status !== "disabled");
  const graphOn = graph.data.filter((c) => c.status !== "disabled");
  // "Both" for a client that has one of them adds only the missing one.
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
  const askDirectory = only === "directory" && nameable.length > 0;
  const directory = askDirectory ? tenant : OTHER;
  const reusable = only
    ? reusableApplications([...azure.data, ...graph.data]).filter((c) =>
        only === "azure"
          ? c.provider === "microsoft_graph"
          : c.provider === "azure" && c.externalTenantId?.toLowerCase() === directory,
      )
    : [];
  const directoryChosen = only !== "directory" || directory !== null;
  const askApplication = needs.length === 2 || (directoryChosen && reusable.length > 0);
  const valid =
    apps === "one" ? needs.length === 2 : apps === "two" || reusable.some((c) => c.id === apps);
  const application = askApplication ? (valid ? apps : null) : "two";

  const target =
    !needs.length || !directoryChosen || !application
      ? null
      : application !== "one" && application !== "two"
        ? sharedWizardPath(application)
        : needs.length === 2
          ? application === "one"
            ? connectBothPath(clientId)
            : connectAzurePath(clientId, "directory")
          : only === "azure"
            ? connectAzurePath(clientId)
            : connectDirectoryPath(clientId, directory === OTHER ? null : directory);
  const missing = !needs.length
    ? "Choose what you want to see."
    : !directoryChosen
      ? "Choose a directory."
      : !application
        ? "Choose how CloudLedger signs in."
        : null;
  const next =
    needs.length === 2 && application === "two"
      ? "First Azure, then the directory. Each has its own steps."
      : "Nothing is sent to Microsoft before you enter the credentials and confirm.";
  const applicationNumber = askDirectory ? 4 : 3;

  return (
    <>
      <Section number={2} title="What do you want to see?">
        {(azure.data.length > 0 || graph.data.length > 0) && (
          <div className="grid gap-2 rounded-md border bg-muted/40 p-3" data-testid="client-has">
            <h3 className="text-xs font-medium">This client already has</h3>
            <ul className="grid gap-2">
              {azure.data.map((c) => (
                <Existing
                  key={c.id}
                  id={c.id}
                  name={c.displayName}
                  service="Azure"
                  status={c.status}
                >
                  <AccessHealthLine
                    service="Azure"
                    health={azureHealth(
                      c,
                      subscriptions.data
                        ? subscriptionCounts(
                            subscriptions.data.filter((s) => s.connectionId === c.id),
                          )
                        : null,
                    )}
                  />
                </Existing>
              ))}
              {graph.data.map((c) => (
                <Existing
                  key={c.id}
                  id={c.id}
                  name={c.displayName}
                  service="Directory"
                  status={c.status}
                >
                  <p className="text-xs text-muted-foreground">
                    <DirectoryIdentity connection={c} kind={kindOf(c)} />
                  </p>
                  <AccessHealthLine service="Microsoft Graph" health={graphHealth(c)} />
                </Existing>
              ))}
            </ul>
            <p className="text-xs text-muted-foreground">
              Existing connections, their data and their secrets stay as they are. To resume one or
              to change its subscriptions, open it.
            </p>
          </div>
        )}
        <fieldset className="grid gap-2">
          <legend className="sr-only">What do you want to see?</legend>
          <OptionCard
            name="see"
            checked={see === "azure"}
            onSelect={() => onSee("azure")}
            icon={Cloud}
            title="Azure resources"
            description="Inventory, costs, health and security of the subscriptions you choose."
          />
          <OptionCard
            name="see"
            checked={see === "directory"}
            onSelect={() => onSee("directory")}
            icon={ContactRound}
            title="A Microsoft Entra directory"
            description="Users, groups and applications of one tenant, read through Microsoft Graph."
          />
          <OptionCard
            name="see"
            checked={see === "both"}
            onSelect={() => onSee("both")}
            icon={Layers}
            title="Both"
            description="Two connections with their own status, data and synchronizations. If one has a problem, the other goes on."
          />
        </fieldset>
        {see === "both" && only && (
          <p role="status" className="text-muted-foreground">
            {only === "directory"
              ? "Azure is already connected for this client. Only a directory is added."
              : "A directory is already connected for this client. Only Azure is added."}
          </p>
        )}
        {see === "azure" && azureOn.length > 0 && (
          <p role="status" className="text-muted-foreground">
            Continue only to add another Azure connection. To monitor other subscriptions of{" "}
            {joinNames(azureOn.map((c) => c.displayName))}, open it instead.
          </p>
        )}
      </Section>

      {askDirectory && (
        <Section number={3} title="Which directory?">
          <fieldset className="grid gap-2">
            <legend className="sr-only">Which directory?</legend>
            {nameable.map((d) => (
              <OptionCard
                key={d.tenantId}
                name="directory"
                checked={tenant === d.tenantId}
                onSelect={() => setTenant(d.tenantId)}
                icon={ContactRound}
                title={d.name}
                description={
                  <>
                    {d.kind === "azure"
                      ? "Tenant of the Azure connection"
                      : DIRECTORY_KIND_LABEL[d.kind]}{" "}
                    · <span className="font-mono break-all">{d.tenantId}</span>
                    <span className="block">Source: {foundSource(d)}</span>
                    <span className="block">Status: {foundStatus(d)}</span>
                  </>
                }
              />
            ))}
            <OptionCard
              name="directory"
              checked={tenant === OTHER}
              onSelect={() => setTenant(OTHER)}
              icon={PencilLine}
              title="Another directory"
              description="You enter its tenant ID in the next steps."
            />
          </fieldset>
          <p className="text-xs text-muted-foreground">{DISCOVERY_LIMIT}</p>
        </Section>
      )}
      {only === "directory" && failed && (
        <p className="text-xs text-muted-foreground">
          Whether Azure names directories of this client could not be checked. You can enter a
          tenant ID in the next steps.
        </p>
      )}

      {askApplication && (
        <Section number={applicationNumber} title="How should CloudLedger sign in?">
          <p className="text-muted-foreground">
            An App Registration is the identity CloudLedger uses in Microsoft: an ID and a secret.
          </p>
          <fieldset className="grid gap-2">
            <legend className="sr-only">How should CloudLedger sign in?</legend>
            {needs.length === 2 ? (
              <OptionCard
                name="apps"
                checked={application === "one"}
                onSelect={() => setApps("one")}
                icon={KeyRound}
                title="One App Registration"
                description="Simpler to set up: one identity and one secret for Azure and for the directory of the same tenant. If the secret is exposed or expires, both are affected."
              />
            ) : (
              reusable.map((c) => (
                <OptionCard
                  key={c.id}
                  name="apps"
                  checked={application === c.id}
                  onSelect={() => setApps(c.id)}
                  icon={KeyRound}
                  title={`One App Registration: the one of ${c.displayName}`}
                  description={`Simpler to set up: the stored secret is used and not entered again. Only the approval for ${only === "azure" ? "Azure" : "Microsoft Graph"} is new. If the secret is exposed or expires, both are affected.`}
                />
              ))
            )}
            <OptionCard
              name="apps"
              checked={application === "two"}
              onSelect={() => setApps("two")}
              icon={KeySquare}
              title="Two App Registrations"
              description="Separate identities and secrets for Azure and for the directory. More to set up; an exposed or expired secret affects only its own service. The directory can be in another tenant."
            />
          </fieldset>
        </Section>
      )}
      {only === "directory" && directory !== null && !askApplication && azureOn.length > 0 && (
        <p className="text-muted-foreground">
          This directory gets its own App Registration, created in that directory. The application
          of Azure is not used for it.
        </p>
      )}

      {needs.length > 0 && (
        <Section
          number={applicationNumber + (askApplication ? 1 : 0)}
          title="What has to be approved in Microsoft"
        >
          <AccessNeeds services={needs} />
        </Section>
      )}

      <div className="flex flex-wrap items-center justify-end gap-3 border-t pt-4">
        <p role="status" className="min-w-0 flex-1 text-xs text-muted-foreground">
          {missing ?? next}
        </p>
        {target ? (
          <Button asChild>
            <Link href={`/app${target}`}>
              Continue <ArrowRight aria-hidden />
            </Link>
          </Button>
        ) : (
          <Button type="button" disabled>
            Continue <ArrowRight aria-hidden />
          </Button>
        )}
      </div>
    </>
  );
}

function Existing({
  id,
  name,
  service,
  status,
  children,
}: {
  id: string;
  name: string;
  service: string;
  status: Parameters<typeof ConnectionStatusBadge>[0]["status"];
  children: ReactNode;
}) {
  return (
    <li className="flex flex-wrap items-start justify-between gap-2">
      <div className="grid min-w-0 gap-0.5">
        <p className="wrap-anywhere">
          <span className="text-muted-foreground">{service}:</span>{" "}
          <Link
            href={`/app/connections?connection=${id}`}
            className="font-medium text-primary hover:underline"
          >
            {name}
          </Link>
        </p>
        {children}
      </div>
      <ConnectionStatusBadge status={status} />
    </li>
  );
}

const NEEDS: Record<Service, { title: string; facts: [string, ReactNode][] }> = {
  azure: {
    title: "Azure: a role",
    facts: [
      [
        "What",
        <>
          The <strong>{AZURE_ROLES.reader.role}</strong> role for the application.{" "}
          {AZURE_ROLES.costManagementReader.role} only if costs stay unavailable without it.
        </>,
      ],
      ["Scope", "Each subscription you assign it on. It opens nothing outside of it."],
      [
        "Approved by",
        "An Owner, User Access Administrator or Role Based Access Control Administrator of the subscription",
      ],
      ["Where", "Azure portal: the subscription → Access control (IAM)"],
    ],
  },
  directory: {
    title: "Directory: Microsoft Graph permissions",
    facts: [
      [
        "What",
        <>
          The Application permissions <GraphPermissionNames />, with <strong>admin consent</strong>
        </>,
      ],
      ["Scope", "The whole tenant. Microsoft does not divide it by subscription or client."],
      ["Approved by", `A ${CONSENT_ROLES} of that tenant`],
      ["Where", "Microsoft Entra: App registrations → the application → API permissions"],
    ],
  },
};

/** What each service needs, its scope and who approves it. Neither approval includes the other. */
export function AccessNeeds({ services }: { services: readonly Service[] }) {
  return (
    <>
      <div className={services.length > 1 ? "grid gap-3 md:grid-cols-2" : "grid gap-3"}>
        {services.map((s) => (
          <section
            key={s}
            aria-label={NEEDS[s].title}
            className="grid min-w-0 content-start gap-2 rounded-md border p-4"
          >
            <h3 className="font-medium">{NEEDS[s].title}</h3>
            <dl className="grid gap-2">
              {NEEDS[s].facts.map(([label, text]) => (
                <div key={label}>
                  <dt className="text-xs text-muted-foreground">{label}</dt>
                  <dd className="wrap-anywhere">{text}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      <p className="text-muted-foreground">
        {services.length > 1
          ? "These are two separate approvals, also with one App Registration. An Azure role gives no access to the directory, and admin consent for Microsoft Graph gives no access to Azure."
          : services[0] === "azure"
            ? "An Azure role gives no access to users and groups. Those need a separate approval in Microsoft Graph, which is optional."
            : "Admin consent for Microsoft Graph gives no access to Azure resources, and an Azure role gives none to the directory."}{" "}
        CloudLedger cannot approve either of them.
      </p>
    </>
  );
}

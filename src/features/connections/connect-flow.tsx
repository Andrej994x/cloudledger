"use client";

import { ArrowLeft, Building2, Plus, Search, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState, ErrorState, LoadingBlock } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ClientDialog } from "@/features/clients/client-dialog";
import { useClients } from "@/lib/data/hooks";
import { useScope } from "@/lib/data/scope-context";
import { useCan, useWorkspace } from "@/lib/data/workspace-context";
import type { Client } from "@/lib/domain/types";
import { ConnectAuth, type Outcome } from "./connect-auth";
import { ConnectSetup, type Draft, type Plan } from "./connect-setup";
import type { See } from "./connect-path";
import { ReviewSync } from "./review-sync";
import { FlowSteps, type FlowStep } from "./wizard-parts";

export interface FlowParams {
  /** Suggestions of the address. They are checked against what the reader can see. */
  client?: string;
  see?: See;
  /** Adds the other service with the stored application of this connection. */
  source?: string;
  tenant?: string;
  /** The link named the service, so only what is still open is asked. */
  direct?: boolean;
  consentAvailable: boolean;
  /** Why an administrator consent did not connect anything. */
  consentError?: string;
}

const CONSENT_ERRORS: Record<string, string> = {
  denied: "Administrator consent was not granted. Nothing was connected.",
  invalid: "The consent response could not be verified. Start again from this page.",
  duplicate: "This tenant is already connected for that client.",
  unconfigured: "Multi-tenant consent is not configured on this server.",
  unverified:
    "Microsoft sign-in could not be verified. Nothing was connected. Start again from this page.",
  personal_account:
    "Sign in with a work or school account of the client's Microsoft Entra tenant, not a personal Microsoft account.",
  no_access:
    "The Microsoft account that signed in cannot read any Azure subscription in its tenant. Sign in with an administrator who can, or ask one to connect the tenant.",
  scope:
    "CloudLedger's application can read subscriptions that the Microsoft account that signed in cannot. Sign in with an administrator who can read all of them.",
};

/**
 * Connections > Add connection (owner request 2026-12-26): Setup, Authentication, Review & Sync.
 * The client is the one of the header. A link can name another one, which then becomes the
 * client of the header; none is ever picked by itself.
 */
export function ConnectFlow(params: FlowParams) {
  const { organization } = useWorkspace();
  const can = useCan();
  const router = useRouter();
  const clients = useClients();
  const { clientId: scoped, setClientId } = useScope();
  // Only a client the reader sees; another one is not named and not used.
  const named = clients.data?.find((c) => c.id === params.client)?.id;
  const [followed, setFollowed] = useState<string | null>(null);
  const waiting = !!named && followed !== named;
  useEffect(() => {
    if (!waiting) return;
    setClientId(named!);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the address is followed once
    setFollowed(named!);
  }, [waiting, named, setClientId]);
  const client = clients.data?.find((c) => c.id === (waiting ? named : scoped)) ?? null;
  // What the address says belongs to its client. After a change in the header it is dropped.
  const own = !!client && client.id === named;
  const left = !!params.client && !!followed && !!client && client.id !== followed;
  useEffect(() => {
    if (left) router.replace("/app/connections/new");
  }, [left, router]);

  if (organization.isDemo)
    return (
      <Shell client={null}>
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
      <Shell client={null}>
        <EmptyState
          icon={ShieldCheck}
          title="You cannot connect tenants"
          description="Ask an owner or administrator to connect the tenant or to change your role."
        />
      </Shell>
    );
  return (
    <Shell client={client}>
      {clients.error && !clients.data ? (
        <ErrorState error={clients.error} onRetry={() => void clients.refetch()} />
      ) : !clients.data ? (
        <LoadingBlock rows={4} />
      ) : !client ? (
        <ChooseClient clients={clients.data} onChoose={setClientId} />
      ) : (
        // Another client starts over: nothing typed, found or chosen for one reaches another.
        <Steps
          key={client.id}
          client={client}
          see={own || !params.client ? params.see : undefined}
          source={own ? params.source : undefined}
          tenant={own ? params.tenant : undefined}
          direct={own && !!params.direct}
          consentAvailable={params.consentAvailable}
          consentError={params.consentError}
        />
      )}
    </Shell>
  );
}

function Shell({ client, children }: { client: Client | null; children: ReactNode }) {
  return (
    <>
      <PageHeader
        scoped={false}
        title="Add connection"
        description={
          client ? (
            <span
              className="flex flex-wrap items-center gap-x-2 text-foreground"
              data-testid="chosen-client"
            >
              <span className="text-muted-foreground">Client</span>
              <span
                aria-hidden
                className="size-2.5 shrink-0 rounded-full"
                style={{ background: client.color }}
              />
              <strong className="min-w-0 font-medium wrap-anywhere">{client.name}</strong>
            </span>
          ) : (
            "Read-only access to Azure and Microsoft Entra ID."
          )
        }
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

const FILTER_FROM = 13;

/** Without a client in the header: choose one, or create the first one and go on. */
function ChooseClient({
  clients,
  onChoose,
}: {
  clients: readonly Client[];
  onChoose: (id: string) => void;
}) {
  const can = useCan();
  const [creating, setCreating] = useState(false);
  const [filter, setFilter] = useState("");
  const needle = filter.trim().toLowerCase();
  const shown = needle ? clients.filter((c) => c.name.toLowerCase().includes(needle)) : clients;
  const add = can("clients.manage") && (
    <Button
      size={clients.length ? "sm" : "default"}
      variant={clients.length ? "outline" : "default"}
      onClick={() => setCreating(true)}
    >
      <Plus aria-hidden /> New client
    </Button>
  );
  return (
    <>
      {clients.length === 0 ? (
        <EmptyState
          icon={Building2}
          title="Create a client first"
          description={
            can("clients.manage")
              ? "Every connection belongs to a client. You continue here right after."
              : "Every connection belongs to a client. Ask an owner or administrator to add one."
          }
          action={add}
        />
      ) : (
        <section aria-labelledby="choose-client" className="grid gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="choose-client" className="font-semibold">
              Choose a client
            </h2>
            {add}
          </div>
          {clients.length >= FILTER_FROM && (
            <div className="relative max-w-sm">
              <Search
                aria-hidden
                className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                type="search"
                aria-label="Find a client"
                placeholder="Find a client"
                className="pl-8"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
            </div>
          )}
          <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {shown.map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  onClick={() => onChoose(c.id)}
                  className="flex h-full min-h-12 w-full items-center gap-2.5 rounded-lg border bg-card px-4 py-3 text-left text-sm font-medium transition-colors outline-none hover:border-primary/40 focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span
                    aria-hidden
                    className="size-2.5 shrink-0 rounded-full"
                    style={{ background: c.color }}
                  />
                  <span className="min-w-0 wrap-anywhere">{c.name}</span>
                </button>
              </li>
            ))}
          </ul>
          {shown.length === 0 && (
            <p className="text-sm text-muted-foreground">No client matches.</p>
          )}
        </section>
      )}
      {creating && (
        <ClientDialog
          client={null}
          onClose={() => setCreating(false)}
          onSaved={(c) => onChoose(c.id)}
        />
      )}
    </>
  );
}

const TITLE: Record<FlowStep, string> = {
  setup: "Step 1 of 3: Setup",
  auth: "Step 2 of 3: Authentication",
  review: "Step 3 of 3: Review & Sync",
};

function Steps({
  client,
  see,
  source,
  tenant,
  direct: asked,
  consentAvailable,
  consentError,
}: {
  client: Client;
  see: See | undefined;
  source: string | undefined;
  tenant: string | undefined;
  direct: boolean;
  consentAvailable: boolean;
  consentError: string | undefined;
}) {
  const [draft, setDraft] = useState<Draft>({
    see: see ?? null,
    tenant: tenant ?? null,
    apps: null,
  });
  const [direct, setDirect] = useState(asked || !!source);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const step: FlowStep = outcome ? "review" : plan ? "auth" : "setup";
  const heading = useRef<HTMLHeadingElement>(null);
  const first = useRef(true);
  // What held the focus is gone with its step; the reader continues at the new one.
  useEffect(() => {
    if (first.current) first.current = false;
    else heading.current?.focus();
  }, [step]);

  return (
    <>
      <FlowSteps current={step} />
      <h2 ref={heading} tabIndex={-1} className="sr-only">
        {TITLE[step]}
      </h2>
      {consentError && step === "setup" && (
        <p
          role="alert"
          className="mb-4 rounded-md border border-danger/30 bg-danger-soft p-3 text-sm text-danger"
        >
          {CONSENT_ERRORS[consentError] ?? CONSENT_ERRORS.invalid}
        </p>
      )}
      {step === "setup" && (
        <ConnectSetup
          clientId={client.id}
          draft={draft}
          onDraft={setDraft}
          source={direct ? source : undefined}
          direct={direct}
          onPlan={setPlan}
        />
      )}
      {step === "auth" && plan && (
        <ConnectAuth
          client={client}
          plan={plan}
          consentAvailable={consentAvailable}
          onBack={() => {
            // Everything can be chosen again, also what the link had answered.
            setDirect(false);
            setPlan(null);
          }}
          onDone={setOutcome}
        />
      )}
      {step === "review" && outcome && <ReviewSync client={client} outcome={outcome} />}
    </>
  );
}

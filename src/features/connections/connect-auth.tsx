"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { nameForService, nameWithoutService } from "@/lib/domain/connection-name";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  KeyRound,
  ShieldCheck,
} from "lucide-react";
import { useEffect, useState, useTransition, type ReactNode } from "react";
import { Controller, useForm, useWatch, type Resolver } from "react-hook-form";
import { toast } from "sonner";
import type { z } from "zod";
import { CopyId } from "@/components/shared/copy-id";
import { CredentialForm } from "@/components/shared/credential-form";
import { describedBy, FormField } from "@/components/shared/form-field";
import { LoadingBlock } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAzureDirectories } from "@/features/identity/directories";
import { useConnections, useGraphConnections, useWorkspaceKey } from "@/lib/data/hooks";
import { DIRECTORY_KIND_LABEL, tenantIdOf } from "@/lib/domain/customer-directories";
import { applicationPartner, isGraph } from "@/lib/domain/shared-application";
import { tenantName } from "@/lib/domain/tenant-groups";
import type { Client, Connection, GraphConnection } from "@/lib/domain/types";
import { withStepUp } from "@/lib/mfa/step-up";
import {
  CONFIRM_DIRECTORY,
  graphConnectionSchema,
  servicePrincipalSchema,
  sharedApplicationSchema,
  storedApplicationSchema,
  type SharedApplicationInput,
  type StoredApplicationInput,
} from "@/lib/validation/connections";
import { connectServicePrincipal, startAzureConsent } from "@/server/connection-actions";
import { connectMicrosoftGraph } from "@/server/graph-connection-actions";
import type { GraphWarning } from "@/server/graph-warnings";
import {
  connectSharedApplication,
  connectWithStoredApplication,
  type AzureSide,
  type GraphSide,
} from "@/server/shared-application-actions";
import type { Plan } from "./connect-setup";
import { SetupGuide } from "./setup-guide";
import {
  AZURE_CHECK_TEXT,
  ConfirmCheckbox,
  GRAPH_CHECK_TEXT,
  OptionCard,
  RequiredPermissions,
  WarningList,
  WizardError,
  type ServiceHealth,
} from "./wizard-parts";

/** What was connected, each service with its own answer. */
export interface Outcome {
  azure?: AzureSide;
  graph?: GraphSide;
}
type Kind = "azure" | "graph" | "both";
type Values = z.output<typeof sharedApplicationSchema>;
type StoredValues = z.output<typeof storedApplicationSchema>;

const NAME: Record<Kind, string> = {
  azure: "Azure",
  graph: "Microsoft Entra ID",
  both: "Azure + Entra ID",
};
const SCHEMA = {
  azure: servicePrincipalSchema,
  graph: graphConnectionSchema,
  both: sharedApplicationSchema,
};
const CHECK: Record<Kind, string> = {
  azure: AZURE_CHECK_TEXT,
  graph: GRAPH_CHECK_TEXT,
  both: `${AZURE_CHECK_TEXT}, ${GRAPH_CHECK_TEXT}`,
};
const READ_DIRECTORY = {
  children: "I agree that CloudLedger may read this directory",
  note: (
    <>
      CloudLedger may read all its users, groups and applications, and never changes them. Owners,
      Administrators, Cloud Engineers and Security Analysts with access to this client can see what
      was read. Other members see only the connection and its status.
    </>
  ),
};
const ONE_SECRET = {
  children: "I understand that Azure and Microsoft Entra ID share one secret",
  note: "If it is exposed or expires, both connections are affected.",
};

/**
 * Step 2: the application CloudLedger signs in with. "Verify & connect" is the moment something
 * is sent to Microsoft and stored; no data is synchronized before the last step.
 */
export function ConnectAuth({
  client,
  plan,
  consentAvailable,
  onBack,
  onDone,
}: {
  client: Client;
  plan: Plan;
  consentAvailable: boolean;
  onBack: () => void;
  onDone: (outcome: Outcome) => void;
}) {
  const azure = useConnections(client.id);
  const graph = useGraphConnections(client.id);
  const [done, setDone] = useState<Outcome>({});
  const [waiting, setWaiting] = useState(0);
  useEffect(() => {
    if (done.azure && done.graph) onDone(done);
  }, [done, onDone]);
  if (!azure.data || !graph.data) return <LoadingBlock rows={4} />;
  const back = (
    <Button type="button" variant="ghost" onClick={onBack}>
      <ArrowLeft aria-hidden /> Back
    </Button>
  );
  const all = [...azure.data, ...graph.data];
  const form = (kind: Kind, onConnected: (o: Outcome) => void, extra: Partial<FormProps> = {}) => (
    <ApplicationForm
      client={client}
      kind={kind}
      existing={all}
      consentAvailable={consentAvailable}
      onConnected={onConnected}
      {...extra}
    />
  );

  if (plan.kind === "stored") {
    const source = all.find((c) => c.id === plan.source);
    return source ? (
      <StoredForm client={client} source={source} all={all} back={back} onConnected={onDone} />
    ) : (
      back
    );
  }
  if (plan.kind !== "two")
    return form(plan.kind === "one" ? "both" : plan.kind, onDone, {
      back,
      tenant: "tenant" in plan ? plan.tenant : null,
    });

  // The first connection is stored on its own; the second one can still be left out. Both can be on
  // their way at once, so an answer is added to what is there and never replaces it.
  const part = (o: Outcome) => setDone((before) => ({ ...before, ...o }));
  const missing = !done.azure ? "azure" : "graph";
  return (
    <div className="grid gap-4">
      <div className="grid gap-4 lg:grid-cols-2">
        {(["azure", "graph"] as const).map((kind) =>
          done[kind] ? (
            <section key={kind} aria-label={NAME[kind]} className={CARD}>
              <p role="status" className="flex items-center gap-2 text-sm font-medium">
                <CheckCircle2 aria-hidden className="size-4 text-success" /> {NAME[kind]} connected
              </p>
              <p className="text-sm text-muted-foreground">Not synced yet.</p>
            </section>
          ) : (
            <div key={kind} className="min-w-0">
              {form(kind, part, {
                half: true,
                first: kind === "azure" && !done.graph,
                onBusy: (busy) => setWaiting((n) => n + (busy ? 1 : -1)),
              })}
            </div>
          ),
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {done.azure || done.graph ? (
          <Button
            type="button"
            variant="outline"
            className="ml-auto"
            disabled={waiting > 0}
            onClick={() => onDone(done)}
          >
            Continue without {NAME[missing]} <ArrowRight aria-hidden />
          </Button>
        ) : (
          <fieldset disabled={waiting > 0}>{back}</fieldset>
        )}
      </div>
    </div>
  );
}

const CARD = "grid min-w-0 content-start gap-4 rounded-lg border bg-card p-4 sm:p-5";
const TITLE = "text-sm font-semibold";

/** The form with what it needs in Microsoft next to it. */
function WithPermissions({
  name,
  title = name,
  half,
  permissions,
  children,
}: {
  name: string;
  title?: string;
  half?: boolean;
  permissions: ReactNode;
  children: ReactNode;
}) {
  if (half)
    return (
      <section aria-label={name} className={CARD}>
        <h3 className={TITLE}>{title}</h3>
        <div className="border-b pb-4">{permissions}</div>
        {children}
      </section>
    );
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_20rem] xl:items-start">
      <div className={`${CARD} xl:order-2`}>{permissions}</div>
      <section aria-label={name} className={CARD}>
        <h3 className={TITLE}>{title}</h3>
        {children}
      </section>
    </div>
  );
}

/** The connections, jobs and subscriptions are read again after a connection was stored. */
function useRefresh() {
  const qc = useQueryClient();
  const ns = useWorkspaceKey();
  return () =>
    Promise.all(
      ["connections", "graph-connections", "subscriptions", "sync-jobs", "sync-states"].map((k) =>
        qc.invalidateQueries({ queryKey: [...ns, k] }),
      ),
    );
}

/**
 * Only what was connected is announced; the last step shows the answer of the other service. The
 * client is named, because the header can stand at another one when the answer arrives.
 */
function announce({ azure, graph }: Outcome, client: string) {
  const names = [azure?.connected && "Azure", graph?.connected && "Microsoft Entra ID"].filter(
    (n) => !!n,
  );
  if (names.length)
    toast.success(`${names.join(" and ")} connected for ${client}`, {
      description: "Nothing is synced yet.",
    });
}

/**
 * What a tenant is called, where Microsoft said it: the resource Azure keeps for a customer
 * directory is named after its domain, and a connection can hold the tenant's name. The name of a
 * billing link is not one. Null where nothing stored names the tenant; nothing is asked for it.
 */
function useTenantName(
  clientId: string,
  tenantId: string | null,
  connections: readonly (Connection | GraphConnection)[],
): string | null {
  const { linkOf } = useAzureDirectories(clientId);
  if (!tenantId) return null;
  const same = connections.filter((c) => tenantIdOf(c.externalTenantId) === tenantId);
  return tenantName(
    { azure: same.filter((c) => !isGraph(c)), graph: same.filter(isGraph) },
    linkOf(clientId, tenantId),
  );
}

/** Shown where the name of the directory is not known, so that the client's name is suggested. */
const NAME_HINT = "For example its domain, such as contoso.onmicrosoft.com";

/**
 * A name nobody has to think about; it can be changed and is not used twice. A directory whose
 * name is known has that name (usually its domain), so that two of one client differ at once
 * (H-01).
 */
export function suggestName(
  client: string,
  kind: Kind,
  taken: readonly string[],
  directory: string | null = null,
): string {
  const base = directory
    ? `${directory.slice(0, 80)}${kind === "azure" ? " Azure" : ""}`
    : `${client.slice(0, 80)}${kind === "both" ? "" : ` ${kind === "azure" ? "Azure" : "Entra ID"}`}`;
  const used = new Set(taken.map((n) => n.toLowerCase()));
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : `${base} ${n}`;
    if (!used.has(name.toLowerCase())) return name;
  }
}

type Failure = {
  error: string;
  field?: string;
  confirm?: GraphWarning[];
  health?: ServiceHealth;
};
type Answer = { ok: true; outcome: Outcome } | ({ ok: false } & Failure);

/** Checks the access and stores the connection. The synchronization is left to the last step. */
async function connect(kind: Kind, v: Values): Promise<Answer> {
  if (kind === "azure") {
    const res = await withStepUp(() =>
      connectServicePrincipal({
        clientId: v.clientId,
        displayName: v.displayName,
        tenantId: v.tenantId,
        applicationId: v.applicationId,
        clientSecret: v.clientSecret,
        secretExpiresOn: v.secretExpiresOn,
        startSync: false,
      }),
    );
    if (!res.ok) return { ...res, health: res.health && { azure: res.health } };
    const { connectionId, next, syncQueued, capabilities } = res;
    const subscriptions = res.subscriptions.length;
    return {
      ok: true,
      outcome: {
        azure: { connected: true, connectionId, subscriptions, next, syncQueued, capabilities },
      },
    };
  }
  if (kind === "graph") {
    const res = await withStepUp(() => connectMicrosoftGraph({ ...v, startSync: false }));
    if (!res.ok) return { ...res, health: res.health && { graph: res.health } };
    const { connectionId, sources, permissions, syncQueued } = res;
    return {
      ok: true,
      outcome: { graph: { connected: true, connectionId, sources, permissions, syncQueued } },
    };
  }
  const res = await withStepUp(() => connectSharedApplication({ ...v, startSync: false }));
  return res.ok ? { ok: true, outcome: { azure: res.azure, graph: res.graph } } : res;
}

interface FormProps {
  client: Client;
  kind: Kind;
  existing: readonly (Connection | GraphConnection)[];
  /** The tenant the link stood at, or the directory that was chosen. */
  tenant?: string | null;
  consentAvailable: boolean;
  /** One of two forms side by side. */
  half?: boolean;
  /** Microsoft Entra ID follows after an administrator consent for Azure. */
  first?: boolean;
  /** A request of this form started or ended. */
  onBusy?: (busy: boolean) => void;
  back?: ReactNode;
  onConnected: (outcome: Outcome) => void;
}

function ApplicationForm({
  client,
  kind,
  existing,
  tenant = null,
  consentAvailable,
  half = false,
  first = false,
  onBusy,
  back,
  onConnected,
}: FormProps) {
  const refresh = useRefresh();
  const { found } = useAzureDirectories(client.id);
  const [consent, setConsent] = useState(false);
  const [warnings, setWarnings] = useState<GraphWarning[]>([]);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [pending, startTransition] = useTransition();
  const form = useForm<SharedApplicationInput, unknown, Values>({
    resolver: zodResolver(SCHEMA[kind]) as unknown as Resolver<
      SharedApplicationInput,
      unknown,
      Values
    >,
    // Not on leaving a field: the message would move the button while it is being pressed, and
    // the first click would be lost.
    mode: "onSubmit",
    defaultValues: {
      clientId: client.id,
      displayName: suggestName(
        client.name,
        kind,
        existing.map((c) => c.displayName),
      ),
      tenantId: tenant ?? "",
      applicationId: "",
      clientSecret: "",
      secretExpiresOn: "",
      confirmed: [],
    },
  });
  const err = form.formState.errors;
  const id = (name: string) => `${kind}-${name}`;
  const typed = tenantIdOf(useWatch({ control: form.control, name: "tenantId" }));
  const known = kind === "azure" ? undefined : found.find((d) => d.tenantId === typed);
  const directory = useTenantName(client.id, typed, existing);
  const suggested = suggestName(
    client.name,
    kind,
    existing.map((c) => c.displayName),
    directory,
  );
  const named = !!form.formState.dirtyFields.displayName;
  const { resetField } = form;
  // Follows the tenant that is entered, until somebody writes a name.
  useEffect(() => {
    if (!named) resetField("displayName", { defaultValue: suggested });
  }, [named, suggested, resetField]);
  const confirming = warnings.length > 0;

  const send = form.handleSubmit((values) => {
    setFailure(null);
    const twice =
      kind !== "azure" &&
      existing.find(
        (c) =>
          isGraph(c) &&
          c.status !== "disabled" &&
          c.externalTenantId?.toLowerCase() === values.tenantId.toLowerCase(),
      );
    if (twice) {
      form.setError("tenantId", {
        message: `This client already has a connection for this directory: ${twice.displayName}.`,
      });
      return;
    }
    // Before the transition: an update inside it would only show once the answer is there.
    onBusy?.(true);
    startTransition(async () => {
      const res = await connect(kind, values).finally(() => onBusy?.(false));
      if (!res.ok) {
        if (res.confirm) {
          setWarnings(res.confirm);
          return;
        }
        setWarnings([]);
        setFailure(res);
        if (res.field && res.field in values)
          form.setError(res.field as keyof Values, { message: res.error });
        return;
      }
      // The secret is not kept in browser memory after a successful connection.
      form.resetField("clientSecret");
      void refresh();
      announce(res.outcome, client.name);
      onConnected(res.outcome);
    });
  });
  const askConsent = async () => {
    setFailure(null);
    if (!(await form.trigger("displayName"))) return;
    onBusy?.(true);
    startTransition(async () => {
      const res = await withStepUp(() =>
        startAzureConsent({
          clientId: client.id,
          displayName: form.getValues("displayName"),
          thenDirectory: first,
        }),
      );
      // Otherwise the page is left, and nothing else may be started on the way.
      if (res.ok) return window.location.assign(res.url);
      onBusy?.(false);
      setFailure({ error: res.error });
    });
  };

  const input = (
    name: "displayName" | "tenantId" | "applicationId" | "clientSecret" | "secretExpiresOn",
    label: string,
    props: React.ComponentProps<typeof Input> = {},
    hint?: string,
  ) => (
    <FormField label={label} htmlFor={id(name)} error={err[name]?.message} hint={hint}>
      <Input
        id={id(name)}
        autoComplete="off"
        spellCheck={false}
        {...props}
        {...form.register(name)}
        {...describedBy(id(name), err[name]?.message, !err[name] && !!hint && `${id(name)}-hint`)}
      />
    </FormField>
  );
  // Two columns only where a whole ID fits in one of them.
  const guid = {
    placeholder: "00000000-0000-0000-0000-000000000000",
    className: "font-mono @min-[37rem]:text-xs",
  };

  return (
    <WithPermissions
      name={NAME[kind]}
      half={half}
      permissions={
        <RequiredPermissions azure={kind !== "graph"} graph={kind !== "azure"}>
          <SetupGuide model={kind === "both" ? "one" : "two"} service={kind} />
        </RequiredPermissions>
      }
    >
      {kind === "azure" && consentAvailable && (
        <fieldset disabled={pending} className="@container grid gap-3">
          <legend className="sr-only">Method</legend>
          <div className="grid gap-3 @min-[37rem]:grid-cols-2">
            <OptionCard
              name="method"
              checked={!consent}
              onSelect={() => setConsent(false)}
              icon={KeyRound}
              title="Service principal"
              description="Your App Registration and its secret"
            />
            <OptionCard
              name="method"
              checked={consent}
              onSelect={() => setConsent(true)}
              icon={ShieldCheck}
              title="Administrator consent"
              description="CloudLedger's application, no secret"
            />
          </div>
        </fieldset>
      )}
      <WizardError health={failure?.health}>{failure?.error}</WizardError>
      <CredentialForm
        className="@container grid gap-4"
        onSubmit={(e) => {
          if (consent) {
            e.preventDefault();
            void askConsent();
            return;
          }
          // A confirmation belongs to the tenant it was given for.
          form.setValue(
            "confirmed",
            warnings.map((w) => w.code),
          );
          void send(e);
        }}
      >
        <fieldset disabled={pending || confirming} className="grid gap-4 @min-[37rem]:grid-cols-2">
          {input(
            "displayName",
            "Connection name",
            {},
            kind !== "azure" && !directory ? NAME_HINT : undefined,
          )}
          {!consent && (
            <>
              {input(
                "tenantId",
                "Tenant ID",
                guid,
                known && `${known.name} · ${DIRECTORY_KIND_LABEL[known.kind]}`,
              )}
              {input("applicationId", "Client ID", guid, "Application (client) ID in Microsoft")}
              {input(
                "clientSecret",
                "Client secret",
                { type: "password", autoComplete: "new-password" },
                "The value, not the Secret ID",
              )}
              {input(
                "secretExpiresOn",
                "Expiration date (optional)",
                { type: "date" },
                "For a reminder before the secret ends",
              )}
            </>
          )}
        </fieldset>
        {consent && (
          <ol className="grid list-decimal gap-1 pl-5 text-sm text-muted-foreground">
            <li>Sign in at Microsoft with a work account that can read the subscriptions.</li>
            <li>A Global or Privileged Role Administrator accepts the permission.</li>
            <li>Assign Reader to CloudLedger&apos;s enterprise application.</li>
          </ol>
        )}
        {kind !== "azure" && (
          <fieldset disabled={pending || confirming} className="grid gap-3">
            <legend className="sr-only">Confirmations</legend>
            <Confirm
              control={form.control}
              name="wholeTenant"
              id={id("whole")}
              {...READ_DIRECTORY}
            />
            {kind === "both" && (
              <Confirm
                control={form.control}
                name="sharedIdentity"
                id={id("shared")}
                {...ONE_SECRET}
              />
            )}
          </fieldset>
        )}
        {confirming && <ConfirmTenant warnings={warnings} />}
        <Footer
          back={
            confirming ? (
              <Button
                type="button"
                variant="ghost"
                disabled={pending}
                onClick={() => setWarnings([])}
              >
                <ArrowLeft aria-hidden /> Change details
              </Button>
            ) : (
              back && <fieldset disabled={pending}>{back}</fieldset>
            )
          }
          note={
            consent
              ? "Microsoft asks for the approval. You return to Connections and choose the subscriptions there. Nothing is synced before."
              : `Signs in to Microsoft, ${CHECK[kind]}, then stores the connection encrypted. Nothing is synced yet.`
          }
        >
          <Button type="submit" disabled={pending}>
            {consent ? (
              pending ? (
                "Preparing…"
              ) : (
                <>
                  Continue to Microsoft <ExternalLink aria-hidden />
                </>
              )
            ) : pending ? (
              "Verifying…"
            ) : confirming ? (
              "Confirm & connect"
            ) : (
              "Verify & connect"
            )}
          </Button>
        </Footer>
      </CredentialForm>
    </WithPermissions>
  );
}

function Confirm({
  control,
  name,
  id,
  ...text
}: {
  control: ReturnType<typeof useForm<SharedApplicationInput, unknown, Values>>["control"];
  name: "wholeTenant" | "sharedIdentity";
  id: string;
  children: ReactNode;
  note: ReactNode;
}) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => (
        <ConfirmCheckbox
          id={id}
          checked={field.value === true}
          onChange={(v) => field.onChange(v ? true : undefined)}
          error={fieldState.error?.message}
          {...text}
        />
      )}
    />
  );
}

/** Facts about the tenant that somebody has to confirm before anything is sent to Microsoft. */
function ConfirmTenant({ warnings }: { warnings: readonly GraphWarning[] }) {
  return (
    <div role="alert" className="grid gap-2 text-sm">
      <h4 className="font-medium">Confirm this tenant</h4>
      <WarningList warnings={warnings} />
      <p className="text-xs text-muted-foreground">Nothing was sent to Microsoft or saved yet.</p>
    </div>
  );
}

function Footer({ back, note, children }: { back?: ReactNode; note: string; children: ReactNode }) {
  return (
    <div className="grid gap-3 border-t pt-4">
      <p className="text-xs text-muted-foreground">{note}</p>
      <div className="flex flex-wrap justify-between gap-2">
        {back}
        <div className="ml-auto">{children}</div>
      </div>
    </div>
  );
}

/** The other service with the application that is connected already: no secret is entered. */
function StoredForm({
  client,
  source,
  all,
  back,
  onConnected,
}: {
  client: Client;
  source: Connection | GraphConnection;
  all: readonly (Connection | GraphConnection)[];
  back: ReactNode;
  onConnected: (outcome: Outcome) => void;
}) {
  const refresh = useRefresh();
  const target: "azure" | "graph" = isGraph(source) ? "azure" : "graph";
  const [from, to] =
    target === "azure"
      ? (["Microsoft Graph", "Azure"] as const)
      : (["Azure", "Microsoft Graph"] as const);
  // A disconnected connection of the same application continues with its data.
  const partner = applicationPartner(source, all);
  const [warnings, setWarnings] = useState<GraphWarning[]>([]);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [pending, startTransition] = useTransition();
  const form = useForm<StoredApplicationInput, unknown, StoredValues>({
    resolver: zodResolver(storedApplicationSchema),
    mode: "onSubmit",
    defaultValues: {
      sourceId: source.id,
      displayName: partner?.displayName ?? nameForService(source.displayName, to),
      wholeTenant: false,
      confirmed: [],
    },
  });
  const directory = useTenantName(client.id, tenantIdOf(source.externalTenantId), all);
  const suggested = nameForService(directory ?? source.displayName, to);
  const named = !!form.formState.dirtyFields.displayName;
  const { resetField } = form;
  // What names the directory can arrive after the form.
  useEffect(() => {
    if (!named && !partner) resetField("displayName", { defaultValue: suggested });
  }, [named, partner, suggested, resetField]);
  const err = form.formState.errors;
  const confirming = warnings.length > 0;
  const send = form.handleSubmit((values) => {
    setFailure(null);
    if (target === "graph" && !values.wholeTenant) {
      form.setError("wholeTenant", { message: CONFIRM_DIRECTORY });
      return;
    }
    startTransition(async () => {
      const res = await withStepUp(() =>
        connectWithStoredApplication({ ...values, startSync: false }),
      );
      if (!res.ok) {
        if (res.confirm) {
          setWarnings(res.confirm);
          return;
        }
        setWarnings([]);
        setFailure(res);
        return;
      }
      void refresh();
      announce(res, client.name);
      onConnected({ azure: res.azure, graph: res.graph });
    });
  });
  return (
    <WithPermissions
      name={to}
      title={`${partner ? "Reconnect" : "Add"} ${to}`}
      permissions={
        <RequiredPermissions azure={target === "azure"} graph={target === "graph"}>
          <SetupGuide model="one" service={target} existing />
        </RequiredPermissions>
      }
    >
      <p className="text-sm text-muted-foreground">
        Uses the App Registration and stored secret of{" "}
        <span className="font-medium text-foreground">
          {nameWithoutService(source.displayName)}
        </span>{" "}
        ({from}). Only the approval for {to} is new.
      </p>
      <dl className="flex flex-wrap gap-x-8 gap-y-2 text-sm">
        {(
          [
            ["Tenant ID", source.externalTenantId, "tenant ID"],
            ["Client ID", source.applicationId, "client ID"],
          ] as const
        ).map(([label, value, copy]) => (
          <div key={label} className="min-w-0">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd>{value && <CopyId full id={value} label={copy} />}</dd>
          </div>
        ))}
      </dl>
      <WizardError health={failure?.health}>{failure?.error}</WizardError>
      <CredentialForm
        className="grid gap-4"
        onSubmit={(e) => {
          form.setValue(
            "confirmed",
            warnings.map((w) => w.code),
          );
          void send(e);
        }}
      >
        <fieldset disabled={pending || confirming} className="grid gap-4">
          {partner ? (
            <p className="text-sm text-muted-foreground">
              Continues “{partner.displayName}” with the data it still holds.
            </p>
          ) : (
            <div className="max-w-md">
              <FormField label="Connection name" htmlFor="s-name" error={err.displayName?.message}>
                <Input
                  id="s-name"
                  {...form.register("displayName")}
                  aria-invalid={!!err.displayName}
                />
              </FormField>
            </div>
          )}
          <div className="grid gap-3">
            {target === "graph" && (
              <Controller
                control={form.control}
                name="wholeTenant"
                render={({ field }) => (
                  <ConfirmCheckbox
                    id="s-whole"
                    checked={field.value === true}
                    onChange={field.onChange}
                    error={err.wholeTenant?.message}
                    {...READ_DIRECTORY}
                  />
                )}
              />
            )}
            <Controller
              control={form.control}
              name="sharedIdentity"
              render={({ field }) => (
                <ConfirmCheckbox
                  id="s-shared"
                  checked={field.value === true}
                  onChange={(v) => field.onChange(v ? true : undefined)}
                  error={err.sharedIdentity?.message}
                  {...ONE_SECRET}
                />
              )}
            />
          </div>
        </fieldset>
        {confirming && <ConfirmTenant warnings={warnings} />}
        <Footer
          back={
            confirming ? (
              <Button
                type="button"
                variant="ghost"
                disabled={pending}
                onClick={() => setWarnings([])}
              >
                <ArrowLeft aria-hidden /> Change details
              </Button>
            ) : (
              <fieldset disabled={pending}>{back}</fieldset>
            )
          }
          note={`Signs in with the stored secret, ${CHECK[target]}, then stores the connection encrypted. Nothing is synced yet.`}
        >
          <Button type="submit" disabled={pending}>
            {pending ? "Verifying…" : confirming ? "Confirm & connect" : `Verify & connect ${to}`}
          </Button>
        </Footer>
      </CredentialForm>
    </WithPermissions>
  );
}

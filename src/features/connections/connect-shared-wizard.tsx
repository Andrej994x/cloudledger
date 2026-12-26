"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  Cable,
  CheckCircle2,
  Plus,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import Link from "next/link";
import { useState, useTransition } from "react";
import { Controller, useForm } from "react-hook-form";
import { toast } from "sonner";
import type { z } from "zod";
import { CredentialForm } from "@/components/shared/credential-form";
import { FormField } from "@/components/shared/form-field";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState, ErrorState, LoadingBlock } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  useClientMap,
  useConnections,
  useGraphConnections,
  useWorkspaceKey,
} from "@/lib/data/hooks";
import { useScope } from "@/lib/data/scope-context";
import { useCan, useWorkspace } from "@/lib/data/workspace-context";
import {
  azureSourcesHealth,
  graphSourcesHealth,
  type AccessHealth,
} from "@/lib/domain/access-health";
import { AZURE_ROLES } from "@/lib/domain/azure-roles";
import { CONSENT_ROLES } from "@/lib/domain/directory";
import { applicationPartner, isGraph, reusableApplications } from "@/lib/domain/shared-application";
import type { Connection, GraphConnection } from "@/lib/domain/types";
import { withStepUp } from "@/lib/mfa/step-up";
import {
  sharedApplicationSchema,
  storedApplicationSchema,
  type SharedApplicationInput,
  type StoredApplicationInput,
} from "@/lib/validation/connections";
import type { GraphWarning } from "@/server/graph-warnings";
import {
  connectSharedApplication,
  connectWithStoredApplication,
  type AzureSide,
  type GraphSide,
} from "@/server/shared-application-actions";
import { AccessHealthView } from "./access-health";
import { CapabilityCheckList } from "./capability-status";
import { GraphCheckList, PermissionCheckView } from "./graph-status";
import { ConnectionBasics } from "./setup-guide";
import {
  savedText,
  SubscriptionChoiceStep,
  type ChoiceStage,
  type SavedChoice,
} from "./subscription-choice";
import {
  AZURE_CHECK_TEXT,
  ChosenClient,
  ClientField,
  ConfirmCheckbox,
  GraphPermissionNames,
  OptionCard,
  PermissionTable,
  START_STEP,
  useChosenClient,
  WarningList,
  WholeTenantNote,
  WizardError,
  WizardSteps,
} from "./wizard-parts";

type Step = "application" | "approve" | "connect" | "confirm" | "done";
type NewValues = z.output<typeof sharedApplicationSchema>;
type StoredValues = z.output<typeof storedApplicationSchema>;
interface Health {
  azure?: AccessHealth;
  graph?: AccessHealth;
}
interface Outcome {
  azure?: AzureSide;
  graph?: GraphSide;
}

/** Azure alone has a scope to choose: Microsoft Graph always covers the whole tenant. */
const stepsFor = (chosen: boolean, azure: boolean) => [
  chosen ? START_STEP : ({ id: "application", label: "Application" } as const),
  { id: "approve", label: "Permissions" } as const,
  { id: "connect", label: "Credentials and check" } as const,
  { id: "confirm", label: "Confirm the tenant" } as const,
  ...(azure
    ? ([
        { id: "scope", label: "Monitoring scope" },
        { id: "review", label: "Review" },
      ] as const)
    : []),
  { id: "done", label: "Synchronize" } as const,
];
const NEW = "new";

/**
 * One App Registration for Azure and Microsoft Graph of one client (GR-11, plan 3.9): a new one,
 * or the application of a connection that exists already.
 */
export function ConnectSharedWizard({
  sourceId,
  initialClientId,
}: {
  sourceId?: string;
  /** Chosen at the start, together with one new application for both. */
  initialClientId?: string;
}) {
  const { organization } = useWorkspace();
  const can = useCan();
  const { clientId: scopedClient } = useScope();
  const clients = useClientMap();
  const chosen = useChosenClient(initialClientId);
  const azure = useConnections(null);
  const graph = useGraphConnections(null);
  const qc = useQueryClient();
  const ns = useWorkspaceKey();
  const [step, setStep] = useState<Step>(initialClientId ? "approve" : "application");
  const [picked, setPicked] = useState<string | null>(initialClientId ? NEW : null);
  /** Where the choice of subscriptions is, after both services were checked. */
  const [stage, setStage] = useState<ChoiceStage | null>(null);
  const [warnings, setWarnings] = useState<GraphWarning[]>([]);
  const [result, setResult] = useState<Outcome | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [pending, startTransition] = useTransition();
  const newForm = useForm<SharedApplicationInput, unknown, NewValues>({
    resolver: zodResolver(sharedApplicationSchema),
    mode: "onSubmit",
    defaultValues: {
      clientId: initialClientId ?? scopedClient ?? "",
      displayName: "",
      tenantId: "",
      applicationId: "",
      clientSecret: "",
      secretExpiresOn: "",
      confirmed: [],
    },
  });
  const storedForm = useForm<StoredApplicationInput, unknown, StoredValues>({
    resolver: zodResolver(storedApplicationSchema),
    mode: "onSubmit",
    defaultValues: { sourceId: "", displayName: "", wholeTenant: false, confirmed: [] },
  });

  const title = "One App Registration";
  if (organization.isDemo)
    return (
      <>
        <PageHeader title={title} />
        <EmptyState
          icon={Building2}
          title="Not available in a demo workspace"
          description="Demo workspaces only hold synthetic data. Create a real organization to connect a Microsoft tenant."
        />
      </>
    );
  if (!can("connections.manage"))
    return (
      <>
        <PageHeader title={title} />
        <EmptyState
          icon={ShieldCheck}
          title="You cannot connect tenants"
          description="Ask an owner or administrator to connect the tenant or to change your role."
        />
      </>
    );

  const all: (Connection | GraphConnection)[] = [...(azure.data ?? []), ...(graph.data ?? [])];
  /** Connections whose stored application can serve the missing service; of one client, if chosen. */
  const usable = reusableApplications(all).filter((c) => !chosen || c.clientId === chosen.id);
  const loading = azure.isLoading || graph.isLoading;
  const loadError = azure.error ?? graph.error;
  const choice = picked ?? (usable.some((c) => c.id === sourceId) ? sourceId! : null);
  const source = usable.find((c) => c.id === choice) ?? null;
  const target = source ? (isGraph(source) ? "azure" : "graph") : "both";
  const targetName = target === "azure" ? "Azure" : "Microsoft Graph";
  const partner = source && applicationPartner(source, all);

  const finish = async (outcome: Outcome) => {
    // The secret is not kept in browser memory after a successful connection.
    newForm.resetField("clientSecret");
    setResult(outcome);
    setStage(outcome.azure?.connected && outcome.azure.next !== "sync" ? "scope" : null);
    setStep("done");
    await Promise.all(
      ["connections", "graph-connections", "subscriptions", "sync-jobs", "sync-states"].map((k) =>
        qc.invalidateQueries({ queryKey: [...ns, k] }),
      ),
    );
    if ([outcome.azure, outcome.graph].every((s) => !s || s.connected)) toast.success("Connected");
  };

  const submitNew = newForm.handleSubmit((values) => {
    setServerError(null);
    startTransition(async () => {
      const res = await withStepUp(() => connectSharedApplication(values));
      if (res.ok) return finish(res);
      if (res.confirm) {
        setWarnings(res.confirm);
        setStep("confirm");
        return;
      }
      setStep("connect");
      setServerError(res.error);
      setHealth(res.health ?? null);
      if (res.field && res.field in values)
        newForm.setError(res.field as keyof NewValues, { message: res.error });
    });
  });
  const submitStored = storedForm.handleSubmit((values) => {
    setServerError(null);
    if (target === "graph" && !values.wholeTenant) {
      storedForm.setError("wholeTenant", {
        message: "Confirm that the whole tenant may be read and shown for this client",
      });
      return;
    }
    startTransition(async () => {
      const res = await withStepUp(() => connectWithStoredApplication(values));
      if (res.ok) return finish(res);
      if (res.confirm) {
        setWarnings(res.confirm);
        setStep("confirm");
        return;
      }
      setStep("connect");
      setServerError(res.error);
      setHealth(res.health ?? null);
    });
  });
  const back = (to: Step) => (
    <Button type="button" variant="ghost" onClick={() => setStep(to)} disabled={pending}>
      <ArrowLeft aria-hidden /> Back
    </Button>
  );

  return (
    <>
      <PageHeader
        title={title}
        description="One application and one secret for Azure and Microsoft Graph of one client. CloudLedger only reads and never changes anything there."
        actions={
          <Button asChild size="sm" variant="ghost">
            <Link href="/app/connections/new">
              <ArrowLeft aria-hidden /> Other ways to connect
            </Link>
          </Button>
        }
      />
      {chosen && <ChosenClient client={chosen} see="both" />}
      <WizardSteps<Step | ChoiceStage | "start">
        steps={stepsFor(!!chosen, target !== "graph")}
        current={step === "done" && result?.azure?.connected && stage ? stage : step}
      />
      <WizardError health={health}>{serverError}</WizardError>

      {step === "application" && (
        <Card className="max-w-3xl">
          <CardHeader>
            <div>
              <CardTitle>Which application?</CardTitle>
              <CardDescription>
                Azure and Microsoft Graph stay two connections with their own status, data and
                synchronizations. Only the application and its secret are shared.
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent className="grid gap-5 text-sm">
            <SharedIdentityNote />
            {loadError ? (
              <ErrorState
                error={loadError}
                onRetry={() => void Promise.all([azure.refetch(), graph.refetch()])}
              />
            ) : loading ? (
              <LoadingBlock rows={2} />
            ) : (
              <fieldset className="grid gap-2">
                <legend className="mb-1 font-medium">
                  {usable.length > 0
                    ? "Use an application that is already connected, or a new one"
                    : "Use a new application"}
                </legend>
                {sourceId && !usable.some((c) => c.id === sourceId) && (
                  <p role="status" className="text-xs text-warning">
                    The connection you came from cannot be used here: it is disconnected, does not
                    use its own application, or both services are already connected for its tenant.
                  </p>
                )}
                {usable.map((c) => (
                  <OptionCard
                    key={c.id}
                    name="application"
                    checked={choice === c.id}
                    onSelect={() => setPicked(c.id)}
                    icon={Cable}
                    title={c.displayName}
                    description={
                      <>
                        {clients.get(c.clientId)?.name ?? "Client"} · connected to{" "}
                        {isGraph(c) ? "Microsoft Graph" : "Azure"}. Adds{" "}
                        {isGraph(c) ? "Azure" : "Microsoft Graph"}; the stored secret is used and
                        existing data stays.{" "}
                        <span className="font-mono break-all">{c.applicationId}</span>
                      </>
                    }
                  />
                ))}
                <OptionCard
                  name="application"
                  checked={choice === NEW}
                  onSelect={() => setPicked(NEW)}
                  icon={Plus}
                  title="A new application"
                  description="You register one application, approve both accesses and enter its secret once."
                />
              </fieldset>
            )}
            <div className="flex justify-end">
              <Button
                type="button"
                disabled={!source && choice !== NEW}
                onClick={() => {
                  if (source && storedForm.getValues("sourceId") !== source.id)
                    storedForm.reset({
                      sourceId: source.id,
                      displayName:
                        partner?.displayName ??
                        `${source.displayName.slice(0, 80)} (${targetName})`,
                      wholeTenant: false,
                      confirmed: [],
                    });
                  setServerError(null);
                  setStep("approve");
                }}
              >
                Continue <ArrowRight aria-hidden />
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {step === "approve" && (
        <Card className="max-w-4xl">
          <CardHeader>
            <div>
              <CardTitle>Two approvals for one application</CardTitle>
              <CardDescription>
                An Azure role and a Microsoft Graph permission are different things, approved in
                different places. Neither includes the other, and CloudLedger cannot approve them.
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent className="grid gap-5 text-sm">
            <ConnectionBasics model="one" service={target} existing={!!source} />
            {source ? (
              <p>
                In the client&apos;s tenant, use the application{" "}
                <span className="font-mono text-xs break-all">{source.applicationId}</span> that is
                already connected to {isGraph(source) ? "Microsoft Graph" : "Azure"}. Do not create
                another secret; only the approval for {targetName} is new.
              </p>
            ) : (
              <p>
                In the client&apos;s tenant, register one application (App registrations → New
                registration), create one client secret (Certificates &amp; secrets) and copy the
                two IDs from its Overview. Then get both approvals:
              </p>
            )}
            <div className="grid gap-4 md:grid-cols-2">
              <section
                aria-labelledby="approve-azure"
                className="grid content-start gap-2 rounded-md border p-4"
              >
                <h3 id="approve-azure" className="font-medium">
                  Azure: a role
                </h3>
                {target === "graph" ? (
                  <p className="text-muted-foreground">
                    Already connected. Nothing changes: the roles, the data and the synchronizations
                    stay as they are.
                  </p>
                ) : (
                  <>
                    <p>
                      On <strong>each subscription</strong>: Access control (IAM) → Add role
                      assignment → <strong>{AZURE_ROLES.reader.role}</strong> → the application.
                    </p>
                    <p className="text-muted-foreground">
                      Approved by an Owner, User Access Administrator or Role Based Access Control
                      Administrator of the subscription. Never assign Contributor or Owner to the
                      application. If costs stay unavailable,{" "}
                      {AZURE_ROLES.costManagementReader.role} can be added later.
                    </p>
                  </>
                )}
              </section>
              <section
                aria-labelledby="approve-graph"
                className="grid content-start gap-2 rounded-md border p-4"
              >
                <h3 id="approve-graph" className="font-medium">
                  Microsoft Graph: application permissions
                </h3>
                {target === "azure" ? (
                  <p className="text-muted-foreground">
                    Already connected. Nothing changes: the permissions, the data and the
                    synchronizations stay as they are.
                  </p>
                ) : (
                  <>
                    <p>
                      On the <strong>application</strong>: API permissions → Add a permission →
                      Microsoft Graph → <strong>Application permissions</strong> (not delegated) →{" "}
                      <GraphPermissionNames />. Then <strong>Grant admin consent</strong>.
                    </p>
                    <p className="text-muted-foreground">
                      Approved by a {CONSENT_ROLES} for the whole tenant. Do not add permissions
                      that allow changes: CloudLedger refuses an application when it finds one.
                    </p>
                  </>
                )}
              </section>
            </div>
            {target !== "azure" && (
              <>
                <PermissionTable />
                <WholeTenantNote />
              </>
            )}
            <p className="text-muted-foreground">
              If one approval is missing, the other service still works. You can add the missing one
              later without entering the secret again.
            </p>
            <div className="flex justify-between">
              {back("application")}
              <Button type="button" onClick={() => setStep("connect")}>
                Continue <ArrowRight aria-hidden />
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {step === "connect" && source && (
        <Card className="max-w-2xl">
          <CardHeader>
            <div>
              <CardTitle>
                {partner ? "Reconnect" : "Add"} {targetName}
              </CardTitle>
              <CardDescription>
                CloudLedger tests the secret it already stores for this application against{" "}
                {targetName}. You do not enter it again, and it is not shown.
                {target === "azure" && ` ${AZURE_CHECK_TEXT}`}
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent>
            <CredentialForm
              className="grid gap-4"
              onSubmit={(e) => {
                storedForm.setValue("confirmed", []);
                return submitStored(e);
              }}
            >
              <dl className="grid gap-3 text-sm sm:grid-cols-2">
                <Fact label="Client">{clients.get(source.clientId)?.name ?? "Client"}</Fact>
                <Fact label={`Connected to ${isGraph(source) ? "Microsoft Graph" : "Azure"} as`}>
                  {source.displayName}
                </Fact>
                <Fact label="Directory (tenant) ID" mono>
                  {source.externalTenantId}
                </Fact>
                <Fact label="Application (client) ID" mono>
                  {source.applicationId}
                </Fact>
              </dl>
              <fieldset disabled={pending} className="grid gap-4">
                {partner ? (
                  <p className="text-sm text-muted-foreground">
                    Continues the disconnected connection “{partner.displayName}”
                    {isGraph(partner) ? " and the data it still holds" : " with its data"}.
                  </p>
                ) : (
                  <FormField
                    label={`Name of the ${targetName} connection`}
                    htmlFor="s-name"
                    error={storedForm.formState.errors.displayName?.message}
                  >
                    <Input
                      id="s-name"
                      {...storedForm.register("displayName")}
                      aria-invalid={!!storedForm.formState.errors.displayName}
                    />
                  </FormField>
                )}
                {target === "graph" && (
                  <Controller
                    control={storedForm.control}
                    name="wholeTenant"
                    render={({ field }) => (
                      <ConfirmCheckbox
                        id="s-whole"
                        checked={field.value === true}
                        onChange={field.onChange}
                        error={storedForm.formState.errors.wholeTenant?.message}
                      >
                        The whole tenant may be read, and shown to members who can see this client
                      </ConfirmCheckbox>
                    )}
                  />
                )}
                <Controller
                  control={storedForm.control}
                  name="sharedIdentity"
                  render={({ field }) => (
                    <ConfirmCheckbox
                      id="s-shared"
                      checked={field.value === true}
                      onChange={(v) => field.onChange(v ? true : undefined)}
                      error={storedForm.formState.errors.sharedIdentity?.message}
                    >
                      <SharedIdentityConfirmation />
                    </ConfirmCheckbox>
                  )}
                />
              </fieldset>
              <div className="flex justify-between">
                {back("approve")}
                <Button type="submit" disabled={pending}>
                  {pending ? "Checking access…" : `Check and connect ${targetName}`}
                </Button>
              </div>
            </CredentialForm>
          </CardContent>
        </Card>
      )}

      {step === "connect" && !source && (
        <NewApplicationCard
          form={newForm}
          chosen={!!chosen}
          pending={pending}
          back={back("approve")}
          onSubmit={(e) => {
            // A confirmation belongs to the tenant and client it was given for.
            newForm.setValue("confirmed", []);
            return submitNew(e);
          }}
        />
      )}

      {step === "confirm" && (
        <Card className="max-w-2xl">
          <CardHeader>
            <div>
              <CardTitle>Confirm this tenant</CardTitle>
              <CardDescription>
                Nothing was sent to Microsoft or saved yet. Tenant{" "}
                <span className="font-mono text-xs break-all">
                  {source ? source.externalTenantId : newForm.getValues("tenantId")}
                </span>
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent className="grid gap-4 text-sm">
            <WarningList warnings={warnings} />
            <div className="flex flex-wrap justify-between gap-2">
              {back("connect")}
              <Button
                type="button"
                disabled={pending}
                onClick={() => {
                  const codes = warnings.map((w) => w.code);
                  if (source) {
                    storedForm.setValue("confirmed", codes);
                    void submitStored();
                  } else {
                    newForm.setValue("confirmed", codes);
                    void submitNew();
                  }
                }}
              >
                {pending ? "Checking access…" : "Confirm and connect"}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {step === "done" && result && (
        <ResultCard
          result={result}
          clientId={source ? source.clientId : newForm.getValues("clientId")}
          graphBefore={target === "azure"}
          onStage={setStage}
        />
      )}
    </>
  );
}

/** What sharing one identity means. Said before the choice, never as full isolation (GR-11). */
function SharedIdentityNote() {
  return (
    <div className="rounded-md border border-warning/40 bg-warning-soft p-3">
      <p className="font-medium">One identity for both</p>
      <p className="text-muted-foreground">
        Azure and Microsoft Graph are not isolated from each other in this model. Whoever obtains
        the secret can use everything approved for the application: the Azure subscriptions and the
        directory of the tenant. When the secret expires or is deleted, both stop. To keep them
        apart,{" "}
        <Link className="underline" href="/app/connections/new">
          use two App Registrations
        </Link>
        .
      </p>
    </div>
  );
}

const SharedIdentityConfirmation = () => (
  <>One secret will open both Azure and Microsoft Graph. If it is exposed, both are affected</>
);

function Fact({
  label,
  mono,
  children,
}: {
  label: string;
  mono?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={mono ? "font-mono text-xs break-all" : "wrap-anywhere"}>{children}</dd>
    </div>
  );
}

function NewApplicationCard({
  form,
  chosen,
  pending,
  back,
  onSubmit,
}: {
  /** The client was chosen at the start and is shown above. */
  chosen: boolean;
  form: ReturnType<typeof useForm<SharedApplicationInput, unknown, NewValues>>;
  pending: boolean;
  back: React.ReactNode;
  onSubmit: React.FormEventHandler<HTMLFormElement>;
}) {
  const err = form.formState.errors;
  return (
    <Card className="max-w-2xl">
      <CardHeader>
        <div>
          <CardTitle>The application</CardTitle>
          <CardDescription>
            CloudLedger signs in to Azure and to Microsoft Graph once, checks each on its own, then
            encrypts the secret (AES-256-GCM) separately for each connection. It is never shown
            again. {AZURE_CHECK_TEXT}
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent>
        <CredentialForm className="grid gap-4" onSubmit={onSubmit}>
          <fieldset disabled={pending} className="grid gap-4">
            {!chosen && (
              <Controller
                control={form.control}
                name="clientId"
                render={({ field }) => (
                  <ClientField
                    id="n-client"
                    value={field.value}
                    onChange={field.onChange}
                    error={err.clientId?.message}
                  />
                )}
              />
            )}
            <FormField
              label="Connection name"
              htmlFor="n-name"
              error={err.displayName?.message}
              hint="For example “Contoso”. The Microsoft Graph connection gets the same name with an addition."
            >
              <Input
                id="n-name"
                {...form.register("displayName")}
                aria-invalid={!!err.displayName}
              />
            </FormField>
            {(
              [
                ["tenantId", "Directory (tenant) ID", "n-tenant"],
                ["applicationId", "Application (client) ID", "n-app"],
              ] as const
            ).map(([name, label, id]) => (
              <FormField key={id} label={label} htmlFor={id} error={err[name]?.message}>
                <Input
                  id={id}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="00000000-0000-0000-0000-000000000000"
                  className="font-mono"
                  {...form.register(name)}
                  aria-invalid={!!err[name]}
                />
              </FormField>
            ))}
            <FormField
              label="Client secret value"
              htmlFor="n-secret"
              error={err.clientSecret?.message}
            >
              <Input
                id="n-secret"
                type="password"
                autoComplete="new-password"
                spellCheck={false}
                {...form.register("clientSecret")}
                aria-invalid={!!err.clientSecret}
              />
            </FormField>
            <FormField
              label="Secret expires on (optional)"
              htmlFor="n-expiry"
              error={err.secretExpiresOn?.message}
              hint="CloudLedger announces the end date before it is reached."
            >
              <Input id="n-expiry" type="date" {...form.register("secretExpiresOn")} />
            </FormField>
            <Controller
              control={form.control}
              name="wholeTenant"
              render={({ field }) => (
                <ConfirmCheckbox
                  id="n-whole"
                  checked={field.value === true}
                  onChange={(v) => field.onChange(v ? true : undefined)}
                  error={err.wholeTenant?.message}
                >
                  The whole tenant may be read, and shown to members who can see this client
                </ConfirmCheckbox>
              )}
            />
            <Controller
              control={form.control}
              name="sharedIdentity"
              render={({ field }) => (
                <ConfirmCheckbox
                  id="n-shared"
                  checked={field.value === true}
                  onChange={(v) => field.onChange(v ? true : undefined)}
                  error={err.sharedIdentity?.message}
                >
                  <SharedIdentityConfirmation />
                </ConfirmCheckbox>
              )}
            />
          </fieldset>
          <div className="flex justify-between">
            {back}
            <Button type="submit" disabled={pending}>
              {pending ? "Checking access…" : "Check and connect"}
            </Button>
          </div>
        </CredentialForm>
      </CardContent>
    </Card>
  );
}

/** One result per service: a problem in one never hides or stops the other. */
function ResultCard({
  result,
  clientId,
  graphBefore,
  onStage,
}: {
  result: Outcome;
  clientId: string;
  /** Azure was added to an application that already served Microsoft Graph. */
  graphBefore: boolean;
  onStage: (stage: ChoiceStage | null) => void;
}) {
  const { azure, graph } = result;
  const clients = useClientMap();
  const [saved, setSaved] = useState<SavedChoice | null>(null);
  const graphText = graphBefore
    ? "Connected before, with the same App Registration"
    : graph?.connected
      ? "Connected, with the same App Registration"
      : "Not connected. The answer is below";
  const sides = [azure, graph].filter((s) => !!s);
  const missing = sides.some((s) => !s.connected);
  return (
    <Card className="max-w-3xl">
      <CardHeader>
        <div>
          <CardTitle>{missing ? "One of two connected" : "Connected"}</CardTitle>
          <CardDescription>
            {missing
              ? "The connected service works on its own. When the other one is approved, open the connection and add it there; the secret is not entered again."
              : "Each connection has its own status, data and synchronizations."}
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="grid gap-6 text-sm">
        {azure && (
          <SideSection title="Azure" side={azure}>
            {azure.connected && (
              <>
                {azure.next === "sync" ? (
                  <p className="text-muted-foreground">
                    {azure.syncQueued
                      ? "A synchronization is queued for the subscriptions monitored before."
                      : "Select Sync now on the connections page to continue."}
                  </p>
                ) : saved ? (
                  <p role="status">{savedText(saved)}</p>
                ) : (
                  <SubscriptionChoiceStep
                    connectionId={azure.connectionId}
                    clientId={clientId}
                    review={{
                      client: clients.get(clientId)?.name ?? "Client",
                      graph: graphText,
                    }}
                    onStage={onStage}
                    onSaved={(s) => {
                      setSaved(s);
                      onStage(null);
                    }}
                  />
                )}
                {azure.capabilities && (
                  <details>
                    <summary className="cursor-pointer font-medium">Access per source</summary>
                    <div className="mt-2">
                      <CapabilityCheckList capabilities={azure.capabilities} />
                    </div>
                  </details>
                )}
              </>
            )}
          </SideSection>
        )}
        {graph && (
          <SideSection title="Microsoft Graph" side={graph}>
            {graph.connected && (
              <>
                <p className="text-muted-foreground">
                  {graph.syncQueued
                    ? "The first read is queued. Until it finishes, Identity shows no counts."
                    : "Select Sync now on the connections page to start the first read."}
                </p>
                <GraphCheckList capabilities={graph.sources} />
                <PermissionCheckView check={graph.permissions} />
              </>
            )}
          </SideSection>
        )}
        <div>
          <Button asChild>
            <Link href="/app/connections">View connections</Link>
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function SideSection({
  title,
  side,
  children,
}: {
  title: "Azure" | "Microsoft Graph";
  side: AzureSide | GraphSide;
  children: React.ReactNode;
}) {
  const health = !side.connected
    ? side.health
    : "sources" in side
      ? graphSourcesHealth(side.sources, side.permissions)
      : azureSourcesHealth(side.capabilities, side.subscriptions);
  return (
    <section aria-label={title} className="grid gap-3">
      <h3 className="flex flex-wrap items-center gap-2 font-medium">
        {side.connected ? (
          <CheckCircle2 aria-hidden className="size-4 text-success" />
        ) : (
          <XCircle aria-hidden className="size-4 text-warning" />
        )}
        {title}
        <span className="font-normal text-muted-foreground">
          {side.connected ? "Connected" : "Not connected"}
        </span>
      </h3>
      {health ? (
        <AccessHealthView service={title} health={health} />
      ) : (
        !side.connected && <p className="text-muted-foreground">{side.error}</p>
      )}
      {children}
    </section>
  );
}

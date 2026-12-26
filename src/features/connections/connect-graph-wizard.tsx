"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, Building2, CheckCircle2, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import type { z } from "zod";
import { CredentialForm } from "@/components/shared/credential-form";
import { FormField } from "@/components/shared/form-field";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { DirectoryIdentity, useAzureDirectories } from "@/features/identity/directories";
import { useClients, useGraphConnections, useWorkspaceKey } from "@/lib/data/hooks";
import { useScope } from "@/lib/data/scope-context";
import { useCan, useWorkspace } from "@/lib/data/workspace-context";
import { graphHealth, graphSourcesHealth, type AccessHealth } from "@/lib/domain/access-health";
import {
  CUSTOMER_EMAIL_NOTE,
  DIRECTORY_KIND_LABEL,
  DISCOVERY_LIMIT,
  foundSource,
  foundStatus,
  isCustomerDirectory,
  tenantIdOf,
  type DirectoryKind,
  type FoundDirectory,
} from "@/lib/domain/customer-directories";
import { CONSENT_ROLES, joinNames } from "@/lib/domain/directory";
import type { GraphConnection } from "@/lib/domain/types";
import { withStepUp } from "@/lib/mfa/step-up";
import { graphConnectionSchema, type GraphConnectionInput } from "@/lib/validation/connections";
import { connectMicrosoftGraph, type GraphConnectResult } from "@/server/graph-connection-actions";
import type { GraphWarning } from "@/server/graph-warnings";
import { AccessHealthLine, AccessHealthView } from "./access-health";
import { GraphCheckList, PermissionCheckView } from "./graph-status";
import { ConnectionBasics, SetupGuide } from "./setup-guide";
import {
  ChosenClient,
  ClientField,
  ConfirmCheckbox,
  GraphPermissionNames,
  Mono,
  PermissionTable,
  ReviewRows,
  START_STEP,
  useChosenClient,
  WarningList,
  WholeTenantNote,
  WizardError,
  WizardSteps,
} from "./wizard-parts";

type Step = "scope" | "prepare" | "credentials" | "confirm" | "done";
type FormValues = z.output<typeof graphConnectionSchema>;

const STEPS: { id: Step; label: string }[] = [
  { id: "scope", label: "What is read" },
  { id: "prepare", label: "Permissions" },
  { id: "credentials", label: "Credentials" },
  { id: "confirm", label: "Review" },
  { id: "done", label: "Check and first read" },
];

/**
 * Connect a Microsoft Entra directory through the customer's own application (phase 1, plan 6.1):
 * the first of a client, or one more. The address may suggest a client and a tenant ID; both can
 * be changed, and a directory Azure does not name is added by typing its tenant ID.
 */
export function ConnectGraphWizard({
  initialClientId,
  initialTenantId,
}: {
  initialClientId?: string;
  initialTenantId?: string;
}) {
  const { organization } = useWorkspace();
  const can = useCan();
  const { clientId: scopedClient } = useScope();
  const clients = useClients();
  const chosen = useChosenClient(initialClientId);
  const router = useRouter();
  const qc = useQueryClient();
  const ns = useWorkspaceKey();
  const [step, setStep] = useState<Step>("scope");
  const [warnings, setWarnings] = useState<GraphWarning[]>([]);
  const [result, setResult] = useState<Extract<GraphConnectResult, { ok: true }> | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [health, setHealth] = useState<AccessHealth | null>(null);
  const [pending, startTransition] = useTransition();
  const form = useForm<GraphConnectionInput, unknown, FormValues>({
    resolver: zodResolver(graphConnectionSchema),
    // Not on leaving a field: the message would move the button while it is being pressed, and
    // the first click would be lost.
    mode: "onSubmit",
    defaultValues: {
      clientId: initialClientId ?? scopedClient ?? "",
      displayName: "",
      tenantId: initialTenantId ?? "",
      applicationId: "",
      clientSecret: "",
      secretExpiresOn: "",
      confirmed: [],
    },
  });
  const err = form.formState.errors;
  const [clientId, tenantId] = useWatch({ control: form.control, name: ["clientId", "tenantId"] });
  const graph = useGraphConnections(clientId || null);
  const { found, checked, kindOf } = useAzureDirectories(clientId || null);
  // Without a chosen client nothing is said about any client's directories.
  const connected = clientId
    ? (graph.data ?? []).filter((c) => c.clientId === clientId && c.status !== "disabled")
    : [];
  const suggested = clientId ? found.filter((d) => d.clientId === clientId) : [];
  const same = tenantIdOf(tenantId);
  const fromSuggestion =
    !!same && (same === tenantIdOf(initialTenantId) || suggested.some((d) => d.tenantId === same));
  const known = suggested.find((d) => d.tenantId === same) ?? null;
  const customer = isCustomerDirectory(known?.kind);
  const reviewTitle = useRef<HTMLHeadingElement>(null);
  // The form that held the focus is gone; the reader continues at the review.
  useEffect(() => {
    if (step === "confirm") reviewTitle.current?.focus();
  }, [step]);

  if (organization.isDemo)
    return (
      <>
        <PageHeader title="Connect Microsoft Graph" />
        <EmptyState
          icon={Building2}
          title="Not available in a demo workspace"
          description="Demo workspaces only hold synthetic data. Create a real organization to connect a Microsoft Entra tenant."
        />
      </>
    );
  if (!can("connections.manage"))
    return (
      <>
        <PageHeader title="Connect Microsoft Graph" />
        <EmptyState
          icon={ShieldCheck}
          title="You cannot connect tenants"
          description="Ask an owner or administrator to connect the tenant or to change your role."
        />
      </>
    );

  /** Everything is shown once more before anything is sent to Microsoft or saved. */
  const review = form.handleSubmit((values) => {
    setServerError(null);
    setHealth(null);
    const twice = connected.find(
      (c) => c.externalTenantId?.toLowerCase() === values.tenantId.toLowerCase(),
    );
    if (twice) {
      form.setError("tenantId", {
        message: `This client already has a connection for this directory: ${twice.displayName}.`,
      });
      return;
    }
    // A confirmation belongs to the tenant and client it was given for.
    form.setValue("confirmed", []);
    setWarnings([]);
    setStep("confirm");
  });
  const submit = form.handleSubmit((values) => {
    setServerError(null);
    startTransition(async () => {
      const res = await withStepUp(() => connectMicrosoftGraph(values));
      if (!res.ok) {
        if (res.confirm) {
          setWarnings(res.confirm);
          return;
        }
        setStep("credentials");
        setServerError(res.error);
        setHealth(res.health ?? null);
        if (res.field && res.field in values)
          form.setError(res.field as keyof FormValues, { message: res.error });
        return;
      }
      // The secret is not kept in browser memory after a successful connection.
      form.resetField("clientSecret");
      setResult(res);
      setStep("done");
      await Promise.all(
        ["graph-connections", "sync-jobs", "sync-states"].map((k) =>
          qc.invalidateQueries({ queryKey: [...ns, k] }),
        ),
      );
      toast.success("Microsoft Graph connected");
    });
  });

  const text = (name: "displayName" | "tenantId" | "applicationId" | "clientSecret") =>
    form.register(name);

  return (
    <>
      <PageHeader
        title={connected.length ? "Add another directory" : "Connect Microsoft Graph"}
        description="Optional. Reads users, groups and applications of one Microsoft Entra tenant. CloudLedger only reads and never changes anything there."
        actions={
          <Button asChild size="sm" variant="ghost">
            <Link href="/app/connections">
              <ArrowLeft aria-hidden /> Connections
            </Link>
          </Button>
        }
      />
      {chosen && <ChosenClient client={chosen} see="directory" />}
      <WizardSteps steps={chosen ? [START_STEP, ...STEPS] : STEPS} current={step} />
      <WizardError health={health && { graph: health }}>{serverError}</WizardError>

      {step === "scope" && (
        <Card className="max-w-3xl">
          <CardHeader>
            <div>
              <CardTitle>What CloudLedger will read</CardTitle>
              <CardDescription>
                With its own App Registration, separate from Azure: other permissions and another
                credential. Azure works without it.
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent className="grid gap-5 text-sm">
            {connected.length > 0 && (
              <p className="rounded-md border bg-muted/40 p-3">
                This client already has{" "}
                {connected.length === 1
                  ? "1 directory connected"
                  : `${connected.length} directories connected`}
                : {joinNames(connected.map((c) => c.displayName))}. The new one gets its own
                connection, App Registration and secret, and is read on its own.
              </p>
            )}
            <ConnectionBasics model="two" service="graph" />
            <PermissionTable />
            <WholeTenantNote />
            {(customer || connected.length > 0) && (
              <p className="text-muted-foreground">{CUSTOMER_EMAIL_NOTE}</p>
            )}
            <p>
              <strong>Who can approve it:</strong> a {CONSENT_ROLES}. An Application Administrator
              cannot approve these permissions.
            </p>
            <p className="text-muted-foreground">
              In CloudLedger, names and email addresses are visible to Owners, Administrators, Cloud
              Engineers and Security Analysts with access to the client.
            </p>
            <div className="flex justify-end">
              <Button type="button" onClick={() => setStep("prepare")}>
                Continue <ArrowRight aria-hidden />
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {step === "prepare" && (
        <Card className="max-w-3xl">
          <CardHeader>
            <div>
              <CardTitle>Register a separate application</CardTitle>
              <CardDescription>
                In the directory that will be read, in the Microsoft Entra admin center. Do not use
                the application of the Azure connection.
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent className="grid gap-5 text-sm">
            <div>
              <SetupGuide model="two" service="graph" />
            </div>
            <ol className="grid list-decimal gap-2 pl-5">
              <li>
                Sign in to the directory that will be read. If you work in several, switch with{" "}
                <strong>Settings → Directories + subscriptions</strong>. A customer directory
                (External ID or Azure AD B2C) is a directory of its own.
              </li>
              <li>
                Open <strong>App registrations → New registration</strong>. Name it for example{" "}
                <code>CloudLedger-Graph-Reader</code>; accounts in this organizational directory
                only; no redirect URI.
              </li>
              <li>
                Under <strong>API permissions → Add a permission → Microsoft Graph</strong>, choose{" "}
                <strong>Application permissions</strong> (not delegated) and add{" "}
                <GraphPermissionNames />.
              </li>
              <li>
                Remove the delegated <code>User.Read</code> that Microsoft adds by default; it is
                not needed.
              </li>
              <li>
                A {CONSENT_ROLES} selects <strong>Grant admin consent</strong>. The status of all
                three must be <em>Granted</em>.
              </li>
              <li>
                Under <strong>Certificates &amp; secrets</strong>, create a client secret. Note its
                expiry date and copy the <em>value</em> (it is shown once).
              </li>
              <li>
                Copy the <strong>Application (client) ID</strong> and the{" "}
                <strong>Directory (tenant) ID</strong> from the overview.
              </li>
            </ol>
            <p className="rounded-md border bg-muted/40 p-3 text-xs text-muted-foreground">
              Do not add permissions that allow changes, such as names with ReadWrite. CloudLedger
              refuses an application when it finds one. If the permissions cannot be checked, the
              connection says &quot;Not checked&quot; instead of read-only.
            </p>
            <div className="flex justify-between">
              <Button type="button" variant="ghost" onClick={() => setStep("scope")}>
                <ArrowLeft aria-hidden /> Back
              </Button>
              <Button type="button" onClick={() => setStep("credentials")}>
                Enter credentials <ArrowRight aria-hidden />
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {step === "credentials" && (
        <Card className="max-w-2xl">
          <CardHeader>
            <div>
              <CardTitle>Connected application</CardTitle>
              <CardDescription>
                CloudLedger signs in once to check the tenant, the permissions and each list, then
                encrypts the secret (AES-256-GCM). It is never shown again.
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent>
            <CredentialForm className="grid gap-4" onSubmit={review}>
              <fieldset disabled={pending} className="grid gap-4">
                {!chosen && (
                  <Controller
                    control={form.control}
                    name="clientId"
                    render={({ field }) => (
                      <ClientField
                        id="g-client"
                        value={field.value}
                        onChange={(id) => {
                          // A tenant ID suggested for one client is not carried to another one.
                          if (id !== field.value && fromSuggestion) form.setValue("tenantId", "");
                          field.onChange(id);
                        }}
                        error={err.clientId?.message}
                      />
                    )}
                  />
                )}
                <KnownDirectories
                  connected={connected}
                  suggested={suggested}
                  checked={!!clientId && checked}
                  kindOf={kindOf}
                  current={same}
                  onUse={(id) =>
                    form.setValue("tenantId", id, { shouldValidate: form.formState.isSubmitted })
                  }
                />
                <FormField
                  label="Connection name"
                  htmlFor="g-name"
                  error={err.displayName?.message}
                  hint="For example “Contoso Entra ID”. It tells this directory apart from others."
                >
                  <Input id="g-name" {...text("displayName")} aria-invalid={!!err.displayName} />
                </FormField>
                <FormField
                  label="Directory (tenant) ID"
                  htmlFor="g-tenant"
                  error={err.tenantId?.message}
                  hint="Of the directory to read. It can differ from the tenant of Azure."
                >
                  <Input
                    id="g-tenant"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="00000000-0000-0000-0000-000000000000"
                    className="font-mono"
                    {...text("tenantId")}
                    aria-invalid={!!err.tenantId}
                  />
                </FormField>
                <FormField
                  label="Application (client) ID"
                  htmlFor="g-app"
                  error={err.applicationId?.message}
                  hint="Of the new application, not the one used for Azure."
                >
                  <Input
                    id="g-app"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="00000000-0000-0000-0000-000000000000"
                    className="font-mono"
                    {...text("applicationId")}
                    aria-invalid={!!err.applicationId}
                  />
                </FormField>
                <FormField
                  label="Client secret value"
                  htmlFor="g-secret"
                  error={err.clientSecret?.message}
                >
                  <Input
                    id="g-secret"
                    type="password"
                    autoComplete="new-password"
                    spellCheck={false}
                    {...text("clientSecret")}
                    aria-invalid={!!err.clientSecret}
                  />
                </FormField>
                <FormField
                  label="Secret expires on (optional)"
                  htmlFor="g-expiry"
                  error={err.secretExpiresOn?.message}
                  hint="CloudLedger announces the end date before it is reached."
                >
                  <Input id="g-expiry" type="date" {...form.register("secretExpiresOn")} />
                </FormField>
                <Controller
                  control={form.control}
                  name="wholeTenant"
                  render={({ field }) => (
                    <ConfirmCheckbox
                      id="g-whole"
                      checked={field.value === true}
                      onChange={(v) => field.onChange(v ? true : undefined)}
                      error={err.wholeTenant?.message}
                    >
                      The whole tenant may be read, and shown to members who can see this client
                    </ConfirmCheckbox>
                  )}
                />
              </fieldset>
              <div className="flex justify-between">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setStep("prepare")}
                  disabled={pending}
                >
                  <ArrowLeft aria-hidden /> Back
                </Button>
                <Button type="submit" disabled={pending || !clients.data?.length}>
                  Continue to review <ArrowRight aria-hidden />
                </Button>
              </div>
            </CredentialForm>
          </CardContent>
        </Card>
      )}

      {step === "confirm" && (
        <Card className="max-w-2xl">
          <CardHeader>
            <div>
              <CardTitle ref={reviewTitle} tabIndex={-1} className="outline-none">
                Review
              </CardTitle>
              <CardDescription>
                Nothing was sent to Microsoft or saved yet. CloudLedger then signs in, checks the
                permissions and each list with small requests, stores the encrypted secret and
                queues the first read.
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent className="grid gap-4 text-sm">
            <ReviewRows
              rows={[
                ["Client", clients.data?.find((c) => c.id === clientId)?.name ?? "Client"],
                ["Connection name", form.getValues("displayName")],
                ["Directory (tenant) ID", <Mono key="t">{form.getValues("tenantId")}</Mono>],
                [
                  "What Azure says about this directory",
                  known
                    ? `${known.kind === "azure" ? "Tenant of the Azure connection" : DIRECTORY_KIND_LABEL[known.kind]}: ${known.name}`
                    : "Nothing. The check shows whether Microsoft knows this tenant ID.",
                ],
                ["Application (client) ID", <Mono key="a">{form.getValues("applicationId")}</Mono>],
                [
                  "Client secret",
                  form.getValues("secretExpiresOn")
                    ? `Entered, not shown. Expires on ${form.getValues("secretExpiresOn")}`
                    : "Entered, not shown. No end date given",
                ],
                [
                  "What is read",
                  "Users, groups, app registrations and enterprise applications of the whole tenant",
                ],
                ["Azure", "Not affected. This connection gives no access to a subscription"],
              ]}
            />
            {warnings.length > 0 && (
              <div role="alert" className="grid gap-2">
                <h3 className="font-medium">Confirm this tenant</h3>
                <WarningList warnings={warnings} />
              </div>
            )}
            <div className="flex flex-wrap justify-between gap-2">
              <Button
                type="button"
                variant="ghost"
                onClick={() => setStep("credentials")}
                disabled={pending}
              >
                <ArrowLeft aria-hidden /> Back
              </Button>
              <Button
                type="button"
                disabled={pending}
                onClick={() => {
                  form.setValue(
                    "confirmed",
                    warnings.map((w) => w.code),
                  );
                  void submit();
                }}
              >
                {pending
                  ? "Checking access…"
                  : warnings.length > 0
                    ? "Confirm and connect"
                    : "Connect and start the first read"}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {step === "done" && result && (
        <Card className="max-w-2xl">
          <CardHeader>
            <div>
              <CardTitle className="flex items-center gap-2">
                <CheckCircle2 aria-hidden className="size-5 text-success" /> Connected
              </CardTitle>
              <CardDescription>
                {result.syncQueued
                  ? "The first read is queued. Until it finishes, Identity shows no counts."
                  : "Select Sync now on the connections page to start the first read."}
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent className="grid gap-5 text-sm">
            <AccessHealthView
              service="Microsoft Graph"
              health={graphSourcesHealth(result.sources, result.permissions)}
            />
            <section aria-labelledby="graph-check-title" className="grid gap-2">
              <h3 id="graph-check-title" className="font-medium">
                Access per list
              </h3>
              <p className="text-xs text-muted-foreground">
                Checked with one small request per list. A missing permission does not affect the
                other lists or Azure.
              </p>
              <GraphCheckList capabilities={result.sources} />
            </section>
            <PermissionCheckView check={result.permissions} />
            <div>
              <Button
                onClick={() => router.push(`/app/connections?connection=${result.connectionId}`)}
              >
                View connection
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
    </>
  );
}

/** What is known about the chosen client's directories, next to the field for the tenant ID. */
function KnownDirectories({
  connected,
  suggested,
  checked,
  kindOf,
  current,
  onUse,
}: {
  connected: readonly GraphConnection[];
  suggested: readonly FoundDirectory[];
  /** Azure's inventory was looked at for this client. */
  checked: boolean;
  kindOf: (c: GraphConnection) => DirectoryKind | null;
  current: string | null;
  onUse: (tenantId: string) => void;
}) {
  if (!connected.length && !suggested.length && !checked) return null;
  return (
    <section
      aria-label="Directories of this client"
      className="grid gap-3 rounded-md border bg-muted/40 p-3 text-xs"
    >
      {connected.length > 0 && (
        <div className="grid gap-1">
          <h3 className="font-medium">Already connected</h3>
          <ul className="grid gap-1 text-muted-foreground">
            {connected.map((c) => (
              <li key={c.id}>
                <span className="wrap-anywhere text-foreground">{c.displayName}</span> ·{" "}
                <DirectoryIdentity connection={c} kind={kindOf(c)} />
                <AccessHealthLine service="Microsoft Graph" health={graphHealth(c)} />
              </li>
            ))}
          </ul>
        </div>
      )}
      {!suggested.length && checked && (
        <p className="text-muted-foreground">
          No further directory was found in the Azure inventory. {DISCOVERY_LIMIT}
        </p>
      )}
      {suggested.length > 0 && (
        <div className="grid gap-1">
          <h3 className="font-medium">Found in Azure, not connected</h3>
          <ul className="grid gap-2 text-muted-foreground">
            {suggested.map((d) => (
              <li key={d.tenantId} className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0">
                  <span className="wrap-anywhere text-foreground">{d.name}</span> ·{" "}
                  {DIRECTORY_KIND_LABEL[d.kind]} ·{" "}
                  <span className="font-mono break-all">{d.tenantId}</span>
                  <span className="block wrap-anywhere">Source: {foundSource(d)}</span>
                  <span className="block">Status: {foundStatus(d)}</span>
                </span>
                {d.tenantId === current ? (
                  <span className="font-medium text-foreground">Entered below</span>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    aria-label={`Use this tenant ID: ${d.name}`}
                    onClick={() => onUse(d.tenantId)}
                  >
                    Use this tenant ID
                  </Button>
                )}
              </li>
            ))}
          </ul>
          <p className="text-muted-foreground">{DISCOVERY_LIMIT}</p>
        </div>
      )}
    </section>
  );
}

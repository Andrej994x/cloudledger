"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  CheckCircle2,
  ExternalLink,
  KeyRound,
  ShieldCheck,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
import type { z } from "zod";
import { toast } from "sonner";
import { CredentialForm } from "@/components/shared/credential-form";
import { FormField } from "@/components/shared/form-field";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState, ErrorState, LoadingBlock } from "@/components/shared/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { TableScroll } from "@/components/ui/table";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useClients, useWorkspaceKey } from "@/lib/data/hooks";
import { useScope } from "@/lib/data/scope-context";
import { useCan, useWorkspace } from "@/lib/data/workspace-context";
import { azureSourcesHealth, type AccessHealth } from "@/lib/domain/access-health";
import { AZURE_ROLES, nonReadDisclosure } from "@/lib/domain/azure-roles";
import { withStepUp } from "@/lib/mfa/step-up";
import { AccessHealthView } from "./access-health";
import { CapabilityCheckList } from "./capability-status";
import { connectDirectoryPath } from "./connect-path";
import { ConnectionBasics } from "./setup-guide";
import { savedText, SubscriptionChoiceStep, type SavedChoice } from "./subscription-choice";
import {
  AZURE_CHECK_TEXT,
  ChosenClient,
  OptionCard,
  START_STEP,
  useChosenClient,
  WizardError,
  WizardSteps,
} from "./wizard-parts";
import { servicePrincipalSchema, type ServicePrincipalInput } from "@/lib/validation/connections";
import {
  connectServicePrincipal,
  startAzureConsent,
  type ConnectResult,
} from "@/server/connection-actions";

type Method = "service_principal" | "multi_tenant_consent";
type Step = "details" | "prepare" | "credentials" | "subscriptions" | "review" | "done";
type FormValues = z.output<typeof servicePrincipalSchema>;

const STEPS: { id: Step; label: string }[] = [
  { id: "details", label: "Sign-in method" },
  { id: "prepare", label: "Permissions" },
  { id: "credentials", label: "Credentials and check" },
  { id: "subscriptions", label: "Monitoring scope" },
  { id: "review", label: "Review" },
  { id: "done", label: "Synchronize" },
];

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

/** Roles the read-only service principal needs, with what each one unlocks. */
export const ROLES = [
  {
    role: AZURE_ROLES.reader.role,
    scope: "each subscription",
    unlocks: "Inventory, health, metrics, Advisor, activity log, Defender assessments",
    required: true,
    note: "Read-only (*/read).",
  },
  {
    role: AZURE_ROLES.costManagementReader.role,
    scope: "each subscription",
    unlocks: "Daily costs and budgets",
    required: false,
    note: `Only if cost data stays unavailable with Reader alone. ${nonReadDisclosure(AZURE_ROLES.costManagementReader)}`,
  },
] as const;

export function ConnectAzureWizard({
  initialClientId,
  thenDirectory = false,
  consentAvailable,
  consentError,
}: {
  initialClientId?: string;
  /** Azure is the first of two: a directory follows with its own App Registration. */
  thenDirectory?: boolean;
  consentAvailable: boolean;
  consentError?: string;
}) {
  const { organization } = useWorkspace();
  const can = useCan();
  const { clientId: scopedClient } = useScope();
  const clients = useClients();
  const chosen = useChosenClient(initialClientId);
  const router = useRouter();
  const qc = useQueryClient();
  const ns = useWorkspaceKey();
  const [step, setStep] = useState<Step>("details");
  const [method, setMethod] = useState<Method>("service_principal");
  const [result, setResult] = useState<Extract<ConnectResult, { ok: true }> | null>(null);
  const [saved, setSaved] = useState<SavedChoice | null>(null);
  const [serverError, setServerError] = useState<string | null>(
    consentError ? (CONSENT_ERRORS[consentError] ?? CONSENT_ERRORS.invalid!) : null,
  );
  const [health, setHealth] = useState<AccessHealth | null>(null);
  const [pending, startTransition] = useTransition();

  const form = useForm<ServicePrincipalInput, unknown, FormValues>({
    resolver: zodResolver(servicePrincipalSchema),
    mode: "onTouched",
    defaultValues: {
      clientId: initialClientId ?? scopedClient ?? "",
      displayName: "",
      tenantId: "",
      applicationId: "",
      clientSecret: "",
      secretExpiresOn: "",
    },
  });
  const err = form.formState.errors;
  const [resultClient] = useWatch({ control: form.control, name: ["clientId"] });
  // Steps validate with trigger() rather than submit, so re-check a field that already shows
  // an error on every change; otherwise a corrected value would keep its stale message.
  const reg = (name: keyof ServicePrincipalInput) =>
    form.register(name, {
      onChange: () => {
        if (form.formState.errors[name]) void form.trigger(name);
      },
    });

  if (organization.isDemo)
    return (
      <>
        <PageHeader title="Connect Azure" />
        <EmptyState
          icon={Building2}
          title="Not available in a demo workspace"
          description="Demo workspaces only hold synthetic data. Create a real organization to connect an Azure tenant."
          action={
            <Button asChild size="sm" variant="outline">
              <Link href="/onboarding">Create an organization</Link>
            </Button>
          }
        />
      </>
    );
  if (!can("connections.manage"))
    return (
      <>
        <PageHeader title="Connect Azure" />
        <EmptyState
          icon={ShieldCheck}
          title="You cannot connect cloud accounts"
          description="Ask an owner or administrator to connect the tenant or to change your role."
        />
      </>
    );

  const next = async () => {
    setServerError(null);
    if (step === "details") {
      if (!(await form.trigger(["clientId", "displayName"]))) return;
      // A client from the address that the reader does not see is not carried on unseen.
      if (!clients.data?.some((c) => c.id === form.getValues("clientId")))
        form.setError("clientId", { message: "Choose a client" });
      else setStep("prepare");
    } else if (step === "prepare") {
      if (method === "service_principal") setStep("credentials");
      else
        startTransition(async () => {
          const res = await withStepUp(() =>
            startAzureConsent({
              clientId: form.getValues("clientId"),
              displayName: form.getValues("displayName"),
              thenDirectory,
            }),
          );
          if (!res.ok) setServerError(res.error);
          else window.location.assign(res.url);
        });
    }
  };

  const submit = form.handleSubmit((values) => {
    setServerError(null);
    startTransition(async () => {
      const res = await withStepUp(() => connectServicePrincipal(values));
      if (!res.ok) {
        setServerError(res.error);
        setHealth(res.health ?? null);
        if (res.field && res.field in values)
          form.setError(res.field as keyof FormValues, { message: res.error });
        return;
      }
      // The secret is not kept in browser memory after a successful connection.
      form.resetField("clientSecret");
      setResult(res);
      setStep("subscriptions");
      await Promise.all(
        ["connections", "sync-jobs", "sync-states", "subscriptions"].map((k) =>
          qc.invalidateQueries({ queryKey: [...ns, k] }),
        ),
      );
      toast.success("Azure connected");
    });
  });

  return (
    <>
      <PageHeader
        title="Connect Azure"
        description="Read-only access to a client's Azure tenant. CloudLedger never creates, changes or deletes cloud resources."
        actions={
          <Button asChild size="sm" variant="ghost">
            <Link href="/app/connections">
              <ArrowLeft aria-hidden /> Connections
            </Link>
          </Button>
        }
      />
      {chosen && <ChosenClient client={chosen} see={thenDirectory ? "both" : "azure"} />}
      {thenDirectory && (
        <p className="mb-4 text-sm text-muted-foreground">
          Part 1 of 2: Azure. The directory follows with its own App Registration.
        </p>
      )}
      <WizardSteps steps={chosen ? [START_STEP, ...STEPS] : STEPS} current={step} />
      <WizardError health={health && { azure: health }}>{serverError}</WizardError>

      {step === "details" && (
        <Card className="max-w-2xl">
          <CardHeader>
            <div>
              <CardTitle>
                {chosen ? "How to connect Azure" : "Which client is this tenant for?"}
              </CardTitle>
              <CardDescription>
                Data from this connection is only visible to people with access to the client.
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent className="grid gap-4">
            {chosen ? null : clients.isLoading ? (
              <LoadingBlock rows={2} />
            ) : clients.error && !clients.data ? (
              <ErrorState error={clients.error} onRetry={() => void clients.refetch()} />
            ) : !clients.data?.length ? (
              <p className="text-sm text-muted-foreground">
                Create a client first on the{" "}
                <Link className="underline" href="/app/clients">
                  Clients
                </Link>{" "}
                page.
              </p>
            ) : (
              <FormField label="Client" htmlFor="w-client" error={err.clientId?.message}>
                <Controller
                  control={form.control}
                  name="clientId"
                  render={({ field }) => (
                    <Select
                      value={field.value}
                      onValueChange={(v) => {
                        field.onChange(v);
                        if (err.clientId) void form.trigger("clientId");
                      }}
                    >
                      <SelectTrigger id="w-client" className="w-full" aria-invalid={!!err.clientId}>
                        <SelectValue placeholder="Choose a client" />
                      </SelectTrigger>
                      <SelectContent>
                        {clients.data.map((c) => (
                          <SelectItem key={c.id} value={c.id}>
                            {c.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                />
              </FormField>
            )}
            <FormField
              label="Connection name"
              htmlFor="w-name"
              error={err.displayName?.message}
              hint="For example “Contoso production tenant”."
            >
              <Input id="w-name" {...reg("displayName")} aria-invalid={!!err.displayName} />
            </FormField>
            <fieldset className="grid gap-2">
              <legend className="mb-1 text-sm font-medium">How should CloudLedger sign in?</legend>
              <OptionCard
                name="method"
                checked={method === "service_principal"}
                onSelect={() => setMethod("service_principal")}
                icon={KeyRound}
                title="Service principal"
                description="You create an app registration in the client's tenant and give CloudLedger its client secret. Works everywhere."
              />
              <OptionCard
                name="method"
                checked={method === "multi_tenant_consent"}
                onSelect={() => setMethod("multi_tenant_consent")}
                disabled={!consentAvailable}
                icon={ShieldCheck}
                title="Administrator consent"
                description={
                  consentAvailable
                    ? "A tenant administrator approves CloudLedger's application. No secret leaves the client's tenant."
                    : "Not configured on this server (requires a multi-tenant application registration)."
                }
              />
            </fieldset>
            <div className="flex justify-end">
              <Button type="button" onClick={() => void next()} disabled={!clients.data?.length}>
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
              <CardTitle>
                {method === "service_principal"
                  ? "Create a read-only service principal"
                  : "Grant administrator consent"}
              </CardTitle>
              <CardDescription>
                Do this in the client&apos;s Azure tenant. Only read roles are needed.
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent className="grid gap-5 text-sm">
            {method === "service_principal" && <ConnectionBasics model="two" service="azure" />}
            {method === "service_principal" ? (
              <ol className="grid list-decimal gap-2 pl-5">
                <li>
                  In Microsoft Entra ID, open <strong>App registrations → New registration</strong>.
                  Name it e.g. <code>CloudLedger-Reader</code>; single tenant; no redirect URI.
                </li>
                <li>
                  Copy the <strong>Directory (tenant) ID</strong> and{" "}
                  <strong>Application (client) ID</strong> from its overview.
                </li>
                <li>
                  Under <strong>Certificates &amp; secrets</strong>, create a client secret. Note
                  its expiry date and copy the <em>value</em> (it is shown once).
                </li>
                <li>
                  On each subscription to monitor, open <strong>Access control (IAM)</strong> and
                  assign the roles below to the application.
                </li>
              </ol>
            ) : (
              <ol className="grid list-decimal gap-2 pl-5">
                <li>
                  Continue to Microsoft and sign in with a work account of the client&apos;s tenant
                  that can read the subscriptions to monitor. CloudLedger verifies this sign-in and
                  takes the tenant from it.
                </li>
                <li>
                  As a <strong>Global</strong> or <strong>Privileged Role Administrator</strong>,
                  review and accept the requested permission (read Azure Resource Manager).
                </li>
                <li>
                  Then assign CloudLedger&apos;s enterprise application the roles below on each
                  subscription to monitor. Until then the connection stays pending.{" "}
                  {AZURE_CHECK_TEXT}
                </li>
              </ol>
            )}
            <TableScroll>
              <table className="w-full text-left text-sm">
                <thead className="text-xs text-muted-foreground">
                  <tr>
                    <th className="py-1 pr-4 font-medium">Role</th>
                    <th className="py-1 pr-4 font-medium">Scope</th>
                    <th className="py-1 font-medium">Unlocks</th>
                  </tr>
                </thead>
                <tbody>
                  {ROLES.map((r) => (
                    <tr key={r.role} className="border-t">
                      <td className="py-2 pr-4 font-medium">
                        {r.role}{" "}
                        <Badge variant={r.required ? "default" : "muted"}>
                          {r.required ? "Required" : "Optional"}
                        </Badge>
                      </td>
                      <td className="py-2 pr-4">{r.scope}</td>
                      <td className="py-2">
                        {r.unlocks}
                        <span className="mt-0.5 block text-xs text-muted-foreground">{r.note}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
            <p className="rounded-md border bg-muted/40 p-3 text-xs text-muted-foreground">
              Never assign Contributor or Owner. CloudLedger only sends read requests and refuses
              any write operation in code; least-privilege roles make that guarantee independent of
              CloudLedger. Monitoring Reader and Security Reader are not needed: Reader already
              covers metrics and Defender assessments, and both roles include non-read actions.
            </p>
            <div className="flex justify-between">
              <Button type="button" variant="ghost" onClick={() => setStep("details")}>
                <ArrowLeft aria-hidden /> Back
              </Button>
              <Button type="button" onClick={() => void next()} disabled={pending}>
                {method === "service_principal" ? (
                  <>
                    Enter credentials <ArrowRight aria-hidden />
                  </>
                ) : pending ? (
                  "Preparing…"
                ) : (
                  <>
                    Continue to Microsoft <ExternalLink aria-hidden />
                  </>
                )}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {step === "credentials" && (
        <Card className="max-w-2xl">
          <CardHeader>
            <div>
              <CardTitle>Service principal credentials</CardTitle>
              <CardDescription>
                CloudLedger signs in once to verify access, then encrypts the secret (AES-256-GCM).
                It is never shown again. {AZURE_CHECK_TEXT}
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent>
            <CredentialForm className="grid gap-4" onSubmit={submit}>
              <fieldset disabled={pending} className="grid gap-4">
                <FormField
                  label="Directory (tenant) ID"
                  htmlFor="w-tenant"
                  error={err.tenantId?.message}
                >
                  <Input
                    id="w-tenant"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="00000000-0000-0000-0000-000000000000"
                    className="font-mono"
                    {...reg("tenantId")}
                    aria-invalid={!!err.tenantId}
                  />
                </FormField>
                <FormField
                  label="Application (client) ID"
                  htmlFor="w-app"
                  error={err.applicationId?.message}
                >
                  <Input
                    id="w-app"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="00000000-0000-0000-0000-000000000000"
                    className="font-mono"
                    {...reg("applicationId")}
                    aria-invalid={!!err.applicationId}
                  />
                </FormField>
                <FormField
                  label="Client secret value"
                  htmlFor="w-secret"
                  error={err.clientSecret?.message}
                >
                  <Input
                    id="w-secret"
                    type="password"
                    autoComplete="new-password"
                    spellCheck={false}
                    {...reg("clientSecret")}
                    aria-invalid={!!err.clientSecret}
                  />
                </FormField>
                <FormField
                  label="Secret expires on (optional)"
                  htmlFor="w-expiry"
                  error={err.secretExpiresOn?.message}
                  hint="CloudLedger warns before the secret expires."
                >
                  <Input id="w-expiry" type="date" {...reg("secretExpiresOn")} />
                </FormField>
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
                <Button type="submit" disabled={pending}>
                  {pending ? "Verifying access…" : "Verify and connect"}
                </Button>
              </div>
            </CredentialForm>
          </CardContent>
        </Card>
      )}

      {(step === "subscriptions" || step === "review") && result && (
        <Card className="max-w-3xl">
          <CardHeader>
            <div>
              <CardTitle className="flex items-center gap-2">
                <CheckCircle2 aria-hidden className="size-5 text-success" /> Azure is connected
              </CardTitle>
              <CardDescription>
                The credential is stored. No data of a subscription is collected before you choose
                which ones to monitor.
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent className="grid gap-6 text-sm">
            <SubscriptionChoiceStep
              connectionId={result.connectionId}
              clientId={resultClient}
              review={{
                client: clients.data?.find((c) => c.id === resultClient)?.name ?? "Client",
                graph: thenDirectory
                  ? "Follows as part 2, with its own App Registration"
                  : "Not part of this connection",
              }}
              onStage={(s) => setStep(s === "review" ? "review" : "subscriptions")}
              onSaved={(s) => {
                setSaved(s);
                setStep("done");
              }}
            />
            <AccessHealthView
              service="Azure"
              health={azureSourcesHealth(result.capabilities, result.subscriptions.length)}
            />
            {step === "subscriptions" && result.capabilities && (
              <details>
                <summary className="cursor-pointer font-medium">Access per source</summary>
                <div className="mt-2 grid gap-2">
                  <p className="text-xs text-muted-foreground">
                    The check read a sample of at most three subscriptions and kept only whether
                    each source is allowed. A missing permission does not block the connection: the
                    affected data is shown as unavailable until the role is assigned. Resource Graph
                    only returns what the application may read.
                  </p>
                  <CapabilityCheckList capabilities={result.capabilities} />
                </div>
              </details>
            )}
            {step === "subscriptions" && (
              <div className="flex flex-wrap justify-end gap-2 border-t pt-4">
                <Button variant="ghost" onClick={() => setStep("done")}>
                  Choose later
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {step === "done" && result && (
        <Card className="max-w-2xl">
          <CardHeader>
            <div>
              <CardTitle className="flex items-center gap-2">
                <CheckCircle2 aria-hidden className="size-5 text-success" /> Azure is connected
              </CardTitle>
              <CardDescription>
                {saved
                  ? savedText(saved)
                  : "No subscription is chosen, so no data is collected yet. The choice waits on the connection."}
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2 text-sm">
            {thenDirectory && (
              <Button asChild>
                <Link href={`/app${connectDirectoryPath(resultClient)}`}>
                  Continue with the directory <ArrowRight aria-hidden />
                </Link>
              </Button>
            )}
            <Button
              variant={thenDirectory ? "outline" : "default"}
              onClick={() => router.push(`/app/connections?connection=${result.connectionId}`)}
            >
              View connection
            </Button>
          </CardContent>
        </Card>
      )}
    </>
  );
}

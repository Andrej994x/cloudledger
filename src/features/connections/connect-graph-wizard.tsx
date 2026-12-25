"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, Building2, CheckCircle2, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Controller, useForm } from "react-hook-form";
import { toast } from "sonner";
import type { z } from "zod";
import { CredentialForm } from "@/components/shared/credential-form";
import { FormField } from "@/components/shared/form-field";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useClients, useWorkspaceKey } from "@/lib/data/hooks";
import { useScope } from "@/lib/data/scope-context";
import { useCan, useWorkspace } from "@/lib/data/workspace-context";
import { graphSourcesHealth, type AccessHealth } from "@/lib/domain/access-health";
import { CONSENT_ROLES } from "@/lib/domain/directory";
import { withStepUp } from "@/lib/mfa/step-up";
import { graphConnectionSchema, type GraphConnectionInput } from "@/lib/validation/connections";
import { connectMicrosoftGraph, type GraphConnectResult } from "@/server/graph-connection-actions";
import type { GraphWarning } from "@/server/graph-warnings";
import { AccessHealthView } from "./access-health";
import { GraphCheckList, PermissionCheckView } from "./graph-status";
import { ConnectionBasics, SetupGuide } from "./setup-guide";
import {
  ClientField,
  ConfirmCheckbox,
  GraphPermissionNames,
  PermissionTable,
  WarningList,
  WholeTenantNote,
  WizardError,
  WizardSteps,
} from "./wizard-parts";

type Step = "scope" | "prepare" | "credentials" | "confirm" | "done";
type FormValues = z.output<typeof graphConnectionSchema>;

const STEPS: { id: Step; label: string }[] = [
  { id: "scope", label: "What is read" },
  { id: "prepare", label: "Prepare Microsoft Entra" },
  { id: "credentials", label: "Connect" },
  { id: "confirm", label: "Confirm" },
  { id: "done", label: "Result" },
];

/** Connect Microsoft Entra ID through the customer's own application (phase 1, plan 6.1). */
export function ConnectGraphWizard() {
  const { organization } = useWorkspace();
  const can = useCan();
  const { clientId: scopedClient } = useScope();
  const clients = useClients();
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
      clientId: scopedClient ?? "",
      displayName: "",
      tenantId: "",
      applicationId: "",
      clientSecret: "",
      secretExpiresOn: "",
      confirmed: [],
    },
  });
  const err = form.formState.errors;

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

  const submit = form.handleSubmit((values) => {
    setServerError(null);
    startTransition(async () => {
      const res = await withStepUp(() => connectMicrosoftGraph(values));
      if (!res.ok) {
        if (res.confirm) {
          setWarnings(res.confirm);
          setStep("confirm");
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
        title="Connect Microsoft Graph"
        description="Optional. Reads users, groups and applications of one Microsoft Entra tenant. CloudLedger only reads and never changes anything there."
        actions={
          <Button asChild size="sm" variant="ghost">
            <Link href="/app/connections">
              <ArrowLeft aria-hidden /> Connections
            </Link>
          </Button>
        }
      />
      <WizardSteps steps={STEPS} current={step} />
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
            <ConnectionBasics model="two" service="graph" />
            <PermissionTable />
            <WholeTenantNote />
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
                In the client&apos;s tenant, in the Microsoft Entra admin center. Do not use the
                application of the Azure connection.
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent className="grid gap-5 text-sm">
            <div>
              <SetupGuide model="two" service="graph" />
            </div>
            <ol className="grid list-decimal gap-2 pl-5">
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
            <CredentialForm
              className="grid gap-4"
              onSubmit={(e) => {
                // A confirmation belongs to the tenant and client it was given for.
                form.setValue("confirmed", []);
                return submit(e);
              }}
            >
              <fieldset disabled={pending} className="grid gap-4">
                <Controller
                  control={form.control}
                  name="clientId"
                  render={({ field }) => (
                    <ClientField
                      id="g-client"
                      value={field.value}
                      onChange={field.onChange}
                      error={err.clientId?.message}
                    />
                  )}
                />
                <FormField
                  label="Connection name"
                  htmlFor="g-name"
                  error={err.displayName?.message}
                  hint="For example “Contoso Entra ID”."
                >
                  <Input id="g-name" {...text("displayName")} aria-invalid={!!err.displayName} />
                </FormField>
                <FormField
                  label="Directory (tenant) ID"
                  htmlFor="g-tenant"
                  error={err.tenantId?.message}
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
                  {pending ? "Checking access…" : "Check and connect"}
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
              <CardTitle>Confirm this tenant</CardTitle>
              <CardDescription>
                Nothing was sent to Microsoft or saved yet. Tenant{" "}
                <span className="font-mono text-xs break-all">{form.getValues("tenantId")}</span>
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent className="grid gap-4 text-sm">
            <WarningList warnings={warnings} />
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
                {pending ? "Checking access…" : "Confirm and connect"}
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

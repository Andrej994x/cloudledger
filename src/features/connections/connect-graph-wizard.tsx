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
import { EmptyState, LoadingBlock } from "@/components/shared/states";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { TableScroll } from "@/components/ui/table";
import { useClients, useWorkspaceKey } from "@/lib/data/hooks";
import { useScope } from "@/lib/data/scope-context";
import { useCan, useWorkspace } from "@/lib/data/workspace-context";
import { CONSENT_ROLES } from "@/lib/domain/directory";
import { withStepUp } from "@/lib/mfa/step-up";
import { cn } from "@/lib/utils";
import { graphConnectionSchema, type GraphConnectionInput } from "@/lib/validation/connections";
import {
  connectMicrosoftGraph,
  type GraphConnectResult,
  type GraphWarning,
} from "@/server/graph-connection-actions";
import { GraphCheckList, PermissionCheckView } from "./graph-status";

type Step = "scope" | "prepare" | "credentials" | "confirm" | "done";
type FormValues = z.output<typeof graphConnectionSchema>;

const STEPS: { id: Step; label: string }[] = [
  { id: "scope", label: "What is read" },
  { id: "prepare", label: "Prepare Microsoft Entra" },
  { id: "credentials", label: "Connect" },
  { id: "confirm", label: "Confirm" },
  { id: "done", label: "Result" },
];

/** The three permissions of Graph Core and what each one opens in the tenant (plan 4.1). */
export const GRAPH_PERMISSIONS = [
  {
    permission: "User.ReadBasic.All",
    shows: "Name, user principal name and email address of every user",
    opens: "The basic profile of every user in the tenant, with email address and photo",
  },
  {
    permission: "Group.ReadBasic.All",
    shows: "Name, description, type and email address of every group",
    opens: "Basic properties of every group. No members and no content",
  },
  {
    permission: "Application.Read.All",
    shows:
      "App registrations and enterprise applications, with the names and dates of their secrets and certificates",
    opens: "Every application in the tenant with all its properties. Never a secret value",
  },
] as const;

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

  const stepIndex = STEPS.findIndex((s) => s.id === step);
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
      <ol className="mb-6 flex flex-wrap gap-2" aria-label="Progress">
        {STEPS.map((s, i) => (
          <li
            key={s.id}
            aria-current={s.id === step ? "step" : undefined}
            className={cn(
              "flex items-center gap-2 rounded-full border px-3 py-1 text-xs",
              i < stepIndex && "border-success/40 text-success",
              s.id === step && "border-primary bg-primary/5 font-medium text-primary",
              i > stepIndex && "text-muted-foreground",
            )}
          >
            <span className="tabular-nums">{i + 1}</span> {s.label}
          </li>
        ))}
      </ol>

      {serverError && (
        <p
          role="alert"
          className="mb-4 max-w-2xl rounded-md border border-danger/30 bg-danger/5 p-3 text-sm text-danger"
        >
          {serverError}
        </p>
      )}

      {step === "scope" && (
        <Card className="max-w-3xl">
          <CardHeader>
            <div>
              <CardTitle>What CloudLedger will read</CardTitle>
              <CardDescription>
                Separate from the Azure connection: another application, other permissions and
                another credential. Azure works without it.
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent className="grid gap-5 text-sm">
            <PermissionTable />
            <div className="rounded-md border border-warning/40 bg-warning-soft p-3">
              <p className="font-medium">This covers the whole tenant</p>
              <p className="text-muted-foreground">
                Microsoft does not divide the directory by subscription. If the tenant belongs to
                several clients, everyone who may see this client in CloudLedger will see the
                people, groups and applications of all of them.
              </p>
            </div>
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
            <ol className="grid list-decimal gap-2 pl-5">
              <li>
                Open <strong>App registrations → New registration</strong>. Name it for example{" "}
                <code>CloudLedger-Graph-Reader</code>; accounts in this organizational directory
                only; no redirect URI.
              </li>
              <li>
                Under <strong>API permissions → Add a permission → Microsoft Graph</strong>, choose{" "}
                <strong>Application permissions</strong> (not delegated) and add{" "}
                {GRAPH_PERMISSIONS.map((p, i) => (
                  <span key={p.permission}>
                    {i > 0 && (i === GRAPH_PERMISSIONS.length - 1 ? " and " : ", ")}
                    <code>{p.permission}</code>
                  </span>
                ))}
                .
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
                {clients.isLoading ? (
                  <LoadingBlock rows={1} />
                ) : !clients.data?.length ? (
                  <p className="text-sm text-muted-foreground">
                    Create a client first on the{" "}
                    <Link className="underline" href="/app/clients">
                      Clients
                    </Link>{" "}
                    page.
                  </p>
                ) : (
                  <FormField label="Client" htmlFor="g-client" error={err.clientId?.message}>
                    <Controller
                      control={form.control}
                      name="clientId"
                      render={({ field }) => (
                        <Select value={field.value} onValueChange={field.onChange}>
                          <SelectTrigger
                            id="g-client"
                            className="w-full"
                            aria-invalid={!!err.clientId}
                          >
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
                    <div className="grid gap-1">
                      <div className="flex items-start gap-2 pointer-coarse:min-h-10">
                        <Checkbox
                          id="g-whole"
                          className="mt-0.5"
                          checked={field.value === true}
                          onCheckedChange={(v) => field.onChange(v === true ? true : undefined)}
                          aria-invalid={!!err.wholeTenant}
                          aria-describedby={err.wholeTenant ? "g-whole-error" : undefined}
                        />
                        <label htmlFor="g-whole" className="text-sm">
                          The whole tenant may be read, and shown to members who can see this client
                        </label>
                      </div>
                      {err.wholeTenant && (
                        <p id="g-whole-error" className="text-xs text-danger">
                          {err.wholeTenant.message}
                        </p>
                      )}
                    </div>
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
            <ul className="grid gap-3">
              {warnings.map((w) => (
                <li
                  key={w.code}
                  className="rounded-md border border-warning/40 bg-warning-soft p-3"
                >
                  {w.text}
                </li>
              ))}
            </ul>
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

function PermissionTable() {
  return (
    <TableScroll>
      <table className="w-full text-left text-sm">
        <caption className="sr-only">Microsoft Graph application permissions</caption>
        <thead className="text-xs text-muted-foreground">
          <tr>
            <th className="py-1 pr-4 font-medium">Permission</th>
            <th className="py-1 pr-4 font-medium">CloudLedger shows</th>
            <th className="py-1 font-medium">The permission opens</th>
          </tr>
        </thead>
        <tbody>
          {GRAPH_PERMISSIONS.map((p) => (
            <tr key={p.permission} className="border-t align-top">
              <td className="py-2 pr-4 font-mono text-xs">{p.permission}</td>
              <td className="min-w-48 py-2 pr-4">{p.shows}</td>
              <td className="min-w-48 py-2 text-muted-foreground">{p.opens}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableScroll>
  );
}

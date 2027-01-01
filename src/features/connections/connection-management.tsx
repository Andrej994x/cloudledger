"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import { Ban, KeyRound, Trash2 } from "lucide-react";
import Link from "next/link";
import { useState, useTransition } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import type { z } from "zod";
import { CredentialForm } from "@/components/shared/credential-form";
import { FormField } from "@/components/shared/form-field";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { connectionLabel } from "@/lib/domain/connection-name";
import { useWorkspaceKey } from "@/lib/data/hooks";
import { useHref } from "@/lib/data/workspace-context";
import type { AccessHealth } from "@/lib/domain/access-health";
import type { Connection, GraphConnection } from "@/lib/domain/types";
import { withStepUp } from "@/lib/mfa/step-up";
import { replaceSecretSchema, type ReplaceSecretInput } from "@/lib/validation/connections";
import {
  deleteConnection,
  replaceConnectionSecret,
  revokeConnectionCredential,
  type ConnectResult,
} from "@/server/connection-actions";
import { replaceGraphSecret, type GraphConnectResult } from "@/server/graph-connection-actions";
import { replaceSharedSecret, type SharedReplaceResult } from "@/server/shared-application-actions";
import { AccessHealthView } from "./access-health";
import { sharedWizardPath } from "./connect-path";
import { WizardError, type ServiceHealth } from "./wizard-parts";

type Values = z.output<typeof replaceSecretSchema>;

const TEXT = {
  azure: {
    replace:
      "CloudLedger verifies the new secret before replacing the stored one. Delete the old secret in Azure afterwards.",
    revokeButton: "Revoke credential",
    revokeTitle: "Revoke the stored credential?",
    revoke:
      "The encrypted secret is destroyed and synchronization stops. Data already synced is kept. Provide a new secret to resume.",
    revokeAction: "Revoke",
    revoked: "Credential revoked",
    remove:
      "CloudLedger deletes this connection, its credential and all data synced through it (inventory, costs, findings). Nothing changes in Azure. This cannot be undone.",
  },
  microsoft_graph: {
    replace:
      "CloudLedger tests the new secret against the same tenant and application before it replaces the stored one. Stored data continues. Delete the old secret in Microsoft Entra afterwards.",
    revokeButton: "Disconnect",
    revokeTitle: "Disconnect Microsoft Graph?",
    revoke:
      "The stored credential is destroyed and reading stops at once. Data already read is kept for 30 days and marked as disconnected, then deleted. The Azure connection is not affected. The application and its admin consent stay in the customer's tenant: to remove them, delete the application in Microsoft Entra under App registrations.",
    revokeAction: "Disconnect",
    revoked: "Microsoft Graph disconnected",
    remove:
      "CloudLedger deletes this connection, its credential and all users, groups and applications read through it. The Azure connection is not affected. The application and its admin consent stay in the customer's tenant: to remove them, delete the application in Microsoft Entra under App registrations. This cannot be undone.",
  },
} as const;

/**
 * One application for both services (GR-11): what changes in CloudLedger, and what stays in
 * Microsoft Entra because the application goes on serving the other service.
 */
const SHARED_TEXT = {
  azure: {
    revokeButton: "Disconnect Azure",
    revokeTitle: "Disconnect Azure?",
    revokeHere:
      "CloudLedger deletes the copy of the secret that Azure uses and stops synchronizing Azure. Data already synced is kept. Microsoft Graph continues with the same application.",
    remove:
      "CloudLedger deletes this connection, its copy of the secret and all data synced through it (inventory, costs, findings). Microsoft Graph continues with the same application. This cannot be undone.",
    there:
      "Nothing changes there. The application, its secret and its Azure role assignments stay, so the secret that CloudLedger keeps for Microsoft Graph could still read the subscriptions. To end that, remove the application's role assignments on each subscription: Access control (IAM) → Role assignments → Remove.",
    keep: "Do not delete the application or its secret: Microsoft Graph would stop.",
    revoked: "Azure disconnected",
  },
  microsoft_graph: {
    revokeButton: "Disconnect Microsoft Graph",
    revokeTitle: "Disconnect Microsoft Graph?",
    revokeHere:
      "CloudLedger deletes the copy of the secret that Microsoft Graph uses and stops reading the directory at once. Data already read is kept for 30 days and marked as disconnected, then deleted. Azure continues with the same application.",
    remove:
      "CloudLedger deletes this connection, its copy of the secret and all users, groups and applications read through it. Azure continues with the same application. This cannot be undone.",
    there:
      "Nothing changes there. The application, its secret and the admin consent for Microsoft Graph stay, so the secret that CloudLedger keeps for Azure could still open the directory. To end that, an administrator revokes the consent: Enterprise apps → the application → Permissions → Admin consent → Revoke permission.",
    keep: "Do not delete the application or its secret: Azure would stop.",
    revoked: "Microsoft Graph disconnected",
  },
} as const;
const SHARED_REPLACE =
  "This application serves Azure and Microsoft Graph, so the secret is replaced for both connections or for neither. Create the new secret in Microsoft Entra first and keep the old one: delete it only after both connections have synchronized with the new one.";

type Refused = Extract<ConnectResult | GraphConnectResult | SharedReplaceResult, { ok: false }>;
/** The answer of each service to a secret; the separate connections have only their own. */
function refusedServices(
  res: Refused,
  provider: "azure" | "microsoft_graph",
): ServiceHealth | null {
  if (!("health" in res) || !res.health) return null;
  if (!("state" in res.health)) return res.health;
  return provider === "azure" ? { azure: res.health } : { graph: res.health };
}

/** Credential lifecycle for a real connection (live workspaces, connections.manage only). */
export function ConnectionManagement({
  connection: c,
  partner,
  onRemoved,
}: {
  connection: Connection | GraphConnection;
  /** The connection of the other service with the same application, if any. */
  partner?: Connection | GraphConnection | null;
  onRemoved: () => void;
}) {
  const provider = c.provider === "microsoft_graph" ? "microsoft_graph" : "azure";
  const text = TEXT[provider];
  /** The application also serves the other service now, with its own copy of the secret. */
  const shared = !!partner && partner.status !== "disabled" ? SHARED_TEXT[provider] : null;
  const href = useHref();
  const qc = useQueryClient();
  const ns = useWorkspaceKey();
  const [dialog, setDialog] = useState<"replace" | "answers" | "revoke" | "delete" | null>(null);
  const [answers, setAnswers] = useState<Record<"azure" | "graph", AccessHealth | null>>();
  /** What each service answered to a secret that was not accepted. */
  const [refusal, setRefusal] = useState<{ error: string; health: ServiceHealth } | null>(null);
  const openReplace = () => {
    setRefusal(null);
    setDialog("replace");
  };
  const [pending, startTransition] = useTransition();
  const refresh = () =>
    Promise.all(
      [
        ...new Set([
          ...(provider === "microsoft_graph" || shared ? ["graph-connections", "directory"] : []),
          ...(provider === "azure" || shared ? ["connections", "subscriptions"] : []),
          "sync-jobs",
          "sync-states",
        ]),
      ].map((k) => qc.invalidateQueries({ queryKey: [...ns, k] })),
    );

  const form = useForm<ReplaceSecretInput, unknown, Values>({
    resolver: zodResolver(replaceSecretSchema),
    defaultValues: { connectionId: c.id, clientSecret: "", secretExpiresOn: "" },
  });
  const err = form.formState.errors;

  const replace = form.handleSubmit((values) =>
    startTransition(async () => {
      const both = !!shared;
      setRefusal(null);
      const res = await withStepUp<ConnectResult | GraphConnectResult | SharedReplaceResult>(() =>
        both
          ? replaceSharedSecret(values)
          : provider === "microsoft_graph"
            ? replaceGraphSecret(values)
            : replaceConnectionSecret(values),
      );
      if (!res.ok) {
        const health = refusedServices(res, provider);
        if (health) setRefusal({ error: res.error, health });
        else form.setError("clientSecret", { message: res.error });
        return;
      }
      form.reset({ connectionId: c.id, clientSecret: "", secretExpiresOn: "" });
      setDialog(null);
      if ("azure" in res) {
        // What a service could not confirm stays on the screen until it was read.
        if (res.azure.problem || res.graph.problem) {
          setAnswers({ azure: res.azure.problem, graph: res.graph.problem });
          setDialog("answers");
        }
        const waiting = [
          ...(res.azure.syncQueued || res.azure.next === "choose" ? [] : ["Azure"]),
          ...(res.graph.syncQueued ? [] : ["Microsoft Graph"]),
        ];
        toast.success("Secret replaced for Azure and Microsoft Graph", {
          description:
            waiting.length === 0
              ? res.azure.next === "choose"
                ? "Azure is read after somebody chooses its subscriptions."
                : "A synchronization was queued for each."
              : `No synchronization was queued for ${waiting.join(" and ")}. Select Sync now there.`,
        });
      } else
        toast.success("Secret replaced", {
          description:
            "next" in res && res.next === "choose"
              ? "Choose which subscriptions to monitor to continue."
              : res.syncQueued
                ? "A synchronization was queued."
                : undefined,
        });
      await refresh();
    }),
  );

  const run = (action: () => Promise<{ ok: boolean; error?: string }>, success: string) =>
    startTransition(async () => {
      const res = await withStepUp(action);
      if (!res.ok) {
        toast.error("Action failed", { description: res.error });
        return;
      }
      setDialog(null);
      toast.success(success);
      await refresh();
      if (success === "Connection removed") onRemoved();
    });

  return (
    <section>
      <h3 className="mb-2 font-medium">Manage</h3>
      <div className="flex flex-wrap gap-2">
        {c.authMethod === "service_principal" &&
          (shared && c.status === "disabled" ? (
            <Button size="sm" variant="outline" asChild>
              <Link href={href(sharedWizardPath(c.clientId, partner!.id))}>
                <KeyRound aria-hidden /> Reconnect
              </Link>
            </Button>
          ) : (
            <Button size="sm" variant="outline" onClick={openReplace}>
              <KeyRound aria-hidden /> {shared ? "Replace secret for both" : "Replace secret"}
            </Button>
          ))}
        {c.authMethod === "service_principal" && c.status !== "disabled" && (
          <Button size="sm" variant="outline" onClick={() => setDialog("revoke")}>
            <Ban aria-hidden /> {(shared ?? text).revokeButton}
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          className="text-danger"
          onClick={() => setDialog("delete")}
        >
          <Trash2 aria-hidden /> Remove connection
        </Button>
      </div>

      <Dialog open={dialog === "replace"} onOpenChange={(o) => !o && setDialog(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {shared
                ? "Replace the secret for Azure and Microsoft Graph"
                : "Replace client secret"}
            </DialogTitle>
            <DialogDescription>{shared ? SHARED_REPLACE : text.replace}</DialogDescription>
          </DialogHeader>
          {refusal && <WizardError health={refusal.health}>{refusal.error}</WizardError>}
          <CredentialForm className="grid gap-4" onSubmit={replace}>
            <fieldset disabled={pending} className="grid gap-4">
              <FormField
                label="New client secret value"
                htmlFor="r-secret"
                error={err.clientSecret?.message}
              >
                <Input
                  id="r-secret"
                  type="password"
                  autoComplete="new-password"
                  spellCheck={false}
                  {...form.register("clientSecret")}
                  aria-invalid={!!err.clientSecret}
                />
              </FormField>
              <FormField
                label="Expires on (optional)"
                htmlFor="r-expiry"
                error={err.secretExpiresOn?.message}
              >
                <Input id="r-expiry" type="date" {...form.register("secretExpiresOn")} />
              </FormField>
            </fieldset>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setDialog(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={pending}>
                {pending ? "Verifying…" : "Verify and replace"}
              </Button>
            </DialogFooter>
          </CredentialForm>
        </DialogContent>
      </Dialog>

      <Dialog open={dialog === "answers"} onOpenChange={(o) => !o && setDialog(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>The secret was replaced for both</DialogTitle>
            <DialogDescription>
              Microsoft accepted it. One service still reported a problem of its own, which does not
              stop the other.
            </DialogDescription>
          </DialogHeader>
          {answers?.azure && <AccessHealthView service="Azure" health={answers.azure} />}
          {answers?.graph && <AccessHealthView service="Microsoft Graph" health={answers.graph} />}
          <DialogFooter>
            <Button type="button" onClick={() => setDialog(null)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={dialog === "revoke"} onOpenChange={(o) => !o && setDialog(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{(shared ?? text).revokeTitle}</AlertDialogTitle>
            {shared ? (
              <SharedConsequences
                here={shared.revokeHere}
                there={shared.there}
                keep={shared.keep}
              />
            ) : (
              <AlertDialogDescription>{text.revoke}</AlertDialogDescription>
            )}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={pending}
              onClick={(e) => {
                e.preventDefault();
                run(() => revokeConnectionCredential(c.id), (shared ?? text).revoked);
              }}
            >
              {shared ? "Disconnect" : text.revokeAction}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={dialog === "delete"} onOpenChange={(o) => !o && setDialog(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {connectionLabel(c)}?</AlertDialogTitle>
            {shared ? (
              <SharedConsequences here={shared.remove} there={shared.there} keep={shared.keep} />
            ) : (
              <AlertDialogDescription>{text.remove}</AlertDialogDescription>
            )}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={pending}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={(e) => {
                e.preventDefault();
                run(() => deleteConnection(c.id), "Connection removed");
              }}
            >
              Remove connection
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

function SharedConsequences({ here, there, keep }: { here: string; there: string; keep: string }) {
  return (
    <AlertDialogDescription asChild>
      <div className="grid gap-3">
        <div>
          <p className="font-medium text-foreground">In CloudLedger</p>
          <p>{here}</p>
        </div>
        <div>
          <p className="font-medium text-foreground">In Microsoft Entra and Azure</p>
          <p>{there}</p>
          <p className="mt-1 font-medium text-foreground">{keep}</p>
        </div>
      </div>
    </AlertDialogDescription>
  );
}

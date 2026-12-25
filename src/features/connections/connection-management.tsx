"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import { Ban, KeyRound, Trash2 } from "lucide-react";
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
import { useWorkspaceKey } from "@/lib/data/hooks";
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

/** Credential lifecycle for a real connection (live workspaces, connections.manage only). */
export function ConnectionManagement({
  connection: c,
  onRemoved,
}: {
  connection: Connection | GraphConnection;
  onRemoved: () => void;
}) {
  const text = TEXT[c.provider === "microsoft_graph" ? "microsoft_graph" : "azure"];
  const qc = useQueryClient();
  const ns = useWorkspaceKey();
  const [dialog, setDialog] = useState<"replace" | "revoke" | "delete" | null>(null);
  const [pending, startTransition] = useTransition();
  const refresh = () =>
    Promise.all(
      (c.provider === "microsoft_graph"
        ? ["graph-connections", "directory", "sync-jobs", "sync-states"]
        : ["connections", "sync-jobs", "subscriptions"]
      ).map((k) => qc.invalidateQueries({ queryKey: [...ns, k] })),
    );

  const form = useForm<ReplaceSecretInput, unknown, Values>({
    resolver: zodResolver(replaceSecretSchema),
    defaultValues: { connectionId: c.id, clientSecret: "", secretExpiresOn: "" },
  });
  const err = form.formState.errors;

  const replace = form.handleSubmit((values) =>
    startTransition(async () => {
      const res = await withStepUp<ConnectResult | GraphConnectResult>(() =>
        c.provider === "microsoft_graph"
          ? replaceGraphSecret(values)
          : replaceConnectionSecret(values),
      );
      if (!res.ok) {
        form.setError("clientSecret", { message: res.error });
        return;
      }
      form.reset({ connectionId: c.id, clientSecret: "", secretExpiresOn: "" });
      setDialog(null);
      toast.success("Secret replaced", {
        description: res.syncQueued ? "A synchronization was queued." : undefined,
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
        {c.authMethod === "service_principal" && (
          <Button size="sm" variant="outline" onClick={() => setDialog("replace")}>
            <KeyRound aria-hidden /> Replace secret
          </Button>
        )}
        {c.authMethod === "service_principal" && c.status !== "disabled" && (
          <Button size="sm" variant="outline" onClick={() => setDialog("revoke")}>
            <Ban aria-hidden /> {text.revokeButton}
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
            <DialogTitle>Replace client secret</DialogTitle>
            <DialogDescription>{text.replace}</DialogDescription>
          </DialogHeader>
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

      <AlertDialog open={dialog === "revoke"} onOpenChange={(o) => !o && setDialog(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{text.revokeTitle}</AlertDialogTitle>
            <AlertDialogDescription>{text.revoke}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={pending}
              onClick={(e) => {
                e.preventDefault();
                run(() => revokeConnectionCredential(c.id), text.revoked);
              }}
            >
              {text.revokeAction}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={dialog === "delete"} onOpenChange={(o) => !o && setDialog(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {c.displayName}?</AlertDialogTitle>
            <AlertDialogDescription>{text.remove}</AlertDialogDescription>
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

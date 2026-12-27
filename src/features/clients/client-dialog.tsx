"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { ColorSwatches, FormField, SWATCHES } from "@/components/shared/form-field";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input, Textarea } from "@/components/ui/input";
import { useRepoMutation } from "@/lib/data/hooks";
import type { Client } from "@/lib/domain/types";
import {
  clientFormSchema,
  type ClientFormInput,
  type ClientFormValues,
} from "@/lib/validation/estate";

/** What identifies a client; everything else is optional and waits under "Additional details". */
const BASIC: ReadonlySet<string> = new Set(["name", "industry", "color"]);

export function ClientDialog({
  client,
  onClose,
  onSaved,
  onConnect,
}: {
  client: Client | null;
  onClose: () => void;
  onSaved?: (c: Client) => void;
  /** Continues with the first connection of the new client. */
  onConnect?: (c: Client) => void;
}) {
  const [more, setMore] = useState(
    () =>
      !!client &&
      [
        client.description,
        client.contactName,
        client.contactEmail,
        client.contactPhone,
        client.website,
        client.notes,
        ...client.tags,
      ].some(Boolean),
  );
  const form = useForm<ClientFormInput, unknown, ClientFormValues>({
    resolver: zodResolver(clientFormSchema),
    defaultValues: {
      name: client?.name ?? "",
      description: client?.description ?? "",
      industry: client?.industry ?? "",
      color: client?.color ?? SWATCHES[0],
      contactName: client?.contactName ?? "",
      contactEmail: client?.contactEmail ?? "",
      contactPhone: client?.contactPhone ?? "",
      website: client?.website ?? "",
      tags: client?.tags.join(", ") ?? "",
      notes: client?.notes ?? "",
    },
  });
  const save = useRepoMutation(
    (r, { values }: { values: ClientFormValues; connect: boolean }) =>
      r.saveClient({ id: client?.id, ...values }),
    {
      success: client ? "Client updated" : "Client created",
      invalidate: ["clients"],
      onSuccess: (c, { connect }) => {
        onSaved?.(c);
        onClose();
        if (connect) onConnect?.(c);
      },
    },
  );
  const submit = (connect: boolean) =>
    form.handleSubmit(
      (values) => save.mutate({ values, connect }),
      // A message in the closed part would not be seen.
      (errors) => {
        if (Object.keys(errors).some((k) => !BASIC.has(k))) setMore(true);
      },
    );
  const err = form.formState.errors;
  const text = (name: Exclude<keyof ClientFormInput, "color">, label: string, hint?: string) => (
    <FormField label={label} htmlFor={`c-${name}`} error={err[name]?.message} hint={hint}>
      <Input id={`c-${name}`} {...form.register(name)} aria-invalid={!!err[name]} />
    </FormField>
  );

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{client ? "Edit client" : "New client"}</DialogTitle>
          <DialogDescription>
            Groups connections, projects and budgets. Access can be limited per client.
          </DialogDescription>
        </DialogHeader>
        <form id="client-form" noValidate className="grid gap-4" onSubmit={submit(!!onConnect)}>
          <div className="grid gap-4 sm:grid-cols-2">
            {text("name", "Name")}
            {text("industry", "Industry (optional)")}
          </div>
          <FormField label="Color" htmlFor="c-color">
            <Controller
              control={form.control}
              name="color"
              render={({ field }) => (
                <ColorSwatches value={field.value} onChange={field.onChange} label="Client color" />
              )}
            />
          </FormField>
          <details
            className="border-t pt-3"
            open={more}
            onToggle={(e) => setMore(e.currentTarget.open)}
          >
            <summary className="w-fit cursor-pointer text-sm font-medium">
              Additional details{" "}
              <span className="font-normal text-muted-foreground">contacts, labels, notes</span>
            </summary>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              {text("contactName", "Contact name")}
              {text("contactEmail", "Contact email")}
              {text("contactPhone", "Contact phone")}
              {text("website", "Website", "https://…")}
              <FormField
                label="Description"
                htmlFor="c-description"
                error={err.description?.message}
              >
                <Textarea id="c-description" rows={2} {...form.register("description")} />
              </FormField>
              <FormField label="Notes" htmlFor="c-notes" error={err.notes?.message}>
                <Textarea id="c-notes" rows={2} {...form.register("notes")} />
              </FormField>
              <div className="sm:col-span-2">
                {text("tags", "Labels", "Comma-separated, up to 20")}
              </div>
            </div>
          </details>
        </form>
        <DialogFooter>
          <Button variant={onConnect ? "ghost" : "outline"} onClick={onClose}>
            Cancel
          </Button>
          {onConnect && (
            <Button
              type="button"
              variant="outline"
              disabled={save.isPending}
              onClick={(e) => void submit(false)(e)}
            >
              Create client
            </Button>
          )}
          <Button type="submit" form="client-form" disabled={save.isPending}>
            {save.isPending
              ? "Saving…"
              : client
                ? "Save changes"
                : onConnect
                  ? "Create & connect"
                  : "Create client"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

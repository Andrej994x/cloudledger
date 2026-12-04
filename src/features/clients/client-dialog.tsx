"use client";

import { zodResolver } from "@hookform/resolvers/zod";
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

export function ClientDialog({
  client,
  onClose,
  onSaved,
}: {
  client: Client | null;
  onClose: () => void;
  onSaved?: (c: Client) => void;
}) {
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
  const save = useRepoMutation((r, v: ClientFormValues) => r.saveClient({ id: client?.id, ...v }), {
    success: client ? "Client updated" : "Client created",
    invalidate: ["clients"],
    onSuccess: (c) => {
      onSaved?.(c);
      onClose();
    },
  });
  const err = form.formState.errors;
  const text = (name: Exclude<keyof ClientFormInput, "color">, label: string, hint?: string) => (
    <FormField label={label} htmlFor={`c-${name}`} error={err[name]?.message} hint={hint}>
      <Input id={`c-${name}`} {...form.register(name)} aria-invalid={!!err[name]} />
    </FormField>
  );

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{client ? "Edit client" : "New client"}</DialogTitle>
          <DialogDescription>
            Clients group cloud connections, projects and budgets. Access can be limited per client.
          </DialogDescription>
        </DialogHeader>
        <form
          id="client-form"
          noValidate
          className="grid gap-4"
          onSubmit={form.handleSubmit((v) => save.mutate(v))}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            {text("name", "Name")}
            {text("industry", "Industry")}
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
          <FormField label="Description" htmlFor="c-description" error={err.description?.message}>
            <Textarea id="c-description" rows={2} {...form.register("description")} />
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            {text("contactName", "Contact name")}
            {text("contactEmail", "Contact email")}
            {text("contactPhone", "Contact phone")}
            {text("website", "Website", "https://…")}
          </div>
          {text("tags", "Labels", "Comma-separated, up to 20")}
          <FormField label="Notes" htmlFor="c-notes" error={err.notes?.message}>
            <Textarea id="c-notes" rows={3} {...form.register("notes")} />
          </FormField>
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="client-form" disabled={save.isPending}>
            {save.isPending ? "Saving…" : client ? "Save changes" : "Create client"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

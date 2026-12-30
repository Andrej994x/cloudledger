"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { ChevronRight } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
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
import { useUnsavedGuard } from "@/lib/use-unsaved-guard";
import { cn } from "@/lib/utils";
import {
  clientFormSchema,
  type ClientFormInput,
  type ClientFormValues,
} from "@/lib/validation/estate";

/** The optional parts of the form, each closed until it is needed. */
const PARTS = {
  contact: {
    title: "Contact",
    empty: "Name, email, phone, website",
    fields: ["contactName", "contactEmail", "contactPhone", "website"],
  },
  notes: {
    title: "Description, labels and notes",
    empty: "Shown on the client's page",
    fields: ["description", "tags", "notes"],
  },
} as const satisfies Record<
  string,
  { title: string; empty: string; fields: readonly (keyof ClientFormInput)[] }
>;
type Part = keyof typeof PARTS;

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
  const [open, setOpen] = useState<Record<Part, boolean>>({ contact: false, notes: false });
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
      (errors) =>
        setOpen((now) => ({
          contact: now.contact || PARTS.contact.fields.some((f) => errors[f]),
          notes: now.notes || PARTS.notes.fields.some((f) => errors[f]),
        })),
    );
  const err = form.formState.errors;
  const { guard, dialog } = useUnsavedGuard(form.formState.isDirty);
  const values = useWatch({ control: form.control });
  const text = (name: Exclude<keyof ClientFormInput, "color">, label: string, hint?: string) => (
    <FormField label={label} htmlFor={`c-${name}`} error={err[name]?.message} hint={hint}>
      <Input id={`c-${name}`} {...form.register(name)} aria-invalid={!!err[name]} />
    </FormField>
  );

  const part = (id: Part, children: ReactNode) => {
    const { title, empty, fields } = PARTS[id];
    const filled = fields.map((f) => values[f]?.trim()).filter(Boolean);
    return (
      <details
        className="group border-t pt-3"
        open={open[id]}
        onToggle={(e) => {
          const now = e.currentTarget.open;
          setOpen((o) => ({ ...o, [id]: now }));
        }}
      >
        <summary className="flex cursor-pointer list-none items-baseline gap-2 rounded-sm text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [&::-webkit-details-marker]:hidden">
          <ChevronRight
            aria-hidden
            className="size-4 shrink-0 self-center text-muted-foreground transition-transform group-open:rotate-90"
          />
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <span className="font-medium">{title}</span>
            {/* What is stored is visible without opening the part. */}
            <span
              className={cn(
                "max-w-full text-muted-foreground group-open:hidden",
                filled.length > 0 && "truncate",
              )}
              title={filled.length ? filled.join(" · ") : undefined}
            >
              {filled.length ? filled.join(" · ") : empty}
            </span>
          </span>
        </summary>
        <div className="mt-3 grid gap-4 sm:grid-cols-2">{children}</div>
      </details>
    );
  };

  return (
    <Dialog open onOpenChange={(o) => !o && guard(onClose)}>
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
          {part(
            "contact",
            <>
              {text("contactName", "Contact name")}
              {text("contactEmail", "Contact email")}
              {text("contactPhone", "Contact phone")}
              {text("website", "Website", "https://…")}
            </>,
          )}
          {part(
            "notes",
            <>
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
            </>,
          )}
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
        {dialog}
      </DialogContent>
    </Dialog>
  );
}

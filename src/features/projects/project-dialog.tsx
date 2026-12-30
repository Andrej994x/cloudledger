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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useClients, useRepoMutation } from "@/lib/data/hooks";
import type { Project } from "@/lib/domain/types";
import { useUnsavedGuard } from "@/lib/use-unsaved-guard";
import {
  projectFormSchema,
  type ProjectFormInput,
  type ProjectFormValues,
} from "@/lib/validation/estate";

export function ProjectDialog({
  project,
  clientId,
  onClose,
}: {
  project: Project | null;
  /** Pre-selected client for a new project. */
  clientId?: string | null;
  onClose: () => void;
}) {
  const { data: clients = [] } = useClients();
  const form = useForm<ProjectFormInput, unknown, ProjectFormValues>({
    resolver: zodResolver(projectFormSchema),
    defaultValues: {
      clientId: project?.clientId ?? clientId ?? "",
      name: project?.name ?? "",
      description: project?.description ?? "",
      ownerName: project?.ownerName ?? "",
      color: project?.color ?? SWATCHES[3],
    },
  });
  const save = useRepoMutation(
    (r, v: ProjectFormValues) => r.saveProject({ id: project?.id, ...v }),
    {
      success: project ? "Project updated" : "Project created",
      invalidate: ["projects"],
      onSuccess: onClose,
    },
  );
  const err = form.formState.errors;
  const { guard, dialog } = useUnsavedGuard(form.formState.isDirty);
  return (
    <Dialog open onOpenChange={(o) => !o && guard(onClose)}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{project ? "Edit project" : "New project"}</DialogTitle>
          <DialogDescription>
            Projects belong to one client. Resources are assigned manually or by classification
            rules.
          </DialogDescription>
        </DialogHeader>
        <form
          id="project-form"
          noValidate
          className="grid gap-4"
          onSubmit={form.handleSubmit((v) => save.mutate(v))}
        >
          <FormField label="Client" htmlFor="p-client" error={err.clientId?.message}>
            <Controller
              control={form.control}
              name="clientId"
              render={({ field }) => (
                <Select
                  value={field.value || undefined}
                  onValueChange={field.onChange}
                  disabled={!!project}
                >
                  <SelectTrigger id="p-client" className="w-full" aria-invalid={!!err.clientId}>
                    <SelectValue placeholder="Select a client" />
                  </SelectTrigger>
                  <SelectContent>
                    {clients.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            />
          </FormField>
          <FormField label="Name" htmlFor="p-name" error={err.name?.message}>
            <Input id="p-name" {...form.register("name")} aria-invalid={!!err.name} />
          </FormField>
          <FormField label="Owner (optional)" htmlFor="p-owner" error={err.ownerName?.message}>
            <Input id="p-owner" {...form.register("ownerName")} aria-invalid={!!err.ownerName} />
          </FormField>
          <FormField
            label="Description (optional)"
            htmlFor="p-description"
            error={err.description?.message}
          >
            <Textarea id="p-description" rows={2} {...form.register("description")} />
          </FormField>
          <FormField label="Color" htmlFor="p-color">
            <Controller
              control={form.control}
              name="color"
              render={({ field }) => (
                <ColorSwatches
                  value={field.value}
                  onChange={field.onChange}
                  label="Project color"
                />
              )}
            />
          </FormField>
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="project-form" disabled={save.isPending}>
            {save.isPending ? "Saving…" : project ? "Save changes" : "Create project"}
          </Button>
        </DialogFooter>
        {dialog}
      </DialogContent>
    </Dialog>
  );
}

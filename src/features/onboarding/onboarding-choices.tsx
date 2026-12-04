"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { Building2, FlaskConical } from "lucide-react";
import { useState, useTransition } from "react";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";
import { FormField } from "@/components/shared/form-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { createDemoWorkspace, createOrganization } from "@/server/actions";

const schema = z.object({
  name: z.string().trim().min(2, "At least 2 characters").max(80, "At most 80 characters"),
  type: z.enum(["msp", "consulting", "internal_it", "other"]),
});
type Values = z.infer<typeof schema>;

export function OnboardingChoices({ hasDemo }: { hasDemo: boolean }) {
  const [error, setError] = useState<string | null>(null);
  const [demoPending, startDemo] = useTransition();
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { name: "", type: "msp" },
  });

  const submit = async (v: Values) => {
    setError(null);
    const res = await createOrganization(v);
    if (res?.error) setError(res.error);
  };

  return (
    <div className="grid gap-6 md:grid-cols-2">
      <section aria-labelledby="ob-org" className="grid content-start gap-4 rounded-lg border p-5">
        <div>
          <h2 id="ob-org" className="flex items-center gap-2 font-semibold">
            <Building2 aria-hidden className="size-4 text-primary" /> Create your organization
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Then add clients and connect Azure with read-only access.
          </p>
        </div>
        <form noValidate onSubmit={form.handleSubmit(submit)} className="grid gap-4">
          {error && (
            <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger">
              {error}
            </p>
          )}
          <FormField
            label="Organization name"
            htmlFor="ob-name"
            error={form.formState.errors.name?.message}
          >
            <Input id="ob-name" autoComplete="organization" {...form.register("name")} />
          </FormField>
          <FormField label="We are a…" htmlFor="ob-type">
            <Controller
              control={form.control}
              name="type"
              render={({ field }) => (
                <Select value={field.value} onValueChange={field.onChange}>
                  <SelectTrigger id="ob-type" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="msp">Managed service provider</SelectItem>
                    <SelectItem value="consulting">Consulting firm</SelectItem>
                    <SelectItem value="internal_it">Internal IT team</SelectItem>
                    <SelectItem value="other">Other</SelectItem>
                  </SelectContent>
                </Select>
              )}
            />
          </FormField>
          <Button type="submit" disabled={form.formState.isSubmitting}>
            {form.formState.isSubmitting ? "Creating…" : "Create organization"}
          </Button>
        </form>
      </section>
      <section
        aria-labelledby="ob-demo"
        className="grid content-start gap-4 rounded-lg border border-dashed p-5"
      >
        <div>
          <h2 id="ob-demo" className="flex items-center gap-2 font-semibold">
            <FlaskConical aria-hidden className="size-4 text-warning" /> Explore a demo workspace
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            A private copy of a synthetic MSP estate — three clients, ~120 Azure resources, costs,
            findings and changes. Change anything; reset it any time. It never connects to a cloud
            account.
          </p>
        </div>
        <Button
          variant="outline"
          disabled={hasDemo || demoPending}
          onClick={() =>
            startDemo(async () => {
              setError(null);
              const res = await createDemoWorkspace();
              if (res?.error) setError(res.error);
            })
          }
        >
          {hasDemo
            ? "You already have a demo workspace"
            : demoPending
              ? "Building workspace…"
              : "Create demo workspace"}
        </Button>
      </section>
    </div>
  );
}

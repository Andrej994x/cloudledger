"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { Controller, useForm, useWatch } from "react-hook-form";
import { FormField } from "@/components/shared/form-field";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useEnvironments, useProjects, useRepoMutation } from "@/lib/data/hooks";
import { useAllClientsAccess } from "@/lib/data/workspace-context";
import { useUnsavedGuard } from "@/lib/use-unsaved-guard";
import type { ClassificationRule } from "@/lib/domain/types";
import {
  classificationRuleSchema,
  type ClassificationRuleFormInput,
  type ClassificationRuleFormValues,
} from "@/lib/validation/estate";
import {
  ClientScopeSelect,
  WholeOrganizationNote,
  type ClientScope,
} from "@/features/shared/client-scope-select";

export const MATCH_TYPE_LABELS: Record<ClassificationRule["matchType"], string> = {
  tag: "Tag",
  resource_group: "Resource group",
  subscription: "Subscription",
  name_pattern: "Resource name",
};

const NONE = "__none__";

export function RuleDialog({
  rule,
  scopeClientId,
  onClose,
}: {
  rule: ClassificationRule | null;
  /** The client chosen in the page header; null while it shows all clients. */
  scopeClientId: string | null;
  onClose: () => void;
}) {
  const wholeAllowed = useAllClientsAccess();
  const { data: environments = [] } = useEnvironments();
  const form = useForm<ClassificationRuleFormInput, unknown, ClassificationRuleFormValues>({
    resolver: zodResolver(classificationRuleSchema),
    defaultValues: {
      name: rule?.name ?? "",
      // A new rule takes the client of the header. Without one the scope stays open, so a rule for
      // the whole organization is always somebody's own choice.
      clientId: rule ? rule.clientId : (scopeClientId ?? undefined),
      matchType: rule?.matchType ?? "tag",
      matchKey: rule?.matchKey ?? "",
      matchValue: rule?.matchValue ?? "",
      projectId: rule?.projectId ?? null,
      environmentId: rule?.environmentId ?? null,
      priority: String(rule?.priority ?? 100),
      enabled: rule?.enabled ?? true,
    },
  });
  const clientId = useWatch({ control: form.control, name: "clientId" }) as ClientScope;
  const matchType = useWatch({ control: form.control, name: "matchType" });
  const { data: projects = [] } = useProjects(clientId);
  const save = useRepoMutation(
    (r, v: ClassificationRuleFormValues) => r.saveClassificationRule({ id: rule?.id, ...v }),
    {
      success: rule ? "Rule updated" : "Rule created",
      invalidate: ["rules"],
      onSuccess: onClose,
    },
  );
  const err = form.formState.errors;
  const { guard, dialog } = useUnsavedGuard(form.formState.isDirty);

  const nullableSelect = (
    name: "projectId" | "environmentId",
    label: string,
    noneLabel: string,
    options: { value: string; label: string }[],
    disabled = false,
  ) => (
    <FormField label={label} htmlFor={`r-${name}`} error={err[name]?.message}>
      <Controller
        control={form.control}
        name={name}
        render={({ field }) => (
          <Select
            value={field.value ?? NONE}
            onValueChange={(v) => field.onChange(v === NONE ? null : v)}
            disabled={disabled}
          >
            <SelectTrigger id={`r-${name}`} className="w-full" aria-invalid={!!err[name]}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NONE}>{noneLabel}</SelectItem>
              {options.map((o) => (
                <SelectItem key={o.value} value={o.value}>
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      />
    </FormField>
  );

  return (
    <Dialog open onOpenChange={(o) => !o && guard(onClose)}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{rule ? "Edit classification rule" : "New classification rule"}</DialogTitle>
          <DialogDescription>
            Patterns support <code>*</code> and <code>?</code> and are case-insensitive. Manual
            assignments are never overridden.
          </DialogDescription>
        </DialogHeader>
        <form
          id="rule-form"
          noValidate
          className="grid gap-4"
          onSubmit={form.handleSubmit((v) => save.mutate(v))}
        >
          <FormField label="Name" htmlFor="r-name" error={err.name?.message}>
            <Input id="r-name" {...form.register("name")} aria-invalid={!!err.name} />
          </FormField>
          <FormField
            label="Applies to"
            htmlFor="r-clientId"
            error={err.clientId?.message}
            hint={
              clientId === null ? (
                <WholeOrganizationNote what="This rule applies to" />
              ) : rule ? (
                "Fixed for an existing rule. Create a new rule for another scope."
              ) : wholeAllowed ? undefined : (
                "You have access to selected clients, so a rule needs one of them."
              )
            }
          >
            <Controller
              control={form.control}
              name="clientId"
              render={({ field }) => (
                <ClientScopeSelect
                  id="r-clientId"
                  value={field.value as ClientScope}
                  onChange={(v) => {
                    field.onChange(v);
                    form.setValue("projectId", null);
                    if (form.formState.isSubmitted) void form.trigger("clientId");
                  }}
                  whole={wholeAllowed}
                  locked={!!rule}
                  invalid={!!err.clientId}
                  describedBy={err.clientId ? "r-clientId-error" : "r-clientId-hint"}
                />
              )}
            />
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="Match on" htmlFor="r-matchType">
              <Controller
                control={form.control}
                name="matchType"
                render={({ field }) => (
                  <Select value={field.value} onValueChange={field.onChange}>
                    <SelectTrigger id="r-matchType" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Object.entries(MATCH_TYPE_LABELS).map(([v, l]) => (
                        <SelectItem key={v} value={v}>
                          {l}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              />
            </FormField>
            {matchType === "tag" && (
              <FormField label="Tag name" htmlFor="r-matchKey" error={err.matchKey?.message}>
                <Input id="r-matchKey" {...form.register("matchKey")} placeholder="Environment" />
              </FormField>
            )}
          </div>
          <FormField
            label={matchType === "tag" ? "Tag value" : "Pattern"}
            htmlFor="r-matchValue"
            error={err.matchValue?.message}
            hint={
              matchType === "subscription"
                ? "Subscription name or ID, e.g. *-prod"
                : matchType === "name_pattern"
                  ? "e.g. vm-web-*"
                  : "e.g. prod*"
            }
          >
            <Input
              id="r-matchValue"
              {...form.register("matchValue")}
              aria-invalid={!!err.matchValue}
            />
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            {nullableSelect(
              "projectId",
              "Assign project",
              clientId
                ? "No project"
                : clientId === null
                  ? "Only for one client"
                  : "Choose a client first",
              // Without a client the list holds projects of every client, and none can be assigned.
              clientId ? projects.map((p) => ({ value: p.id, label: p.name })) : [],
              !clientId,
            )}
            {nullableSelect(
              "environmentId",
              "Assign environment",
              "No environment",
              environments.map((e) => ({ value: e.id, label: e.name })),
            )}
          </div>
          <div className="grid items-end gap-4 sm:grid-cols-2">
            <FormField
              label="Priority"
              htmlFor="r-priority"
              error={err.priority?.message}
              hint="Lower runs first within the same match type"
            >
              <Input id="r-priority" inputMode="numeric" {...form.register("priority")} />
            </FormField>
            <Controller
              control={form.control}
              name="enabled"
              render={({ field }) => (
                <div className="flex items-center gap-2 pb-6">
                  <Switch id="r-enabled" checked={field.value} onCheckedChange={field.onChange} />
                  <Label htmlFor="r-enabled">Enabled</Label>
                </div>
              )}
            />
          </div>
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="rule-form" disabled={save.isPending}>
            {save.isPending ? "Saving…" : rule ? "Save rule" : "Create rule"}
          </Button>
        </DialogFooter>
        {dialog}
      </DialogContent>
    </Dialog>
  );
}

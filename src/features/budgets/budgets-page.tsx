"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { BellRing, MoreHorizontal, PiggyBank, Plus } from "lucide-react";
import { useState } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
import { FormField } from "@/components/shared/form-field";
import { PageHeader } from "@/components/shared/page-header";
import { EmptyState, ErrorState, LoadingBlock } from "@/components/shared/states";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useNow } from "@/lib/data/use-now";
import { toISODate } from "@/lib/domain/dates";
import { monthEnd, summarizeForecast } from "@/lib/domain/forecast";
import { Switch } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  useClientMap,
  useClients,
  useEnvironments,
  useProjects,
  useRepoMutation,
  useRepoQuery,
  useSubscriptions,
} from "@/lib/data/hooks";
import { useScope } from "@/lib/data/scope-context";
import { useCan, useWorkspace } from "@/lib/data/workspace-context";
import { BUDGET_STATE_LABELS, type BudgetState } from "@/lib/domain/budgets";
import { formatCurrency, formatDate, formatPercent, titleCase } from "@/lib/domain/format";
import type { Budget } from "@/lib/domain/types";
import {
  budgetFormSchema,
  normalizeBudgetScope,
  type BudgetFormInput,
  type BudgetFormValues,
} from "@/lib/validation/budget";
import { useBudgetStatuses, type BudgetWithStatus } from "@/features/shared/insights";
import { useScopeFilter } from "@/features/shared/scope-filter";
import { ScopeNotice } from "@/features/shared/scope-notice";
import { CostCoverageNotice } from "@/features/shared/cost-coverage-notice";

const STATE_VARIANT: Record<BudgetState, "success" | "warning" | "danger" | "muted"> = {
  on_track: "success",
  warning: "warning",
  exceeded: "danger",
  no_data: "muted",
};

export function BudgetsPage() {
  const { clientId } = useScope();
  const can = useCan();
  const scope = useScopeFilter();
  const listed = useRepoQuery(["budgets", "list", clientId], (r) => r.listBudgets(clientId));
  // In a refined scope only budgets defined on exactly that scope apply (G-01).
  const budgets = { ...listed, data: listed.data?.filter((b) => scope.budget(b)) };
  const statuses = useBudgetStatuses(clientId);
  const alerts = useRepoQuery(["budgets", "alerts"], (r) => r.listBudgetAlerts());
  const [editing, setEditing] = useState<Budget | "new" | null>(null);
  const [deleting, setDeleting] = useState<Budget | null>(null);
  const remove = useRepoMutation((r, id: string) => r.deleteBudget(id), {
    success: "Budget deleted",
    invalidate: ["budgets", "actions"],
    onSuccess: () => setDeleting(null),
  });
  const statusById = new Map((statuses.data ?? []).map((s) => [s.budget.id, s]));
  const budgetName = new Map((budgets.data ?? []).map((b) => [b.id, b]));
  const editable = can("budgets.manage");

  return (
    <>
      <PageHeader
        title="Budgets"
        description="CloudLedger budgets track actual spend against targets per organization, client, subscription, project or environment. They don't change anything in Azure."
        actions={
          editable && (
            <Button size="sm" onClick={() => setEditing("new")}>
              <Plus aria-hidden /> New budget
            </Button>
          )
        }
      />
      <ScopeNotice
        filter={scope}
        message="Showing budgets defined on exactly the selected subscription, project or environment. Organization and client budgets cover more than this scope and are not shown."
      />
      <CostCoverageNotice clientId={clientId} subscriptionId={scope.scope.subscriptionId} />
      {budgets.error ? (
        <ErrorState error={budgets.error} onRetry={() => void budgets.refetch()} />
      ) : budgets.isLoading ? (
        <LoadingBlock rows={5} />
      ) : !budgets.data?.length ? (
        <EmptyState
          icon={PiggyBank}
          title="No budgets yet"
          description="Create a budget to get alerts when spend crosses thresholds you choose."
          action={
            editable && (
              <Button size="sm" onClick={() => setEditing("new")}>
                Create budget
              </Button>
            )
          }
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
          {budgets.data.map((b) => (
            <BudgetCard
              key={b.id}
              budget={b}
              status={statusById.get(b.id)}
              loading={statuses.isLoading}
              editable={editable}
              onEdit={() => setEditing(b)}
              onDelete={() => setDeleting(b)}
            />
          ))}
        </div>
      )}

      <Card className="mt-6">
        <CardHeader>
          <div>
            <CardTitle>Threshold alerts</CardTitle>
            <CardDescription>Raised once per threshold and period</CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          {alerts.isLoading ? (
            <LoadingBlock rows={3} />
          ) : !alerts.data?.filter((a) => budgetName.has(a.budgetId)).length ? (
            <p className="text-sm text-muted-foreground">No alerts have been raised.</p>
          ) : (
            <ul className="divide-y">
              {alerts.data
                .filter((a) => budgetName.has(a.budgetId))
                .slice(0, 20)
                .map((a) => (
                  <li
                    key={a.id}
                    className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5 text-sm"
                  >
                    <BellRing aria-hidden className="size-4 text-warning" />
                    <span className="font-medium">{budgetName.get(a.budgetId)?.name}</span>
                    <Badge variant="warning">{a.threshold}% reached</Badge>
                    <span className="text-muted-foreground">
                      {formatCurrency(a.actualAmount, a.currency)} spent in period from{" "}
                      {formatDate(a.periodStart)} · raised {formatDate(a.triggeredAt)}
                    </span>
                  </li>
                ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {editing && (
        <BudgetDialog
          budget={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
        />
      )}
      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{deleting?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              The budget and its alert history are removed. This is recorded in the audit log.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => deleting && remove.mutate(deleting.id)}
            >
              Delete budget
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function scopeLabel(b: Budget, names: { client?: string }): string {
  if (b.scopeType === "organization") return "Whole organization";
  return `${titleCase(b.scopeType)}${names.client ? ` · ${names.client}` : ""}`;
}

function BudgetCard({
  budget: b,
  status,
  loading,
  editable,
  onEdit,
  onDelete,
}: {
  budget: Budget;
  status?: BudgetWithStatus;
  loading: boolean;
  editable: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const clients = useClientMap();
  const s = status?.status;
  const pct = s?.utilization != null ? s.utilization * 100 : null;
  return (
    <Card className="p-5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-semibold wrap-anywhere">{b.name}</p>
          <p className="text-xs text-muted-foreground">
            {scopeLabel(b, { client: b.clientId ? clients.get(b.clientId)?.name : undefined })} ·{" "}
            {titleCase(b.period)}
          </p>
        </div>
        <div className="flex items-center gap-1">
          {!b.active ? (
            <Badge variant="muted">Paused</Badge>
          ) : s ? (
            <Badge variant={STATE_VARIANT[s.state]}>{BUDGET_STATE_LABELS[s.state]}</Badge>
          ) : null}
          {editable && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${b.name}`}>
                  <MoreHorizontal aria-hidden />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={onEdit}>Edit</DropdownMenuItem>
                <DropdownMenuItem onSelect={onDelete} className="text-destructive">
                  Delete
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>
      <div className="mt-4 flex items-baseline justify-between gap-2">
        <p className="text-2xl font-semibold tabular-nums">
          {s?.spent != null ? formatCurrency(s.spent, b.currency) : loading ? "…" : "—"}
        </p>
        <p className="text-sm text-muted-foreground tabular-nums">
          of {formatCurrency(b.amount, b.currency)}
        </p>
      </div>
      <div className="relative mt-2">
        <Progress
          value={Math.min(pct ?? 0, 100)}
          className="h-2"
          indicatorClassName={
            s?.state === "exceeded"
              ? "bg-danger"
              : s?.state === "warning"
                ? "bg-warning"
                : "bg-success"
          }
          aria-label={`${b.name}: ${pct != null ? formatPercent(pct / 100) : "no data"} used`}
        />
        {b.thresholds
          .filter((t) => t < 100)
          .map((t) => (
            <span
              key={t}
              aria-hidden
              title={`${t}% threshold`}
              className="absolute top-0 h-2 w-px bg-foreground/40"
              style={{ left: `${t}%` }}
            />
          ))}
      </div>
      <dl className="mt-3 grid grid-cols-[auto_auto_minmax(0,1fr)] gap-x-6 gap-y-2 text-xs">
        <div>
          <dt className="text-muted-foreground">Used</dt>
          <dd className="font-medium tabular-nums">
            {pct != null ? formatPercent(pct / 100) : "—"}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Spent</dt>
          <dd className="font-medium tabular-nums">
            {s?.spent != null ? formatCurrency(s.spent, b.currency, { compact: true }) : "—"}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Thresholds</dt>
          <dd className="font-medium tabular-nums">{b.thresholds.join(", ")}%</dd>
        </div>
      </dl>
      {status && status.unknownDays > 0 && (
        <p className="mt-2 text-xs text-muted-foreground">
          The cost of {status.unknownDays} day(s) in this period is not reported yet; spend covers
          the known days only and never counts unknown days as zero.
        </p>
      )}
      {status && status.otherCurrencies.length > 0 && (
        <p className="mt-2 text-xs text-warning">
          Spend in {status.otherCurrencies.join(", ")} in this scope is not included (no currency
          conversion).
        </p>
      )}
      {status && (
        <p className="mt-2 text-xs text-muted-foreground">
          Period {status.period.start} – {status.period.end}
        </p>
      )}
      {b.active && b.period === "monthly" && <BudgetForecastLine budget={b} />}
    </Card>
  );
}

/**
 * C3: Microsoft's forecast for the remaining days of the month in the budget's scope and
 * currency, shown beside spend and never added to it (no projected utilization is computed).
 */
function BudgetForecastLine({ budget: b }: { budget: Budget }) {
  const now = useNow();
  const today = toISODate(now);
  const forecast = useRepoQuery(["forecast", null], (r) => r.listCostForecast(null));
  if (b.scopeType === "project" || b.scopeType === "environment")
    return (
      <p className="mt-2 text-xs text-muted-foreground">
        Microsoft forecast: not available for a {b.scopeType} budget (Microsoft forecasts per
        subscription).
      </p>
    );
  if (!forecast.data) return null;
  const points = forecast.data.filter(
    (p) =>
      (b.scopeType === "organization" || p.clientId === b.clientId) &&
      (b.scopeType !== "subscription" || p.subscriptionId === b.subscriptionId),
  );
  const s = summarizeForecast(points, { from: today, to: monthEnd(today) });
  const amount = s.totals[b.currency];
  const others = Object.keys(s.totals).filter((c) => c !== b.currency);
  return (
    <p className="mt-2 text-xs text-muted-foreground" data-testid="budget-forecast">
      {amount != null ? (
        <>
          Microsoft forecast for the rest of this month:{" "}
          <span className="font-medium text-foreground tabular-nums">
            {formatCurrency(amount, b.currency)}
          </span>{" "}
          (shown separately; not added to spend)
        </>
      ) : (
        <>Microsoft forecast in {b.currency}: not available for this scope.</>
      )}
      {others.length > 0 && ` Forecast in ${others.join(", ")} is not included (no conversion).`}
    </p>
  );
}

function BudgetDialog({ budget, onClose }: { budget: Budget | null; onClose: () => void }) {
  const { organization } = useWorkspace();
  const { clientId: scopeClient } = useScope();
  const { data: clients = [] } = useClients();
  const { data: environments = [] } = useEnvironments();
  const form = useForm<BudgetFormInput, unknown, BudgetFormValues>({
    resolver: zodResolver(budgetFormSchema),
    defaultValues: {
      name: budget?.name ?? "",
      scopeType: budget?.scopeType ?? (scopeClient ? "client" : "organization"),
      clientId: budget?.clientId ?? scopeClient,
      subscriptionId: budget?.subscriptionId ?? null,
      projectId: budget?.projectId ?? null,
      environmentId: budget?.environmentId ?? null,
      amount: budget ? String(budget.amount) : "",
      currency: budget?.currency ?? organization.defaultCurrency,
      period: budget?.period ?? "monthly",
      thresholds: budget ? budget.thresholds.join(", ") : "50, 80, 100",
      active: budget?.active ?? true,
    },
  });
  const scopeType = useWatch({ control: form.control, name: "scopeType" });
  const clientId = useWatch({ control: form.control, name: "clientId" });
  const { data: subs = [] } = useSubscriptions(clientId);
  const { data: projects = [] } = useProjects(clientId);
  const save = useRepoMutation(
    (r, v: BudgetFormValues) =>
      r.saveBudget({
        id: budget?.id,
        ...normalizeBudgetScope(v),
        thresholds: [...v.thresholds].sort((a, b) => a - b),
      }),
    {
      success: budget ? "Budget updated" : "Budget created",
      invalidate: ["budgets", "actions"],
      onSuccess: onClose,
    },
  );
  const err = form.formState.errors;
  const needsClient = ["client", "subscription", "project"].includes(scopeType);

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{budget ? "Edit budget" : "New budget"}</DialogTitle>
          <DialogDescription>
            Amounts are tracked in a single currency; other currencies are excluded.
          </DialogDescription>
        </DialogHeader>
        <form
          id="budget-form"
          className="grid gap-4"
          onSubmit={form.handleSubmit((v) => save.mutate(v))}
          noValidate
        >
          <FormField label="Name" error={err.name?.message} htmlFor="b-name">
            <Input id="b-name" {...form.register("name")} aria-invalid={!!err.name} />
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="Scope" htmlFor="b-scope">
              <Controller
                control={form.control}
                name="scopeType"
                render={({ field }) => (
                  <Select value={field.value} onValueChange={field.onChange}>
                    <SelectTrigger id="b-scope" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="organization">Whole organization</SelectItem>
                      <SelectItem value="client">Client</SelectItem>
                      <SelectItem value="subscription">Subscription</SelectItem>
                      <SelectItem value="project">Project</SelectItem>
                      <SelectItem value="environment">Environment</SelectItem>
                    </SelectContent>
                  </Select>
                )}
              />
            </FormField>
            <FormField label="Period" htmlFor="b-period">
              <Controller
                control={form.control}
                name="period"
                render={({ field }) => (
                  <Select value={field.value} onValueChange={field.onChange}>
                    <SelectTrigger id="b-period" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="monthly">Monthly</SelectItem>
                      <SelectItem value="quarterly">Quarterly</SelectItem>
                      <SelectItem value="annual">Annual</SelectItem>
                    </SelectContent>
                  </Select>
                )}
              />
            </FormField>
          </div>
          {(needsClient || scopeType === "environment") && (
            <FormField
              label={scopeType === "environment" ? "Client (optional)" : "Client"}
              error={err.clientId?.message}
              htmlFor="b-client"
            >
              <Controller
                control={form.control}
                name="clientId"
                render={({ field }) => (
                  <Select
                    value={field.value ?? "__none__"}
                    onValueChange={(v) => field.onChange(v === "__none__" ? null : v)}
                  >
                    <SelectTrigger id="b-client" className="w-full" aria-invalid={!!err.clientId}>
                      <SelectValue placeholder="Select a client" />
                    </SelectTrigger>
                    <SelectContent>
                      {scopeType === "environment" && (
                        <SelectItem value="__none__">All clients</SelectItem>
                      )}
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
          )}
          {scopeType === "subscription" && (
            <IdSelect
              form={form}
              name="subscriptionId"
              label="Subscription"
              options={subs.map((s) => ({ value: s.id, label: s.displayName }))}
              error={err.subscriptionId?.message}
            />
          )}
          {scopeType === "project" && (
            <IdSelect
              form={form}
              name="projectId"
              label="Project"
              options={projects.map((p) => ({ value: p.id, label: p.name }))}
              error={err.projectId?.message}
            />
          )}
          {scopeType === "environment" && (
            <IdSelect
              form={form}
              name="environmentId"
              label="Environment"
              options={environments.map((e) => ({ value: e.id, label: e.name }))}
              error={err.environmentId?.message}
            />
          )}
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_7rem]">
            <FormField label="Amount" error={err.amount?.message} htmlFor="b-amount">
              <Input
                id="b-amount"
                inputMode="decimal"
                {...form.register("amount")}
                aria-invalid={!!err.amount}
              />
            </FormField>
            <FormField label="Currency" error={err.currency?.message} htmlFor="b-currency">
              <Input
                id="b-currency"
                maxLength={3}
                className="uppercase"
                {...form.register("currency", { setValueAs: (v: string) => v.toUpperCase() })}
                aria-invalid={!!err.currency}
              />
            </FormField>
          </div>
          <FormField
            label="Alert thresholds (% of amount)"
            error={err.thresholds?.message}
            htmlFor="b-thresholds"
            hint="Comma-separated, e.g. 50, 80, 100"
          >
            <Input
              id="b-thresholds"
              {...form.register("thresholds")}
              aria-invalid={!!err.thresholds}
              aria-describedby={err.thresholds ? "b-thresholds-error" : "b-thresholds-hint"}
            />
          </FormField>
          <Controller
            control={form.control}
            name="active"
            render={({ field }) => (
              <div className="flex items-center gap-2">
                <Switch id="b-active" checked={field.value} onCheckedChange={field.onChange} />
                <Label htmlFor="b-active">Active</Label>
              </div>
            )}
          />
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="budget-form" disabled={save.isPending}>
            {save.isPending ? "Saving…" : budget ? "Save changes" : "Create budget"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function IdSelect({
  form,
  name,
  label,
  options,
  error,
}: {
  form: ReturnType<typeof useForm<BudgetFormInput, unknown, BudgetFormValues>>;
  name: "subscriptionId" | "projectId" | "environmentId";
  label: string;
  options: { value: string; label: string }[];
  error?: string;
}) {
  return (
    <FormField label={label} error={error} htmlFor={`b-${name}`}>
      <Controller
        control={form.control}
        name={name}
        render={({ field }) => (
          <Select value={field.value ?? ""} onValueChange={field.onChange}>
            <SelectTrigger id={`b-${name}`} className="w-full" aria-invalid={!!error}>
              <SelectValue placeholder={`Select ${label.toLowerCase()}`} />
            </SelectTrigger>
            <SelectContent>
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
}

"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { Pencil, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { BarList } from "@/components/shared/charts";
import { DataTable } from "@/components/shared/data-table";
import { FormField } from "@/components/shared/form-field";
import { PageHeader } from "@/components/shared/page-header";
import { StatTile } from "@/components/shared/stat-tile";
import { ErrorState, LoadingBlock } from "@/components/shared/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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
import { fetchAllResources, truncationNotice } from "@/lib/data/fetch-all";
import { TruncationNotice } from "@/features/shared/truncation-notice";
import { useClientMap, useRepoMutation, useRepoQuery } from "@/lib/data/hooks";
import { isRefined, useScope } from "@/lib/data/scope-context";
import { resourceScopeQuery } from "@/features/shared/scope-filter";
import { ScopeNotice } from "@/features/shared/scope-notice";
import { useCan, useHref } from "@/lib/data/workspace-context";
import { formatNumber, formatPercent } from "@/lib/domain/format";
import { effectivePolicy, summarizeGovernance } from "@/lib/domain/governance";
import { typeLabel } from "@/lib/domain/resource-types";
import type { GovernancePolicy, Resource } from "@/lib/domain/types";
import {
  governancePolicySchema,
  type GovernancePolicyFormInput,
  type GovernancePolicyFormValues,
} from "@/lib/validation/estate";

export function GovernancePage() {
  const scope = useScope();
  const { clientId } = scope;
  const refine = resourceScopeQuery(scope);
  const href = useHref();
  const data = useRepoQuery(["governance", clientId, refine], async (r) => {
    const [res, policies, clients, budgets] = await Promise.all([
      // Resources of the top-bar scope (G-01).
      fetchAllResources(r, { clientId, ...refine }),
      r.listPolicies(),
      r.listClients(),
      r.listBudgets(clientId),
    ]);
    const scopedClients = clientId ? clients.filter((c) => c.id === clientId) : clients;
    return {
      summary: summarizeGovernance({
        resources: res.rows,
        policies,
        clients: scopedClients,
        budgets,
      }),
      policies,
      truncated: res.truncated ? truncationNotice(res) : null,
    };
  });
  if (data.error) return <ErrorState error={data.error} onRetry={() => void data.refetch()} />;
  const s = data.data?.summary;
  const pct = (n: number) => (s && s.totalResources ? formatPercent(n / s.totalResources) : "—");

  return (
    <>
      <PageHeader
        title="Governance"
        description="Tagging, ownership, classification and budget coverage against your policies. Untaggable child resources (such as subnets) are governed through their parent."
      />
      <ScopeNotice
        filter={{
          refined: isRefined(scope),
          error: null,
          truncated: false,
          excludedClientLevel: null,
        }}
        message="Tagging, ownership and classification cover the resources in the selected scope. Budget coverage is measured per client."
      />
      {!s ? (
        <LoadingBlock rows={8} />
      ) : (
        <>
          <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
            <StatTile
              label="Governance score"
              value={s.score === null ? "—" : `${s.score}/100`}
              icon={<ShieldCheck />}
              tone={
                s.score === null
                  ? "default"
                  : s.score >= 80
                    ? "success"
                    : s.score >= 50
                      ? "warning"
                      : "danger"
              }
              hint="Tags, environment, ownership and budgets"
            />
            <StatTile
              label="Fully tagged"
              value={pct(s.fullyTagged)}
              hint={`${formatNumber(s.fullyTagged)} of ${formatNumber(s.totalResources)}`}
            />
            <StatTile
              label="Environment assigned"
              value={pct(s.environmentClassified)}
              href={href("/projects")}
            />
            <StatTile
              label="Owner tag present"
              value={pct(s.totalResources - s.unowned)}
              hint={`${formatNumber(s.unowned)} without an owner`}
            />
            <StatTile
              label="Clients with a budget"
              value={s.totalClients ? `${s.clientsWithBudget} of ${s.totalClients}` : "—"}
              href={href("/budgets")}
            />
          </div>
          <TruncationNotice notice={data.data?.truncated} />
          <div className="grid gap-6 xl:grid-cols-3">
            <Card>
              <CardHeader>
                <div>
                  <CardTitle>Required tag coverage</CardTitle>
                  <CardDescription>
                    Share of taggable resources carrying each required tag
                  </CardDescription>
                </div>
              </CardHeader>
              <CardContent>
                <BarList
                  items={s.tagCoverage.map((t) => ({
                    key: t.tag,
                    label: t.tag,
                    value: t.ratio * 100,
                    hint: `${t.covered}/${t.total}`,
                  }))}
                  format={(v) => `${Math.round(v)}%`}
                  emptyLabel="No required tags configured."
                />
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <div>
                  <CardTitle>Owners</CardTitle>
                  <CardDescription>From the Owner tag</CardDescription>
                </div>
              </CardHeader>
              <CardContent>
                <BarList
                  items={s.owners
                    .slice(0, 8)
                    .map((o) => ({ key: o.owner, label: o.owner, value: o.count }))}
                  format={(v) => formatNumber(v)}
                  colorIndex={1}
                  emptyLabel="No resource has an Owner tag."
                />
              </CardContent>
            </Card>
            <PoliciesCard policies={data.data?.policies ?? []} />
          </div>
          <Card className="mt-6">
            <CardHeader>
              <div>
                <CardTitle>Resources missing required tags</CardTitle>
                <CardDescription>
                  {formatNumber(s.missingTagResources.length)} resources
                </CardDescription>
              </div>
            </CardHeader>
            <CardContent>
              <DataTable<{ resource: Resource; missing: string[] }>
                data={s.missingTagResources}
                getRowId={(x) => x.resource.id}
                dense
                empty="Every taggable resource has its required tags."
                columns={[
                  {
                    id: "name",
                    header: "Resource",
                    accessorFn: (x) => x.resource.name,
                    cell: ({ row }) => (
                      <Link
                        href={href(`/inventory/${row.original.resource.id}`)}
                        className="font-medium hover:underline"
                      >
                        {row.original.resource.name}
                      </Link>
                    ),
                  },
                  {
                    id: "type",
                    header: "Type",
                    accessorFn: (x) => typeLabel(x.resource.providerType, x.resource.kind),
                  },
                  {
                    id: "rg",
                    header: "Resource group",
                    accessorFn: (x) => x.resource.resourceGroup ?? "—",
                  },
                  {
                    id: "missing",
                    header: "Missing",
                    accessorFn: (x) => x.missing.length,
                    cell: ({ row }) => (
                      <div className="flex flex-wrap gap-1">
                        {row.original.missing.map((t) => (
                          <Badge key={t} variant="warning">
                            {t}
                          </Badge>
                        ))}
                      </div>
                    ),
                  },
                ]}
              />
            </CardContent>
          </Card>
        </>
      )}
    </>
  );
}

function PoliciesCard({ policies }: { policies: GovernancePolicy[] }) {
  const can = useCan();
  const { clientId } = useScope();
  const clients = useClientMap();
  const [editing, setEditing] = useState<{
    clientId: string | null;
    policy: GovernancePolicy | null;
  } | null>(null);
  const orgPolicy = policies.find((p) => p.clientId === null) ?? null;
  const effective = effectivePolicy(policies, clientId);
  const scopedOverride = clientId ? (policies.find((p) => p.clientId === clientId) ?? null) : null;
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Policy</CardTitle>
          <CardDescription>
            {clientId
              ? scopedOverride
                ? `Client override for ${clients.get(clientId)?.name ?? "this client"}`
                : "Organization default (no client override)"
              : "Organization default; clients may override it"}
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="grid gap-3 text-sm">
        {effective ? (
          <>
            <div>
              <p className="mb-1 text-xs text-muted-foreground">Required tags</p>
              <div className="flex flex-wrap gap-1">
                {effective.requiredTags.length ? (
                  effective.requiredTags.map((t) => (
                    <Badge key={t} variant="outline">
                      {t}
                    </Badge>
                  ))
                ) : (
                  <span className="text-muted-foreground">None</span>
                )}
              </div>
            </div>
            <ul className="grid gap-1">
              <li>Environment required: {effective.requireEnvironment ? "Yes" : "No"}</li>
              <li>Project required: {effective.requireProject ? "Yes" : "No"}</li>
              <li>Budget required per client: {effective.requireBudget ? "Yes" : "No"}</li>
            </ul>
          </>
        ) : (
          <p className="text-muted-foreground">No active policy. Nothing is required.</p>
        )}
        {can("governance.manage") && (
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => setEditing({ clientId: null, policy: orgPolicy })}
            >
              <Pencil aria-hidden /> Edit organization default
            </Button>
            {clientId && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => setEditing({ clientId, policy: scopedOverride })}
              >
                {scopedOverride ? "Edit client override" : "Add client override"}
              </Button>
            )}
          </div>
        )}
      </CardContent>
      {editing && (
        <PolicyDialog
          clientId={editing.clientId}
          policy={editing.policy}
          fallback={orgPolicy}
          clientName={editing.clientId ? clients.get(editing.clientId)?.name : undefined}
          onClose={() => setEditing(null)}
        />
      )}
    </Card>
  );
}

function PolicyDialog({
  clientId,
  policy,
  fallback,
  clientName,
  onClose,
}: {
  clientId: string | null;
  policy: GovernancePolicy | null;
  fallback: GovernancePolicy | null;
  clientName?: string;
  onClose: () => void;
}) {
  const base = policy ?? fallback;
  const form = useForm<GovernancePolicyFormInput, unknown, GovernancePolicyFormValues>({
    resolver: zodResolver(governancePolicySchema),
    defaultValues: {
      requiredTags: (base?.requiredTags ?? ["Owner", "Environment", "CostCenter"]).join(", "),
      requireEnvironment: base?.requireEnvironment ?? true,
      requireProject: base?.requireProject ?? false,
      requireBudget: base?.requireBudget ?? true,
      enabled: base?.enabled ?? true,
    },
  });
  const save = useRepoMutation(
    (r, v: GovernancePolicyFormValues) => r.savePolicy({ id: policy?.id, clientId, ...v }),
    {
      success: "Policy saved",
      invalidate: ["governance", "policies"],
      onSuccess: onClose,
    },
  );
  const err = form.formState.errors;
  const toggle = (
    name: "requireEnvironment" | "requireProject" | "requireBudget" | "enabled",
    label: string,
  ) => (
    <Controller
      control={form.control}
      name={name}
      render={({ field }) => (
        <div className="flex items-center gap-2">
          <Switch id={`g-${name}`} checked={field.value} onCheckedChange={field.onChange} />
          <Label htmlFor={`g-${name}`}>{label}</Label>
        </div>
      )}
    />
  );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {clientId ? `Policy for ${clientName ?? "client"}` : "Organization policy"}
          </DialogTitle>
          <DialogDescription>
            Policies only affect CloudLedger&apos;s compliance reporting. Nothing is enforced in
            Azure.
          </DialogDescription>
        </DialogHeader>
        <form
          id="policy-form"
          noValidate
          className="grid gap-4"
          onSubmit={form.handleSubmit((v) => save.mutate(v))}
        >
          <FormField
            label="Required tags"
            htmlFor="g-tags"
            error={err.requiredTags?.message}
            hint="Comma-separated, matched case-insensitively"
          >
            <Input id="g-tags" {...form.register("requiredTags")} />
          </FormField>
          {toggle("requireEnvironment", "Every resource needs an environment")}
          {toggle("requireProject", "Every resource needs a project")}
          {toggle("requireBudget", "Every client needs a budget")}
          {toggle("enabled", "Policy enabled")}
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="policy-form" disabled={save.isPending}>
            {save.isPending ? "Saving…" : "Save policy"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

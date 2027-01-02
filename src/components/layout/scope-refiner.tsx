"use client";

import { ListFilter, X } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useConnections, useEnvironments, useProjects, useSubscriptions } from "@/lib/data/hooks";
import { isRefined, useScope, type Refinement } from "@/lib/data/scope-context";
import { subscriptionsByTenant, type TenantSubscriptions } from "@/lib/domain/tenant-groups";
import { cn } from "@/lib/utils";

const ALL = "__all";

/** Names of the selected subscription, project and environment (null while unknown). */
export function useRefinementNames() {
  const scope = useScope();
  const { data: subscriptions } = useSubscriptions(scope.clientId);
  const { data: projects } = useProjects(scope.clientId);
  const { data: environments } = useEnvironments();
  return {
    subscription: scope.subscriptionId
      ? (subscriptions?.find((s) => s.id === scope.subscriptionId)?.displayName ?? null)
      : null,
    project: scope.projectId
      ? (projects?.find((p) => p.id === scope.projectId)?.name ?? null)
      : null,
    environment: scope.environmentId
      ? (environments?.find((e) => e.id === scope.environmentId) ?? null)
      : null,
  };
}

/**
 * Drops a stored subscription, project or environment that no longer exists or is no longer
 * accessible, once the lists are known. Rendered once by the shell.
 */
export function ScopeGuard() {
  const scope = useScope();
  const { setRefinement } = scope;
  const subs = useSubscriptions(scope.clientId);
  const projects = useProjects(scope.clientId);
  const envs = useEnvironments();
  useEffect(() => {
    const patch: Partial<Refinement> = {};
    if (scope.subscriptionId && subs.data && !subs.data.some((s) => s.id === scope.subscriptionId))
      patch.subscriptionId = null;
    if (scope.projectId && projects.data && !projects.data.some((p) => p.id === scope.projectId))
      patch.projectId = null;
    if (scope.environmentId && envs.data && !envs.data.some((e) => e.id === scope.environmentId))
      patch.environmentId = null;
    if (Object.keys(patch).length) setRefinement(patch);
  }, [
    scope.subscriptionId,
    scope.projectId,
    scope.environmentId,
    subs.data,
    projects.data,
    envs.data,
    setRefinement,
  ]);
  return null;
}

/**
 * Top-bar control that narrows the client/organization scope to a subscription, project
 * and/or environment (R8.4: organization, client, subscription, project and environment views).
 */
export function ScopeRefiner({
  className,
  iconOnlyWhenNarrow = false,
}: {
  className?: string;
  /** Leaves the room to the other scope controls on a phone; the button keeps its name. */
  iconOnlyWhenNarrow?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const scope = useScope();
  const names = useRefinementNames();
  const { data: subscriptions = [] } = useSubscriptions(scope.clientId);
  const { data: connections } = useConnections(scope.clientId);
  const tenants = subscriptionsByTenant(subscriptions, connections ?? []);
  const tenant = tenants.find((t) => t.subscriptions.some((s) => s.id === scope.subscriptionId));
  const { data: projects = [] } = useProjects(scope.clientId);
  const { data: environments = [] } = useEnvironments();
  const id = useId();
  const refined = isRefined(scope);
  const parts = [names.subscription, names.project, names.environment?.name ?? null].filter(
    Boolean,
  );
  const activeProjects = projects.filter((p) => !p.archivedAt || p.id === scope.projectId);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant={refined ? "secondary" : "ghost"}
          size="sm"
          aria-label={
            refined ? `Scope refined to ${parts.join(", ") || "selection"}` : "Refine scope"
          }
          data-testid="scope-refiner"
          className={cn("max-w-[16rem] gap-1.5", className)}
        >
          <ListFilter aria-hidden />
          <span className={cn("truncate", iconOnlyWhenNarrow && "max-sm:hidden")}>
            {refined ? parts.join(" · ") || "Refined" : "Refine"}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-72 space-y-3" align="start">
        <p className="text-xs text-muted-foreground">
          Narrow every page to a subscription, project or environment.
          {!scope.clientId && " Select a client to choose a subscription or project."}
        </p>
        <Field id={`${id}-sub`} label="Subscription">
          <Select
            value={scope.subscriptionId ?? ALL}
            disabled={!scope.clientId}
            onValueChange={(v) => scope.setRefinement({ subscriptionId: v === ALL ? null : v })}
          >
            <SelectTrigger id={`${id}-sub`} size="sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All subscriptions</SelectItem>
              {tenants.map((t) => (
                <SelectGroup key={t.tenantId ?? ""}>
                  <SelectLabel className="wrap-anywhere">{tenantLabel(t)}</SelectLabel>
                  {t.subscriptions.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      {s.displayName}
                    </SelectItem>
                  ))}
                </SelectGroup>
              ))}
            </SelectContent>
          </Select>
          {tenant && (
            <p className="text-xs wrap-anywhere text-muted-foreground" data-testid="scope-tenant">
              {tenantLabel(tenant)}. Data of Microsoft Entra directories belongs to a whole tenant
              and is not narrowed.
            </p>
          )}
        </Field>
        <Field id={`${id}-proj`} label="Project">
          <Select
            value={scope.projectId ?? ALL}
            disabled={!scope.clientId}
            onValueChange={(v) => scope.setRefinement({ projectId: v === ALL ? null : v })}
          >
            <SelectTrigger id={`${id}-proj`} size="sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All projects</SelectItem>
              {activeProjects.map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  {p.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field id={`${id}-env`} label="Environment">
          <Select
            value={scope.environmentId ?? ALL}
            onValueChange={(v) => scope.setRefinement({ environmentId: v === ALL ? null : v })}
          >
            <SelectTrigger id={`${id}-env`} size="sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All environments</SelectItem>
              {environments.map((e) => (
                <SelectItem key={e.id} value={e.id}>
                  {e.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        {refined && (
          <Button
            variant="ghost"
            size="sm"
            className="w-full"
            onClick={() =>
              scope.setRefinement({ subscriptionId: null, projectId: null, environmentId: null })
            }
          >
            <X aria-hidden /> Clear refinement
          </Button>
        )}
      </PopoverContent>
    </Popover>
  );
}

const tenantLabel = (t: TenantSubscriptions) =>
  t.tenantId ? `Tenant ${t.name ?? t.tenantId}` : "Tenant not confirmed";

function Field({ id, label, children }: { id: string; label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="text-xs font-medium">
        {label}
      </label>
      {children}
    </div>
  );
}

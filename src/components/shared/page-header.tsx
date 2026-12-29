"use client";

import { Building2, Globe2 } from "lucide-react";
import type { ReactNode } from "react";
import { useRefinementNames } from "@/components/layout/scope-refiner";
import { useScopeClient } from "@/lib/data/hooks";
import { useScope } from "@/lib/data/scope-context";

export function PageHeader({
  title,
  description,
  help,
  actions,
  scoped = true,
}: {
  title: string;
  description?: ReactNode;
  /** "About this data": what the page contains, for the reader who asks. */
  help?: ReactNode;
  actions?: ReactNode;
  /**
   * Whether the page content follows the top-bar scope: `true` for the full scope, `"client"`
   * for pages organized per client (connections, projects, audit) that a subscription,
   * project or environment does not narrow.
   */
  scoped?: boolean | "client";
}) {
  return (
    <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        {scoped && <ScopeLabel clientOnly={scoped === "client"} />}
        <div className="flex flex-wrap items-center gap-x-3">
          <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">{title}</h1>
          {help}
        </div>
        {description && (
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground">{description}</p>
        )}
      </div>
      {actions && (
        <div className="flex flex-wrap items-center gap-2 sm:max-w-[50%] sm:shrink-0 sm:justify-end">
          {actions}
        </div>
      )}
    </div>
  );
}

export function ScopeLabel({ clientOnly = false }: { clientOnly?: boolean }) {
  const client = useScopeClient();
  const names = useRefinementNames();
  const scope = useScope();
  const refinements = [
    scope.subscriptionId ? `Subscription: ${names.subscription ?? "…"}` : null,
    scope.projectId ? `Project: ${names.project ?? "…"}` : null,
    scope.environmentId ? `Environment: ${names.environment?.name ?? "…"}` : null,
  ].filter((x): x is string => !!x);
  return (
    <p
      data-testid="scope-label"
      className="mb-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs font-medium tracking-wide text-muted-foreground uppercase"
    >
      {client ? (
        <>
          <Building2 aria-hidden className="size-3.5" />
          <span aria-hidden className="size-2 rounded-full" style={{ background: client.color }} />
          <span className="min-w-0 wrap-anywhere">{client.name}</span>
        </>
      ) : (
        <>
          <Globe2 aria-hidden className="size-3.5" /> All clients
        </>
      )}
      {clientOnly && refinements.length > 0 && (
        <span className="tracking-normal normal-case">
          · subscription, project and environment do not apply to this page
        </span>
      )}
      {!clientOnly &&
        refinements.map((r) => (
          <span key={r} className="flex items-center gap-1.5">
            <span aria-hidden>›</span>
            {r}
          </span>
        ))}
    </p>
  );
}

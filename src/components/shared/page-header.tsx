"use client";

import { Building2, Globe2 } from "lucide-react";
import type { ReactNode } from "react";
import { useScopeClient } from "@/lib/data/hooks";

export function PageHeader({
  title,
  description,
  actions,
  scoped = true,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  /** Whether the page content follows the top-bar client scope. */
  scoped?: boolean;
}) {
  return (
    <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        {scoped && <ScopeLabel />}
        <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">{title}</h1>
        {description && (
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground">{description}</p>
        )}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function ScopeLabel() {
  const client = useScopeClient();
  return (
    <p className="mb-1 flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase">
      {client ? (
        <>
          <Building2 aria-hidden className="size-3.5" />
          <span aria-hidden className="size-2 rounded-full" style={{ background: client.color }} />
          {client.name}
        </>
      ) : (
        <>
          <Globe2 aria-hidden className="size-3.5" /> All clients
        </>
      )}
    </p>
  );
}

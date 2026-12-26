"use client";

import { ListFilter } from "lucide-react";
import { ErrorState } from "@/components/shared/states";
import { TruncationNotice } from "./truncation-notice";
import type { ScopeFilter } from "./scope-filter";

/** Beside items of Microsoft Graph on a page with a refined scope. */
export const WHOLE_TENANT_ITEMS =
  "Items of Microsoft Entra directories stay: a directory belongs to a whole tenant, not to a subscription, project or environment.";

/**
 * States what a subscription / project / environment scope leaves out of a page (G-01), and
 * that the page is incomplete when the scope's resources could not all be read.
 */
export function ScopeNotice({
  filter,
  note,
  message,
}: {
  filter: Pick<ScopeFilter, "refined" | "error" | "truncated" | "excludedClientLevel">;
  /** Page-specific addition, for example what a refined scope cannot show. */
  note?: string | null;
  /** Replaces the default description of what the page shows in a refined scope. */
  message?: string;
}) {
  if (!filter.refined) return null;
  if (filter.error) return <ErrorState error={filter.error} />;
  return (
    <>
      <TruncationNotice
        notice={
          filter.truncated
            ? "This scope has more resources than the browser reads at once; items of resources beyond that bound are not shown. Narrow the scope for complete results."
            : null
        }
      />
      <p
        role="note"
        data-testid="scope-notice"
        className="mb-4 flex items-start gap-2 text-xs text-muted-foreground"
      >
        <ListFilter aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        <span>
          {message ??
            `Showing items of resources in the selected scope. ${filter.excludedClientLevel ?? ""}`}
          {note ? ` ${note}` : ""}
        </span>
      </p>
    </>
  );
}

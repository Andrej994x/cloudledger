"use client";

import type { ReactNode } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { useNow } from "@/lib/data/use-now";
import { useWorkspace } from "@/lib/data/workspace-context";
import type { Capability } from "@/lib/domain/types";
import type { ConnectionsLookup } from "./connections-lookup";
import { readDetails } from "./read-details";
import { tileCount } from "./tile-count";

/**
 * Value, hint and details of a tile that counts records of one Microsoft source (C7.3). While
 * the records or the connections load nothing is stated; a source that was not read, or records
 * that could not be loaded, never show as 0.
 */
export function useSourceTile({
  capability,
  source,
  connections,
  isLoading,
  error,
}: {
  capability: Capability;
  source: string;
  connections: ConnectionsLookup;
  isLoading: boolean;
  error: unknown;
}) {
  const { organization } = useWorkspace();
  const now = useNow();
  return (
    n: number,
    hint: ReactNode,
    /** The page already shows the source's read state: the tile does not repeat it. */
    { brief = false }: { brief?: boolean } = {},
  ): { value: ReactNode; hint: ReactNode; details?: ReactNode } => {
    const loading = <Skeleton className="h-7 w-20" />;
    if (isLoading && !error) return { value: loading, hint };
    const t = tileCount(n, capability, connections, source, error, {
      now,
      staleAfterHours: organization.settings.stale_after_hours,
    });
    if (t.value === null) return { value: loading, hint };
    const counted = /^\d/.test(t.value);
    const value = counted ? (
      t.value
    ) : (
      <span className="text-base text-muted-foreground" data-testid="count-unconfirmed">
        {t.value}
      </span>
    );
    if (brief)
      return {
        value,
        hint: counted || error ? (error ? t.hint : hint) : "This is not a count of zero.",
      };
    return { value, hint: t.hint ?? hint, details: readDetails(t.reads, source) };
  };
}

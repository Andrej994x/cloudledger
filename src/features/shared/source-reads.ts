"use client";

import { useMemo } from "react";
import { useNow } from "@/lib/data/use-now";
import { useWorkspace } from "@/lib/data/workspace-context";
import { sourceReads, type SourceRead } from "@/lib/domain/read-status";
import type { Capability, Connection } from "@/lib/domain/types";

/** The read of one source per connection, judged now with the organization's threshold. */
export function useSourceReads(
  connections: readonly Connection[],
  capability: Capability,
): SourceRead[] {
  const { organization } = useWorkspace();
  const now = useNow();
  const hours = organization.settings.stale_after_hours;
  return useMemo(
    () => sourceReads(connections, capability, now, hours),
    [connections, capability, now, hours],
  );
}

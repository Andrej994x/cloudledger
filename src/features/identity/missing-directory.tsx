"use client";

import { Button } from "@/components/ui/button";
import { useClientName, useGraphConnections } from "@/lib/data/hooks";
import { useScope } from "@/lib/data/scope-context";

/**
 * A directory the address names that this view cannot show. It is said, and never replaced by the
 * rows of other directories: the link was about this one.
 */
export function MissingDirectory({ id, onShowAll }: { id: string; onShowAll?: () => void }) {
  const { clientId, setClientId } = useScope();
  const clientName = useClientName();
  const graph = useGraphConnections();
  if (graph.isLoading) return null;
  const found = graph.data?.find((c) => c.id === id);
  const elsewhere = found && !!clientId && found.clientId !== clientId ? found : null;
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-warning/40 bg-warning-soft p-3 text-sm"
    >
      <span>
        {elsewhere
          ? `This directory belongs to ${clientName(elsewhere.clientId)}, not to the selected client.`
          : found
            ? "This directory is disconnected. It is no longer read, so nothing is shown about it here."
            : graph.data
              ? "This directory is not available. It was removed, or you have no access to its client."
              : "This directory is not in this view. Whether it belongs to another client could not be loaded."}
      </span>
      {elsewhere && (
        <Button size="sm" variant="outline" onClick={() => setClientId(elsewhere.clientId)}>
          Switch to {clientName(elsewhere.clientId)}
        </Button>
      )}
      {onShowAll && (
        <Button size="sm" variant="outline" onClick={onShowAll}>
          Show all directories
        </Button>
      )}
    </div>
  );
}

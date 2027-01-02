"use client";

import { ContactRound } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { useDirectoryTitle } from "@/lib/data/hooks";
import { useCan, useHref, useWorkspace } from "@/lib/data/workspace-context";
import { disconnectedText } from "@/lib/domain/directory-read";
import type { GraphConnection } from "@/lib/domain/types";
import type { RowProps } from "./azure-row";
import { rowFacts, RowNotices, rowStatus, rowSync } from "./row-parts";
import { Notice, ServiceRow } from "./service-row";
import { useServiceStatus } from "./use-service-status";

/** The Microsoft Entra directory of a tenant, read through Microsoft Graph. */
export function GraphRow({
  connection: c,
  of,
  state,
  syncing,
  onSync,
  onOpen,
  credential,
  note,
}: RowProps & { connection: GraphConnection }) {
  const can = useCan();
  const href = useHref();
  const { mode, organization } = useWorkspace();
  const title = useDirectoryTitle();
  const service = useServiceStatus(c, state);
  const gone = disconnectedText(c);
  return (
    <ServiceRow
      testId={`graph-connection-${c.id}`}
      icon={ContactRound}
      title="Microsoft Graph"
      of={of}
      name={title(c)}
      onOpen={() => onOpen()}
      synthetic={c.isSynthetic && mode === "live" && !organization.isDemo}
      status={rowStatus(service)}
      facts={rowFacts(service, state)}
      notice={
        <RowNotices {...{ connection: c, service, onOpen, credential }}>
          {note}
          {gone && <Notice>{gone}</Notice>}
        </RowNotices>
      }
      actions={
        can("identity.view") &&
        service.reads.read && (
          <Button size="sm" variant="ghost" asChild>
            <Link
              href={href(`/identity?connection=${c.id}`)}
              aria-label={`Identity of ${title(c)}`}
            >
              Identity
            </Link>
          </Button>
        )
      }
      sync={
        can("sync.trigger") && c.status !== "disabled"
          ? rowSync(c, service, state, syncing, onSync)
          : undefined
      }
    />
  );
}

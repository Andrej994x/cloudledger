"use client";

import { SourceStateBadge } from "@/features/shared/capability-read-state";
import {
  DetailsPopover,
  DirectoryReadList,
  RelationReadList,
} from "@/features/shared/read-details";
import { useNow } from "@/lib/data/use-now";
import { useWorkspace } from "@/lib/data/workspace-context";
import {
  CAPABILITY_OF_TYPE,
  DIRECTORY_LABEL,
  RELATION_LABEL,
  TYPE_OF_RELATION,
} from "@/lib/domain/directory";
import { directoryReads, directoryReadText, lastReadText } from "@/lib/domain/directory-read";
import { relationReads } from "@/lib/domain/directory-relations";
import type { GraphConnection } from "@/lib/domain/types";

/** The state of every list and relation of one directory. */
export function useDirectoryReads(c: GraphConnection) {
  const { organization } = useWorkspace();
  const now = useNow();
  const hours = organization.settings.stale_after_hours;
  return {
    lists: directoryReads(c, now, hours),
    relations: relationReads(c, now, hours),
  };
}

/**
 * How far a directory was read, once: one line when everything is complete and current, and
 * otherwise only what is not, each with its reason (H-07). The dates of every read are in the
 * details.
 */
export function ReadSummary({ connection: c }: { connection: GraphConnection }) {
  const { lists, relations } = useDirectoryReads(c);
  const openLists = lists.filter((r) => r.state !== "complete");
  // Nothing is said about owners or members while the list they belong to is missing itself.
  const openRelations = relations.filter(
    (r) =>
      r.state !== "complete" &&
      !!c.capabilities[CAPABILITY_OF_TYPE[TYPE_OF_RELATION[r.relation]]]?.lastCompleteAt,
  );
  const open = [
    ...openLists.map((r) => ({
      key: r.type,
      state: r.state,
      label: DIRECTORY_LABEL[r.type],
      text: directoryReadText(r),
    })),
    ...openRelations.map((r) => ({
      key: r.relation,
      state: r.state,
      label: RELATION_LABEL[r.relation],
      text: r.text,
    })),
  ];
  return (
    <div className="grid gap-1.5 text-xs" data-testid="read-summary">
      <p className="flex flex-wrap items-center gap-x-2 text-muted-foreground">
        {lastReadText(lists)}
        <DetailsPopover label="All reads" title="Reads of this directory">
          <DirectoryReadList reads={lists.map((read) => ({ read }))} />
          <div className="mt-2.5 border-t pt-2.5">
            <RelationReadList reads={relations} />
          </div>
        </DetailsPopover>
      </p>
      {open.length > 0 && (
        <ul className="grid gap-1">
          {open.map((r) => (
            <li
              key={r.key}
              className="flex flex-wrap items-center gap-x-2 gap-y-0.5"
              data-testid={`read-${r.key}`}
            >
              <SourceStateBadge state={r.state} />
              <span className="font-medium">{r.label}</span>
              <span className="min-w-0 wrap-anywhere text-muted-foreground">{r.text}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

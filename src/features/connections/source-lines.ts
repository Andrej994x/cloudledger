import {
  CAPABILITY_OF_RELATION,
  CAPABILITY_OF_TYPE,
  DIRECTORY_LABEL,
  DIRECTORY_SHORT,
  RELATION_LABEL,
  RELATION_SHORT,
  type IdentityCapability,
} from "@/lib/domain/directory";
import { directoryReads } from "@/lib/domain/directory-read";
import { relationReads } from "@/lib/domain/directory-relations";
import { sourceRead } from "@/lib/domain/read-status";
import {
  CAPABILITIES,
  type Capability,
  type Connection,
  type ConnectionSyncState,
  type GraphConnection,
  type SourceCapability,
} from "@/lib/domain/types";
import {
  CAPABILITY_COUNT_UNIT,
  CAPABILITY_LABELS,
  CONNECTION_CHECK_NOTE,
} from "./capability-status";
import type { SourceLine } from "./sources-table";

/** Every stored message, unchanged and once. */
const messagesOf = (...all: (string | null | undefined)[]) => [
  ...new Set(all.filter((m): m is string => !!m)),
];

/** Pages that show another number than the read returned, and why. */
const COUNT_NOTE: Partial<Record<Capability, string>> = {
  advisor:
    "This is everything Azure Advisor returned, also what it marks as completed or dismissed. The Recommendations page first shows the current ones; the others are under its Microsoft state filter.",
};

const countOf = (
  sync: ConnectionSyncState | undefined | null,
  k: SourceCapability,
): SourceLine["count"] =>
  sync === undefined
    ? undefined
    : sync === null
      ? "not_loaded"
      : (sync.capabilities[k]?.lastRead?.result.count ?? null);

/** The Azure sources of a connection, in the order of the synchronization. */
export function azureLines(
  c: Connection,
  sync: ConnectionSyncState | undefined | null,
  now: Date,
  staleAfterHours: number,
): SourceLine[] {
  return CAPABILITIES.map((k) => {
    const read = sourceRead(c, k, now, staleAfterHours);
    const cap = c.capabilities[k];
    const own = sync?.capabilities[k];
    const run = own?.lastRead?.result;
    return {
      id: k,
      label: CAPABILITY_LABELS[k],
      state: read.state,
      reason: read.reason,
      count: countOf(sync, k),
      unit: CAPABILITY_COUNT_UNIT[k],
      countNote: COUNT_NOTE[k],
      lastCompleteAt: read.lastCompleteAt,
      lastAttemptAt: read.lastAttemptAt,
      skipped: !!own?.skipped,
      retryAt: cap?.status !== "available" ? (own?.retry?.runAfter ?? null) : null,
      note: cap?.source === "connection_check" ? CONNECTION_CHECK_NOTE : null,
      messages: messagesOf(cap?.message, run?.message, own?.skipped?.result.message),
    };
  });
}

/** The lists of a Microsoft Graph connection, and what is read about their objects. */
export function graphLines(
  c: GraphConnection,
  sync: ConnectionSyncState | undefined | null,
  now: Date,
  staleAfterHours: number,
): SourceLine[] {
  const line = (
    k: IdentityCapability,
    label: string,
    unit: string,
    read: Pick<
      SourceLine,
      "state" | "reason" | "lastCompleteAt" | "lastAttemptAt" | "limitedAt"
    > & {
      message: string | null;
    },
  ): SourceLine => {
    const cap = c.capabilities[k];
    const own = sync?.capabilities[k];
    return {
      id: k,
      label,
      state: read.state,
      reason: read.reason,
      count: countOf(sync, k),
      unit,
      lastCompleteAt: read.lastCompleteAt,
      limitedAt: read.limitedAt,
      lastAttemptAt: read.lastAttemptAt,
      skipped: !!own?.skipped,
      retryAt: own?.retry?.runAfter ?? null,
      note: cap?.source === "connection_check" ? CONNECTION_CHECK_NOTE : null,
      messages: messagesOf(read.message, cap?.message),
    };
  };
  return [
    ...directoryReads(c, now, staleAfterHours).map((r) =>
      line(CAPABILITY_OF_TYPE[r.type], DIRECTORY_LABEL[r.type], DIRECTORY_SHORT[r.type], r),
    ),
    ...relationReads(c, now, staleAfterHours).map((r) =>
      line(
        CAPABILITY_OF_RELATION[r.relation],
        RELATION_LABEL[r.relation],
        RELATION_SHORT[r.relation],
        {
          ...r,
          reason: r.text,
        },
      ),
    ),
  ];
}

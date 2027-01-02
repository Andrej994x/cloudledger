import {
  CAPABILITY_OF_RELATION,
  CAPABILITY_OF_TYPE,
  DIRECTORY_LABEL,
  DIRECTORY_SHORT,
  RELATION_LABEL,
  RELATION_SHORT,
  type IdentityCapability,
} from "@/lib/domain/directory";
import type { ReadNumbers } from "@/lib/domain/directory-read-numbers";
import { directoryReads } from "@/lib/domain/directory-read";
import { relationReads } from "@/lib/domain/directory-relations";
import { formatDate } from "@/lib/domain/format";
import { sourceRead } from "@/lib/domain/read-status";
import {
  CAPABILITIES,
  type Capability,
  type Connection,
  type ConnectionSyncState,
  type GraphConnection,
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
const LIST_COUNT_NOTE =
  "Identity can show a higher number: an entry that is missing from one read is still counted there until a second complete read leaves it out as well.";

type Records = SourceLine["records"];
const LOADING: Records = { value: null, text: "…", why: "Not loaded" };
const NOT_LOADED: Records = { value: null, text: "Not loaded", why: "Not loaded" };

/** The Azure sources of a connection, in the order of the synchronization. */
export function azureLines(
  c: Connection,
  sync: ConnectionSyncState | undefined | null,
  now: Date,
  staleAfterHours: number,
): SourceLine[] {
  const records = (k: Capability): Records => {
    if (!sync) return sync === undefined ? LOADING : NOT_LOADED;
    const value = sync.capabilities[k]?.lastRead?.result.count;
    return value === undefined
      ? { value: null, text: "—", why: "Number of records not recorded" }
      : { value };
  };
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
      records: records(k),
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

/** The numbers of a directory, or why there are none for this reader. */
export type GraphNumbers = ReadNumbers | "loading" | "failed" | "no_access";

/**
 * How many records the latest read of a data set returned. Every case without a number says which
 * one it is, because only a complete read that returned nothing is a zero.
 */
function graphRecords(
  k: IdentityCapability,
  read: Pick<SourceLine, "state" | "limitedAt">,
  numbers: GraphNumbers,
  sync: ConnectionSyncState | undefined | null,
): Records {
  if (read.state === "not_read")
    return { value: null, text: "Not read yet", why: "No synchronization has read it yet" };
  if (read.state === "unavailable")
    return { value: null, text: "Unavailable", why: "No data was returned" };
  if (numbers === "no_access")
    return {
      value: null,
      text: "No access",
      why: "Your role does not include the number of records",
    };
  if (numbers === "loading") return LOADING;
  if (numbers === "failed") return NOT_LOADED;
  const n = numbers[k];
  const last = sync?.capabilities[k]?.lastRead;
  const earlier = !!n && !!last && last.jobId !== n.jobId;
  // A number of an older read stands only for data that read left: the latest one brought none.
  if (!n || (earlier && last.result.status !== "failed"))
    return { value: null, text: "Unknown", why: "Number of records not recorded" };
  return {
    value: n.returned,
    minimum: n.incomplete || !!read.limitedAt || read.state === "partial",
    earlier: earlier ? `${formatDate(n.at, { time: true })} UTC` : null,
  };
}

/** The lists of a Microsoft Graph connection, and what is read about their objects. */
export function graphLines(
  c: GraphConnection,
  sync: ConnectionSyncState | undefined | null,
  now: Date,
  staleAfterHours: number,
  numbers: GraphNumbers,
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
    countNote?: string,
  ): SourceLine => {
    const cap = c.capabilities[k];
    const own = sync?.capabilities[k];
    return {
      id: k,
      label,
      state: read.state,
      reason: read.reason,
      records: graphRecords(k, read, numbers, sync),
      unit,
      countNote,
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
      line(
        CAPABILITY_OF_TYPE[r.type],
        DIRECTORY_LABEL[r.type],
        DIRECTORY_SHORT[r.type],
        r,
        LIST_COUNT_NOTE,
      ),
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

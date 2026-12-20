import { formatDate } from "@/lib/domain/format";
import type { HistoryEntry } from "@/lib/domain/types";

const EVENT_LABEL: Record<string, string> = {
  detected: "Detected",
  status_changed: "Status changed",
  reopened: "Reopened",
  auto_resolved: "Resolved automatically",
  assigned: "Assigned",
  note: "Note",
  provider_state: "Microsoft state changed",
  retired: "Archived",
};

export function HistoryTimeline({
  entries,
  statusLabel,
}: {
  entries: HistoryEntry[];
  statusLabel: (s: string) => string;
}) {
  if (!entries.length) return <p className="text-sm text-muted-foreground">No history yet.</p>;
  return (
    <ol className="relative space-y-4 border-l pl-4">
      {[...entries].reverse().map((h) => (
        <li key={h.id} className="text-sm">
          <span
            aria-hidden
            className="absolute -left-[5px] mt-1.5 size-2.5 rounded-full border-2 border-popover bg-muted-foreground"
          />
          <p className="font-medium">
            {EVENT_LABEL[h.eventType] ?? h.eventType}
            {h.fromStatus && h.toStatus && (
              <span className="font-normal text-muted-foreground">
                {" "}
                · {statusLabel(h.fromStatus)} → {statusLabel(h.toStatus)}
              </span>
            )}
          </p>
          {h.note && <p className="mt-0.5 whitespace-pre-wrap">{h.note}</p>}
          <p className="text-xs text-muted-foreground">
            {h.actorLabel ?? "System"} · {formatDate(h.createdAt, { time: true })}
          </p>
        </li>
      ))}
    </ol>
  );
}

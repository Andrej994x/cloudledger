import { AlertTriangle } from "lucide-react";

/**
 * Announces that a page, report or export covers only part of the matching data (F-402,
 * F-531): a bounded result is never presented as complete.
 */
export function TruncationNotice({ notice }: { notice: string | null | undefined }) {
  if (!notice) return null;
  return (
    <div
      role="status"
      className="mb-4 flex items-start gap-2.5 rounded-lg border border-warning/40 bg-warning/5 p-3 text-sm"
    >
      <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
      <p>{notice}</p>
    </div>
  );
}

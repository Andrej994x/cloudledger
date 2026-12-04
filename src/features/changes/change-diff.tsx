"use client";

import { useState } from "react";
import { sanitizeConfig } from "@/lib/domain/config-diff";
import type { DiffEntry } from "@/lib/domain/types";

function show(v: unknown): string {
  if (v === undefined) return "(absent)";
  const s = JSON.stringify(sanitizeConfig(v));
  return s.length > 160 ? `${s.slice(0, 157)}…` : s;
}

/** Before → after values of a change. Secret-looking keys are redacted before display. */
export function ChangeDiff({
  diff,
  initial = 4,
}: {
  diff: readonly DiffEntry[];
  initial?: number;
}) {
  const [all, setAll] = useState(false);
  if (diff.length === 0) return null;
  const shown = all ? diff : diff.slice(0, initial);
  return (
    <div className="mt-2">
      <ul className="space-y-1 font-mono text-xs">
        {shown.map((d) => (
          <li key={d.path} className="break-all">
            <span className="text-muted-foreground">{d.path}:</span>{" "}
            <del className="text-danger">{show(d.before)}</del>
            <span aria-hidden> → </span>
            <span className="sr-only"> changed to </span>
            <ins className="text-success no-underline">{show(d.after)}</ins>
          </li>
        ))}
      </ul>
      {diff.length > initial && (
        <button
          type="button"
          className="mt-1 text-xs text-primary hover:underline"
          onClick={() => setAll((v) => !v)}
          aria-expanded={all}
        >
          {all ? "Show fewer" : `Show all ${diff.length} changes`}
        </button>
      )}
    </div>
  );
}

export const CHANGE_TYPE_LABELS = {
  created: "Created",
  deleted: "Deleted",
  config_changed: "Configuration",
  tags_changed: "Tags",
  status_changed: "Status",
  classification_changed: "Classification",
  finding_opened: "Finding opened",
  finding_resolved: "Finding resolved",
} as const;

export const CHANGE_SOURCE_LABELS = {
  sync: "Detected by sync",
  activity_log: "Azure Activity Log",
  user: "CloudLedger user",
} as const;

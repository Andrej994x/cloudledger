"use client";

import { useState, type ReactNode } from "react";
import { Label } from "@/components/ui/label";

/**
 * Label, control and an error (announced) or hint line. The error and hint get the ids
 * `<htmlFor>-error` / `<htmlFor>-hint`, so a control can reference them (see `describedBy`).
 */
export function FormField({
  label,
  htmlFor,
  error,
  hint,
  children,
}: {
  label: string;
  htmlFor: string;
  error?: string;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="grid content-start gap-1.5">
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {error ? (
        <p id={`${htmlFor}-error`} role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : hint ? (
        <p id={`${htmlFor}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/** `aria-invalid` and `aria-describedby` for a control inside a FormField. */
export function describedBy(id: string, error?: string, ...extra: (string | false | undefined)[]) {
  const ids = [error ? `${id}-error` : undefined, ...extra].filter(Boolean).join(" ");
  return {
    "aria-invalid": error ? (true as const) : undefined,
    "aria-describedby": ids || undefined,
  };
}

/** Color swatches plus a hex input; used for clients, projects and environments. */
export const SWATCHES = [
  "#3b5bdb",
  "#0ca678",
  "#f08c00",
  "#7048e8",
  "#e03131",
  "#1098ad",
  "#d6336c",
  "#5c940d",
] as const;

export function ColorSwatches({
  value,
  onChange,
  label,
}: {
  value: string;
  onChange: (color: string) => void;
  label: string;
}) {
  // A stored colour that is not offered stays visible as the one in use.
  const [stored] = useState(value.toLowerCase());
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1.5">
      {[...new Set([...SWATCHES, stored])].map((c) => (
        <button
          key={c}
          type="button"
          role="radio"
          aria-checked={value.toLowerCase() === c}
          aria-label={c}
          onClick={() => onChange(c)}
          className="size-6 rounded-full ring-offset-2 ring-offset-background outline-none focus-visible:ring-2 focus-visible:ring-ring aria-checked:ring-2 aria-checked:ring-foreground"
          style={{ background: c }}
        />
      ))}
    </div>
  );
}

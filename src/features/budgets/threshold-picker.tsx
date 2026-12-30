"use client";

import { Check, Plus } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { parseThresholds } from "@/lib/validation/budget";

/** Offered as buttons; any other whole percentage can be added. */
const COMMON = [50, 75, 80, 90, 100, 120];
const MOST = 8;

const tokens = (text: string) => text.split(/[,;%\s]+/).filter(Boolean);

/**
 * The percentages of a budget at which an alert is raised, picked instead of typed as a list.
 * The value stays the comma-separated text the budget schema validates. What is typed stands at its
 * end at once, so saving counts it, refuses it when it is no percentage, and closing asks.
 */
export function ThresholdPicker({
  id,
  value,
  onChange,
  describedBy,
  invalid = false,
  disabled = false,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  describedBy?: string;
  /** The form shows its own message about the value. */
  invalid?: boolean;
  disabled?: boolean;
}) {
  const [other, setOther] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const typed = tokens(other);
  const all = parseThresholds(value);
  const chosen = all.slice(0, all.length - typed.length);
  const set = (next: number[], pending: readonly string[] = typed) =>
    onChange([...[...new Set(next)].sort((a, b) => a - b), ...pending].join(", "));
  const full = chosen.length >= MOST;
  const add = () => {
    if (!typed.length) return setProblem(null);
    const next = [...new Set([...chosen, ...typed.map(Number)])];
    if (next.some((n) => !Number.isInteger(n) || n < 1 || n > 200))
      return setProblem("Enter a whole percentage from 1 to 200.");
    if (next.length > MOST) return setProblem(`At most ${MOST} thresholds.`);
    setProblem(null);
    setOther("");
    set(next, []);
  };
  return (
    <div className="grid gap-2">
      <div
        id={id}
        role="group"
        aria-label="Alert thresholds"
        aria-describedby={describedBy}
        className="flex flex-wrap gap-1.5"
      >
        {[...new Set([...COMMON, ...chosen])]
          .sort((a, b) => a - b)
          .map((n) => {
            const on = chosen.includes(n);
            return (
              <button
                key={n}
                type="button"
                aria-pressed={on}
                disabled={disabled || (!on && full)}
                onClick={() => set(on ? chosen.filter((x) => x !== n) : [...chosen, n])}
                className="inline-flex h-8 items-center gap-1 rounded-md border px-2.5 text-sm tabular-nums transition-colors outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 aria-pressed:border-primary aria-pressed:bg-primary/10 aria-pressed:font-medium pointer-coarse:h-10"
              >
                {on && <Check aria-hidden className="size-3.5 text-primary" />}
                {n}%
              </button>
            );
          })}
      </div>
      <div className="flex items-center gap-2">
        <Input
          aria-label="Another percentage"
          aria-invalid={!!problem}
          aria-describedby={problem && !invalid ? `${id}-other-error` : describedBy}
          inputMode="numeric"
          placeholder="Other %"
          className="h-8 w-28"
          value={other}
          disabled={disabled}
          onChange={(e) => {
            setOther(e.target.value);
            setProblem(null);
            set(chosen, tokens(e.target.value));
          }}
          onBlur={add}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            add();
          }}
        />
        <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={add}>
          <Plus aria-hidden /> Add
        </Button>
      </div>
      {problem && !invalid && (
        <p id={`${id}-other-error`} role="alert" className="text-xs text-danger">
          {problem}
        </p>
      )}
    </div>
  );
}

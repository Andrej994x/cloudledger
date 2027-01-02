"use client";

import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

/** `b98cb40a…7a71`: enough to tell two IDs apart; the whole one is copied and in the title. */
export const shortId = (id: string): string =>
  id.length > 16 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id;

/** An ID of Microsoft, shortened, with a button that copies all of it. */
export function CopyId({
  id,
  label,
  full = false,
  text,
  className,
}: {
  id: string;
  /** What the ID is, for the name of the button: "tenant ID". */
  label: string;
  /** Shows the whole ID, where there is room for it. */
  full?: boolean;
  /** A readable name to show instead; the whole ID is copied and in the title. */
  text?: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(id);
      setCopied(true);
    } catch {
      // No clipboard without HTTPS or without permission; the ID can still be selected by hand.
      toast.error(`Could not copy the ${label}`, { description: id });
    }
  };
  const Icon = copied ? Check : Copy;
  return (
    <span className={cn("inline-flex max-w-full min-w-0 items-center gap-0.5", className)}>
      <span
        className={cn(
          text ? "min-w-0 wrap-anywhere" : "font-mono text-xs",
          full ? "break-all" : !text && "whitespace-nowrap",
        )}
        title={id}
      >
        {text ?? (full ? id : shortId(id))}
      </span>
      <button
        type="button"
        onClick={() => void copy()}
        aria-label={copied ? `Copied ${label}` : `Copy ${label} ${id}`}
        className="inline-flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none pointer-coarse:size-9"
      >
        <Icon aria-hidden className={cn("size-3.5", copied && "text-success")} />
      </button>
    </span>
  );
}

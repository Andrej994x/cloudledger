"use client";

import { AlertTriangle, Ban, CircleDashed, CircleHelp, Clock, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  READS_STATE_LABEL,
  readsState,
  type SourceRead,
  type SourceReadState,
} from "@/lib/domain/read-status";
import { cn } from "@/lib/utils";
import { SourceReadList } from "./read-details";

type OpenState = Exclude<SourceReadState, "complete">;

const STYLE: Record<OpenState, { icon: LucideIcon; className: string }> = {
  stale: { icon: Clock, className: "bg-warning-soft text-warning" },
  outdated: { icon: AlertTriangle, className: "bg-warning-soft text-warning" },
  partial: { icon: CircleDashed, className: "bg-warning-soft text-warning" },
  unavailable: { icon: Ban, className: "bg-muted text-muted-foreground" },
  not_read: { icon: CircleHelp, className: "bg-muted text-muted-foreground" },
};

/**
 * The state of the reads behind one value, as a small button that opens their times, reasons and
 * stored messages. Nothing at all when every connection was read completely and recently, so
 * that its presence alone says "look twice".
 */
export function DataState({
  reads,
  title,
  className,
}: {
  reads: readonly SourceRead[] | undefined;
  /** The source, for example "Azure Policy". */
  title: string;
  className?: string;
}) {
  const state = reads && readsState(reads);
  if (!state) return null;
  return (
    <StateButton state={state} title={title} className={className}>
      <SourceReadList reads={reads.filter((r) => r.state !== "complete")} />
    </StateButton>
  );
}

function StateButton({
  state,
  title,
  children,
  className,
}: {
  state: OpenState;
  title: string;
  children: ReactNode;
  className?: string;
}) {
  const { icon: Icon, className: tone } = STYLE[state];
  const label = READS_STATE_LABEL[state];
  return (
    <Popover>
      <PopoverTrigger
        aria-label={`${title}: ${label}. View details`}
        data-testid="data-state"
        className={cn(
          "inline-flex min-h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-xs font-medium whitespace-nowrap hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none pointer-coarse:min-h-8",
          tone,
          className,
        )}
      >
        <Icon aria-hidden className="size-3.5" />
        {label}
      </PopoverTrigger>
      <PopoverContent className="w-96 text-sm" aria-label={`${title}, read state`}>
        <p className="mb-2 font-medium">{title}</p>
        {children}
      </PopoverContent>
    </Popover>
  );
}

/** The state for a slot that is laid out only when there is something in it (a tile). */
export function dataState(
  reads: readonly SourceRead[] | undefined,
  title: string,
): ReactNode | undefined {
  return reads && readsState(reads) ? <DataState reads={reads} title={title} /> : undefined;
}

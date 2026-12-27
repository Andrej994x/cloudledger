"use client";

import {
  Ban,
  CheckCircle2,
  CircleDashed,
  CircleHelp,
  Clock,
  KeyRound,
  ShieldAlert,
  Unplug,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import { DetailsPopover } from "@/features/shared/read-details";
import type { AccessHealth, AccessState } from "@/lib/domain/access-health";
import { cn } from "@/lib/utils";

const LOOK: Record<AccessState, [LucideIcon, string]> = {
  ok: [CheckCircle2, "text-success"],
  missing_access: [KeyRound, "text-warning"],
  sign_in_failed: [XCircle, "text-danger"],
  temporary: [Clock, "text-warning"],
  partial: [CircleDashed, "text-warning"],
  not_checked: [CircleHelp, "text-muted-foreground"],
  failed: [Ban, "text-danger"],
  refused: [ShieldAlert, "text-danger"],
  disconnected: [Unplug, "text-muted-foreground"],
};

/** One line for a card: the state in words, never by colour alone. */
export function AccessHealthLine({ health, service }: { health: AccessHealth; service: string }) {
  const [Icon, color] = LOOK[health.state];
  return (
    <p className="flex items-center gap-1.5 text-xs" data-testid="access-state">
      <Icon aria-hidden className={cn("size-3.5 shrink-0", color)} />
      <span className="sr-only">{service} access: </span>
      <span className="font-medium">{health.title}</span>
    </p>
  );
}

/**
 * The state of one service: what Microsoft answered, possible causes where it did not name one,
 * what to look at, and the technical text on request.
 */
export function AccessHealthView({
  health: h,
  service,
  compact = false,
  className,
}: {
  health: AccessHealth;
  service: "Azure" | "Microsoft Graph";
  /** Causes and checks on request, where the service is connected and works in part. */
  compact?: boolean;
  className?: string;
}) {
  const [Icon, color] = LOOK[h.state];
  const help = (
    <>
      <Points
        title={h.causes.length === 1 ? "Possible cause" : "Possible causes"}
        points={h.causes}
      />
      <Points title="What you can check" points={h.checks} />
    </>
  );
  return (
    <section
      aria-label={`${service} access`}
      data-testid={`access-${service === "Azure" ? "azure" : "graph"}`}
      className={cn("grid gap-2 text-sm", !compact && "rounded-md border p-3", className)}
    >
      <h3 className="flex items-start gap-2 font-medium">
        <Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", color)} />
        <span className="min-w-0">
          {service}: {h.title}
        </span>
      </h3>
      <p className="wrap-anywhere text-muted-foreground">{h.summary}</p>
      {!compact ? (
        help
      ) : h.causes.length + h.checks.length > 0 ? (
        <details>
          <summary className="w-fit cursor-pointer text-xs font-medium text-muted-foreground hover:text-foreground">
            Possible causes and checks
          </summary>
          <div className="mt-2 grid gap-2">{help}</div>
        </details>
      ) : null}
      {h.detail && h.detail !== h.summary && (
        <DetailsPopover title={`${service} access`}>
          <p className="mb-1 font-medium">Technical details</p>
          <p className="max-h-60 overflow-y-auto font-mono text-xs leading-relaxed wrap-anywhere whitespace-pre-line">
            {h.detail}
          </p>
        </DetailsPopover>
      )}
    </section>
  );
}

function Points({ title, points }: { title: string; points: readonly string[] }) {
  if (points.length === 0) return null;
  return (
    <div className="text-xs">
      <p className="font-medium">{title}</p>
      <ul className="mt-0.5 grid list-disc gap-0.5 pl-4 text-muted-foreground">
        {points.map((p) => (
          <li key={p} className="wrap-anywhere">
            {p}
          </li>
        ))}
      </ul>
    </div>
  );
}

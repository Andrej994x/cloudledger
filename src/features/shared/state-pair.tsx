import { CheckCircle2, CircleHelp, Siren, Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { formatDate } from "@/lib/domain/format";
import type { MicrosoftState } from "@/lib/domain/record-state";
import { cn } from "@/lib/utils";

const MICROSOFT = {
  active: { variant: "warning", icon: Siren },
  resolved: { variant: "success", icon: CheckCircle2 },
  not_reported: { variant: "muted", icon: CircleHelp },
} as const;

/** What Microsoft reports, as of the last read. */
export function MicrosoftStateBadge({ value }: { value: MicrosoftState }) {
  const { variant, icon: Icon } = MICROSOFT[value.state];
  return (
    <Badge
      variant={variant}
      data-testid="microsoft-state"
      title={
        value.readAt
          ? `Microsoft's state, as read ${formatDate(value.readAt, { time: true })}`
          : "Microsoft's state, as last read"
      }
    >
      <Icon aria-hidden />
      {value.label}
    </Badge>
  );
}

/** Your team's status, kept in CloudLedger only. */
export function TeamStateBadge({ label, open = true }: { label: string; open?: boolean }) {
  return (
    <Badge
      variant={open ? "info" : "outline"}
      data-testid="team-state"
      title="Your team's status in CloudLedger; it is never sent to Azure"
    >
      <Users aria-hidden />
      {label}
    </Badge>
  );
}

/** O-2: both states side by side, so "Resolved in Azure" and "Open for team review" agree. */
export function StatePair({
  microsoft,
  team,
  teamOpen = true,
  className,
}: {
  microsoft: MicrosoftState | null;
  team: string | null;
  teamOpen?: boolean;
  className?: string;
}) {
  if (!microsoft && !team) return null;
  return (
    <span className={cn("flex flex-wrap items-center gap-1.5", className)}>
      {microsoft && <MicrosoftStateBadge value={microsoft} />}
      {team && <TeamStateBadge label={team} open={teamOpen} />}
    </span>
  );
}

import {
  Activity,
  Cable,
  ContactRound,
  KeyRound,
  Lightbulb,
  PiggyBank,
  RefreshCw,
  ShieldAlert,
  Siren,
  type LucideIcon,
} from "lucide-react";
import type { ActionKind } from "@/lib/domain/action-center";

export const ACTION_KIND: Record<ActionKind, { label: string; icon: LucideIcon }> = {
  finding: { label: "Security finding", icon: ShieldAlert },
  recommendation: { label: "Recommendation", icon: Lightbulb },
  alert: { label: "Azure Monitor alert", icon: Siren },
  budget: { label: "Budget", icon: PiggyBank },
  sync: { label: "Sync", icon: RefreshCw },
  connection: { label: "Connection", icon: Cable },
  health: { label: "Health", icon: Activity },
  credential: { label: "Credential", icon: KeyRound },
  identity: { label: "Identity", icon: ContactRound },
};

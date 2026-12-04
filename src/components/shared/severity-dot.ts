import type { AppNotification } from "@/lib/domain/types";

export const SEVERITY_DOT: Record<AppNotification["severity"], string> = {
  critical: "var(--sev-critical)",
  high: "var(--sev-high)",
  medium: "var(--sev-medium)",
  low: "var(--sev-low)",
  info: "var(--sev-info)",
};

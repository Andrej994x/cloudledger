import type { AlertWorkflowStatus, FindingStatus, RecommendationStatus } from "@/lib/domain/types";

/**
 * What a status of your team says, and what it does not do at Microsoft. A closed one leaves the
 * lists of open work; Microsoft's own state stays as Microsoft reports it.
 */
const OPEN = {
  open: "Nobody has taken it up yet.",
  acknowledged: "Your team has seen it; work has not started.",
  in_progress: "Your team is working on it.",
} as const;

export const RECOMMENDATION_MEANING: Record<RecommendationStatus, string> = {
  ...OPEN,
  completed: "Your team made the change. Azure Advisor reports its own state separately.",
  dismissed: "Your team will not act on it. It is not dismissed in Azure Advisor.",
  accepted_risk: "Your team knows the risk and keeps things as they are.",
};

export const FINDING_MEANING: Record<FindingStatus, string> = {
  ...OPEN,
  resolved: "Your team fixed it. Defender for Cloud reports its own state separately.",
  accepted_risk: "Your team knows the risk and keeps things as they are.",
  false_positive: "Your team judged that it does not apply. Nothing is exempted in Defender.",
};

export const ALERT_MEANING: Record<AlertWorkflowStatus, string> = {
  ...OPEN,
  resolved: "Closed for your team. Nothing changes in Azure Monitor.",
  dismissed: "Your team will not act on it. Nothing changes in Azure Monitor.",
};

export const NO_ROLE = "Your role can see this, not change it.";
export const ARCHIVED = "An archived record is no longer worked on.";

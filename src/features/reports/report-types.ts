import { z } from "zod";
import type { Permission } from "@/lib/permissions";
import type { ReportType } from "@/lib/domain/types";

export const REPORT_TYPES: Record<
  ReportType,
  { label: string; description: string; permission: Permission; usesPeriod: boolean }
> = {
  executive: {
    label: "Executive summary",
    description:
      "Spend, budgets, security posture, health and the most valuable actions on one page.",
    permission: "reports.generate",
    usesPeriod: true,
  },
  client_infrastructure: {
    label: "Client infrastructure",
    description: "Subscriptions and resources by category, region, project and environment.",
    permission: "inventory.view",
    usesPeriod: false,
  },
  monthly_cost: {
    label: "Cost report",
    description:
      "Daily spend and breakdowns by service, subscription, resource group and resource.",
    permission: "costs.view",
    usesPeriod: true,
  },
  security_posture: {
    label: "Security posture",
    description: "Posture score and open findings by severity with remediation guidance.",
    permission: "security.view",
    usesPeriod: false,
  },
  operational_health: {
    label: "Operational health",
    description: "Availability, health events in the period and monitoring gaps.",
    permission: "monitoring.view",
    usesPeriod: true,
  },
  infrastructure_changes: {
    label: "Infrastructure changes",
    description: "Every detected change in the period, grouped by type.",
    permission: "changes.view",
    usesPeriod: true,
  },
  optimization: {
    label: "Optimization",
    description: "Open recommendations with estimated savings, confidence and next steps.",
    permission: "recommendations.view",
    usesPeriod: false,
  },
  governance: {
    label: "Governance",
    description: "Tag coverage, ownership, classification and budget coverage against policy.",
    permission: "governance.view",
    usesPeriod: false,
  },
};

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** Validates report URL parameters; anything malformed is rejected rather than guessed. */
export const reportParamsSchema = z
  .object({
    type: z.enum(Object.keys(REPORT_TYPES) as [ReportType, ...ReportType[]]),
    client: z
      .string()
      .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
      .nullable(),
    from: isoDate,
    to: isoDate,
  })
  .refine((p) => p.from <= p.to, { message: "Start date must be before end date" })
  .refine((p) => (Date.parse(p.to) - Date.parse(p.from)) / 86_400_000 <= 366, {
    message: "Reports cover at most one year",
  });
export type ReportParams = z.infer<typeof reportParamsSchema>;

export function reportQueryString(p: ReportParams): string {
  const q = new URLSearchParams({ type: p.type, from: p.from, to: p.to });
  if (p.client) q.set("client", p.client);
  return q.toString();
}

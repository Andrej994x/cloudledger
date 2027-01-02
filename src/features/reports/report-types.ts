import { formatDate } from "@/lib/domain/format";
import { z } from "zod";
import { todayISO } from "@/lib/domain/dates";
import type { Permission } from "@/lib/permissions";
import type { ReportType } from "@/lib/domain/types";

/**
 * What a report record stands for (OD-30-5): the request the user made, not a completed
 * download or print, which happen in the browser and are not observed.
 */
export const REPORT_REQUEST_LABELS: Record<"html" | "csv" | "pdf", string> = {
  html: "Report opened",
  csv: "CSV download requested",
  pdf: "Print or PDF requested",
};

export const REPORT_TYPES: Record<
  ReportType,
  {
    label: string;
    description: string;
    permission: Permission;
    usesPeriod: boolean;
    /**
     * "directory": whole Microsoft Entra tenants of a client. A subscription, project or
     * environment is no part of one, so the report cannot be narrowed to them.
     */
    scope?: "directory";
  }
> = {
  executive: {
    label: "Executive summary",
    description:
      "Spend, budgets, Microsoft security, health and the most valuable actions on one page.",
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
      "Daily spend and breakdowns by service, subscription, resource group and resource, with Microsoft's forecast for the rest of the month shown separately.",
    permission: "costs.view",
    usesPeriod: true,
  },
  security_posture: {
    label: "Microsoft security",
    description:
      "Microsoft Secure Score per subscription, current Defender for Cloud findings open in your workflow with Microsoft's remediation, Defender plan settings and Azure role assignment counts.",
    permission: "security.view",
    usesPeriod: false,
  },
  operational_health: {
    label: "Operational health",
    description:
      "Resource Health and Service Health events in the period, Azure Monitor alerts, Backup, Update Manager and maintenance counts, and where CloudLedger has not collected platform metrics.",
    permission: "monitoring.view",
    usesPeriod: true,
  },
  infrastructure_changes: {
    label: "Infrastructure changes",
    description:
      "Every detected change in the period, grouped by type, and Azure Resource Graph change history shown separately.",
    permission: "changes.view",
    usesPeriod: true,
  },
  optimization: {
    label: "Optimization",
    description:
      "Current Azure Advisor recommendations with Microsoft's impact, solution and individual savings estimates (no total).",
    permission: "recommendations.view",
    usesPeriod: false,
  },
  governance: {
    label: "Governance",
    description:
      "Tag coverage, ownership, classification and budget coverage against policy, with Azure Policy compliance and management lock counts as Microsoft reports them.",
    permission: "governance.view",
    usesPeriod: false,
  },
  identity: {
    label: "Microsoft identity",
    description:
      "Counts per connected Microsoft Entra directory, application credentials that expired or end soon, owners and high-impact permissions, with the date of each read. No list of people.",
    permission: "identity.view",
    usesPeriod: false,
    scope: "directory",
  },
};

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
/** An optional id parameter: absent and empty both mean "not selected". */
const optionalId = uuid
  .nullable()
  .optional()
  .transform((v) => v ?? null);

/** Validates report URL parameters; anything malformed is rejected rather than guessed. */
export const reportParamsSchema = z
  .object({
    type: z.enum(Object.keys(REPORT_TYPES) as [ReportType, ...ReportType[]]),
    client: uuid.nullable(),
    // Subscription, project and environment scopes (F-404). Whether they exist and belong to
    // the client is checked against the user's own data before the report is shown.
    subscription: optionalId,
    project: optionalId,
    environment: optionalId,
    /** One directory (its Microsoft Graph connection); only in a report on directories (H-09). */
    directory: optionalId,
    from: isoDate,
    to: isoDate,
  })
  .refine((p) => p.client || (!p.subscription && !p.project), {
    message: "Select a client to scope a report to a subscription or project",
  })
  .refine((p) => p.from <= p.to, { message: "Start date must be before end date" })
  .refine((p) => (Date.parse(p.to) - Date.parse(p.from)) / 86_400_000 <= 366, {
    message: "Reports cover at most one year",
  })
  // An old link can still name one; the report covers whole directories and says so.
  .transform((p) =>
    REPORT_TYPES[p.type].scope === "directory"
      ? { ...p, subscription: null, project: null, environment: null }
      : { ...p, directory: null },
  );
export type ReportParams = z.output<typeof reportParamsSchema>;
/** Parameters as written by callers: the refinements may be left out. */
export type ReportParamsInput = z.input<typeof reportParamsSchema>;

// The lookup fetches whole lists, but only for dimensions present in this scope.
export function reportScopeKey(p: ReportParams | null) {
  return [
    "report-scope",
    p?.client ?? null,
    !!p?.subscription,
    !!p?.project,
    !!p?.environment,
    !!p?.directory,
  ];
}

// Snapshot requests still require two dates in the audit schema. Record the UTC
// request day, even when exporting from a previously saved link.
export function reportRange(
  type: ReportType,
  range: { from: string; to: string },
  day = todayISO(),
) {
  return REPORT_TYPES[type].usesPeriod ? range : { from: day, to: day };
}

export function reportPeriod(type: ReportType, from: string, to: string) {
  return REPORT_TYPES[type].usesPeriod
    ? `${formatDate(from)} – ${formatDate(to)}`
    : "Current state";
}

export function reportExportSuffix(p: ReportParams) {
  return REPORT_TYPES[p.type].usesPeriod ? `${p.from}-${p.to}` : "current-state";
}

export function reportQueryString(p: ReportParamsInput): string {
  const q = new URLSearchParams({ type: p.type, from: p.from, to: p.to });
  if (p.client) q.set("client", p.client);
  if (p.subscription) q.set("subscription", p.subscription);
  if (p.project) q.set("project", p.project);
  if (p.environment) q.set("environment", p.environment);
  if (p.directory) q.set("directory", p.directory);
  return q.toString();
}

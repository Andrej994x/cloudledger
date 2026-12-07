/**
 * Azure built-in roles CloudLedger mentions, with the actions Microsoft documents for them
 * (F-25). Guidance must say when a suggested role carries actions beyond read, so nobody
 * grants more than CloudLedger needs. Verified against Microsoft Learn built-in role pages
 * (updated 2026-11-26) on 2026-12-07.
 *
 * - Reader: https://learn.microsoft.com/en-us/azure/role-based-access-control/built-in-roles/general#reader
 * - Cost Management Reader: https://learn.microsoft.com/en-us/azure/role-based-access-control/built-in-roles/management-and-governance#cost-management-reader
 * - Monitoring Reader: https://learn.microsoft.com/en-us/azure/role-based-access-control/built-in-roles/monitor#monitoring-reader
 * - Security Reader: https://learn.microsoft.com/en-us/azure/role-based-access-control/built-in-roles/security#security-reader
 * - Cost Management scopes: https://learn.microsoft.com/en-us/azure/cost-management-billing/costs/understand-work-scopes
 * - Defender for Cloud permissions: https://learn.microsoft.com/en-us/azure/defender-for-cloud/permissions
 */

export interface RoleFacts {
  role: string;
  roleId: string;
  /** Actions that are not reads, as documented. Empty for read-only roles. */
  nonReadActions: readonly string[];
  /** Plain-language meaning of those actions. */
  nonReadMeaning: string | null;
  source: string;
}

export const AZURE_ROLES = {
  reader: {
    role: "Reader",
    roleId: "acdd72a7-3385-48ef-bd42-f606fba81ae7",
    nonReadActions: [],
    nonReadMeaning: null,
    source:
      "https://learn.microsoft.com/en-us/azure/role-based-access-control/built-in-roles/general#reader",
  },
  costManagementReader: {
    role: "Cost Management Reader",
    roleId: "72fafb9e-0641-4937-9268-a91bfd8191a3",
    nonReadActions: ["Microsoft.Support/*"],
    nonReadMeaning: "create and update support tickets",
    source:
      "https://learn.microsoft.com/en-us/azure/role-based-access-control/built-in-roles/management-and-governance#cost-management-reader",
  },
  monitoringReader: {
    role: "Monitoring Reader",
    roleId: "43d0d8ad-25c7-4714-9337-8ba259a9fe05",
    nonReadActions: [
      "Microsoft.OperationalInsights/workspaces/search/action",
      "Microsoft.Support/*",
    ],
    nonReadMeaning: "run Log Analytics searches and create and update support tickets",
    source:
      "https://learn.microsoft.com/en-us/azure/role-based-access-control/built-in-roles/monitor#monitoring-reader",
  },
  securityReader: {
    role: "Security Reader",
    roleId: "39bc4728-0917-49c7-9d2c-d95423bc2eb4",
    nonReadActions: [
      "Microsoft.Security/iotDefenderSettings/packageDownloads/action",
      "Microsoft.Security/iotDefenderSettings/downloadManagerActivation/action",
      "Microsoft.Security/iotSensors/downloadResetPassword/action",
      "Microsoft.IoTSecurity/defenderSettings/packageDownloads/action",
      "Microsoft.IoTSecurity/defenderSettings/downloadManagerActivation/action",
    ],
    nonReadMeaning:
      "download Defender for IoT packages, activation files and sensor password resets",
    source:
      "https://learn.microsoft.com/en-us/azure/role-based-access-control/built-in-roles/security#security-reader",
  },
} as const satisfies Record<string, RoleFacts>;

/** "Also grants X (meaning)." for roles with non-read actions; "" for read-only roles. */
export function nonReadDisclosure(r: RoleFacts): string {
  if (r.nonReadActions.length === 0) return "";
  return `${r.role} also grants ${r.nonReadActions.join(", ")} (${r.nonReadMeaning}).`;
}

/**
 * Microsoft's own pages behind the connection guide. The steps shown in CloudLedger were compared
 * with them on 2026-12-25; when Microsoft changes a page, the page is right.
 */
const BASE = "https://learn.microsoft.com/en-us";
export const MICROSOFT_DOCS = {
  register: `${BASE}/entra/identity-platform/quickstart-register-app`,
  secret: `${BASE}/entra/identity-platform/how-to-add-credentials`,
  addPermissions: `${BASE}/entra/identity-platform/quickstart-configure-app-access-web-apis`,
  adminConsent: `${BASE}/entra/identity/enterprise-apps/grant-admin-consent`,
  permissionTypes: `${BASE}/entra/identity-platform/permissions-consent-overview`,
  permissionReference: `${BASE}/graph/permissions-reference`,
  revokeConsent: `${BASE}/entra/identity/enterprise-apps/manage-application-permissions`,
  assignRole: `${BASE}/azure/role-based-access-control/role-assignments-portal`,
  removeRole: `${BASE}/azure/role-based-access-control/role-assignments-remove`,
} as const;

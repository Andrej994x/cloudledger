/**
 * Application permissions of Microsoft Graph that let an application act on a whole tenant, chosen
 * by Microsoft's published description of each (docs/progress/IDENTITY_V1_EXPANSION.md). A fact
 * about the permission, not a verdict about the application that holds it. The same list is in the
 * database (private.high_impact_permissions); a test compares them.
 */
export type ImpactReason = "access" | "directory" | "content" | "devices";

export const HIGH_IMPACT_PERMISSIONS: readonly (readonly [
  id: string,
  value: string,
  reason: ImpactReason,
])[] = [
  ["06b708a9-e830-4db3-a914-8e69da51d44f", "AppRoleAssignment.ReadWrite.All", "access"],
  ["9e3f62cf-ca93-4989-b6ce-bf83c28f9fe8", "RoleManagement.ReadWrite.Directory", "access"],
  ["dd199f4a-f148-40a4-a2ec-f0069cc799ec", "RoleAssignmentSchedule.ReadWrite.Directory", "access"],
  ["fee28b28-e1f3-4841-818e-2704dc62245f", "RoleEligibilitySchedule.ReadWrite.Directory", "access"],
  ["2f6817f8-7b12-4f0f-bc18-eeaf60705a9e", "PrivilegedAccess.ReadWrite.AzureADGroup", "access"],
  [
    "41202f2c-f7ab-45be-b001-85c9728b9d69",
    "PrivilegedAssignmentSchedule.ReadWrite.AzureADGroup",
    "access",
  ],
  ["1bfefb4e-e0b5-418b-a88f-73c46d2cc8e9", "Application.ReadWrite.All", "access"],
  ["8e8e4742-1d95-4f68-9d56-6ee75648c72a", "DelegatedPermissionGrant.ReadWrite.All", "access"],
  ["a402ca1c-2696-4531-972d-6e5ee4aa11ea", "Policy.ReadWrite.PermissionGrant", "access"],
  ["01c0a623-fc9b-48e9-b794-0756f8e8f067", "Policy.ReadWrite.ConditionalAccess", "access"],
  ["50483e42-d915-4231-9639-7fdb7fd190e5", "UserAuthenticationMethod.ReadWrite.All", "access"],
  ["cc117bb9-00cf-4eb8-b580-ea2a878fe8f7", "User-PasswordProfile.ReadWrite.All", "access"],
  ["19dbc75e-c2e2-444c-a770-ec69d8559fc7", "Directory.ReadWrite.All", "directory"],
  ["741f803b-c850-494e-b5df-cde7c675a1ca", "User.ReadWrite.All", "directory"],
  ["62a82d76-70ea-41e2-9197-370581804d09", "Group.ReadWrite.All", "directory"],
  ["dbaae8cf-10b5-4b86-a4a1-f871c94c6695", "GroupMember.ReadWrite.All", "directory"],
  ["7e05723c-0bb0-42da-be95-ae9f08a6e53c", "Domain.ReadWrite.All", "directory"],
  ["810c84a8-4a9e-49e6-bf7d-12d183f40d01", "Mail.Read", "content"],
  ["e2a3a72e-5f79-4c64-b1b1-878b674786c9", "Mail.ReadWrite", "content"],
  ["b633e1c5-b582-4048-a93e-9f11b44c7e96", "Mail.Send", "content"],
  ["01d4889c-1287-42c6-ac1f-5d1e02578ef6", "Files.Read.All", "content"],
  ["75359482-378d-4052-8f01-80520e7db3cd", "Files.ReadWrite.All", "content"],
  ["332a536c-c7ef-4017-ab91-336970924f0d", "Sites.Read.All", "content"],
  ["9492366f-7969-46a4-8d15-ed1a20078fff", "Sites.ReadWrite.All", "content"],
  ["a82116e5-55eb-4c41-a434-62fe8a61c773", "Sites.FullControl.All", "content"],
  ["6b7d71aa-70aa-4810-a8d9-5d9fb2830017", "Chat.Read.All", "content"],
  ["294ce7c9-31ba-490a-ad7d-97a7d075e4ed", "Chat.ReadWrite.All", "content"],
  ["7b2449af-6ccd-4f4d-9f78-e550c193f0d1", "ChannelMessage.Read.All", "content"],
  [
    "9241abd9-d0e6-425a-bd4f-47ba86e767a4",
    "DeviceManagementConfiguration.ReadWrite.All",
    "devices",
  ],
  [
    "5b07b0dd-2377-4e44-a38d-703f09a0dc3c",
    "DeviceManagementManagedDevices.PrivilegedOperations.All",
    "devices",
  ],
  ["9255e99d-faf5-445e-bbf7-cb71482737c4", "DeviceManagementScripts.ReadWrite.All", "devices"],
  ["57f1cf28-c0c4-4ec3-9a30-19a2eaaf2f6e", "BitlockerKey.Read.All", "devices"],
];

export const IMPACT_TEXT: Record<ImpactReason, string> = {
  access: "Can give itself or others further access",
  directory: "Can change users, groups or domains",
  content: "Can read or change mail, files or messages of the organization",
  devices: "Can control managed devices or read their recovery keys",
};

/** Microsoft Graph has the same application id in every tenant. */
export const GRAPH_APPLICATION_ID = "00000003-0000-0000-c000-000000000000";

const REASON = new Map(HIGH_IMPACT_PERMISSIONS.map(([id, , reason]) => [id, reason]));

/** Why a granted application permission has a high impact; null for every other one. */
export const impactOf = (apiAppId: string | null, permissionId: string): ImpactReason | null =>
  apiAppId === GRAPH_APPLICATION_ID ? (REASON.get(permissionId) ?? null) : null;

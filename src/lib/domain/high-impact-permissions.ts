/**
 * Application permissions of Microsoft Graph that let an application act on a whole tenant, chosen
 * by Microsoft's published description of each (docs/progress/IDENTITY_V1_EXPANSION.md). A fact
 * about the permission, not a verdict about the application that holds it. The same list is in the
 * database (private.high_impact_permissions); a test compares them.
 *
 * `reason` only groups the list. What a permission allows is said for each one by itself, after
 * Microsoft's permissions reference (compared 2027-01-01): two permissions of one group can differ
 * as much as reading mail and sending it.
 */
export type ImpactReason = "access" | "directory" | "content" | "devices";

export const HIGH_IMPACT_PERMISSIONS: readonly {
  id: string;
  value: string;
  reason: ImpactReason;
  /** What it allows, without a full stop at the end. */
  allows: string;
}[] = [
  {
    id: "06b708a9-e830-4db3-a914-8e69da51d44f",
    value: "AppRoleAssignment.ReadWrite.All",
    reason: "access",
    allows:
      "Manage grants of application permissions of any API, and assignments to any application",
  },
  {
    id: "9e3f62cf-ca93-4989-b6ce-bf83c28f9fe8",
    value: "RoleManagement.ReadWrite.Directory",
    reason: "access",
    allows: "Read and manage directory roles and their members",
  },
  {
    id: "dd199f4a-f148-40a4-a2ec-f0069cc799ec",
    value: "RoleAssignmentSchedule.ReadWrite.Directory",
    reason: "access",
    // Microsoft's text for applications speaks of policies. By its methods the permission creates
    // and removes the assignments themselves (roleAssignmentScheduleRequests).
    allows: "Read and manage active directory role assignments and their schedules",
  },
  {
    id: "fee28b28-e1f3-4841-818e-2704dc62245f",
    value: "RoleEligibilitySchedule.ReadWrite.Directory",
    reason: "access",
    allows: "Read and manage eligible directory role assignments and their schedules",
  },
  {
    id: "2f6817f8-7b12-4f0f-bc18-eeaf60705a9e",
    value: "PrivilegedAccess.ReadWrite.AzureADGroup",
    reason: "access",
    allows: "Request and manage time-based assignments and just-in-time elevation for groups",
  },
  {
    id: "41202f2c-f7ab-45be-b001-85c9728b9d69",
    value: "PrivilegedAssignmentSchedule.ReadWrite.AzureADGroup",
    reason: "access",
    allows: "Read, create and delete time-based assignment schedules for access to groups",
  },
  {
    id: "1bfefb4e-e0b5-418b-a88f-73c46d2cc8e9",
    value: "Application.ReadWrite.All",
    reason: "access",
    allows:
      "Create, read, update and delete app registrations and enterprise applications with their credentials, and manage app role assignments except those of Microsoft Graph",
  },
  {
    id: "8e8e4742-1d95-4f68-9d56-6ee75648c72a",
    value: "DelegatedPermissionGrant.ReadWrite.All",
    reason: "access",
    allows: "Manage grants of delegated permissions of any API",
  },
  {
    id: "a402ca1c-2696-4531-972d-6e5ee4aa11ea",
    value: "Policy.ReadWrite.PermissionGrant",
    reason: "access",
    allows: "Manage the policies for consent and permission grants",
  },
  {
    id: "01c0a623-fc9b-48e9-b794-0756f8e8f067",
    value: "Policy.ReadWrite.ConditionalAccess",
    reason: "access",
    allows: "Read and write Conditional Access policies",
  },
  {
    id: "50483e42-d915-4231-9639-7fdb7fd190e5",
    value: "UserAuthenticationMethod.ReadWrite.All",
    reason: "access",
    allows:
      "Read and write the authentication methods of all users, such as phone numbers. Does not include seeing passwords",
  },
  {
    id: "cc117bb9-00cf-4eb8-b580-ea2a878fe8f7",
    value: "User-PasswordProfile.ReadWrite.All",
    reason: "access",
    allows: "Read and write password profiles and reset the passwords of all users",
  },
  {
    id: "19dbc75e-c2e2-444c-a770-ec69d8559fc7",
    value: "Directory.ReadWrite.All",
    reason: "directory",
    allows:
      "Read and write directory data, such as users and groups. Does not include deleting users or groups",
  },
  {
    id: "741f803b-c850-494e-b5df-cde7c675a1ca",
    value: "User.ReadWrite.All",
    reason: "directory",
    allows:
      "Create, read, update and delete users. Does not include changing their passwords or employee leave dates",
  },
  {
    id: "62a82d76-70ea-41e2-9197-370581804d09",
    value: "Group.ReadWrite.All",
    reason: "directory",
    allows:
      "Create, read, update and delete all groups, change their members, and read and write the content of Microsoft 365 groups, such as conversations and files",
  },
  {
    id: "dbaae8cf-10b5-4b86-a4a1-f871c94c6695",
    value: "GroupMember.ReadWrite.All",
    reason: "directory",
    allows:
      "Read basic properties of groups, and read and change their members. Does not include changing other properties or owners, or deleting groups",
  },
  {
    id: "7e05723c-0bb0-42da-be95-ae9f08a6e53c",
    value: "Domain.ReadWrite.All",
    reason: "directory",
    allows: "Read and write domain properties, and add, verify and remove domains",
  },
  {
    id: "810c84a8-4a9e-49e6-bf7d-12d183f40d01",
    value: "Mail.Read",
    reason: "content",
    allows: "Read mail in all mailboxes",
  },
  {
    id: "e2a3a72e-5f79-4c64-b1b1-878b674786c9",
    value: "Mail.ReadWrite",
    reason: "content",
    allows: "Create, read, update and delete mail in all mailboxes. Does not include sending mail",
  },
  {
    id: "b633e1c5-b582-4048-a93e-9f11b44c7e96",
    value: "Mail.Send",
    reason: "content",
    allows: "Send mail as any user",
  },
  {
    id: "01d4889c-1287-42c6-ac1f-5d1e02578ef6",
    value: "Files.Read.All",
    reason: "content",
    allows: "Read all files in all site collections",
  },
  {
    id: "75359482-378d-4052-8f01-80520e7db3cd",
    value: "Files.ReadWrite.All",
    reason: "content",
    allows: "Create, read, update and delete all files in all site collections",
  },
  {
    id: "332a536c-c7ef-4017-ab91-336970924f0d",
    value: "Sites.Read.All",
    reason: "content",
    allows: "Read documents and list items in all site collections",
  },
  {
    id: "9492366f-7969-46a4-8d15-ed1a20078fff",
    value: "Sites.ReadWrite.All",
    reason: "content",
    allows: "Create, read, update and delete documents and list items in all site collections",
  },
  {
    id: "a82116e5-55eb-4c41-a434-62fe8a61c773",
    value: "Sites.FullControl.All",
    reason: "content",
    allows: "Full control of all site collections",
  },
  {
    id: "6b7d71aa-70aa-4810-a8d9-5d9fb2830017",
    value: "Chat.Read.All",
    reason: "content",
    allows: "Read all one-to-one and group chat messages in Microsoft Teams",
  },
  {
    id: "294ce7c9-31ba-490a-ad7d-97a7d075e4ed",
    value: "Chat.ReadWrite.All",
    reason: "content",
    allows: "Read and write all chat messages in Microsoft Teams",
  },
  {
    id: "7b2449af-6ccd-4f4d-9f78-e550c193f0d1",
    value: "ChannelMessage.Read.All",
    reason: "content",
    allows: "Read all channel messages in Microsoft Teams",
  },
  {
    id: "9241abd9-d0e6-425a-bd4f-47ba86e767a4",
    value: "DeviceManagementConfiguration.ReadWrite.All",
    reason: "devices",
    allows:
      "Read and write the configuration and compliance policies of Microsoft Intune devices, and their assignment to groups",
  },
  {
    id: "5b07b0dd-2377-4e44-a38d-703f09a0dc3c",
    value: "DeviceManagementManagedDevices.PrivilegedOperations.All",
    reason: "devices",
    allows:
      "Perform remote actions on Microsoft Intune devices, such as wiping a device or resetting its passcode",
  },
  {
    id: "9255e99d-faf5-445e-bbf7-cb71482737c4",
    value: "DeviceManagementScripts.ReadWrite.All",
    reason: "devices",
    allows: "Read and write Microsoft Intune scripts for devices",
  },
  {
    id: "57f1cf28-c0c4-4ec3-9a30-19a2eaaf2f6e",
    value: "BitlockerKey.Read.All",
    reason: "devices",
    allows: "Read the BitLocker recovery keys of all devices",
  },
];

/** Microsoft Graph has the same application id in every tenant. */
export const GRAPH_APPLICATION_ID = "00000003-0000-0000-c000-000000000000";

const BY_ID = new Map(HIGH_IMPACT_PERMISSIONS.map((p) => [p.id, p]));
const BY_VALUE = new Map(HIGH_IMPACT_PERMISSIONS.map((p) => [p.value, p]));

/** Why a granted application permission has a high impact; null for every other one. */
export const impactOf = (apiAppId: string | null, permissionId: string): ImpactReason | null =>
  apiAppId === GRAPH_APPLICATION_ID ? (BY_ID.get(permissionId)?.reason ?? null) : null;

/** What a permission of this list allows, by its name or its id; null for every other one. */
export const permissionAllows = (permission: string): string | null =>
  (BY_VALUE.get(permission) ?? BY_ID.get(permission))?.allows ?? null;

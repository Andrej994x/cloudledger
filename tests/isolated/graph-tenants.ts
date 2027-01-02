import { ORGANIZATIONS } from "./azure-fixtures";

/**
 * Synthetic Microsoft Entra directories of the isolated fixture: one per Azure tenant of
 * `azure-fixtures.ts`, every name carrying its tenant ("DIR-A1 …"), so that a row of another
 * tenant is visible wherever it appears. Tenant A1 serves three clients in two organizations
 * (GR-04). Plain data without application code, so the browser tests can read it too.
 */
export const TENANTS = ["a1", "a2", "b1", "b2", "c1"] as const;
export type TenantKey = (typeof TENANTS)[number];

const FIXTURES = ORGANIZATIONS.flatMap((o) => o.connections);
export const azureOf = (t: TenantKey) => FIXTURES.find((c) => c.tenantId.startsWith(t.repeat(4)))!;
export const tenantId = (t: TenantKey) => azureOf(t).tenantId;
/** Tenants whose client uses one application for Azure and Microsoft Graph (GR-11). */
export const SHARED_TENANTS: readonly TenantKey[] = ["b2"];
/** The Graph connection of the shared application; other clients have their own (GR-04). */
export const isShared = (client: string, t: TenantKey) =>
  SHARED_TENANTS.includes(t) && azureOf(t).key === client;
/** A separate application, unless the tenant's client shares the one of its Azure connection. */
export const graphApp = (t: TenantKey) =>
  SHARED_TENANTS.includes(t)
    ? azureOf(t).appId
    : `${t.repeat(4)}-0000-4000-8000-${t}${"f".repeat(10)}`;
export const graphSecret = (t: TenantKey) =>
  SHARED_TENANTS.includes(t) ? azureOf(t).secret : `TEST_ONLY_mock_graph_${t}`;
export const marker = (t: TenantKey) => `DIR-${t.toUpperCase()}`;

/** Client (by Azure fixture key) → tenants it connects through Microsoft Graph. */
export const GRAPH_CONNECTIONS: { client: string; tenant: TenantKey }[] = [
  { client: "t1c1", tenant: "a1" },
  { client: "t1c2", tenant: "a2" },
  { client: "t1c2", tenant: "a1" },
  { client: "t2c1", tenant: "b1" },
  { client: "t2c2", tenant: "b2" },
  { client: "t2c2", tenant: "a1" },
  { client: "t3c1", tenant: "c1" },
];

export const directoryId = (t: TenantKey, n: number) =>
  `${t.repeat(4)}-0000-4000-9000-${String(n).padStart(12, "0")}`;
/** The principal of the Azure role assignment of a subscription (azure-fixtures.ts). */
export const rbacPrincipal = (subscriptionId: string) =>
  `${subscriptionId.slice(0, 8)}-0000-4000-8000-000000000001`;
export const wrongName = (t: TenantKey) => `${marker(t)} same id, other tenant`;
export const USERS = 7;
/** A person with the same object id in every tenant and another name in each. */
export const SAME_PERSON = "5a5a5a5a-0000-4000-9000-000000000001";
/** Microsoft Graph as an enterprise application, and a permission with a high impact. */
export const graphApi = (t: TenantKey) => directoryId(t, 490);
export const HIGH_PERMISSION = {
  id: "1bfefb4e-e0b5-418b-a88f-73c46d2cc8e9",
  name: "Application.ReadWrite.All",
};
export const LOW_PERMISSION = {
  id: "97235f07-e226-4f63-ace3-39588e11d3a1",
  name: "User.ReadBasic.All",
};

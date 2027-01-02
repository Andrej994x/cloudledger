import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { GraphConnectionInput } from "@/lib/validation/connections";
import {
  addMember,
  admin,
  createOrg,
  createTestUser,
  rawDb,
  type Db,
  type TestUser,
} from "./helpers";

/**
 * What connecting Microsoft Graph tells a member about a tenant other clients use (GR-04,
 * CX-B-01), through the real Server Function, the member's own database session and row level
 * security. Microsoft is never reached: its check is replaced and counted.
 */
let caller: TestUser;
vi.mock("@/lib/supabase/server", () => ({
  createClient: async (): Promise<Db> => caller.client,
  getAuthenticatedUser: async () => ({ id: caller.id }),
}));
vi.mock("@/server/mfa", () => ({
  hasRecentMfa: async () => true,
  isStepUpError: () => false,
  STEP_UP_RESULT: { ok: false, stepUp: true, error: "step up" },
}));
vi.mock("@/server/live-session", () => ({ getLiveSession: async () => ({}) }));
const checkGraphAccess = vi.fn(async () => ({
  ok: false as const,
  reason: "secret" as const,
  message: "Rejected",
}));
vi.mock("@/server/graph-access", () => ({
  checkGraphAccess,
  recordGraphCheck: vi.fn(),
  recordPermissionCheck: vi.fn(),
}));
const { connectMicrosoftGraph } = await import("@/server/graph-connection-actions");

const db = admin();
/** Used by: a client the member cannot see; a client they can see; another organization; nobody. */
const HIDDEN = randomUUID();
const VISIBLE = randomUUID();
const FOREIGN = randomUUID();
const UNUSED = randomUUID();
let owner: TestUser;
let foreignOwner: TestUser;
let restricted: TestUser;
let alpha: string;
let org: string;

async function client(org: string, name: string) {
  const { data, error } = await db
    .from("clients")
    .insert({ organization_id: org, name })
    .select("id")
    .single();
  if (error) throw error;
  return data.id;
}
async function connection(
  org: string,
  clientId: string,
  tenant: string,
  provider: "azure" | "microsoft_graph",
) {
  const { error } = await db.from("cloud_connections").insert({
    organization_id: org,
    client_id: clientId,
    provider,
    display_name: "Notice",
    auth_method: "service_principal",
    external_tenant_id: tenant,
    application_id: randomUUID(),
    status: "active",
  });
  if (error) throw error;
}

beforeAll(async () => {
  [owner, foreignOwner, restricted] = await Promise.all([
    createTestUser("notice-owner"),
    createTestUser("notice-foreign"),
    createTestUser("notice-restricted"),
  ]);
  org = await createOrg(owner, "Tenant notice");
  const other = await createOrg(foreignOwner, "Tenant notice elsewhere");
  alpha = await client(org, "Notice Alpha");
  const beta = await client(org, "Notice Beta");
  const gamma = await client(org, "Notice Hidden Gamma");
  // Owners and administrators connect tenants; an administrator can be limited to some clients.
  await addMember(org, restricted, "admin", "restricted", [alpha, beta]);
  await connection(org, beta, VISIBLE, "microsoft_graph");
  await connection(org, gamma, HIDDEN, "microsoft_graph");
  await connection(org, gamma, HIDDEN, "azure");
  await connection(other, await client(other, "Notice Elsewhere"), FOREIGN, "microsoft_graph");
}, 60_000);
afterAll(async () => {
  await db
    .from("cloud_connections")
    .update({ status: "disabled" })
    .in("external_tenant_id", [HIDDEN, VISIBLE, FOREIGN]);
});
beforeEach(() => checkGraphAccess.mockClear());

const attempt = (user: TestUser, tenantId: string, confirmed: string[] = []) => {
  caller = user;
  return connectMicrosoftGraph({
    clientId: alpha,
    displayName: "Entra",
    tenantId,
    applicationId: "00000000-0000-4000-8000-0000000000e1",
    clientSecret: "TEST_ONLY_secret",
    wholeTenant: true,
    confirmed,
  } as GraphConnectionInput);
};
const codes = (r: Awaited<ReturnType<typeof attempt>>) =>
  r.ok ? "connected" : (r.confirm ?? []).map((w) => w.code);

describe("an administrator who sees only some clients", () => {
  it("gets the same answer whether or not a hidden client uses the tenant", async () => {
    const hidden = await attempt(restricted, HIDDEN);
    const unused = await attempt(restricted, UNUSED);
    expect(codes(unused)).toEqual(["unseen_clients"]);
    // Every word, code and field, not only the text.
    expect(hidden).toEqual(unused);
    expect(await attempt(restricted, FOREIGN)).toEqual(unused);
    expect(JSON.stringify(hidden)).not.toMatch(/Gamma|already used/);
    expect(checkGraphAccess).not.toHaveBeenCalled();
  });

  it("gets the same answer after confirming, and the database gives no other hint", async () => {
    const hidden = await attempt(restricted, HIDDEN, ["unseen_clients"]);
    expect(hidden).toEqual(await attempt(restricted, UNUSED, ["unseen_clients"]));
    expect(checkGraphAccess).toHaveBeenCalledTimes(2);
    const rows = await restricted.client
      .from("cloud_connections")
      .select("id")
      .eq("external_tenant_id", HIDDEN);
    expect(rows).toMatchObject({ data: [], error: null });
  });

  it("is told by name about a client they can see, and still that the list may be incomplete", async () => {
    const res = await attempt(restricted, VISIBLE);
    expect(codes(res)).toEqual(["tenant_in_other_clients", "unseen_clients"]);
    expect(JSON.stringify(res)).toContain("Notice Beta");
    expect(JSON.stringify(res)).not.toContain("Gamma");
  });
});

describe("an owner who sees every client", () => {
  it("gets the name when the tenant is used, and no question when it is not", async () => {
    const used = await attempt(owner, HIDDEN);
    expect(codes(used)).toEqual(["tenant_in_other_clients"]);
    expect(JSON.stringify(used)).toContain("Notice Hidden Gamma");
    expect(checkGraphAccess).not.toHaveBeenCalled();
    expect(codes(await attempt(owner, UNUSED))).toEqual([]);
    expect(checkGraphAccess).toHaveBeenCalledTimes(1);
  });

  it("is told also when the connection stands behind 1,000 others (L-04)", async () => {
    const sql = rawDb();
    const far = randomUUID();
    const late = await client(org, "Notice Late");
    await sql`insert into public.cloud_connections (organization_id, client_id, provider,
        display_name, auth_method, external_tenant_id, application_id, status)
      select ${org}, ${late}, 'microsoft_graph', 'Many ' || g, 'service_principal',
        gen_random_uuid()::text, gen_random_uuid()::text, 'active' from generate_series(1, 1005) g`;
    await sql`insert into public.cloud_connections (id, organization_id, client_id, provider,
        display_name, auth_method, external_tenant_id, application_id, status)
      values (${"ffffffff-ffff-4fff-bfff-" + randomUUID().slice(-12)}, ${org}, ${late},
        'microsoft_graph', 'The last', 'service_principal', ${far}, gen_random_uuid()::text, 'active')`;
    expect(codes(await attempt(owner, far))).toEqual(["tenant_in_other_clients"]);
    await sql`delete from public.cloud_connections where client_id = ${late}`;
    await sql.end();
  });

  it("learns nothing about another organization", async () => {
    const foreign = await attempt(owner, FOREIGN);
    expect(foreign).toEqual(await attempt(owner, UNUSED));
  });
});

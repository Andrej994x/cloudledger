/**
 * Administrative operations of the LiveRepository (settings, members, invitations, profile)
 * and the live workspace resolver, exercised with real user JWTs so Row Level Security,
 * column grants and triggers decide the outcome.
 */
import { createHash, randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { LiveRepository } from "@/lib/data/live-repository";
import { loadLiveWorkspace } from "@/lib/data/live-workspace";
import { addMember, admin, createOrg, createTestUser, seedEstate, type TestUser } from "./helpers";

let owner: TestUser;
let adminUser: TestUser;
let viewer: TestUser;
let outsider: TestUser;
let orgId: string;
let otherOrgId: string;
let c1: string;
let c2: string;
let foreignClient: string;
let ownerRepo: LiveRepository;

beforeAll(async () => {
  [owner, adminUser, viewer, outsider] = await Promise.all([
    createTestUser("admin-owner"),
    createTestUser("admin-admin"),
    createTestUser("admin-viewer"),
    createTestUser("admin-outsider"),
  ]);
  orgId = await createOrg(owner, "Admin Ops Org");
  otherOrgId = await createOrg(outsider, "Other Org");
  c1 = (await seedEstate(orgId, "Client One")).clientId;
  c2 = (await seedEstate(orgId, "Client Two")).clientId;
  foreignClient = (await seedEstate(otherOrgId, "Foreign Client")).clientId;
  await addMember(orgId, adminUser, "admin");
  await addMember(orgId, viewer, "viewer");
  ownerRepo = new LiveRepository(owner.client, orgId, owner.id);
}, 120_000);

async function clientIdsOf(userId: string) {
  const { data, error } = await admin()
    .from("client_members")
    .select("client_id")
    .eq("organization_id", orgId)
    .eq("user_id", userId);
  if (error) throw error;
  return (data ?? []).map((r) => r.client_id).sort();
}

describe("organization settings", () => {
  it("owner can update the organization profile and settings", async () => {
    await ownerRepo.updateOrganization({ name: "Admin Ops Renamed", defaultCurrency: "USD" });
    const { data } = await admin()
      .from("organizations")
      .select("name, default_currency")
      .eq("id", orgId)
      .single();
    expect(data).toEqual({ name: "Admin Ops Renamed", default_currency: "USD" });
  });

  it("a viewer's update is rejected instead of silently doing nothing", async () => {
    const repo = new LiveRepository(viewer.client, orgId, viewer.id);
    await expect(repo.updateOrganization({ name: "Hijacked" })).rejects.toThrow(/not changed/);
    const { data } = await admin().from("organizations").select("name").eq("id", orgId).single();
    expect(data?.name).toBe("Admin Ops Renamed");
  });

  it("an outsider cannot update another organization", async () => {
    const repo = new LiveRepository(outsider.client, orgId, outsider.id);
    await expect(repo.updateOrganization({ name: "Hijacked" })).rejects.toThrow();
  });
});

describe("member access", () => {
  it("restricting a member synchronizes client assignments", async () => {
    await ownerRepo.updateMember(viewer.id, { clientAccess: "restricted", clientIds: [c1] });
    expect(await clientIdsOf(viewer.id)).toEqual([c1]);
    await ownerRepo.updateMember(viewer.id, { clientIds: [c2] });
    expect(await clientIdsOf(viewer.id)).toEqual([c2]);

    // The restricted viewer now sees only the assigned client.
    const viewerRepo = new LiveRepository(viewer.client, orgId, viewer.id);
    expect((await viewerRepo.listClients()).map((c) => c.id)).toEqual([c2]);

    await ownerRepo.updateMember(viewer.id, { clientAccess: "all", clientIds: [] });
    expect(await clientIdsOf(viewer.id)).toEqual([]);
  });

  it("rejects malformed client ids before building a filter", async () => {
    await expect(
      ownerRepo.updateMember(viewer.id, { clientIds: ["x),user_id.neq.(y"] }),
    ).rejects.toThrow(/Invalid client id/);
  });

  it("cannot assign a client from another organization", async () => {
    await expect(
      ownerRepo.updateMember(viewer.id, { clientIds: [foreignClient] }),
    ).rejects.toThrow();
    expect(await clientIdsOf(viewer.id)).toEqual([]);
  });

  it("a viewer cannot change memberships", async () => {
    const repo = new LiveRepository(viewer.client, orgId, viewer.id);
    await expect(repo.updateMember(adminUser.id, { clientAccess: "restricted" })).rejects.toThrow();
  });
});

describe("invitations", () => {
  async function insertInvitation(email: string) {
    const token = randomBytes(32).toString("base64url");
    const { data, error } = await owner.client
      .from("organization_invitations")
      .insert({
        organization_id: orgId,
        email,
        role: "viewer",
        client_access: "all",
        client_ids: [],
        token_hash: createHash("sha256").update(token).digest("hex"),
        invited_by: owner.id,
        expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      })
      .select("id")
      .single();
    if (error) throw error;
    return { id: data.id, token };
  }

  it("a revoked invitation can no longer be accepted", async () => {
    const invitee = await createTestUser("admin-invitee");
    const inv = await insertInvitation(invitee.email);
    expect((await ownerRepo.listInvitations()).some((i) => i.id === inv.id)).toBe(true);
    await ownerRepo.revokeInvitation(inv.id);
    const { data } = await invitee.client.rpc("accept_invitation", { p_token: inv.token }).single();
    expect(data?.outcome).toBe("revoked");
    // Revoking twice reports that nothing changed (the original revocation time is kept).
    await expect(ownerRepo.revokeInvitation(inv.id)).rejects.toThrow(/not changed/);
  });

  it("a viewer cannot list or revoke invitations", async () => {
    const inv = await insertInvitation(`someone-${Date.now()}@cloudledger.test`);
    const repo = new LiveRepository(viewer.client, orgId, viewer.id);
    expect(await repo.listInvitations()).toEqual([]);
    await expect(repo.revokeInvitation(inv.id)).rejects.toThrow(/not changed/);
  });
});

describe("members and profile", () => {
  it("owner can remove a member, who then loses access", async () => {
    const temp = await createTestUser("admin-temp");
    await addMember(orgId, temp, "viewer");
    const tempRepo = new LiveRepository(temp.client, orgId, temp.id);
    expect((await tempRepo.listClients()).length).toBeGreaterThan(0);
    await ownerRepo.removeMember(temp.id);
    expect(await tempRepo.listClients()).toEqual([]);
    await expect(ownerRepo.removeMember(temp.id)).rejects.toThrow(/not changed/);
  });

  it("users can update only their own profile", async () => {
    const repo = new LiveRepository(viewer.client, orgId, viewer.id);
    await repo.updateProfile({ fullName: "Renamed Viewer" });
    const { data } = await admin()
      .from("profiles")
      .select("full_name")
      .eq("id", viewer.id)
      .single();
    expect(data?.full_name).toBe("Renamed Viewer");
  });
});

describe("loadLiveWorkspace", () => {
  it("returns null for a user without organizations", async () => {
    const lonely = await createTestUser("admin-lonely");
    expect(await loadLiveWorkspace(lonely.client, lonely.id, null)).toBeNull();
  });

  it("honours the preferred organization only when the user is a member", async () => {
    const ws = await loadLiveWorkspace(viewer.client, viewer.id, orgId);
    expect(ws?.organization.id).toBe(orgId);
    expect(ws?.role).toBe("viewer");
    expect(ws?.permissions).not.toContain("org.manage");

    const spoofed = await loadLiveWorkspace(viewer.client, viewer.id, otherOrgId);
    expect(spoofed?.organization.id).toBe(orgId);
  });

  it("lists every membership for the organization switcher", async () => {
    const second = await createOrg(owner, "Owner Second Org");
    const ws = await loadLiveWorkspace(owner.client, owner.id, second);
    expect(ws?.organization.id).toBe(second);
    expect(ws?.memberships.map((m) => m.organizationId).sort()).toEqual([orgId, second].sort());
  });
});

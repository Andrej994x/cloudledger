import { beforeAll, describe, expect, it } from "vitest";
import { addMember, createOrg, createTestUser, type TestUser } from "./helpers";

/**
 * Regression: PostgREST inserts use RETURNING, which also applies the SELECT policy to the
 * new row. The clients SELECT policy must not depend on a lookup that cannot see that row.
 */
describe("client creation through the API", () => {
  let owner: TestUser;
  let viewer: TestUser;
  let orgId: string;

  beforeAll(async () => {
    owner = await createTestUser("clients-owner");
    viewer = await createTestUser("clients-viewer");
    orgId = await createOrg(owner, "Clients Org");
    await addMember(orgId, viewer, "viewer");
  });

  it("an owner creates a client and gets it back", async () => {
    const { data, error } = await owner.client
      .from("clients")
      .insert({ organization_id: orgId, name: "Contoso", created_by: owner.id })
      .select("*")
      .single();
    expect(error).toBeNull();
    expect(data?.name).toBe("Contoso");
  });

  it("a viewer cannot create a client", async () => {
    const { error } = await viewer.client
      .from("clients")
      .insert({ organization_id: orgId, name: "Nope", created_by: viewer.id })
      .select("*")
      .single();
    expect(error).not.toBeNull();
  });

  it("an outsider cannot create a client in someone else's organization", async () => {
    const outsider = await createTestUser("clients-outsider");
    const { error } = await outsider.client
      .from("clients")
      .insert({ organization_id: orgId, name: "Intruder", created_by: outsider.id })
      .select("id");
    expect(error).not.toBeNull();
  });

  it("members still only see clients they have access to", async () => {
    const restricted = await createTestUser("clients-restricted");
    await addMember(orgId, restricted, "viewer", "restricted", []);
    const { data } = await restricted.client
      .from("clients")
      .select("id")
      .eq("organization_id", orgId);
    expect(data).toEqual([]);
    const { data: all } = await viewer.client
      .from("clients")
      .select("id")
      .eq("organization_id", orgId);
    expect(all!.length).toBeGreaterThan(0);
  });
});

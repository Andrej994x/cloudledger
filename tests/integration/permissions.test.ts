import { beforeAll, describe, expect, it } from "vitest";
import { ROLE_PERMISSIONS, ROLES, type Role } from "@/lib/permissions";
import { addMember, createOrg, createTestUser, type TestUser } from "./helpers";

describe("TypeScript and SQL permission matrices", () => {
  let owner: TestUser;
  let org: string;
  const users = new Map<Role, TestUser>();

  beforeAll(async () => {
    owner = await createTestUser("matrix-owner");
    org = await createOrg(owner, "Matrix Org");
    users.set("owner", owner);
    for (const role of ROLES.filter((r) => r !== "owner")) {
      const u = await createTestUser(`matrix-${role}`);
      await addMember(org, u, role);
      users.set(role, u);
    }
  });

  it.each(ROLES)("%s permissions match the database", async (role) => {
    const { data, error } = await users
      .get(role)!
      .client.rpc("current_permissions", { p_org: org });
    expect(error).toBeNull();
    expect(new Set(data)).toEqual(new Set(ROLE_PERMISSIONS[role]));
  });
});

import { describe, expect, it } from "vitest";
import {
  can,
  isRole,
  PERMISSIONS,
  permissionsFor,
  ROLE_PERMISSIONS,
  ROLES,
} from "@/lib/permissions";

describe("permission matrix", () => {
  it("owner has every permission and only owner manages members", () => {
    expect(new Set(ROLE_PERMISSIONS.owner)).toEqual(new Set(PERMISSIONS));
    for (const role of ROLES.filter((r) => r !== "owner")) {
      expect(can(permissionsFor(role), "members.manage")).toBe(false);
    }
  });

  it("finance has no access to security data or credentials management", () => {
    const finance = permissionsFor("finance");
    expect(can(finance, "costs.view")).toBe(true);
    expect(can(finance, "budgets.manage")).toBe(true);
    expect(can(finance, "security.view")).toBe(false);
    expect(can(finance, "connections.manage")).toBe(false);
  });

  it("whoever sees Identity also sees connections and inventory", () => {
    // Otherwise "not connected" could be said of a directory whose connection is only hidden.
    for (const role of ROLES.filter((r) => can(permissionsFor(r), "identity.view"))) {
      expect(can(permissionsFor(role), "connections.view"), role).toBe(true);
      expect(can(permissionsFor(role), "inventory.view"), role).toBe(true);
    }
  });

  it("viewer is read-only", () => {
    const viewer = [...permissionsFor("viewer")];
    const writes = viewer.filter((p) => p.endsWith(".manage") || p === "sync.trigger");
    expect(writes).toEqual([]);
  });

  it("only owners and administrators can read the audit log", () => {
    const withAudit = ROLES.filter((r) => can(permissionsFor(r), "audit.view"));
    expect(withAudit).toEqual(["owner", "admin"]);
  });

  it("every role grants only known permissions without duplicates", () => {
    for (const role of ROLES) {
      const list = ROLE_PERMISSIONS[role];
      expect(new Set(list).size).toBe(list.length);
      for (const p of list) expect(PERMISSIONS).toContain(p);
    }
  });

  it("validates role names", () => {
    expect(isRole("finance")).toBe(true);
    expect(isRole("superuser")).toBe(false);
    expect(permissionsFor(null).size).toBe(0);
  });
});

import { describe, expect, it } from "vitest";
import reference from "@/lib/cloud/providers/graph/app-permissions.json";
import {
  checkAssignments,
  classifyPermission,
  parseAssignments,
} from "@/lib/cloud/providers/graph/permissions";
import { REQUIRED_PERMISSIONS } from "@/lib/cloud/providers/graph/requests";

/** GR-10: what can, and what cannot, be said about the connected application's permissions. */

const NAMES = Object.entries(reference.applicationPermissions);
const idOf = (name: string) => NAMES.find(([, n]) => n === name)![0];
const graph = (...names: string[]) =>
  names.map((n) => ({
    appRoleId: idOf(n),
    resourceDisplayName: "Microsoft Graph",
    resourceId: "graph-1",
  }));
const AT = "2026-12-24T10:00:00.000Z";

describe("Microsoft's permission names", () => {
  it("classifies every published operation, and the list is the one that was reviewed", () => {
    const by = { read: new Set<string>(), write: new Set<string>(), unclear: new Set<string>() };
    for (const [, name] of NAMES) by[classifyPermission(name)].add(name.split(".")[1] ?? "");
    expect(NAMES.length).toBeGreaterThan(800);
    // A new operation in the reference must be reviewed before it is classified.
    expect([...by.read].sort()).toEqual([
      "Read",
      "ReadAnonymous",
      "ReadBasic",
      "ReadExecutions",
      "ReadForChat",
      "ReadForTeam",
      "ReadForUser",
      "ReadSelectedForChat",
      "ReadSelectedForTeam",
      "ReadSelectedForUser",
    ]);
    expect([...by.unclear].sort()).toEqual([
      "AccessMedia",
      "Compute",
      "Evaluate",
      "Export",
      "Process",
      "Receive",
      "Selected",
      "SelectedOperations",
      "Sign",
    ]);
  });

  it("no name containing a write word is ever taken for a read", () => {
    const suspicious =
      /Write|Create|Delete|Manage|FullControl|Send|Update|Remove|Upload|Invite|Import|Initiate|Join/;
    for (const [, name] of NAMES)
      if (suspicious.test(name.split(".")[1] ?? "")) expect(classifyPermission(name)).toBe("write");
  });

  it("a permission named like a read that also updates is a write", () => {
    expect(NAMES.map(([, n]) => n)).toContain("Policy.Read.Recovery");
    expect(classifyPermission("Policy.Read.Recovery")).toBe("write");
  });

  it("the ids of the three required permissions are in the reference", () => {
    for (const p of REQUIRED_PERMISSIONS) expect(idOf(p)).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("checking an application", () => {
  it("exactly the three permissions: read-only, nothing extra, nothing missing", () => {
    expect(checkAssignments(graph(...REQUIRED_PERMISSIONS), AT)).toEqual({
      result: "read_only",
      checkedAt: AT,
      write: [],
      extraRead: [],
      unclear: [],
      missing: [],
    });
  });

  it("one write permission among reads is found and named", () => {
    const c = checkAssignments(graph(...REQUIRED_PERMISSIONS, "User.ReadWrite.All"), AT);
    expect(c.result).toBe("write");
    expect(c.write).toEqual(["User.ReadWrite.All"]);
  });

  it("additional reads are allowed and listed", () => {
    const c = checkAssignments(graph(...REQUIRED_PERMISSIONS, "AuditLog.Read.All"), AT);
    expect(c.result).toBe("read_only");
    expect(c.extraRead).toEqual(["AuditLog.Read.All"]);
  });

  it("names what is missing", () => {
    expect(checkAssignments(graph("Application.Read.All"), AT).missing).toEqual([
      "User.ReadBasic.All",
      "Group.ReadBasic.All",
    ]);
  });

  it("what cannot be classified is unclear, never read-only", () => {
    const base = graph(...REQUIRED_PERMISSIONS);
    const unknown = {
      appRoleId: "00000000-0000-4000-8000-00000000abcd",
      resourceId: "other-1" as string | null,
    };
    for (const [extra, text] of [
      [graph("Sites.Selected")[0]!, "Sites.Selected"],
      [
        { ...unknown, resourceDisplayName: "Microsoft Graph", resourceId: "graph-1" },
        `Unknown permission ${unknown.appRoleId}`,
      ],
      [{ ...unknown, resourceDisplayName: "Contoso API" }, "A permission of Contoso API"],
      [{ ...unknown, resourceDisplayName: null }, "A permission of another API"],
      [
        {
          ...unknown,
          appRoleId: idOf("Mail.Read"),
          resourceDisplayName: "Office 365 Exchange Online",
        },
        "A permission of Office 365 Exchange Online (same id as Microsoft Graph's Mail.Read)",
      ],
    ] as const) {
      const c = checkAssignments([...base, extra], AT);
      expect(c.result).toBe("unclear");
      expect(c.unclear).toEqual([text]);
    }
  });

  it("a write id of Microsoft Graph on another API is unclear and named, not established", () => {
    const other = {
      appRoleId: idOf("Mail.ReadWrite"),
      resourceDisplayName: "Contoso API",
      resourceId: "other-1",
    };
    const c = checkAssignments([...graph(...REQUIRED_PERMISSIONS), other], AT);
    expect(c.result).toBe("unclear");
    expect(c.write).toEqual([]);
    expect(c.unclear).toEqual([
      "A permission of Contoso API (same id as Microsoft Graph's Mail.ReadWrite)",
    ]);
    // On Microsoft Graph itself the same id refuses the connection, whatever else is unclear.
    expect(checkAssignments([other, ...graph("Mail.ReadWrite")], AT)).toMatchObject({
      result: "write",
      write: ["Mail.ReadWrite"],
    });
  });

  it("a second API that calls itself Microsoft Graph makes its reads uncertain", () => {
    const namesake = { ...graph("User.Read.All")[0]!, resourceId: "other-1" };
    const c = checkAssignments([...graph(...REQUIRED_PERMISSIONS), namesake], AT);
    expect(c.result).toBe("unclear");
    expect(c.unclear).toContain("User.Read.All (more than one API is named Microsoft Graph)");
    expect(c.missing).toEqual([]);
    // A write can belong to the real one: refused, without claiming that it does.
    const write = { ...graph("Mail.ReadWrite")[0]!, resourceId: "other-1" };
    expect(checkAssignments([...graph(...REQUIRED_PERMISSIONS), write], AT)).toMatchObject({
      result: "write",
      write: ["Mail.ReadWrite (possibly of another API that is also named Microsoft Graph)"],
    });
  });

  it("a required permission of another API does not count as held", () => {
    const c = checkAssignments(
      [
        {
          appRoleId: idOf("Application.Read.All"),
          resourceDisplayName: "Contoso API",
          resourceId: "other-1",
        },
      ],
      AT,
    );
    expect(c.missing).toContain("Application.Read.All");
  });

  it("an unreadable assignment makes the check impossible instead of clean", () => {
    expect(parseAssignments([{ appRoleId: "X" }, { resourceId: "1" }])).toBeNull();
    expect(parseAssignments([{ appRoleId: "ABC" }])).toEqual([
      { appRoleId: "abc", resourceDisplayName: null, resourceId: null },
    ]);
  });
});

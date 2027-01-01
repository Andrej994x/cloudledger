import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  GRAPH_APPLICATION_ID,
  HIGH_IMPACT_PERMISSIONS,
  impactOf,
  permissionAllows,
} from "@/lib/domain/high-impact-permissions";

/** The list is in two places, the application and the database; both have to say the same. */
describe("high-impact permissions", () => {
  const file = readdirSync("supabase/migrations").find((f) => f.startsWith("20261231000200"))!;
  const sql = readFileSync(`supabase/migrations/${file}`, "utf8");
  const body = sql.slice(sql.indexOf("create function private.high_impact_permissions()"));
  const inDatabase = [
    ...body.slice(0, body.indexOf("$$;")).matchAll(/\('([0-9a-f-]{36})', '([^']+)', '([a-z]+)'\)/g),
  ].map((m) => [m[1], m[2], m[3]]);

  it("the database holds the same permissions with the same reasons", () => {
    expect(inDatabase.length).toBeGreaterThan(20);
    expect(inDatabase).toEqual(HIGH_IMPACT_PERMISSIONS.map((p) => [p.id, p.value, p.reason]));
    expect(new Set(inDatabase.map((p) => p[0])).size).toBe(inDatabase.length);
  });

  it("only of Microsoft Graph, and never the ones CloudLedger asks for", () => {
    const { id } = HIGH_IMPACT_PERMISSIONS[0]!;
    expect(impactOf(GRAPH_APPLICATION_ID, id)).toBe("access");
    expect(impactOf("00000002-0000-0ff1-ce00-000000000000", id)).toBeNull();
    expect(impactOf(null, id)).toBeNull();
    const names = HIGH_IMPACT_PERMISSIONS.map((p) => p.value);
    for (const own of ["User.ReadBasic.All", "Group.ReadBasic.All", "Application.Read.All"])
      expect(names).not.toContain(own);
  });

  it("each one says what it allows, and no two say the same", () => {
    const texts = HIGH_IMPACT_PERMISSIONS.map((p) => p.allows);
    expect(new Set(texts).size).toBe(HIGH_IMPACT_PERMISSIONS.length);
    for (const p of HIGH_IMPACT_PERMISSIONS) {
      expect(permissionAllows(p.value)).toBe(p.allows);
      expect(permissionAllows(p.id)).toBe(p.allows);
    }
    expect(permissionAllows("User.ReadBasic.All")).toBeNull();
  });

  it("a permission that only reads is never said to change, send or delete", () => {
    const changes = /\b(writ|creat|updat|delet|chang|manag|reset|send|control|perform)/i;
    for (const p of HIGH_IMPACT_PERMISSIONS) {
      const reads = /\.Read\.All$|^Mail\.Read$/.test(p.value);
      expect([p.value, changes.test(p.allows.replace(/Does not include.*/, ""))]).toEqual([
        p.value,
        !reads,
      ]);
    }
    expect(permissionAllows("Mail.Read")).toBe("Read mail in all mailboxes");
    // Microsoft's note: the content of the groups too.
    expect(permissionAllows("Group.ReadWrite.All")).toMatch(/content of Microsoft 365 groups/);
    // By its methods it changes the assignments, not only the policies for them.
    expect(permissionAllows("RoleAssignmentSchedule.ReadWrite.Directory")).toMatch(
      /^Read and manage active directory role assignments/,
    );
    expect(permissionAllows("User.ReadWrite.All")).toMatch(/delete users.*not include.*passwords/);
    expect(permissionAllows("Mail.Send")).toBe("Send mail as any user");
  });
});

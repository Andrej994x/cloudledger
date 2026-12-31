import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  GRAPH_APPLICATION_ID,
  HIGH_IMPACT_PERMISSIONS,
  impactOf,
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
    expect(inDatabase).toEqual(HIGH_IMPACT_PERMISSIONS.map((p) => [...p]));
    expect(new Set(inDatabase.map((p) => p[0])).size).toBe(inDatabase.length);
  });

  it("only of Microsoft Graph, and never the ones CloudLedger asks for", () => {
    const [id] = HIGH_IMPACT_PERMISSIONS[0]!;
    expect(impactOf(GRAPH_APPLICATION_ID, id)).toBe("access");
    expect(impactOf("00000002-0000-0ff1-ce00-000000000000", id)).toBeNull();
    expect(impactOf(null, id)).toBeNull();
    const names = HIGH_IMPACT_PERMISSIONS.map((p) => p[1]);
    for (const own of ["User.ReadBasic.All", "Group.ReadBasic.All", "Application.Read.All"])
      expect(names).not.toContain(own);
  });
});

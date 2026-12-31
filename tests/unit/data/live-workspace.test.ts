import { describe, expect, it } from "vitest";
import { loadLiveWorkspace } from "@/lib/data/live-workspace";

/** A Data API that returns at most 1,000 rows of `n` memberships, like the real one. */
function api(n: number, failAt = Infinity) {
  const rows = Array.from({ length: n }, (_, i) => ({
    organization_id: `org-${i}`,
    role: "viewer",
    client_access: "all",
    organizations: { name: `Organization ${i}`, is_demo: false },
  }));
  const single = (data: unknown) => ({ data, error: null });
  return {
    from: (table: string) => {
      let id = "";
      const query = {
        select: () => query,
        eq: (_: string, value: string) => {
          id = value;
          return query;
        },
        order: () => query,
        range: async (from: number, to: number) =>
          from >= failAt
            ? { data: null, error: { message: "no answer" } }
            : { data: rows.slice(from, Math.min(to + 1, from + 1_000)), error: null },
        maybeSingle: async () =>
          single({ email: "u@one.example", full_name: "U", default_organization_id: null }),
        single: async () => single({ id, name: id, type: "company", settings: {} }),
      };
      if (table !== "organization_members" && table !== "profiles" && table !== "organizations")
        throw new Error(table);
      return query;
    },
  } as never;
}

describe("the organizations of a person", () => {
  it("all of them, and the chosen one also beyond the first 1,000 (L-04)", async () => {
    const workspace = await loadLiveWorkspace(api(1_001), "u", "org-1000");
    expect(workspace?.memberships).toHaveLength(1_001);
    expect(workspace?.organization.id).toBe("org-1000");
  });

  it("a page that cannot be read is an error, not a shorter list", async () => {
    await expect(loadLiveWorkspace(api(1_001, 999), "u", "org-1000")).rejects.toMatchObject({
      message: "no answer",
    });
  });
});

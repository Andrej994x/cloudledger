import { describe, expect, it } from "vitest";
import { loadLiveWorkspace } from "@/lib/data/live-workspace";

/** A Data API that returns at most 1,000 rows of `n` memberships, like the real one. */
function api(
  n: number,
  failAt = Infinity,
  { access = "all", assigned = [] as { organization_id: string; client_id: string }[] } = {},
  signals: AbortSignal[] = [],
) {
  const rows = Array.from({ length: n }, (_, i) => ({
    organization_id: `org-${i}`,
    role: "viewer",
    client_access: access,
    organizations: { id: `org-${i}`, name: `Organization ${i}`, is_demo: false, settings: {} },
  }));
  const single = (data: unknown) => ({ data, error: null });
  return {
    from: (table: string) => {
      const all: unknown[] = table === "client_members" ? assigned : rows;
      const query = {
        select: () => query,
        eq: () => query,
        order: () => query,
        range: (from: number, to: number) => ({
          abortSignal: async (signal: AbortSignal) => {
            signals.push(signal);
            return table === "organization_members" && from >= failAt
              ? { data: null, error: { message: "no answer" } }
              : { data: all.slice(from, Math.min(to + 1, from + 1_000)), error: null };
          },
        }),
        abortSignal: (signal: AbortSignal) => {
          signals.push(signal);
          return query;
        },
        maybeSingle: async () =>
          single({ email: "u@one.example", full_name: "U", default_organization_id: null }),
      };
      if (table !== "organization_members" && table !== "profiles" && table !== "client_members")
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

  it("a member with limited access has the clients of this organization only", async () => {
    const assigned = Array.from({ length: 1_200 }, (_, i) => ({
      organization_id: i % 2 ? "org-1" : "org-0",
      client_id: `client-${i}`,
    }));
    const limited = api(2, Infinity, { access: "restricted", assigned });
    const workspace = await loadLiveWorkspace(limited, "u", "org-1");
    expect(workspace?.clientAccess).toBe("restricted");
    expect(workspace?.clientIds).toHaveLength(600);
    expect(workspace?.clientIds).toContain("client-1199");
    expect(workspace?.clientIds).not.toContain("client-0");
    expect((await loadLiveWorkspace(api(1), "u", null))?.clientIds).toBeNull();
  });

  it("every request can be stopped by the one who asks", async () => {
    const signals: AbortSignal[] = [];
    const { signal } = new AbortController();
    await loadLiveWorkspace(api(1, Infinity, {}, signals), "u", null, signal);
    expect(signals.length).toBeGreaterThanOrEqual(3);
    expect(new Set(signals)).toEqual(new Set([signal]));
  });

  it("a page that cannot be read is an error, not a shorter list", async () => {
    await expect(loadLiveWorkspace(api(1_001, 999), "u", "org-1000")).rejects.toMatchObject({
      message: "no answer",
    });
  });
});

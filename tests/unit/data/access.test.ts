import { describe, expect, it, vi } from "vitest";
import { compareAccess } from "@/lib/data/access";
import { askOtherTabs, onAskedByOtherTab } from "@/lib/data/access-channel";
import { AccessChangedError, leasedRepository } from "@/lib/data/leased-repository";
import { ROLE_PERMISSIONS, ROLES, type Role } from "@/lib/permissions";

const access = (role: Role, clientIds: string[] | null = null) => ({
  role,
  permissions: ROLE_PERMISSIONS[role],
  clientAccess: clientIds ? ("restricted" as const) : ("all" as const),
  clientIds,
});

describe("comparing two reads of a member's access", () => {
  it("a lost permission is less, whatever else was gained", () => {
    for (const before of ROLES)
      for (const now of ROLES) {
        const lost = ROLE_PERMISSIONS[before].some((p) => !ROLE_PERMISSIONS[now].includes(p));
        expect(compareAccess(access(before), access(now)), `${before} to ${now}`).toBe(
          lost ? "less" : before === now ? "same" : "more",
        );
      }
  });

  it("a lost client is less, also when another one was added", () => {
    expect(compareAccess(access("viewer", ["a", "b"]), access("viewer", ["a"]))).toBe("less");
    expect(compareAccess(access("viewer", ["a"]), access("viewer", ["b"]))).toBe("less");
    expect(compareAccess(access("viewer", ["a"]), access("viewer", []))).toBe("less");
    expect(compareAccess(access("viewer"), access("viewer", ["a"]))).toBe("less");
    // A higher role does not make up for it.
    expect(compareAccess(access("viewer", ["a"]), access("owner", ["b"]))).toBe("less");
  });

  it("the same and wider access lose nothing", () => {
    expect(compareAccess(access("viewer", ["a"]), access("viewer", ["a"]))).toBe("same");
    expect(compareAccess(access("viewer"), access("viewer"))).toBe("same");
    expect(compareAccess(access("viewer", ["a"]), access("viewer", ["a", "b"]))).toBe("more");
    expect(compareAccess(access("viewer", ["a"]), access("viewer"))).toBe("more");
  });
});

describe("a repository that ends with the access", () => {
  const live = {
    mode: "live",
    name: "Beta",
    async listClients() {
      return [this.name];
    },
  };

  it("passes calls on, and reports failures", async () => {
    const failed = vi.fn();
    const repo = leasedRepository(live as never, { ended: false }, failed);
    expect(repo.mode).toBe("live");
    expect(await repo.listClients()).toEqual(["Beta"]);
    expect(repo.listClients).toBe(repo.listClients);
    const refused = { listClients: () => Promise.reject(new Error("refused")) };
    const other = leasedRepository(refused as never, { ended: false }, failed);
    await expect(other.listClients()).rejects.toThrow("refused");
    expect(failed).toHaveBeenCalledTimes(1);
  });

  it("gives no answer after its end, not even one that was on its way", async () => {
    const lease = { ended: false };
    const failed = vi.fn();
    const repo = leasedRepository(live as never, lease, failed);
    const running = repo.listClients();
    lease.ended = true;
    await expect(running).rejects.toBeInstanceOf(AccessChangedError);
    await expect(repo.listClients()).rejects.toBeInstanceOf(AccessChangedError);
    expect(failed).not.toHaveBeenCalled();
  });
});

describe("tabs of one browser", () => {
  it("hear that access may have changed, until they stop listening", async () => {
    const heard = vi.fn();
    const stop = onAskedByOtherTab(heard);
    askOtherTabs();
    await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(1));
    stop();
    askOtherTabs();
    await new Promise((r) => setTimeout(r, 50));
    expect(heard).toHaveBeenCalledTimes(1);
  });
});

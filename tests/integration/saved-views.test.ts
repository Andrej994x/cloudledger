import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LiveRepository } from "@/lib/data/live-repository";
import { addMember, createOrg, createTestUser, rawDb, type TestUser } from "./helpers";

/**
 * F-17: saved inventory views through the signed-in repository. Views belong to one user in
 * one organization: they can be created, listed, updated in place, renamed and deleted by
 * their owner only, and the owner, organization and page of a view never change.
 */
describe("F-17: saved views", () => {
  const sql = rawDb();
  let owner: TestUser;
  let other: TestUser;
  let orgId: string;
  let repo: LiveRepository;
  let otherRepo: LiveRepository;
  const state = { version: 1, filters: { search: "web" } };

  beforeAll(async () => {
    owner = await createTestUser("views-owner");
    other = await createTestUser("views-member");
    orgId = await createOrg(owner, "Saved Views Org");
    await addMember(orgId, other, "viewer");
    repo = new LiveRepository(owner.client, orgId, owner.id);
    otherRepo = new LiveRepository(other.client, orgId, other.id);
  }, 120_000);
  afterAll(async () => {
    await sql.end();
  });

  it("creates, lists, updates, renames and deletes the user's own views", async () => {
    const created = await repo.createSavedView({ page: "inventory", name: "Web", state });
    expect(created).toMatchObject({ page: "inventory", name: "Web", state });
    expect((await repo.listSavedViews("inventory")).map((v) => v.name)).toEqual(["Web"]);
    expect(await repo.listSavedViews("security")).toEqual([]);

    await repo.updateSavedView(created.id, { state: { ...state, filters: { search: "api" } } });
    await repo.updateSavedView(created.id, { name: "API" });
    const [updated] = await repo.listSavedViews("inventory");
    expect(updated).toMatchObject({
      id: created.id,
      name: "API",
      state: { filters: { search: "api" } },
    });

    await repo.deleteSavedView(created.id);
    expect(await repo.listSavedViews("inventory")).toEqual([]);
  });

  it("keeps views private to their owner", async () => {
    const mine = await repo.createSavedView({ page: "inventory", name: "Private", state });
    expect(await otherRepo.listSavedViews("inventory")).toEqual([]);
    // Another member can neither change nor delete the view (RLS hides it: nothing matches).
    await expect(otherRepo.updateSavedView(mine.id, { name: "Taken" })).rejects.toThrow();
    await expect(otherRepo.deleteSavedView(mine.id)).rejects.toThrow();
    expect((await repo.listSavedViews("inventory")).find((v) => v.id === mine.id)?.name).toBe(
      "Private",
    );
  });

  it("never moves a view to another user, organization or page", async () => {
    const view = await repo.createSavedView({ page: "inventory", name: "Fixed", state });
    for (const patch of [{ user_id: other.id }, { organization_id: orgId }, { page: "security" }]) {
      const res = await owner.client.from("saved_views").update(patch).eq("id", view.id);
      expect(res.error?.message, JSON.stringify(patch)).toMatch(/permission denied/);
    }
  });

  it("refuses a view in an organization the user does not belong to", async () => {
    const outsider = await createTestUser("views-outsider");
    const res = await outsider.client.from("saved_views").insert({
      organization_id: orgId,
      user_id: outsider.id,
      page: "inventory",
      name: "Intrude",
      state,
    });
    expect(res.error).not.toBeNull();
  });
});

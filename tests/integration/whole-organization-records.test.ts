import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LiveRepository } from "@/lib/data/live-repository";
import { loadLiveWorkspace } from "@/lib/data/live-workspace";
import { addMember, admin, createOrg, createTestUser, seedEstate, type TestUser } from "./helpers";

/**
 * Rules, budgets and policies of the whole organization and a member with access to some clients
 * (owner request 2026-12-30). The database has always refused the change; the app used to report
 * it as done. The interface no longer offers it, and a refusal is an error, also without it.
 */
describe("records of the whole organization and a client-restricted administrator", () => {
  const db = admin();
  let orgId: string;
  let owner: TestUser;
  let member: TestUser;
  let ownerRepo: LiveRepository;
  let repo: LiveRepository;
  let clientId: string;
  let otherClientId: string;
  let environmentId: string;

  const rule = (client: string | null, name: string) => ({
    clientId: client,
    name,
    matchType: "resource_group" as const,
    matchKey: null,
    matchValue: "rg-synthetic",
    projectId: null,
    environmentId,
    priority: 10,
    enabled: true,
  });
  const budget = (client: string | null, name: string) => ({
    clientId: client,
    scopeType: client ? ("client" as const) : ("organization" as const),
    subscriptionId: null,
    projectId: null,
    environmentId: null,
    name,
    amount: 100,
    currency: "EUR",
    period: "monthly" as const,
    thresholds: [80, 100],
    active: true,
  });
  const policy = (client: string | null) => ({
    clientId: client,
    requiredTags: ["Owner"],
    requireEnvironment: false,
    requireProject: false,
    requireBudget: false,
    enabled: true,
  });

  beforeAll(async () => {
    owner = await createTestUser("whole-owner");
    member = await createTestUser("whole-restricted");
    orgId = await createOrg(owner, `Whole ${randomUUID().slice(0, 6)}`);
    clientId = (await seedEstate(orgId, "Synthetic assigned client")).clientId;
    otherClientId = (await seedEstate(orgId, "Synthetic other client")).clientId;
    await addMember(orgId, member, "admin", "restricted", [clientId]);
    ownerRepo = new LiveRepository(owner.client, orgId, owner.id);
    repo = new LiveRepository(member.client, orgId, member.id);
    environmentId = (await ownerRepo.listEnvironments())[0]!.id;
    await ownerRepo.saveClassificationRule(rule(null, "Synthetic whole rule"));
    await ownerRepo.saveBudget(budget(null, "Synthetic whole budget"));
    // Every organization starts with a policy of its own.
    const start = (await ownerRepo.listPolicies()).find((p) => p.clientId === null);
    await ownerRepo.savePolicy({ ...policy(null), id: start?.id });
  });
  afterAll(async () => {
    await db.from("organizations").delete().eq("id", orgId);
  });

  it("the workspace says which access the member has, so the forms can follow it", async () => {
    expect((await loadLiveWorkspace(owner.client, owner.id, orgId))?.clientAccess).toBe("all");
    expect((await loadLiveWorkspace(member.client, member.id, orgId))?.clientAccess).toBe(
      "restricted",
    );
  });

  it("creating one for all clients is refused", async () => {
    await expect(repo.saveClassificationRule(rule(null, "Refused"))).rejects.toThrow();
    await expect(repo.saveBudget(budget(null, "Refused"))).rejects.toThrow();
    // So is one for a client the member cannot open.
    await expect(repo.saveClassificationRule(rule(otherClientId, "Refused"))).rejects.toThrow();
    await expect(repo.saveBudget(budget(otherClientId, "Refused"))).rejects.toThrow();
    await expect(repo.savePolicy(policy(otherClientId))).rejects.toThrow();
  });

  it("changing or deleting one is an error, never reported as done, and changes nothing", async () => {
    const whole = (await ownerRepo.listClassificationRules()).find((r) => r.clientId === null)!;
    const { matchType, matchValue, projectId, priority } = whole;
    const changed = { ...rule(null, "Changed"), matchType, matchValue, projectId, priority };
    await expect(
      repo.saveClassificationRule({ ...changed, matchKey: null, id: whole.id }),
    ).rejects.toThrow("was not changed");
    await expect(repo.deleteClassificationRule(whole.id)).rejects.toThrow("was not changed");

    const wholeBudget = (await ownerRepo.listBudgets()).find((b) => b.clientId === null)!;
    await expect(
      repo.saveBudget({ ...budget(null, "Changed"), id: wholeBudget.id }),
    ).rejects.toThrow();
    await expect(repo.deleteBudget(wholeBudget.id)).rejects.toThrow("was not changed");

    const wholePolicy = (await ownerRepo.listPolicies()).find((p) => p.clientId === null)!;
    await expect(
      repo.savePolicy({ ...policy(null), requiredTags: ["Changed"], id: wholePolicy.id }),
    ).rejects.toThrow("was not changed");

    expect((await ownerRepo.listClassificationRules()).map((r) => r.name)).toEqual([
      "Synthetic whole rule",
    ]);
    expect((await ownerRepo.listBudgets()).map((b) => b.name)).toEqual(["Synthetic whole budget"]);
    expect((await ownerRepo.listPolicies()).map((p) => p.requiredTags)).toEqual([["Owner"]]);
  });

  it("for the assigned client everything works, and only for that one", async () => {
    await repo.saveClassificationRule(rule(clientId, "Synthetic client rule"));
    await repo.saveBudget(budget(clientId, "Synthetic client budget"));
    await repo.savePolicy(policy(clientId));
    const { data: rules } = await db
      .from("classification_rules")
      .select("client_id")
      .eq("organization_id", orgId)
      .eq("name", "Synthetic client rule");
    expect(rules).toEqual([{ client_id: clientId }]);
    const own = (await repo.listClassificationRules()).find((r) => r.clientId === clientId)!;
    await repo.deleteClassificationRule(own.id);
    const mine = (await repo.listBudgets()).find((b) => b.clientId === clientId)!;
    await repo.deleteBudget(mine.id);
  });
});

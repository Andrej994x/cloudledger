import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LiveRepository } from "@/lib/data/live-repository";
import { planClassification } from "@/lib/domain/classification";
import { admin, createOrg, createTestUser, rawDb, seedEstate, type TestUser } from "./helpers";

/**
 * CBD-31 §6: classification rules persist through the signed-in repository on a disposable
 * database. Rules are created, updated and listed again from a fresh repository (a reload);
 * they are evaluated in the documented order (tag, resource group, subscription, name; lower
 * priority first); the preview writes nothing; applying stores the rule's project and
 * environment; a manual assignment is never overwritten; rules of one organization are not
 * visible to or changeable by another; and a project rule cannot point at another client's
 * project. Every fixture is synthetic and labelled; nothing reaches Azure.
 */
describe("classification rules persist and evaluate (CBD-31 §6)", () => {
  const db = admin();
  const sql = rawDb();
  let owner: TestUser;
  let outsider: TestUser;
  let orgId: string;
  let otherOrgId: string;
  let repo: LiveRepository;
  let outsiderRepo: LiveRepository;
  let estate: Awaited<ReturnType<typeof seedEstate>>;
  let other: Awaited<ReturnType<typeof seedEstate>>;
  let prodEnv: string;
  let devEnv: string;
  let apiProject: string;
  const resourceIds: Record<"tagged" | "grouped" | "named" | "manual", string> = {
    tagged: "",
    grouped: "",
    named: "",
    manual: "",
  };

  async function resource(name: string, group: string, tags: Record<string, string>) {
    const { data, error } = await db
      .from("resources")
      .insert({
        organization_id: orgId,
        client_id: estate.clientId,
        connection_id: estate.connectionId,
        subscription_id: estate.subscriptionId,
        provider: "azure",
        external_id: `/subscriptions/x/resourceGroups/${group}/providers/Microsoft.Web/sites/${randomUUID()}`,
        name,
        provider_type: "microsoft.web/sites",
        category: "app_hosting",
        region: "westeurope",
        resource_group: group,
        tags,
      })
      .select("id")
      .single();
    if (error) throw error;
    return data.id;
  }

  async function environment(org: string, name: string) {
    const { data, error } = await db
      .from("environments")
      .insert({ organization_id: org, name, kind: "custom" })
      .select("id")
      .single();
    if (error) throw error;
    return data.id;
  }

  const stored = async (id: string) =>
    (
      await sql<
        {
          project_id: string | null;
          project_source: string;
          environment_id: string | null;
          environment_source: string;
        }[]
      >`select project_id, project_source, environment_id, environment_source
          from public.resources where id = ${id}`
    )[0]!;

  beforeAll(async () => {
    owner = await createTestUser("rules-owner");
    outsider = await createTestUser("rules-outsider");
    orgId = await createOrg(owner, "Synthetic Rules Org");
    otherOrgId = await createOrg(outsider, "Synthetic Other Rules Org");
    estate = await seedEstate(orgId, "Synthetic Rules Client");
    other = await seedEstate(otherOrgId, "Synthetic Other Client");
    repo = new LiveRepository(owner.client, orgId, owner.id);
    outsiderRepo = new LiveRepository(outsider.client, otherOrgId, outsider.id);
    prodEnv = await environment(orgId, `Synthetic prod ${randomUUID().slice(0, 6)}`);
    devEnv = await environment(orgId, `Synthetic dev ${randomUUID().slice(0, 6)}`);
    apiProject = (
      await repo.saveProject({
        clientId: estate.clientId,
        name: "Synthetic API",
        description: null,
        ownerName: null,
        color: "#336699",
      })
    ).id;
    resourceIds.tagged = await resource("app-tagged", "rg-web", { team: "api" });
    resourceIds.grouped = await resource("app-grouped", "rg-web", {});
    resourceIds.named = await resource("dev-app-1", "rg-other", {});
    resourceIds.manual = await resource("app-manual", "rg-web", { team: "api" });
  }, 180_000);

  afterAll(async () => {
    await sql.end();
  });

  it("creates and updates rules; they are listed unchanged after a reload, in priority order", async () => {
    await repo.saveClassificationRule({
      clientId: estate.clientId,
      name: "Synthetic group web",
      matchType: "resource_group",
      matchKey: null,
      matchValue: "rg-web",
      projectId: estate.projectId,
      environmentId: prodEnv,
      priority: 50,
      enabled: true,
    });
    await repo.saveClassificationRule({
      clientId: estate.clientId,
      name: "Synthetic tag team",
      matchType: "tag",
      matchKey: "team",
      matchValue: "api",
      projectId: apiProject,
      environmentId: null,
      priority: 200,
      enabled: false,
    });
    await repo.saveClassificationRule({
      clientId: null,
      name: "Synthetic name dev",
      matchType: "name_pattern",
      matchKey: "ignored for name rules",
      matchValue: "dev-*",
      projectId: null,
      environmentId: devEnv,
      priority: 10,
      enabled: true,
    });

    // Update in place: enable the tag rule and give it a lower priority.
    const tag = (await repo.listClassificationRules()).find(
      (r) => r.name === "Synthetic tag team",
    )!;
    await repo.saveClassificationRule({ ...tag, id: tag.id, enabled: true, priority: 20 });

    const reloaded = await new LiveRepository(
      owner.client,
      orgId,
      owner.id,
    ).listClassificationRules();
    expect(reloaded.map((r) => [r.name, r.priority, r.enabled])).toEqual([
      ["Synthetic name dev", 10, true],
      ["Synthetic tag team", 20, true],
      ["Synthetic group web", 50, true],
    ]);
    const name = reloaded.find((r) => r.matchType === "name_pattern")!;
    // A key is stored only for tag rules.
    expect(name.matchKey).toBeNull();
    expect(reloaded.find((r) => r.id === tag.id)).toMatchObject({
      matchKey: "team",
      projectId: apiProject,
      clientId: estate.clientId,
    });

    const audit = await sql<{ action: string }[]>`
      select action from public.audit_logs
       where organization_id = ${orgId} and action like 'classification_rule.%'`;
    expect(audit.map((a) => a.action).sort()).toEqual([
      "classification_rule.created",
      "classification_rule.created",
      "classification_rule.created",
      "classification_rule.updated",
    ]);
  });

  it("previews without writing, then applies in evaluation order and keeps manual assignments", async () => {
    await repo.setResourceClassification(resourceIds.manual, { projectId: estate.projectId });

    const [res, subs, rules] = await Promise.all([
      repo.listResources({ clientId: estate.clientId, pageSize: 500 }),
      repo.listSubscriptions(estate.clientId),
      repo.listClassificationRules(),
    ]);
    const plan = planClassification(res.rows, rules, subs);
    const byId = new Map(plan.map((c) => [c.id, c]));
    // Tag beats resource group for the project; the group rule still supplies the environment.
    expect(byId.get(resourceIds.tagged)).toMatchObject({
      project_id: apiProject,
      environment_id: prodEnv,
    });
    expect(byId.get(resourceIds.grouped)).toMatchObject({
      project_id: estate.projectId,
      environment_id: prodEnv,
    });
    // The organization-wide name rule sets only the environment.
    expect(byId.get(resourceIds.named)).toMatchObject({ project_id: null, environment_id: devEnv });
    // The manual project is kept; only the environment comes from a rule.
    expect(byId.get(resourceIds.manual)).toMatchObject({
      project_id: estate.projectId,
      environment_id: prodEnv,
    });

    // The preview wrote nothing.
    expect(await stored(resourceIds.tagged)).toMatchObject({
      project_id: null,
      project_source: "none",
    });

    // Applying a plan that tried to change the manual project still keeps it.
    const forced = plan.map((c) =>
      c.id === resourceIds.manual ? { ...c, project_id: apiProject } : c,
    );
    expect(await repo.applyClassification(forced)).toBeGreaterThanOrEqual(4);
    expect(await stored(resourceIds.tagged)).toEqual({
      project_id: apiProject,
      project_source: "rule",
      environment_id: prodEnv,
      environment_source: "rule",
    });
    expect(await stored(resourceIds.named)).toEqual({
      project_id: null,
      project_source: "none",
      environment_id: devEnv,
      environment_source: "rule",
    });
    expect(await stored(resourceIds.manual)).toEqual({
      project_id: estate.projectId,
      project_source: "manual",
      environment_id: prodEnv,
      environment_source: "rule",
    });

    // A second run finds nothing to change.
    const again = planClassification(
      (await repo.listResources({ clientId: estate.clientId, pageSize: 500 })).rows,
      await repo.listClassificationRules(),
      subs,
    );
    expect(again).toEqual([]);
  });

  it("keeps rules and assignments inside their organization and client", async () => {
    // Another organization sees none of these rules and cannot change or delete them.
    expect(await outsiderRepo.listClassificationRules()).toEqual([]);
    const [rule] = await repo.listClassificationRules();
    // Neither is reported as done.
    await expect(
      outsiderRepo.saveClassificationRule({ ...rule!, id: rule!.id, name: "Taken over" }),
    ).rejects.toThrow("was not changed");
    await expect(outsiderRepo.deleteClassificationRule(rule!.id)).rejects.toThrow(
      "was not changed",
    );
    expect((await repo.listClassificationRules()).find((r) => r.id === rule!.id)?.name).toBe(
      rule!.name,
    );
    // Applying assignments to another organization's resource changes nothing.
    expect(
      await outsiderRepo.applyClassification([
        { id: resourceIds.grouped, project_id: null, environment_id: null },
      ]),
    ).toBe(0);
    expect((await stored(resourceIds.grouped)).project_source).toBe("rule");

    // A project rule cannot point at another client's project, nor at another org's.
    await expect(
      repo.saveClassificationRule({
        clientId: estate.clientId,
        name: "Synthetic cross-client",
        matchType: "resource_group",
        matchKey: null,
        matchValue: "rg-web",
        projectId: other.projectId,
        environmentId: null,
        priority: 1,
        enabled: true,
      }),
    ).rejects.toThrow();
    // A rule with neither project nor environment is refused.
    await expect(
      repo.saveClassificationRule({
        clientId: null,
        name: "Synthetic empty",
        matchType: "resource_group",
        matchKey: null,
        matchValue: "rg-web",
        projectId: null,
        environmentId: null,
        priority: 1,
        enabled: true,
      }),
    ).rejects.toThrow();
  });
});

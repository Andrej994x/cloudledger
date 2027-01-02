import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LiveRepository } from "@/lib/data/live-repository";
import {
  addMember,
  createOrg,
  createTestUser,
  rawDb,
  seedEstate,
  type EstateFixture,
  type TestUser,
} from "./helpers";

/**
 * G-01 / F-404: subscription, project and environment scopes through the signed-in repository
 * (Row Level Security applies). Change history and inventory facets are narrowed in the
 * database; a report scope must belong to the report's client and is recorded with the report
 * and in the audit log.
 */
describe("G-01 / F-404: subscription, project and environment scopes", () => {
  const sql = rawDb();
  let owner: TestUser;
  let orgId: string;
  let repo: LiveRepository;
  let a: EstateFixture;
  let b: EstateFixture;
  let subA2: string;
  let resA2: string;
  let envProd: string;

  beforeAll(async () => {
    owner = await createTestUser("scopes");
    orgId = await createOrg(owner, "Scopes Org");
    a = await seedEstate(orgId, "Scope A");
    b = await seedEstate(orgId, "Scope B");
    repo = new LiveRepository(owner.client, orgId, owner.id);
    [{ id: envProd }] = await sql<{ id: string }[]>`
      insert into public.environments (organization_id, name, kind)
      values (${orgId}, 'Scope prod', 'production') returning id`;
    [{ id: subA2 }] = await sql<{ id: string }[]>`
      insert into public.cloud_subscriptions (organization_id, client_id, connection_id, provider,
        external_id, display_name)
      values (${orgId}, ${a.clientId}, ${a.connectionId}, 'azure', gen_random_uuid()::text, 'A dev')
      returning id`;
    [{ id: resA2 }] = await sql<{ id: string }[]>`
      insert into public.resources (organization_id, client_id, connection_id, subscription_id,
        provider, external_id, name, provider_type, category, region, resource_group)
      values (${orgId}, ${a.clientId}, ${a.connectionId}, ${subA2}, 'azure',
        '/subscriptions/y/resourceGroups/rg2/providers/Microsoft.Storage/storageAccounts/st2',
        'st-dev', 'microsoft.storage/storageaccounts', 'storage', 'northeurope', 'rg2')
      returning id`;
    // The seeded app is in project "Scope A Web" and the production environment.
    await sql`update public.resources set project_id = ${a.projectId}, environment_id = ${envProd}
      where id = ${a.resourceId}`;
    await sql`
      insert into public.resource_changes (organization_id, client_id, resource_id, resource_name,
        change_type, summary, source)
      values
        (${orgId}, ${a.clientId}, ${a.resourceId}, 'app-web', 'config_changed', 'TLS raised', 'sync'),
        (${orgId}, ${a.clientId}, ${resA2}, 'st-dev', 'tags_changed', 'Tag added', 'sync'),
        (${orgId}, ${a.clientId}, null, 'gone', 'deleted', 'Resource removed', 'sync')`;
  }, 120_000);
  afterAll(async () => {
    await sql.end();
  });

  // The lists read chosen columns: one left out reads as "No data" for every resource.
  it("every list returns a resource as its own page does, health time included", async () => {
    await sql`update public.resources set health_state = 'healthy',
      health_checked_at = '2026-12-20T08:00:00Z' where id = ${a.resourceId}`;
    const { properties, ...own } = (await repo.getResource(a.resourceId))!;
    expect(properties).toBeDefined();
    expect(own.healthCheckedAt).toBeTruthy();
    const listed = await repo.listResources({ clientId: a.clientId });
    const map = await repo.getTopology({ clientId: a.clientId });
    for (const rows of [listed.rows, map.resources])
      expect(rows.find((r) => r.id === a.resourceId)).toMatchObject(own);
  });

  // Only the three changes inserted above (assigning the project also records a change).
  const names = async (scope: Parameters<LiveRepository["listChanges"]>[0]["scope"]) =>
    (
      await repo.listChanges({
        clientId: a.clientId,
        scope,
        changeTypes: ["config_changed", "tags_changed", "deleted"],
      })
    ).rows
      .map((c) => c.resourceName)
      .sort();

  it("narrows change history in the database by subscription, project and environment", async () => {
    expect(await names(undefined)).toEqual(["app-web", "gone", "st-dev"]);
    expect(await names({ subscriptionId: a.subscriptionId })).toEqual(["app-web"]);
    expect(await names({ subscriptionId: subA2 })).toEqual(["st-dev"]);
    expect(await names({ projectId: a.projectId })).toEqual(["app-web"]);
    expect(await names({ environmentId: envProd })).toEqual(["app-web"]);
    expect(await names({ subscriptionId: subA2, environmentId: envProd })).toEqual([]);
    const page = await repo.listChanges({
      clientId: a.clientId,
      scope: { subscriptionId: subA2 },
      changeTypes: ["config_changed", "tags_changed", "deleted"],
      pageSize: 1,
    });
    expect(page.total).toBe(1);
  });

  it("counts inventory facets for the refined scope only", async () => {
    const count = async (refine?: Parameters<LiveRepository["resourceFacets"]>[1]) =>
      (await repo.resourceFacets(a.clientId, refine))
        .filter((f) => f.facet === "category")
        .reduce((s, f) => s + f.count, 0);
    expect(await count()).toBe(2);
    expect(await count({ subscriptionId: subA2 })).toBe(1);
    expect(await count({ projectId: a.projectId })).toBe(1);
    expect(await count({ environmentId: envProd })).toBe(1);
    expect(await count({ subscriptionId: subA2, projectId: a.projectId })).toBe(0);
  });

  const record = (clientId: string | null, scope: Record<string, string | null>) =>
    repo.recordReport({
      clientId,
      scope,
      reportType: "security_posture",
      dateFrom: "2026-11-01",
      dateTo: "2026-11-30",
      format: "html",
    });

  /** The database's own reason, which the repository maps to a safe message. */
  const insertError = async (clientId: string | null, scope: Record<string, string>) =>
    (
      await owner.client.from("reports").insert({
        organization_id: orgId,
        client_id: clientId,
        scope,
        report_type: "security_posture",
        date_from: "2026-11-01",
        date_to: "2026-11-30",
        format: "html",
        generated_by: owner.id,
      })
    ).error?.message;

  it("records a report scope and its audit entry", async () => {
    await record(a.clientId, { subscriptionId: subA2, environmentId: envProd });
    const latest = (await repo.listReports()).rows[0]!;
    expect(latest).toMatchObject({
      clientId: a.clientId,
      subscriptionId: subA2,
      projectId: null,
      environmentId: envProd,
    });
    const [audit] = await sql<{ metadata: { scope: Record<string, string> } }[]>`
      select metadata from public.audit_logs
       where organization_id = ${orgId} and action = 'report.generated'
       order by id desc limit 1`;
    expect(audit!.metadata.scope).toEqual({ subscriptionId: subA2, environmentId: envProd });
  });

  it("rejects a subscription or project of another client, or a scope without a client", async () => {
    expect(await insertError(a.clientId, { subscriptionId: b.subscriptionId })).toMatch(
      /subscription is not part of this client/,
    );
    expect(await insertError(a.clientId, { projectId: b.projectId })).toMatch(
      /project is not part of this client/,
    );
    expect(await insertError(null, { subscriptionId: a.subscriptionId })).toMatch(
      /requires a client/,
    );
    expect(await insertError(a.clientId, { resourceGroup: "rg" })).toMatch(
      /unknown report scope key/,
    );
    expect(await insertError(a.clientId, { subscriptionId: "not-a-uuid" })).toMatch(
      /must be uuids/,
    );
    // Through the repository the same refusals surface as errors; nothing is recorded.
    const before = (await repo.listReports()).total;
    await expect(record(a.clientId, { subscriptionId: b.subscriptionId })).rejects.toThrow();
    await expect(record(a.clientId, { projectId: b.projectId })).rejects.toThrow();
    expect((await repo.listReports()).total).toBe(before);
  });

  it("rejects an environment of another organization", async () => {
    const other = await createTestUser("scopes-other");
    const otherOrg = await createOrg(other, "Other Scopes Org");
    const [{ id: foreignEnv }] = await sql<{ id: string }[]>`
      insert into public.environments (organization_id, name, kind)
      values (${otherOrg}, 'Foreign', 'production') returning id`;
    expect(await insertError(a.clientId, { environmentId: foreignEnv! })).toMatch(
      /environment is not part of this organization/,
    );
  });

  it("lets a restricted member scope only within the clients they can access", async () => {
    const member = await createTestUser("scopes-restricted");
    await addMember(orgId, member, "viewer", "restricted", [a.clientId]);
    const memberRepo = new LiveRepository(member.client, orgId, member.id);
    const rec = (clientId: string, scope: Record<string, string>) =>
      memberRepo.recordReport({
        clientId,
        scope,
        reportType: "client_infrastructure",
        dateFrom: "2026-11-01",
        dateTo: "2026-11-30",
        format: "html",
      });
    await expect(rec(a.clientId, { subscriptionId: subA2 })).resolves.toBeUndefined();
    // Client B is not accessible: refused by Row Level Security before any scope check.
    await expect(rec(b.clientId, { subscriptionId: b.subscriptionId })).rejects.toThrow();
    // Client B's subscription under client A: refused by the scope check.
    await expect(rec(a.clientId, { subscriptionId: b.subscriptionId })).rejects.toThrow();
    // The member never sees client B's changes, even with B's subscription as the scope.
    const leaked = await memberRepo.listChanges({ scope: { subscriptionId: b.subscriptionId } });
    expect(leaked.rows).toEqual([]);
  });
});

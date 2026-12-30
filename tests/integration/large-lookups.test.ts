import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fetchResourcesById, fetchResourcesByKey } from "@/lib/data/fetch-all";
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
 * C-02: the dashboard, the Action Center and the reports look resources up by id. With 196 or
 * more of them the address of the request was longer than the API accepts, and the page failed.
 * Through the real API, with ids as long as Azure allows them in practice.
 */
const sql = rawDb();
const MANY = 1_200;
let owner: TestUser;
let limited: TestUser;
let org: string;
let one: EstateFixture;
let two: EstateFixture;
afterAll(() => sql.end());

const add = (e: EstateFixture, prefix: string, n: number) =>
  sql<{ id: string; external_id: string }[]>`
    insert into public.resources (organization_id, client_id, connection_id, subscription_id, provider,
      external_id, name, provider_type, category, region, resource_group)
    select ${org}, ${e.clientId}, ${e.connectionId}, ${e.subscriptionId}, 'azure',
           lower('/subscriptions/00000000-0000-4000-8000-000000000001/resourceGroups/' || repeat('g', 90)
             || '/providers/Microsoft.Web/sites/' || ${prefix}::text || '(ü),&' || repeat('n', 60) || i),
           ${prefix}::text || i, 'microsoft.web/sites', 'app_hosting', 'westeurope', 'rg'
      from generate_series(1, ${n}) i returning id, external_id`;

let ids: string[];
let keys: string[];
let foreign: string[];
beforeAll(async () => {
  [owner, limited] = await Promise.all([
    createTestUser("lookup-owner"),
    createTestUser("lookup-limited"),
  ]);
  org = await createOrg(owner, "Large lookups");
  [one, two] = [await seedEstate(org, "Lookup one"), await seedEstate(org, "Lookup two")];
  await addMember(org, limited, "admin", "restricted", [one.clientId]);
  const rows = await add(one, "app", MANY);
  ids = rows.map((r) => r.id);
  keys = rows.map((r) => r.external_id);
  foreign = (await add(two, "other", 300)).map((r) => r.id);
}, 60_000);

describe("many resources are looked up in requests the API accepts", () => {
  it.each([195, 196, 500, MANY])("%i by id", async (n) => {
    const found = await fetchResourcesById(
      new LiveRepository(owner.client, org, owner.id),
      ids.slice(0, n),
    );
    expect(found.size).toBe(n);
  });

  it("by their long Azure ids, with signs that mean something in an address", async () => {
    const found = await fetchResourcesByKey(
      new LiveRepository(owner.client, org, owner.id),
      keys,
      one.clientId,
    );
    expect(found.size).toBe(MANY);
  });

  it("a member limited to one client finds only its resources", async () => {
    const found = await fetchResourcesById(new LiveRepository(limited.client, org, limited.id), [
      ...ids,
      ...foreign,
    ]);
    expect(found.size).toBe(MANY);
    expect(foreign.some((id) => found.has(id))).toBe(false);
  });
});

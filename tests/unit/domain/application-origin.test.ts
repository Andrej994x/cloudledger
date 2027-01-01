import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  applicationOrigin,
  MICROSOFT_APPLICATIONS,
  registrationOrigin,
} from "@/lib/domain/application-origin";
import published from "@/lib/domain/microsoft-applications.json";

/** D4: Microsoft Graph Command Line Tools was shown as an application of another organization. */
const TENANT = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";
const GRAPH_TOOLS = "14d82eec-204b-4c2f-b7e8-296a70dab67e";
const principal = (appId: string | null, owner: string | null, more: object = {}) =>
  ({
    type: "service_principal",
    subType: "Application",
    tenantId: TENANT,
    appId,
    properties: owner ? { appOwnerOrganizationId: owner } : {},
    ...more,
  }) as Parameters<typeof applicationOrigin>[0];

describe("where an application comes from", () => {
  it.each([
    ["another owner returned", OTHER],
    ["no owner returned", null],
  ])("an application ID Microsoft publishes is Microsoft's, with %s", (_what, owner) => {
    expect(applicationOrigin(principal(GRAPH_TOOLS, owner))).toBe("microsoft");
    expect(applicationOrigin(principal(GRAPH_TOOLS.toUpperCase(), owner))).toBe("microsoft");
    // What Microsoft returned stays apart: the checks go by it and leave nothing else out.
    expect(registrationOrigin(principal(GRAPH_TOOLS, owner))).toBe(owner ? "external" : "unknown");
  });

  it("a name proves nothing", () => {
    for (const displayName of ["Microsoft Graph Command Line Tools", "P2P Server", "Azure portal"])
      for (const [owner, origin] of [
        [OTHER, "external"],
        [null, "unknown"],
      ] as const)
        expect(
          applicationOrigin(principal(OTHER, owner, { displayName } as never)),
          displayName,
        ).toBe(origin);
    expect(
      applicationOrigin(principal(OTHER, TENANT, { displayName: "b2c-extensions-app" } as never)),
    ).toBe("tenant");
  });

  it("the customer's own registrations and managed identities stay the customer's", () => {
    expect(applicationOrigin(principal(GRAPH_TOOLS, TENANT))).toBe("tenant");
    expect(applicationOrigin(principal(GRAPH_TOOLS, null, { type: "application" }))).toBe("tenant");
    expect(applicationOrigin(principal(null, null, { subType: "ManagedIdentity" }))).toBe("tenant");
    expect(applicationOrigin(principal(null, null, { type: "user" }))).toBeNull();
    expect(applicationOrigin(principal(null, null))).toBe("unknown");
  });
});

describe("the list of application IDs Microsoft publishes", () => {
  const ids = Object.keys(MICROSOFT_APPLICATIONS);

  it("holds application IDs only, each from a page of Microsoft", () => {
    expect(ids.length).toBeGreaterThan(250);
    for (const id of ids)
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(new Set(ids).size).toBe(ids.length);
    for (const s of published.sources) expect(s.url).toMatch(/^https:\/\/learn\.microsoft\.com\//);
  });

  it("is the one the database uses", () => {
    const dir = join(process.cwd(), "supabase/migrations");
    const body = readdirSync(dir)
      .sort()
      .map((f) => readFileSync(join(dir, f), "utf8"))
      .flatMap((sql) => [
        ...sql.matchAll(
          /create (?:or replace )?function private\.is_microsoft_application[\s\S]*?\$\$([\s\S]*?)\$\$/g,
        ),
      ])
      .at(-1)![1]!;
    expect((body.match(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g) ?? []).sort()).toEqual(
      [...ids].sort(),
    );
  });

  it("is not part of the pages of the product", () => {
    const users: string[] = [];
    const walk = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.tsx?$/.test(e.name) && /application-origin"/.test(readFileSync(p, "utf8")))
          users.push(p.replaceAll("\\", "/").split("/src/")[1]!);
      }
    };
    walk(join(process.cwd(), "src"));
    expect(users.sort()).toEqual(["lib/demo/directory-relations.ts", "lib/demo/directory.ts"]);
  });
});

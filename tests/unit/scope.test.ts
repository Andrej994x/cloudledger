import { describe, expect, it } from "vitest";
import {
  budgetInScope,
  connectionInScope,
  inRefinedScope,
  resourceScopeQuery,
} from "@/features/shared/scope-filter";
import { isRefined, parseStoredScope } from "@/lib/data/scope-context";

/** G-01 (R8.4): organization, client, subscription, project and environment scopes. */

const none = { subscriptionId: null, projectId: null, environmentId: null };

describe("parseStoredScope", () => {
  it("reads the JSON scope and the plain client id stored by earlier versions", () => {
    expect(parseStoredScope(null)).toEqual({ clientId: null, ...none });
    expect(parseStoredScope("c1")).toEqual({ clientId: "c1", ...none });
    expect(
      parseStoredScope(
        JSON.stringify({
          clientId: "c1",
          subscriptionId: "s1",
          projectId: "p1",
          environmentId: "e1",
        }),
      ),
    ).toEqual({ clientId: "c1", subscriptionId: "s1", projectId: "p1", environmentId: "e1" });
  });

  it("drops a subscription or project without a client and ignores malformed values", () => {
    expect(
      parseStoredScope(
        JSON.stringify({ subscriptionId: "s1", projectId: "p1", environmentId: "e1" }),
      ),
    ).toEqual({ clientId: null, subscriptionId: null, projectId: null, environmentId: "e1" });
    expect(
      parseStoredScope(JSON.stringify({ clientId: 7, subscriptionId: ["x"], environmentId: "" })),
    ).toEqual({ clientId: null, ...none });
  });
});

describe("inRefinedScope", () => {
  const ids = new Set(["r1"]);
  it("keeps everything when the scope is not refined", () => {
    expect(isRefined(none)).toBe(false);
    expect(inRefinedScope({ resourceId: "other" }, none, null)).toBe(true);
    expect(inRefinedScope({}, none, null)).toBe(true);
  });

  it("keeps rows of resources in scope, never while the scope's resources are unknown", () => {
    const s = { ...none, projectId: "p1" };
    expect(inRefinedScope({ resourceId: "r1" }, s, ids)).toBe(true);
    expect(inRefinedScope({ resourceId: "r2" }, s, ids)).toBe(false);
    expect(inRefinedScope({ resourceId: "r1" }, s, null)).toBe(false);
  });

  it("keeps subscription-level rows only for a subscription-only scope", () => {
    const sub = { ...none, subscriptionId: "s1" };
    expect(inRefinedScope({ subscriptionId: "s1" }, sub, ids)).toBe(true);
    expect(inRefinedScope({ subscriptionId: "s2" }, sub, ids)).toBe(false);
    expect(inRefinedScope({ subscriptionId: "s1" }, { ...sub, environmentId: "e1" }, ids)).toBe(
      false,
    );
    // Client-level rows (no resource, no subscription) never fall into a refined scope.
    expect(inRefinedScope({}, sub, ids)).toBe(false);
  });
});

describe("budgetInScope", () => {
  const budget = (
    scopeType: "organization" | "client" | "subscription" | "project" | "environment",
    id: string | null = null,
  ) => ({
    scopeType,
    subscriptionId: scopeType === "subscription" ? id : null,
    projectId: scopeType === "project" ? id : null,
    environmentId: scopeType === "environment" ? id : null,
  });

  it("keeps only budgets defined on exactly the refined scope", () => {
    expect(budgetInScope(budget("client"), none)).toBe(true);
    expect(budgetInScope(budget("subscription", "s1"), { ...none, subscriptionId: "s1" })).toBe(
      true,
    );
    expect(budgetInScope(budget("subscription", "s2"), { ...none, subscriptionId: "s1" })).toBe(
      false,
    );
    expect(budgetInScope(budget("client"), { ...none, subscriptionId: "s1" })).toBe(false);
    expect(budgetInScope(budget("project", "p1"), { ...none, projectId: "p1" })).toBe(true);
    expect(budgetInScope(budget("environment", "e1"), { ...none, environmentId: "e1" })).toBe(true);
    // A one-dimension budget says nothing about a scope narrowed on two dimensions.
    expect(
      budgetInScope(budget("project", "p1"), { ...none, projectId: "p1", environmentId: "e1" }),
    ).toBe(false);
  });
});

describe("connectionInScope and resourceScopeQuery", () => {
  it("keeps the connection that reads the selected subscription", () => {
    expect(connectionInScope("c1", none, null)).toBe(true);
    expect(connectionInScope("c1", { ...none, subscriptionId: "s1" }, "c1")).toBe(true);
    expect(connectionInScope("c2", { ...none, subscriptionId: "s1" }, "c1")).toBe(false);
    expect(connectionInScope("c1", { ...none, projectId: "p1" }, null)).toBe(false);
  });

  it("maps a scope to the inventory's server-side filters", () => {
    expect(resourceScopeQuery(none)).toEqual({});
    expect(
      resourceScopeQuery({ subscriptionId: "s1", projectId: "p1", environmentId: "e1" }),
    ).toEqual({ subscriptionId: "s1", projectIds: ["p1"], environmentIds: ["e1"] });
  });
});

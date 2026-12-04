import { describe, expect, it } from "vitest";
import {
  classifyResource,
  globMatch,
  globToRegExp,
  planClassification,
  sortRules,
} from "@/lib/domain/classification";
import { resource, rule } from "../factories";

describe("glob patterns", () => {
  it("supports * and ? case-insensitively", () => {
    expect(globMatch("rg-*-prod", "RG-shop-PROD")).toBe(true);
    expect(globMatch("vm-??", "vm-01")).toBe(true);
    expect(globMatch("vm-??", "vm-001")).toBe(false);
  });

  it("treats regular-expression metacharacters literally (no ReDoS / regex injection)", () => {
    expect(globMatch("app.(prod)", "app.(prod)")).toBe(true);
    expect(globMatch("app.(prod)", "appX(prod)")).toBe(false);
    expect(globMatch("a+", "aaa")).toBe(false);
    expect(globToRegExp("(a+)+$").test("(a+)+$")).toBe(true);
  });

  it("caps pattern length and never matches null", () => {
    expect(globToRegExp("x".repeat(1000)).source.length).toBeLessThan(270);
    expect(globMatch("*", null)).toBe(false);
  });
});

describe("classification precedence", () => {
  const tagRule = rule({
    id: "tag",
    matchType: "tag",
    matchKey: "Environment",
    matchValue: "prod",
    environmentId: "env-prod",
  });
  const rgRule = rule({
    id: "rg",
    matchType: "resource_group",
    matchValue: "rg-*",
    environmentId: "env-dev",
    priority: 1,
  });
  const nameRule = rule({
    id: "name",
    matchType: "name_pattern",
    matchValue: "*",
    environmentId: "env-test",
  });

  it("orders by match type, then priority, then age", () => {
    const older = rule({
      id: "older",
      matchType: "tag",
      priority: 5,
      createdAt: "2026-01-01T00:00:00Z",
    });
    const newer = rule({
      id: "newer",
      matchType: "tag",
      priority: 5,
      createdAt: "2026-06-01T00:00:00Z",
    });
    const urgent = rule({ id: "urgent", matchType: "tag", priority: 1 });
    expect(sortRules([nameRule, rgRule, newer, older, urgent]).map((r) => r.id)).toEqual([
      "urgent",
      "older",
      "newer",
      "rg",
      "name",
    ]);
  });

  it("tag rules beat resource-group rules regardless of priority", () => {
    const r = resource({ tags: { environment: "PROD" }, resourceGroup: "rg-app" });
    const c = classifyResource(r, sortRules([rgRule, tagRule, nameRule]));
    expect(c).toMatchObject({
      environmentId: "env-prod",
      environmentSource: "rule",
      environmentRuleId: "tag",
    });
  });

  it("falls through to lower-precedence rules when higher ones do not match", () => {
    const r = resource({ tags: {}, resourceGroup: "other" });
    expect(classifyResource(r, sortRules([rgRule, tagRule, nameRule])).environmentId).toBe(
      "env-test",
    );
  });

  it("never overrides a manual assignment", () => {
    const r = resource({
      tags: { environment: "prod" },
      environmentId: "env-manual",
      environmentSource: "manual",
    });
    expect(classifyResource(r, sortRules([tagRule]))).toMatchObject({
      environmentId: "env-manual",
      environmentSource: "manual",
    });
  });

  it("ignores disabled rules and rules scoped to another client", () => {
    const r = resource({ tags: { environment: "prod" } });
    const disabled = rule({ ...tagRule, id: "disabled", enabled: false });
    const otherClient = rule({ ...tagRule, id: "other", clientId: "client-2" });
    expect(classifyResource(r, sortRules([disabled, otherClient])).environmentSource).toBe("none");
  });

  it("only applies project assignments from rules of the resource's own client", () => {
    const global = rule({
      matchType: "name_pattern",
      matchValue: "*",
      projectId: "p-global",
      clientId: null,
    });
    const own = rule({
      matchType: "name_pattern",
      matchValue: "*",
      projectId: "p-own",
      clientId: "client-1",
      priority: 200,
    });
    const r = resource();
    expect(classifyResource(r, sortRules([global])).projectId).toBeNull();
    expect(classifyResource(r, sortRules([global, own])).projectId).toBe("p-own");
  });

  it("matches subscription rules by internal id, external id or display name", () => {
    const sub = {
      id: "sub-1",
      externalId: "00000000-0000-0000-0000-0000000000a1",
      displayName: "Contoso Production",
    };
    const byName = rule({
      matchType: "subscription",
      matchValue: "*production*",
      environmentId: "env-prod",
    });
    expect(classifyResource(resource(), sortRules([byName]), sub).environmentId).toBe("env-prod");
    const byId = rule({
      matchType: "subscription",
      matchValue: "sub-1",
      environmentId: "env-prod",
    });
    expect(classifyResource(resource(), sortRules([byId])).environmentId).toBe("env-prod");
  });

  it("plans only changed resources", () => {
    const unchanged = resource({
      id: "a",
      tags: { environment: "prod" },
      environmentId: "env-prod",
      environmentSource: "rule",
    });
    const changed = resource({ id: "b", tags: { environment: "prod" } });
    expect(planClassification([unchanged, changed], [tagRule], [])).toEqual([
      { id: "b", project_id: null, environment_id: "env-prod" },
    ]);
  });
});

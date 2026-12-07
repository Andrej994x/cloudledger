import { describe, expect, it } from "vitest";
import { replaceSecretSchema, servicePrincipalSchema } from "@/lib/validation/connections";
import { parseConsentCookie, sameState } from "@/server/azure-consent";

const base = {
  clientId: "6f1c2b8e-8d1f-4d8f-9a39-0e1a2b3c4d5e",
  displayName: "Contoso production",
  tenantId: "11111111-2222-4333-8444-555555555555",
  applicationId: "AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE",
  clientSecret: "  TEST_ONLY_secret_value~123  ",
};

describe("service principal input", () => {
  it("accepts valid input and trims the pasted secret", () => {
    const r = servicePrincipalSchema.parse(base);
    expect(r.clientSecret).toBe("TEST_ONLY_secret_value~123");
    expect(r.secretExpiresOn).toBeUndefined();
  });

  it.each([
    ["tenantId", "not-a-guid"],
    ["applicationId", "1234"],
    ["clientSecret", "short"],
    ["clientSecret", "has inner space"],
    ["displayName", "x"],
    ["clientId", "abc"],
  ])("rejects an invalid %s", (field, value) => {
    const r = servicePrincipalSchema.safeParse({ ...base, [field]: value });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.path[0]).toBe(field);
  });

  it("rejects an expiry in the past", () => {
    expect(
      replaceSecretSchema.safeParse({
        connectionId: base.clientId,
        clientSecret: "TEST_ONLY_x12345678",
        secretExpiresOn: "2020-01-01",
      }).success,
    ).toBe(false);
  });
});

describe("consent state", () => {
  const state = "s".repeat(43);
  it("parses only well-formed cookies", () => {
    // F-155: the cookie carries no connection id; the server record is authoritative.
    expect(parseConsentCookie(JSON.stringify({ connectionId: "c", state, userId: "u" }))).toEqual({
      state,
      userId: "u",
    });
    const verifier = "v".repeat(43);
    expect(parseConsentCookie(JSON.stringify({ state, userId: "u", verifier }))).toEqual({
      state,
      userId: "u",
      verifier,
    });
    expect(
      parseConsentCookie(JSON.stringify({ state, userId: "u", verifier: "short" })),
    ).toBeNull();
    expect(parseConsentCookie(JSON.stringify({ state, userId: "u", verifier: 1 }))).toBeNull();
    expect(parseConsentCookie(undefined)).toBeNull();
    expect(parseConsentCookie("{bad json")).toBeNull();
    expect(parseConsentCookie(JSON.stringify({ state: "short", userId: "u" }))).toBeNull();
  });

  it("compares state exactly", () => {
    expect(sameState(state, state)).toBe(true);
    expect(sameState(state, `${state}x`)).toBe(false);
    expect(sameState(state, null)).toBe(false);
  });
});

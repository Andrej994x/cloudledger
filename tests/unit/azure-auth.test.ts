import { describe, expect, it } from "vitest";
import { classifyAuthError } from "@/lib/cloud/providers/azure/auth";

const SECRET = "s3cr3t~VALUE.that-must-never-leak";

describe("classifyAuthError", () => {
  it("maps a rejected secret or application to invalid_credentials", () => {
    for (const code of ["AADSTS7000215", "AADSTS7000222", "AADSTS700016", "invalid_client"]) {
      const e = classifyAuthError(new Error(`${code}: Invalid client secret provided`));
      expect(e.reason).toBe("invalid_credentials");
    }
  });

  it("maps an unknown tenant to tenant_not_found", () => {
    expect(classifyAuthError(new Error("AADSTS90002: Tenant not found")).reason).toBe(
      "tenant_not_found",
    );
  });

  it("maps network failures to unreachable", () => {
    expect(classifyAuthError(new Error("fetch failed: ENOTFOUND")).reason).toBe("unreachable");
  });

  it("falls back to unknown", () => {
    expect(classifyAuthError("something odd").reason).toBe("unknown");
  });

  it("never echoes the provider message, which can contain submitted values", () => {
    for (const raw of [
      `AADSTS7000215: Invalid client secret provided. Ensure '${SECRET}' is correct.`,
      `AADSTS90002: Tenant '${SECRET}' not found.`,
      `request to https://login.microsoftonline.com failed, reason: ${SECRET}`,
      SECRET,
    ]) {
      expect(classifyAuthError(new Error(raw)).message).not.toContain(SECRET);
    }
  });
});

import { AuthenticationError } from "@azure/identity";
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

  it("never treats the word tenant alone as a rejection (CX-B3-02)", () => {
    expect(classifyAuthError(new Error("network error contacting tenant")).reason).toBe(
      "unreachable",
    );
    expect(classifyAuthError(new Error("getaddrinfo EAI_AGAIN for the tenant")).reason).toBe(
      "unreachable",
    );
    expect(classifyAuthError(new Error("unexpected tenant configuration")).reason).toBe("unknown");
  });

  it("prefers the structured Microsoft Entra ID error codes (CX-B3-02)", () => {
    const entra = (status: number, error: string, codes?: number[]) =>
      new AuthenticationError(status, {
        error,
        error_description: "described elsewhere",
        ...(codes ? { error_codes: codes } : {}),
      });
    expect(classifyAuthError(entra(401, "invalid_client", [7000215])).reason).toBe(
      "invalid_credentials",
    );
    expect(classifyAuthError(entra(400, "invalid_request", [90002])).reason).toBe(
      "tenant_not_found",
    );
    expect(classifyAuthError(entra(400, "invalid_request", [900023])).reason).toBe(
      "tenant_not_found",
    );
    expect(classifyAuthError(entra(503, "temporarily_unavailable")).reason).toBe("unreachable");
    expect(classifyAuthError(entra(500, "server_error")).reason).toBe("unreachable");
    expect(classifyAuthError(entra(429, "throttled")).reason).toBe("unreachable");
    expect(classifyAuthError(entra(400, "invalid_request", [50059])).reason).toBe("unknown");
  });

  it("names the cause only when Microsoft's code does", () => {
    const message = (codes: number[]) =>
      classifyAuthError(
        new AuthenticationError(401, {
          error: "invalid_client",
          error_description: "described elsewhere",
          error_codes: codes,
        }),
      ).message;
    expect(message([7000222])).toMatch(/secret has expired/);
    expect(message([700016])).toMatch(/application does not exist/);
    expect(message([7000215])).toMatch(/rejected the client secret/);
    expect(message([])).toMatch(/application ID or client secret \(wrong, expired/);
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

import { describe, expect, it, vi } from "vitest";
import { ArmTransport, AzureApiError } from "@/lib/cloud/providers/azure/transport";
import { safeAzureCode, safeDbCode, safeErrorName } from "@/lib/errors/safe";

/** F-240: only bounded, allowlisted error values may leave the process. */

const MARKER = "TEST_ONLY_CANARY_91c2";

describe("safe error values", () => {
  it("keeps documented Azure codes and replaces anything else", () => {
    expect(safeAzureCode("AuthorizationFailed")).toBe("AuthorizationFailed");
    expect(safeAzureCode(`Bad_${MARKER}`)).toBe("Other");
    expect(safeAzureCode({ toString: () => MARKER })).toBe("Other");
    expect(safeAzureCode(null)).toBeNull();
  });

  it("keeps only SQLSTATE and PostgREST codes", () => {
    expect(safeDbCode({ code: "23505", message: MARKER })).toBe("23505");
    expect(safeDbCode({ code: "PGRST116" })).toBe("PGRST116");
    expect(safeDbCode({ code: MARKER })).toBe("unknown");
    expect(safeDbCode(null)).toBe("unknown");
  });

  it("names exceptions without their message", () => {
    expect(safeErrorName(new TypeError(MARKER))).toBe("TypeError");
    const custom = new Error(MARKER);
    custom.name = MARKER;
    expect(safeErrorName(custom)).toBe("Error");
    expect(safeErrorName(MARKER)).toBe("non-error value");
  });
});

describe("AzureApiError", () => {
  it("never keeps the provider's error message or an unknown code", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ error: { code: `X_${MARKER}`, message: `token=${MARKER}` } }),
          { status: 400, headers: { "content-type": "application/json" } },
        ),
    );
    const t = new ArmTransport(async () => "TEST_ONLY_token", {
      fetch: fetchMock as unknown as typeof fetch,
      maxRetries: 0,
    });
    const err = (await t
      .request("GET", ArmTransport.url("/subscriptions"))
      .catch((e) => e)) as AzureApiError;
    expect(err).toBeInstanceOf(AzureApiError);
    expect(err.message).toBe(
      "Azure rejected the request as not valid for this scope or resource (HTTP 400)",
    );
    expect(JSON.stringify({ ...err, message: err.message, stack: err.stack })).not.toContain(
      MARKER,
    );
  });

  it("classifies from the raw code even when it is not allowlisted", () => {
    const e = new AzureApiError(409, "SomeProviderNotRegistered");
    expect(e.capabilityStatus).toBe("unsupported");
    expect(e.code).toBe("Other");
  });
});

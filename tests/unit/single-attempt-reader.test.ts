import { expect, it, vi } from "vitest";
import { singleAttemptAzureReaderFactory } from "@/lib/sync/worker";
import type { Tables } from "@/types/database";

vi.mock("@/lib/encryption/vault", () => ({
  loadCredential: async () => ({ clientSecret: "fixture" }),
}));
vi.mock("@/lib/cloud/providers/azure/auth", () => ({
  clientSecretTokenProvider: () => async () => "fixture",
}));

it("uses exactly one ARM attempt through the controlled reader on a throttled cost read", async () => {
  const send = vi.fn(
    async () => new Response("{}", { status: 429, headers: { "Retry-After": "41" } }),
  );
  vi.stubGlobal("fetch", send);
  try {
    const reader = await singleAttemptAzureReaderFactory({
      provider: "azure",
      external_tenant_id: "tenant",
      application_id: "app",
      auth_method: "service_principal",
    } as Tables<"cloud_connections">);
    await expect(
      reader.dailyCosts("11111111-2222-4333-8444-555555555555", "2026-12-01", "2026-12-01"),
    ).rejects.toMatchObject({ status: 429, retryAfterMs: 41000 });
    expect(send).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
  }
});

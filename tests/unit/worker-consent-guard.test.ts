import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env/server", () => ({
  serverEnv: () => ({
    AZURE_MULTITENANT_CLIENT_ID: "0f0f0f0f-1111-4222-8333-444444444444",
    AZURE_MULTITENANT_CLIENT_SECRET: "TEST_ONLY_secret",
  }),
}));

const { azureReaderFactory, ConnectionConfigError } = await import("@/lib/sync/worker");

/** F-155: a consent connection whose tenant was never verified is never read. */
describe("azureReaderFactory consent guard", () => {
  const base = {
    provider: "azure",
    auth_method: "multi_tenant_consent",
    external_tenant_id: "aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb",
  };
  it("refuses an unverified consent connection", async () => {
    await expect(
      azureReaderFactory({ ...base, consent_verified_at: null } as never),
    ).rejects.toBeInstanceOf(ConnectionConfigError);
  });
  it("builds a reader for a verified one", async () => {
    await expect(
      azureReaderFactory({ ...base, consent_verified_at: "2026-12-07T00:00:00Z" } as never),
    ).resolves.toBeDefined();
  });
});

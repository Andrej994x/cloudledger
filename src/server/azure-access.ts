import "server-only";
import { AzureAuthError, clientSecretTokenProvider } from "@/lib/cloud/providers/azure/auth";
import { AzureReadClient, type AzureSubscription } from "@/lib/cloud/providers/azure/client";
import { probeCapabilities, type ConnectionCheck } from "@/lib/cloud/providers/azure/probes";
import { AzureApiError, ArmTransport } from "@/lib/cloud/providers/azure/transport";

/**
 * What a check says about the secret itself, apart from what the application may read. One
 * application's secret is the same for Azure and Microsoft Graph (GR-11).
 */
export type SignIn = "accepted" | "rejected" | "unknown";

export type AccessCheck =
  | {
      ok: true;
      subscriptions: Pick<
        AzureSubscription,
        "subscriptionId" | "displayName" | "state" | "tenantId"
      >[];
      /** Per-capability read-only check, when requested (G-02). */
      capabilities?: ConnectionCheck;
    }
  | { ok: false; reason: string; message: string; signIn: SignIn };

/**
 * Proves that a set of credentials can sign in and read subscriptions — one token request and
 * one read-only `GET /subscriptions`. With `probe`, each capability is then checked with one
 * read-only request (`probeCapabilities`, G-02). The secret only lives in memory for this
 * call. Messages are written for the user and never echo provider responses or secrets.
 */
export async function checkAzureAccess(
  input: {
    tenantId: string;
    clientId: string;
    clientSecret: string;
  },
  opts: { probe?: boolean } = {},
): Promise<AccessCheck> {
  try {
    const reader = new AzureReadClient(
      new ArmTransport(clientSecretTokenProvider(input), { maxRetries: 1, timeoutMs: 20_000 }),
    );
    const subs = await reader.listSubscriptions();
    const inTenant = subs.filter(
      (s) => !s.tenantId || s.tenantId.toLowerCase() === input.tenantId.toLowerCase(),
    );
    const capabilities = opts.probe
      ? await probeCapabilities(
          reader,
          inTenant.filter((s) => !s.state || s.state === "Enabled").map((s) => s.subscriptionId),
        )
      : undefined;
    return {
      ok: true,
      subscriptions: inTenant.map(({ subscriptionId, displayName, state, tenantId }) => ({
        subscriptionId,
        displayName,
        state,
        tenantId,
      })),
      ...(capabilities ? { capabilities } : {}),
    };
  } catch (e) {
    if (e instanceof AzureAuthError)
      return {
        ok: false,
        reason: e.reason,
        message: e.message,
        signIn:
          e.reason === "invalid_credentials" || e.reason === "tenant_not_found"
            ? "rejected"
            : "unknown",
      };
    if (e instanceof AzureApiError && e.status === 401)
      return {
        ok: false,
        reason: "invalid_credentials",
        message: e.message,
        signIn: "unknown",
      };
    if (e instanceof AzureApiError)
      return {
        ok: false,
        // Resource Manager is asked only with a token that Microsoft Entra ID issued.
        signIn: "accepted",
        reason: e.capabilityStatus,
        message:
          e.capabilityStatus === "missing_permission"
            ? "Signed in, but the application may not list subscriptions. Assign it the Reader role."
            : "Azure Resource Manager returned an error. Try again in a few minutes.",
      };
    return {
      ok: false,
      reason: "unknown",
      message: "Azure could not be reached. Try again.",
      signIn: "unknown",
    };
  }
}

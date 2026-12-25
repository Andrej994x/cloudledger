/**
 * Why Microsoft Entra ID issued no token, in CloudLedger's own words. The sign-in modules of
 * Azure and Microsoft Graph write these messages and the screens recognize them again, so a
 * stored message and the state shown for it cannot drift apart. No message holds provider text,
 * a token or a secret.
 */
export type SignInReason =
  | "secret_expired"
  | "secret_rejected"
  | "application_not_found"
  | "application_disabled"
  | "tenant_not_found"
  /** Microsoft rejected the credential without saying which part of it. */
  | "credential_rejected"
  | "unreachable"
  | "unknown";

export const SIGN_IN_MESSAGE: Record<SignInReason, string> = {
  secret_expired:
    "The client secret has expired (AADSTS7000222). Create a new secret in Microsoft Entra and replace it here.",
  secret_rejected:
    "Microsoft Entra ID rejected the client secret. Enter the secret's value, not its ID.",
  application_not_found:
    "The application does not exist in this Microsoft Entra tenant (AADSTS700016).",
  application_disabled:
    "The application is disabled in this Microsoft Entra tenant (AADSTS7000112).",
  tenant_not_found: "The Microsoft Entra tenant was not found.",
  credential_rejected:
    "Microsoft Entra ID rejected the application ID or client secret (wrong, expired or for another tenant).",
  unreachable: "Microsoft Entra ID could not be reached.",
  unknown: "Signing in to Microsoft Entra ID failed.",
};

/** The Azure wording for an unknown tenant, kept from before both services shared this list. */
export const AZURE_TENANT_NOT_FOUND = "The directory (tenant) ID was not found.";

/** The sign-in failure a stored message reports, or null when it reports none. */
export function signInReason(message: string | null | undefined): SignInReason | null {
  if (!message) return null;
  if (message.includes(AZURE_TENANT_NOT_FOUND)) return "tenant_not_found";
  const known = Object.entries(SIGN_IN_MESSAGE) as [SignInReason, string][];
  return known.find(([, text]) => message.includes(text))?.[0] ?? null;
}

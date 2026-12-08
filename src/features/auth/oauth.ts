import { appUrl } from "@/lib/env/public";

/** Where Supabase Auth sends the browser back to after email links and OAuth sign-in. */
export function callbackUrl(next: string, flow?: "oauth"): string {
  const params = new URLSearchParams({ next });
  if (flow) params.set("flow", flow);
  return `${appUrl()}/auth/callback?${params.toString()}`;
}

/** Messages for the `?error=` codes the callback route and OAuth redirects produce. */
export const CALLBACK_ERRORS: Record<string, string> = {
  link: "That link is invalid or has expired. Request a new one.",
  auth: "Sign-in could not be completed. Try again.",
  oauth_cancelled: "Sign-in was cancelled. Choose an account to continue, or use your email.",
  oauth: "Sign-in with your provider could not be completed. Try again or use your email.",
};

/**
 * Maps an OAuth error returned by Supabase Auth (`error` / `error_code`, from the query
 * string or the URL fragment) to one of the codes above. Provider text such as
 * `error_description` is never shown: it is not ours to render and may leak details.
 */
export function oauthErrorCode(error: string | null, errorCode: string | null): string | null {
  if (!error && !errorCode) return null;
  return error === "access_denied" || errorCode === "access_denied" ? "oauth_cancelled" : "oauth";
}

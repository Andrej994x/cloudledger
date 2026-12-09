"use client";

import { callbackUrl, REAUTH_COOKIE } from "@/features/auth/oauth";
import { createClient } from "@/lib/supabase/client";

/**
 * Starts a fresh Google sign-in to confirm the user's identity before a sensitive action.
 * The callback (`flow=reauth`) only continues when the same account comes back: the cookie
 * names the account that started it. Returns an error message when Google is unreachable;
 * otherwise the browser leaves for Google.
 */
export async function startGoogleReauth(userId: string, next: string): Promise<string | null> {
  const secure = window.location.protocol === "https:" ? "; secure" : "";
  document.cookie = `${REAUTH_COOKIE}=${userId}; path=/auth/callback; max-age=900; samesite=lax${secure}`;
  try {
    const { error } = await createClient().auth.signInWithOAuth({
      provider: "google",
      options: {
        redirectTo: callbackUrl(next, "reauth"),
        queryParams: { prompt: "select_account" },
      },
    });
    return error ? "Google could not be reached. Try again." : null;
  } catch {
    return "Google could not be reached. Try again.";
  }
}

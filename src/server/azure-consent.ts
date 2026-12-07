import "server-only";
import { timingSafeEqual } from "node:crypto";

/**
 * Browser half of the one-time consent transaction (F-155). The server half lives in
 * `private.azure_consent_transactions` and is looked up by the SHA-256 of `state` together
 * with the signed-in user; the connection and tenant always come from that server record.
 * The cookie only binds the round trip to this browser and carries the PKCE verifier for the
 * sign-in step.
 */
export const CONSENT_COOKIE = "cl_azure_consent";

export const consentCookieOptions = {
  httpOnly: true,
  // Lax: the cookie must accompany the top-level GET redirect back from Microsoft.
  sameSite: "lax" as const,
  secure: process.env.NODE_ENV === "production",
  path: "/api/azure/consent",
  maxAge: 15 * 60,
};

export interface ConsentState {
  state: string;
  userId: string;
  /** PKCE code verifier; present only before the sign-in step. */
  verifier?: string;
}

export function parseConsentCookie(raw: string | undefined): ConsentState | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<ConsentState>;
    if (typeof v.state === "string" && typeof v.userId === "string" && v.state.length >= 32) {
      if (v.verifier === undefined) return { state: v.state, userId: v.userId };
      if (typeof v.verifier === "string" && /^[A-Za-z0-9_-]{43,128}$/.test(v.verifier))
        return { state: v.state, userId: v.userId, verifier: v.verifier };
    }
  } catch {
    /* malformed cookie */
  }
  return null;
}

export function sameState(a: string, b: string | null): boolean {
  if (!b) return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

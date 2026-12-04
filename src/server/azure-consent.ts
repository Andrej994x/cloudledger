import "server-only";
import { timingSafeEqual } from "node:crypto";

/** One-time state for the Microsoft Entra admin-consent round trip (CSRF protection). */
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
  connectionId: string;
  state: string;
  userId: string;
}

export function parseConsentCookie(raw: string | undefined): ConsentState | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<ConsentState>;
    if (
      typeof v.connectionId === "string" &&
      typeof v.state === "string" &&
      typeof v.userId === "string" &&
      v.state.length >= 32
    )
      return { connectionId: v.connectionId, state: v.state, userId: v.userId };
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

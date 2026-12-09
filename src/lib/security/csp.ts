/**
 * Content-Security-Policy for every page (docs/SECURITY.md#security-headers).
 *
 * Scripts: a per-request nonce with 'strict-dynamic' — only scripts carrying the nonce (the
 * Next.js runtime, page bundles, next-themes' theme script) and scripts those load (the
 * Cloudflare Turnstile widget) run; inline event handlers and injected <script> tags do not.
 * Styles allow inline styles: React style attributes and the toast and chart libraries set
 * them at runtime, and style injection cannot run code under this policy.
 * Network: the app itself and the configured Supabase project only, so a page cannot send data
 * elsewhere. Framing: only Turnstile's challenge frame may be embedded, and no site may frame
 * CloudLedger.
 */

export const TURNSTILE_ORIGIN = "https://challenges.cloudflare.com";

export interface CspOptions {
  nonce: string;
  /** Origin of the Supabase project (API, Auth, Storage). */
  supabaseUrl?: string | null;
  /** next dev: React needs eval for its error overlay, and HMR uses a WebSocket. */
  development?: boolean;
  /** The app is served over HTTPS: upgrade any stray http: subresource. */
  https?: boolean;
}

function origin(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

export function buildCsp({ nonce, supabaseUrl, development = false, https = false }: CspOptions) {
  if (!/^[A-Za-z0-9+/=_-]{16,}$/.test(nonce)) throw new Error("Invalid CSP nonce");
  const supabase = origin(supabaseUrl);
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    "script-src": [
      "'self'",
      `'nonce-${nonce}'`,
      "'strict-dynamic'",
      TURNSTILE_ORIGIN,
      ...(development ? ["'unsafe-eval'"] : []),
    ],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "data:", "blob:", ...(supabase ? [supabase] : [])],
    "font-src": ["'self'"],
    "connect-src": [
      "'self'",
      ...(supabase ? [supabase] : []),
      ...(development ? ["ws:", "wss:"] : []),
    ],
    "frame-src": [TURNSTILE_ORIGIN],
    "worker-src": ["'self'", "blob:"],
    "manifest-src": ["'self'"],
    "object-src": ["'none'"],
    "base-uri": ["'none'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
  };
  const parts = Object.entries(directives).map(([name, values]) => `${name} ${values.join(" ")}`);
  if (https) parts.push("upgrade-insecure-requests");
  return parts.join("; ");
}

/** 128-bit random nonce, base64. */
export function createNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}

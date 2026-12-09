import { z } from "zod";

/**
 * Browser-safe configuration. `NEXT_PUBLIC_*` variables must be referenced literally so that
 * Next.js can inline them at build time.
 *
 * Validation is lazy: the marketing site and the public demo work without any Supabase
 * configuration, so nothing here may throw at import time.
 */
const schema = z.object({
  supabaseUrl: z.url(),
  supabasePublishableKey: z.string().min(20),
});

export type PublicSupabaseEnv = z.infer<typeof schema>;

let cached: PublicSupabaseEnv | null = null;

export function supabasePublicEnv(): PublicSupabaseEnv {
  if (cached) return cached;
  const parsed = schema.safeParse({
    supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
    supabasePublishableKey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  });
  if (!parsed.success) {
    throw new Error(
      "Supabase is not configured: set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY (see .env.example).",
    );
  }
  cached = parsed.data;
  return cached;
}

export function isSupabaseConfigured(): boolean {
  return (
    !!process.env.NEXT_PUBLIC_SUPABASE_URL && !!process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
  );
}

export function appUrl(): string {
  const raw = process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";
  return raw.replace(/\/+$/, "");
}

export const SOURCE_CODE_URL = "https://github.com/Andrej994x/cloudledger";

export function microsoftLoginEnabled(): boolean {
  return process.env.NEXT_PUBLIC_MICROSOFT_LOGIN_ENABLED === "true";
}

/**
 * Google sign-in is active only when the deployment declares it: the Supabase Auth Google
 * provider must be configured (locally through supabase/.env, see docs/GOOGLE_SIGN_IN.md).
 * Without it the button stays visible but inactive.
 */
export function googleLoginEnabled(): boolean {
  return process.env.NEXT_PUBLIC_GOOGLE_LOGIN_ENABLED === "true";
}

/**
 * Cloudflare Turnstile site key for the CAPTCHA on sign-in, sign-up, password reset and email
 * resend. Supabase Auth enforces the CAPTCHA on the server whenever its own CAPTCHA setting is
 * on, so this must be set wherever that setting is (docs/AUTH_HARDENING.md); without it the
 * widget is not shown. Local development and CI use Cloudflare's always-pass test site key.
 */
export function turnstileSiteKey(): string | null {
  const key = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim();
  return key ? key : null;
}

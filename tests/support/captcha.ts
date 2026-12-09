/**
 * Cloudflare Turnstile's published dummy token (developers.cloudflare.com/turnstile/troubleshooting/testing/).
 * The local and CI Supabase stacks use Cloudflare's always-pass test secret
 * (`SUPABASE_AUTH_CAPTCHA_SECRET`), so Supabase Auth's server-side check succeeds with this
 * token; a production secret rejects it. Test-only: requests without any token are refused.
 */
export const TEST_CAPTCHA_TOKEN = "XXXX.DUMMY.TOKEN.XXXX";

/** `options` for supabase-js calls that Supabase Auth protects with CAPTCHA. */
export const captcha = { captchaToken: TEST_CAPTCHA_TOKEN } as const;

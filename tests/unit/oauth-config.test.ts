import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { callbackUrl, CALLBACK_ERRORS, oauthErrorCode } from "@/features/auth/oauth";

/**
 * Google sign-in configuration guards: the committed Supabase config never carries
 * credentials and keeps the provider off unless the gitignored supabase/.env enables it.
 */
const config = readFileSync("supabase/config.toml", "utf8");
const section = (name: string) => {
  const start = config.indexOf(`[${name}]`);
  expect(start, `[${name}] exists`).toBeGreaterThanOrEqual(0);
  const rest = config.slice(start + name.length + 2);
  return rest.slice(0, rest.search(/^\[/m));
};

describe("Google provider configuration", () => {
  const google = section("auth.external.google");

  it("is off in the committed config and takes credentials only from env()", () => {
    expect(google).toMatch(/^enabled = false$/m);
    expect(google).toMatch(/^client_id = "env\(SUPABASE_AUTH_EXTERNAL_GOOGLE_CLIENT_ID\)"$/m);
    expect(google).toMatch(/^secret = "env\(SUPABASE_AUTH_EXTERNAL_GOOGLE_SECRET\)"$/m);
    expect(google).toMatch(/^skip_nonce_check = false$/m);
    expect(config).not.toMatch(/apps\.googleusercontent\.com|GOCSPX-/);
  });

  it("keeps Microsoft sign-in inactive", () => {
    expect(config).not.toMatch(/^\[auth\.external\.azure\]/m);
  });

  it("enables manual identity linking for Account settings > Sign-in methods", () => {
    // Needed by linkIdentity / unlinkIdentity; Supabase Auth still refuses to unlink a
    // user's only identity, and the app also requires a password before unlinking Google.
    expect(section("auth")).toMatch(/^enable_manual_linking = true$/m);
  });

  it("only allows redirects back to this app", () => {
    expect(section("auth")).toMatch(
      /^additional_redirect_urls = \["http:\/\/localhost:3000\/\*\*", "http:\/\/127\.0\.0\.1:3000\/\*\*"\]$/m,
    );
  });

  it("keeps supabase/.env out of git", () => {
    expect(readFileSync(".gitignore", "utf8")).toMatch(/^supabase\/\.env$/m);
  });
});

describe("Account security configuration", () => {
  const email = section("auth.email");

  it("confirms email changes on both addresses", () => {
    expect(email).toMatch(/^double_confirm_changes = true$/m);
  });

  it("requires the current password, and reauthentication for old sessions", () => {
    expect(email).toMatch(/^require_current_password = true$/m);
    expect(email).toMatch(/^secure_password_change = true$/m);
  });

  it("enables Storage for the private avatars bucket", () => {
    expect(section("storage")).toMatch(/^enabled = true$/m);
  });
});

describe("OAuth helpers", () => {
  it("marks OAuth redirects so the callback can tell them from email links", () => {
    expect(callbackUrl("/invite/t", "oauth")).toMatch(
      /\/auth\/callback\?next=%2Finvite%2Ft&flow=oauth$/,
    );
    expect(callbackUrl("/onboarding")).toMatch(/\/auth\/callback\?next=%2Fonboarding$/);
  });

  it("maps provider errors to fixed messages", () => {
    expect(oauthErrorCode("access_denied", null)).toBe("oauth_cancelled");
    expect(oauthErrorCode(null, "access_denied")).toBe("oauth_cancelled");
    expect(oauthErrorCode("server_error", "unexpected_failure")).toBe("oauth");
    expect(oauthErrorCode(null, null)).toBeNull();
    expect(Object.keys(CALLBACK_ERRORS)).toEqual(
      expect.arrayContaining(["link", "auth", "oauth", "oauth_cancelled"]),
    );
  });
});

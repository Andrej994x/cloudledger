import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import type { Database } from "@/types/database";
import { totpCode } from "../support/totp";
import { anon, createOrg, createTestUser, TEST_PASSWORD, type Db } from "./helpers";
import { captcha } from "../support/captcha";

/**
 * Password recovery for accounts with two-step verification (Phase 5 manual-testing
 * regression). The recovery link signs the browser in at aal1 (`amr: recovery`). Supabase Auth
 * refuses to change the password of an account with an authenticator from such a session, and
 * the database keeps organization data out of reach, so the account must verify a code before
 * the new password is accepted. The flow mirrors the app: PKCE, the link opened in the browser
 * that requested it, the code exchanged by `/auth/callback`.
 */

const MAILPIT = process.env.MAILPIT_URL ?? "http://127.0.0.1:54324";
const SUPABASE = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const APP = (process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000").replace(/\/+$/, "");
const NEW_PASSWORD = `${TEST_PASSWORD}-reset`;

/** A browser-like client: PKCE flow with the code verifier in its own storage (a cookie in the app). */
function browserClient(): Db {
  const store = new Map<string, string>();
  return createClient<Database>(SUPABASE, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
    auth: {
      flowType: "pkce",
      persistSession: true,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      storage: {
        getItem: (k) => store.get(k) ?? null,
        setItem: (k, v) => void store.set(k, v),
        removeItem: (k) => void store.delete(k),
      },
    },
  });
}

/** Text of the newest message to `to` with `subject`, waiting up to 15 s. */
async function waitForMail(to: string, subject: string): Promise<string> {
  for (let i = 0; i < 30; i++) {
    const res = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`);
    const body = (await res.json()) as { messages: { ID: string; Subject: string }[] };
    const hit = body.messages.find((m) => m.Subject === subject);
    if (hit) {
      const full = (await (await fetch(`${MAILPIT}/api/v1/message/${hit.ID}`)).json()) as {
        HTML: string;
      };
      return full.HTML;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`no "${subject}" email for ${to}`);
}

/**
 * Requests a reset from `browser`, opens the emailed link and exchanges the code as
 * `/auth/callback` does: `browser` then holds the recovery session.
 */
async function startRecovery(browser: Db, email: string) {
  const redirect = `${APP}/auth/callback?next=%2Freset-password&flow=recovery`;
  expect(
    (await browser.auth.resetPasswordForEmail(email, { redirectTo: redirect, ...captcha })).error,
  ).toBeNull();
  const html = await waitForMail(email, "Reset your CloudLedger password");
  const href = /href="([^"]*\/auth\/v1\/verify[^"]*)"/.exec(html)![1]!.replaceAll("&amp;", "&");
  const res = await fetch(href, { redirect: "manual" });
  const landing = new URL(res.headers.get("location")!);
  expect(`${landing.origin}${landing.pathname}`).toBe(`${APP}/auth/callback`);
  expect(landing.searchParams.get("next")).toBe("/reset-password");
  const code = landing.searchParams.get("code");
  expect(code).toBeTruthy();
  expect((await browser.auth.exchangeCodeForSession(code!)).error).toBeNull();
}

async function canSignIn(email: string, password: string) {
  const { error } = await anon().auth.signInWithPassword({ email, password, options: captcha });
  if (error && error.code !== "invalid_credentials") throw error;
  return !error;
}

describe("password recovery with two-step verification", () => {
  it("the recovery session cannot change the password or reach data until a code is verified", async () => {
    // Registered, verified, workspace created, authenticator set up; then signed out.
    const user = await createTestUser("recovery-mfa");
    const orgId = await createOrg(user, `Recovery MFA ${randomUUID().slice(0, 6)}`);
    await user.client.auth.signOut({ scope: "local" });

    const browser = browserClient();
    await startRecovery(browser, user.email);

    // The recovery session is the first step only.
    const { data: level } = await browser.auth.mfa.getAuthenticatorAssuranceLevel();
    expect(level?.currentLevel).toBe("aal1");
    expect(level?.nextLevel).toBe("aal2");
    expect(
      level?.currentAuthenticationMethods.map((m) => (typeof m === "string" ? m : m.method)),
    ).toEqual(["recovery"]);

    // Direct API access before the code: Supabase Auth refuses password and email changes
    // (this is what the reset form showed as "Your reset session has expired")...
    const early = await browser.auth.updateUser({ password: NEW_PASSWORD });
    expect(early.error?.code).toBe("insufficient_aal");
    expect(early.error?.status).toBe(401);
    const email = await browser.auth.updateUser({ email: `taken-${user.email}` });
    expect(email.error?.code).toBe("insufficient_aal");
    expect(await canSignIn(user.email, TEST_PASSWORD)).toBe(true);
    expect(await canSignIn(user.email, NEW_PASSWORD)).toBe(false);

    // ...the authenticators cannot be removed or replaced...
    const enroll = await browser.auth.mfa.enroll({ factorType: "totp", friendlyName: "Attacker" });
    expect(enroll.error?.code).toBe("insufficient_aal");
    const unenroll = await browser.auth.mfa.unenroll({ factorId: user.totp!.factorId });
    expect(unenroll.error?.code).toBe("insufficient_aal");

    // ...and the database withholds organization data from the aal1 token.
    const { data: status } = await browser.rpc("mfa_status").maybeSingle();
    expect(status).toMatchObject({ aal: "aal1", mfa_required: true, has_verified_factor: true });
    const orgs = await browser.from("organizations").select("id").eq("id", orgId);
    expect(orgs.data ?? []).toEqual([]);

    // A wrong code does not raise the session.
    const challenge = await browser.auth.mfa.challenge({ factorId: user.totp!.factorId });
    const wrong = String((Number(totpCode(user.totp!.secret)) + 1) % 1_000_000).padStart(6, "0");
    const refused = await browser.auth.mfa.verify({
      factorId: user.totp!.factorId,
      challengeId: challenge.data!.id,
      code: wrong,
    });
    expect(refused.error?.code).toBe("mfa_verification_failed");
    expect((await browser.auth.updateUser({ password: NEW_PASSWORD })).error?.code).toBe(
      "insufficient_aal",
    );

    // After the authenticator code the same recovery continues: no current password is asked
    // for (`require_current_password` exempts recovery), and the change is notified.
    const verified = await browser.auth.mfa.challengeAndVerify({
      factorId: user.totp!.factorId,
      code: totpCode(user.totp!.secret),
    });
    expect(verified.error).toBeNull();
    const { data: raised } = await browser.auth.mfa.getAuthenticatorAssuranceLevel();
    expect(raised?.currentLevel).toBe("aal2");
    expect(
      raised?.currentAuthenticationMethods
        .map((m) => (typeof m === "string" ? m : m.method))
        .sort(),
    ).toEqual(["recovery", "totp"]);
    expect((await browser.auth.updateUser({ password: NEW_PASSWORD })).error).toBeNull();
    await waitForMail(user.email, "Your CloudLedger password was changed");
    expect(await canSignIn(user.email, TEST_PASSWORD)).toBe(false);
    expect(await canSignIn(user.email, NEW_PASSWORD)).toBe(true);

    // The authenticator is unchanged and still required at the next sign-in.
    const { data: factors } = await browser.auth.mfa.listFactors();
    expect(factors?.totp.map((f) => f.id)).toEqual([user.totp!.factorId]);
    const next = anon();
    await next.auth.signInWithPassword({
      email: user.email,
      password: NEW_PASSWORD,
      options: captcha,
    });
    const { data: nextLevel } = await next.auth.mfa.getAuthenticatorAssuranceLevel();
    expect(nextLevel).toMatchObject({ currentLevel: "aal1", nextLevel: "aal2" });
  });

  it("an account without an authenticator resets the password from the recovery session", async () => {
    const user = await createTestUser("recovery-plain", { mfa: false });
    await user.client.auth.signOut({ scope: "local" });
    const browser = browserClient();
    await startRecovery(browser, user.email);
    const { data: level } = await browser.auth.mfa.getAuthenticatorAssuranceLevel();
    expect(level).toMatchObject({ currentLevel: "aal1", nextLevel: "aal1" });
    expect((await browser.auth.updateUser({ password: NEW_PASSWORD })).error).toBeNull();
    expect(await canSignIn(user.email, NEW_PASSWORD)).toBe(true);
  });
});

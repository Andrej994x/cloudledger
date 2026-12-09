import { readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import {
  AUTH_TEMPLATES,
  describeDuration,
  readAuthEmailSettings,
} from "@/lib/email/auth-templates";
import { invitationEmail } from "@/lib/email/templates";
import { MailpitTransport } from "@/lib/email";
import type { Database } from "@/types/database";
import { totpCode } from "../support/totp";
import { createTestUser, rawDb, TEST_PASSWORD } from "./helpers";
import { captcha } from "../support/captcha";

/**
 * Branded emails, delivered for real (Phase 5): every flow below runs against the local Supabase
 * Auth, which renders the templates from `supabase/templates/` and delivers them to Mailpit.
 * The tests read the delivered messages back and check sender, subject, branding, escaping,
 * expiry wording, and that the emailed links and codes still complete their flow.
 */

const MAILPIT = process.env.MAILPIT_URL ?? "http://127.0.0.1:54324";
const SUPABASE = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const APP = (process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000").replace(/\/+$/, "");
const configToml = readFileSync(path.join(process.cwd(), "supabase", "config.toml"), "utf8");
const settings = readAuthEmailSettings(configToml);
/**
 * `{{ .SiteURL }}` in the templates is Supabase Auth's `[auth] site_url`, not the app URL the
 * tests run against (CI serves the app on :3100 while `site_url` stays :3000). In production
 * both must be the app's public origin (docs/EMAIL.md). `SUPABASE_AUTH_SITE_URL` names it for a
 * stack started from a different config (a disposable copy on other ports).
 */
const SITE_URL = new URL(
  process.env.SUPABASE_AUTH_SITE_URL ?? /^site_url\s*=\s*"([^"]+)"/m.exec(configToml)![1]!,
).origin;
const subject = (name: string) => AUTH_TEMPLATES.find((t) => t.name === name)!.subject;

function anonClient() {
  return createClient<Database>(SUPABASE, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

interface Mail {
  id: string;
  subject: string;
  from: { Name: string; Address: string };
  to: string[];
  html: string;
  text: string;
}

/** The newest message for `to` with `subj`, waiting up to 15 s; `skip` ignores earlier ones. */
async function waitForMail(to: string, subj: string, skip: string[] = []): Promise<Mail> {
  for (let i = 0; i < 30; i++) {
    const res = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`);
    const body = (await res.json()) as { messages: { ID: string; Subject: string }[] };
    const hit = body.messages.find((m) => m.Subject === subj && !skip.includes(m.ID));
    if (hit) {
      const full = (await (await fetch(`${MAILPIT}/api/v1/message/${hit.ID}`)).json()) as {
        Subject: string;
        From: { Name: string; Address: string };
        To: { Address: string }[];
        HTML: string;
        Text: string;
      };
      return {
        id: hit.ID,
        subject: full.Subject,
        from: full.From,
        to: full.To.map((t) => t.Address),
        html: full.HTML,
        text: full.Text,
      };
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`no "${subj}" email for ${to}`);
}

/** Every `href` in the message, HTML entities decoded. */
function links(html: string): string[] {
  return [...html.matchAll(/href="([^"]*)"/g)].map((m) =>
    m[1]!.replaceAll("&amp;", "&").replaceAll("&#43;", "+"),
  );
}

/** Branding and safety properties every delivered email has. */
function expectBranded(mail: Mail) {
  expect(mail.from).toEqual({ Name: "CloudLedger", Address: "no-reply@cloudledger.localhost" });
  expect(mail.html).toContain(">CloudLedger</td>");
  expect(mail.html).toContain("prefers-color-scheme: dark");
  expect(mail.html).not.toMatch(/<img|<script|<link|@import|url\(/i);
  expect(mail.html).not.toContain("{{");
  for (const href of links(mail.html)) expect(href).toMatch(/^https?:\/\//);
}

/** The single verification link of an auth email (button and fallback are the same link). */
function verifyLink(mail: Mail): URL {
  const verify = [...new Set(links(mail.html).filter((l) => l.includes("/auth/v1/verify")))];
  expect(verify).toHaveLength(1);
  const url = new URL(verify[0]!);
  expect(url.origin).toBe(new URL(SUPABASE).origin);
  return url;
}

/** Opens an emailed verification link like a browser does, without following the redirect. */
async function openLink(url: URL): Promise<URL> {
  const res = await fetch(url, { redirect: "manual" });
  expect([302, 303]).toContain(res.status);
  return new URL(res.headers.get("location")!);
}

async function emailConfirmedAt(email: string) {
  const sql = rawDb();
  try {
    const [row] = await sql`select email_confirmed_at from auth.users where email = ${email}`;
    return row?.email_confirmed_at ?? null;
  } finally {
    await sql.end();
  }
}

const expiryWords = `expires in ${describeDuration(settings.otpExpirySeconds)}`;

describe("Supabase Auth emails (branded templates, delivered to Mailpit)", () => {
  it("sign-up verification: escaped address, configured expiry, working link with redirect", async () => {
    // An apostrophe is valid in an address and must be HTML-escaped by the template engine.
    const email = `o'neil-${randomUUID().slice(0, 8)}@cloudledger.test`;
    const redirect = `${APP}/auth/callback?next=%2Fapp&flow=signup`;
    const { error } = await anonClient().auth.signUp({
      email,
      password: TEST_PASSWORD,
      options: { emailRedirectTo: redirect, ...captcha },
    });
    expect(error).toBeNull();

    const mail = await waitForMail(email, subject("confirmation"));
    expectBranded(mail);
    expect(mail.html).toContain("Confirm your email address");
    expect(mail.html).toContain(email.replace("'", "&#39;"));
    expect(mail.html).not.toContain(`${email.split("@")[0]}@`);
    expect(mail.html).toContain(expiryWords);
    expect(mail.text).toContain(expiryWords);

    const link = verifyLink(mail);
    expect(link.searchParams.get("type")).toBe("signup");
    expect(link.searchParams.get("token")).toMatch(/^[a-f0-9]{20,}$/);
    expect(link.searchParams.get("redirect_to")).toBe(redirect);

    expect(await emailConfirmedAt(email)).toBeNull();
    const landing = await openLink(link);
    expect(`${landing.origin}${landing.pathname}`).toBe(`${APP}/auth/callback`);
    expect(landing.searchParams.get("flow")).toBe("signup");
    expect(await emailConfirmedAt(email)).not.toBeNull();

    // The link works once.
    const again = await openLink(link);
    expect(`${again.searchParams.get("error_code")}${again.hash}`).toMatch(/otp_expired|error/);
  });

  it("password reset: recovery link with the requested redirect", async () => {
    const user = await createTestUser("mail-recovery", { mfa: false });
    const redirect = `${APP}/auth/callback?next=%2Freset-password&flow=recovery`;
    const { error } = await anonClient().auth.resetPasswordForEmail(user.email, {
      redirectTo: redirect,
      ...captcha,
    });
    expect(error).toBeNull();

    const mail = await waitForMail(user.email, subject("recovery"));
    expectBranded(mail);
    expect(mail.html).toContain("Reset your password");
    expect(mail.html).toContain(expiryWords);
    const link = verifyLink(mail);
    expect(link.searchParams.get("type")).toBe("recovery");
    expect(link.searchParams.get("redirect_to")).toBe(redirect);
    const landing = await openLink(link);
    expect(`${landing.origin}${landing.pathname}`).toBe(`${APP}/auth/callback`);
    expect(landing.searchParams.get("flow")).toBe("recovery");
  });

  it("reauthentication code: not in the subject, accepted for a password change, then a notification", async () => {
    const user = await createTestUser("mail-reauth", { mfa: false });
    expect((await user.client.auth.reauthenticate()).error).toBeNull();

    const mail = await waitForMail(user.email, subject("reauthentication"));
    expectBranded(mail);
    expect(mail.subject).not.toMatch(/\d{6}/);
    const code = /class="cl-code"[^>]*>(\d+)</.exec(mail.html)?.[1];
    expect(code).toMatch(/^\d{6}$/);
    expect(mail.html).toContain(expiryWords);

    // `require_current_password` is on: the current password is part of the change.
    const { error } = await user.client.auth.updateUser({
      password: `${TEST_PASSWORD}-2`,
      current_password: TEST_PASSWORD,
      nonce: code!,
    });
    expect(error).toBeNull();

    const notice = await waitForMail(user.email, subject("password_changed"));
    expectBranded(notice);
    expect(notice.html).toContain("Your password was changed");
    expect(notice.html).toContain("Didn&#39;t make this change?");
    expect(links(notice.html)).toContain(`${SITE_URL}/forgot-password`);
    expect(links(notice.html)).toContain(`${SITE_URL}/app/settings?tab=security`);
  });

  it("email change: both addresses confirm, then the previous address is notified", async () => {
    const user = await createTestUser("mail-change", { mfa: false });
    const next = `mail-change-new-${randomUUID().slice(0, 8)}@cloudledger.test`;
    const redirect = `${APP}/auth/callback?next=%2Fapp%2Fsettings&flow=email_change`;
    const { error } = await user.client.auth.updateUser(
      { email: next },
      { emailRedirectTo: redirect },
    );
    expect(error).toBeNull();

    const toOld = await waitForMail(user.email, subject("email_change"));
    const toNew = await waitForMail(next, subject("email_change"));
    for (const mail of [toOld, toNew]) {
      expectBranded(mail);
      expect(mail.html).toContain(user.email);
      expect(mail.html).toContain(next);
      expect(mail.html).toContain(
        settings.doubleConfirmChanges ? "Both addresses receive a confirmation email" : expiryWords,
      );
      expect(verifyLink(mail).searchParams.get("redirect_to")).toBe(redirect);
    }
    expect(verifyLink(toOld).searchParams.get("token")).not.toBe(
      verifyLink(toNew).searchParams.get("token"),
    );

    await openLink(verifyLink(toOld));
    await openLink(verifyLink(toNew));

    const notice = await waitForMail(user.email, subject("email_changed"));
    expectBranded(notice);
    expect(notice.html).toContain("Your email address was changed");
    expect(notice.html).toMatch(
      new RegExp(`Previous address.*${user.email.replace(/[.]/g, "\\.")}`, "s"),
    );
    expect(notice.html).toContain(next);
  });

  it("authenticator added and removed: branded notifications naming the authenticator type", async () => {
    const user = await createTestUser("mail-mfa");
    const added = await waitForMail(user.email, subject("mfa_factor_enrolled"));
    expectBranded(added);
    expect(added.html).toContain("An authenticator was added");
    expect(added.html).toContain(">Authenticator app</td>");
    expect(added.html).not.toContain(user.totp!.secret);

    // A second authenticator, removed again from the aal2 session.
    const { data } = await user.client.auth.mfa.enroll({
      factorType: "totp",
      friendlyName: "Backup",
    });
    await user.client.auth.mfa.challengeAndVerify({
      factorId: data!.id,
      code: totpCode(data!.totp.secret),
    });
    expect((await user.client.auth.mfa.unenroll({ factorId: data!.id })).error).toBeNull();
    const removed = await waitForMail(user.email, subject("mfa_factor_unenrolled"));
    expectBranded(removed);
    expect(removed.html).toContain("An authenticator was removed");
    expect(removed.html).toContain(">Authenticator app</td>");
    expect(removed.html).not.toContain(data!.totp.secret);
  });
});

describe("application emails delivered to Mailpit", () => {
  it("organization invitation: escaped names, accept link, plain-text part", async () => {
    const to = `invitee-${randomUUID().slice(0, 8)}@cloudledger.test`;
    const url = `${APP}/invite/TEST_ONLY_token`;
    const email = invitationEmail({
      organizationName: `<b>Acme</b> & "Co"`,
      inviterName: "Eve <eve@example.test>",
      roleLabel: "Viewer",
      url,
      expiresAt: "2026-12-16T14:20:00Z",
    });
    await new MailpitTransport(MAILPIT, "CloudLedger <no-reply@cloudledger.localhost>").send({
      ...email,
      to,
    });

    const mail = await waitForMail(to, email.subject);
    expectBranded(mail);
    expect(mail.html).not.toContain("<b>Acme</b>");
    expect(mail.html).toContain("&lt;b&gt;Acme&lt;/b&gt; &amp; &quot;Co&quot;");
    expect(links(mail.html)).toContain(url);
    expect(mail.html).toContain("16 December 2026, 14:20 UTC");
    expect(mail.text).toContain(url);
  });
});

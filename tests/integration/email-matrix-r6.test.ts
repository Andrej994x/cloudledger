import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AUTH_TEMPLATES } from "@/lib/email/auth-templates";
import { invitationEmail, notificationEmail } from "@/lib/email/templates";
import { MailpitTransport } from "@/lib/email";
import { deliverNotificationEmails } from "@/lib/email/delivery";
import type { Database } from "@/types/database";
import { captcha } from "../support/captcha";
import { startMockOidc, type MockOidc } from "../support/mock-oidc";
import { addMember, admin, createOrg, createTestUser, rawDb, TEST_PASSWORD } from "./helpers";
import { links, MAILPIT, rawHeaders, rawMail, waitForMail, type Mail } from "./mailpit";

/**
 * R6 (A09-002, A09-M1…M9): the email paths the Phase 5 tests did not deliver for real.
 * - Supabase Auth sign-in code and invite, delivered to Mailpit and read back raw; automatic
 *   identity linking through a local mock OpenID Connect provider (EXT-A09-OAUTH).
 * - Code and link replay, expiry and a foreign redirect.
 * - Application emails with hostile names, titles and CR/LF, checked in the raw MIME.
 * - The worker's notification delivery into Mailpit (not a fake transport).
 * Auth emails are HTML-only (A09-001, OD-14); the test pins that so a change is noticed.
 */

const SUPABASE = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const APP = (process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000").replace(/\/+$/, "");
const FROM = "CloudLedger <no-reply@cloudledger.localhost>";
/** Supabase Auth's `site_url` (the fallback for a redirect it does not allow). */
const SITE = process.env.SUPABASE_AUTH_SITE_URL ?? "http://localhost:3000";
const subject = (name: string) => AUTH_TEMPLATES.find((t) => t.name === name)!.subject;
const anon = () =>
  createClient<Database>(SUPABASE, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
const sql = rawDb();
afterAll(() => sql.end());

/** No remote resources, scripts or unfilled template variables. */
function expectSafeHtml(mail: Mail) {
  expect(mail.html).not.toMatch(/<img|<script|<link|<iframe|@import|url\(/i);
  expect(mail.html).not.toContain("{{");
  for (const href of links(mail.html)) expect(href).toMatch(/^https?:\/\//);
}

/** One From, one Subject, no injected recipients. */
function expectCleanHeaders(raw: string, to: string) {
  const headers = rawHeaders(raw);
  expect(headers.filter((h) => /^subject:/i.test(h))).toHaveLength(1);
  expect(headers.filter((h) => /^from:/i.test(h))).toHaveLength(1);
  expect(headers.some((h) => /^(bcc|cc|reply-to):/i.test(h))).toBe(false);
  const toHeader = headers.find((h) => /^to:/i.test(h))!;
  expect(toHeader.toLowerCase()).toContain(to.toLowerCase());
  expect(toHeader.split("@")).toHaveLength(2);
}

/** Supabase Auth sends HTML only (A09-001; kept by OD-14). */
function expectHtmlOnly(raw: string) {
  expect(raw).toMatch(/^content-type: text\/html/im);
  expect(raw).not.toMatch(/multipart\/alternative/i);
  expect(raw).not.toMatch(/content-type: text\/plain/i);
}

/** Application emails carry an HTML and a plain-text part. */
function expectHtmlAndText(raw: string) {
  expect(raw).toMatch(/multipart\/alternative/i);
  expect(raw).toMatch(/content-type: text\/plain/i);
  expect(raw).toMatch(/content-type: text\/html/i);
}

function verifyLink(mail: Mail): URL {
  const verify = [...new Set(links(mail.html).filter((l) => l.includes("/auth/v1/verify")))];
  expect(verify).toHaveLength(1);
  const url = new URL(verify[0]!);
  expect(url.origin).toBe(new URL(SUPABASE).origin);
  return url;
}

async function open(url: URL | string): Promise<URL> {
  const res = await fetch(url, { redirect: "manual" });
  expect([302, 303]).toContain(res.status);
  return new URL(res.headers.get("location")!);
}

const failed = (landing: URL) =>
  /error/.test(`${landing.search}${landing.hash}`) && !landing.hash.includes("access_token");

/** The six-digit code of a sign-in code email. */
function signInCode(mail: Mail): string {
  const code = /class="cl-code"[^>]*>\s*(\d{6})\s*</.exec(mail.html)?.[1];
  expect(code).toMatch(/^\d{6}$/);
  return code!;
}

async function confirmedUser(label: string) {
  const email = `r6-${label}-${randomUUID().slice(0, 8)}@cloudledger.test`;
  const { data, error } = await admin().auth.admin.createUser({
    email,
    password: TEST_PASSWORD,
    email_confirm: true,
  });
  if (error) throw error;
  return { id: data.user.id, email };
}

describe("Supabase Auth emails not covered before R6", () => {
  it("sign-in code (magic_link): delivered HTML-only, accepted once, then refused", async () => {
    const user = await confirmedUser("code");
    const { error } = await anon().auth.signInWithOtp({
      email: user.email,
      options: { shouldCreateUser: false, ...captcha },
    });
    expect(error).toBeNull();
    const mail = await waitForMail(user.email, subject("magic_link"));
    expect(mail.from).toEqual({ Name: "CloudLedger", Address: "no-reply@cloudledger.localhost" });
    expectSafeHtml(mail);
    const raw = await rawMail(mail.id);
    expectCleanHeaders(raw, user.email);
    expectHtmlOnly(raw);
    // A code, not a link (docs/EMAIL.md); never in the subject.
    expect(links(mail.html).some((l) => l.includes("/auth/v1/verify"))).toBe(false);
    const token = signInCode(mail);
    expect(mail.subject).not.toContain(token);

    const first = await anon().auth.verifyOtp({ email: user.email, token, type: "email" });
    expect(first.error).toBeNull();
    expect(first.data.session?.user.id).toBe(user.id);
    const replay = await anon().auth.verifyOtp({ email: user.email, token, type: "email" });
    expect(replay.error).not.toBeNull();
  });

  it("sign-in code: an expired code is refused", async () => {
    const user = await confirmedUser("code-expired");
    const { error } = await anon().auth.signInWithOtp({
      email: user.email,
      options: { shouldCreateUser: false, ...captcha },
    });
    expect(error).toBeNull();
    const token = signInCode(await waitForMail(user.email, subject("magic_link")));
    // Disposable stack only: age the code beyond the configured expiry.
    await sql`update auth.users
                 set recovery_sent_at = now() - interval '2 days',
                     confirmation_sent_at = now() - interval '2 days'
               where id = ${user.id}`;
    const expired = await anon().auth.verifyOtp({ email: user.email, token, type: "email" });
    expect(expired.error?.code).toBe("otp_expired");
  });

  it("password reset with a foreign redirect: the link never lands on it", async () => {
    const user = await confirmedUser("redirect");
    const { error } = await anon().auth.resetPasswordForEmail(user.email, {
      redirectTo: "https://attacker.example/steal",
      ...captcha,
    });
    expect(error).toBeNull();
    const mail = await waitForMail(user.email, subject("recovery"));
    const raw = await rawMail(mail.id);
    expectCleanHeaders(raw, user.email);
    expectHtmlOnly(raw);
    const link = verifyLink(mail);
    const landing = await open(link);
    expect(landing.hostname).not.toBe("attacker.example");
    expect(landing.origin).toBe(new URL(SITE).origin);
  });

  it("invite (Auth admin invitation): delivered, link works once", async () => {
    const email = `r6-invite-${randomUUID().slice(0, 8)}@cloudledger.test`;
    const redirect = `${APP}/auth/callback`;
    const { error } = await admin().auth.admin.inviteUserByEmail(email, { redirectTo: redirect });
    expect(error).toBeNull();
    const mail = await waitForMail(email, subject("invite"));
    expectSafeHtml(mail);
    const raw = await rawMail(mail.id);
    expectCleanHeaders(raw, email);
    expectHtmlOnly(raw);
    const link = verifyLink(mail);
    expect(link.searchParams.get("type")).toBe("invite");
    const landing = await open(link);
    expect(`${landing.origin}${landing.pathname}`).toBe(redirect);
    expect(failed(await open(link))).toBe(true);
  });
});

// The identity-linked notice needs an OAuth provider. A disposable stack started with the local
// mock provider (MOCK_OIDC_PORT; see docs/EMAIL.md "Test coverage") runs this; CI does not.
describe.skipIf(!process.env.MOCK_OIDC_PORT)(
  "identity-linked notice through a local mock OpenID Connect provider (EXT-A09-OAUTH)",
  () => {
    let mock: MockOidc;
    beforeAll(async () => {
      mock = await startMockOidc({
        port: Number(process.env.MOCK_OIDC_PORT),
        clientId: "cloudledger-mock-oidc",
        clientSecret: "TEST_ONLY_mock_oidc_client_secret",
      });
    });
    afterAll(() => mock.close());

    it("automatic linking keeps the user and memberships, is in Security activity, and sends no email (R6-001)", async () => {
      const user = await createTestUser("r6-link");
      const org = await createOrg(user, "R6 Link Org");
      const sub = `mock-sub-${randomUUID()}`;
      mock.nextIdentity({ sub, email: user.email, email_verified: true, name: "Mock <b>User</b>" });

      const authorize = await fetch(
        `${SUPABASE}/auth/v1/authorize?provider=keycloak&redirect_to=${encodeURIComponent(`${APP}/auth/callback`)}`,
        { redirect: "manual" },
      );
      const toProvider = new URL(authorize.headers.get("location")!);
      expect(toProvider.pathname).toBe("/protocol/openid-connect/auth");
      // The browser step at the provider, sent to the loopback mock directly.
      const atProvider = await fetch(
        `http://127.0.0.1:${mock.port}${toProvider.pathname}${toProvider.search}`,
        { redirect: "manual" },
      );
      const landing = await open(atProvider.headers.get("location")!);
      expect(`${landing.origin}${landing.pathname}`).toBe(`${APP}/auth/callback`);
      expect(landing.hash).toContain("access_token");
      expect(mock.seen).toEqual(
        expect.arrayContaining([
          "POST /protocol/openid-connect/token",
          "GET /protocol/openid-connect/userinfo",
        ]),
      );

      // Same user, identity added, organization membership unchanged.
      const { data } = await admin().auth.admin.getUserById(user.id);
      expect(data.user?.identities?.map((i) => i.provider).sort()).toEqual(["email", "keycloak"]);
      const members = await sql<{ role: string }[]>`
        select role from public.organization_members
         where organization_id = ${org} and user_id = ${user.id}`;
      expect(members.map((m) => m.role)).toEqual(["owner"]);

      // R6-001: the account holder sees it in Security activity (time and kind only)...
      const activity = await user.client.rpc("my_security_activity", { p_limit: 100 });
      expect(activity.error).toBeNull();
      const linked = (activity.data ?? []).filter((e) => e.action === "identity_linked");
      expect(linked).toHaveLength(1);
      expect(JSON.stringify(linked)).not.toContain(sub);

      // ...but Supabase Auth v2.197.0 sends the identity-linked email only for manual linking,
      // which is off (OD-06). This pins the provider behaviour so a change is noticed.
      await expect(waitForMail(user.email, subject("identity_linked"), [], 10)).rejects.toThrow(
        /no ".*" email/,
      );
    });
  },
);

describe("application emails with hostile content (A09-M4, A09-M7, A09-M9)", () => {
  const transport = new MailpitTransport(MAILPIT, FROM);

  it("invitation: names and CR/LF cannot inject markup or headers", async () => {
    const to = `r6-hostile-${randomUUID().slice(0, 8)}@cloudledger.test`;
    const email = invitationEmail({
      organizationName: `Acme\r\nBcc: victim@example.test <img src=x onerror=alert(1)>`,
      inviterName: `Eve\r\nCc: other@example.test <script>alert(1)</script>`,
      roleLabel: "Viewer",
      url: `${APP}/invite/TEST_ONLY_token`,
      expiresAt: "2026-12-16T14:20:00Z",
    });
    await transport.send({ ...email, to });
    const mail = await waitForMail(to, email.subject);
    const raw = await rawMail(mail.id);
    expectCleanHeaders(raw, to);
    expectHtmlAndText(raw);
    expect(mail.subject).not.toMatch(/[\r\n]/);
    expect(mail.html).not.toMatch(/<img src=x|<script>/i);
    expect(mail.html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    // Injected addresses never become header lines; at most they are text in the one Subject.
    for (const h of rawHeaders(raw).filter((line) => /example\.test/.test(line)))
      expect(h).toMatch(/^(subject|to):/i);
  });

  it("notification: a hostile title stays one escaped subject line", async () => {
    const to = `r6-notice-${randomUUID().slice(0, 8)}@cloudledger.test`;
    const email = notificationEmail({
      title: `Budget\r\nBcc: victim@example.test <b>alert</b>`,
      body: `<a href="https://attacker.example">click</a>`,
      url: `${APP}/app/budgets`,
      organizationName: `Org <i>x</i>`,
      severity: "high",
    });
    await transport.send({ ...email, to });
    const mail = await waitForMail(to, email.subject);
    const raw = await rawMail(mail.id);
    expectCleanHeaders(raw, to);
    expectHtmlAndText(raw);
    expect(mail.html).not.toContain('href="https://attacker.example"');
    expect(links(mail.html).every((l) => !l.includes("attacker.example"))).toBe(true);
    expect(mail.html).toContain("&lt;b&gt;alert&lt;/b&gt;");
  });
});

describe("worker notification delivery into Mailpit (A09-M6)", () => {
  it("delivers a queued notification once, escaped, with an application-built link", async () => {
    const db = admin();
    const owner = await createTestUser("r6-worker-owner");
    const viewer = await createTestUser("r6-worker-viewer");
    const org = await createOrg(owner, "R6 Worker Org");
    await addMember(org, viewer, "viewer");
    for (const u of [owner, viewer]) {
      const { error } = await u.client.from("notification_preferences").insert({
        user_id: u.id,
        organization_id: org,
        category: "security_finding",
        in_app: true,
        email: true,
      });
      if (error) throw error;
    }
    const title = `R6 <b>finding</b> & "quoted" ${randomUUID().slice(0, 6)}`;
    const { error } = await db.rpc("create_notification", {
      p_org: org,
      p_client: null as unknown as string,
      p_category: "security_finding",
      p_severity: "high",
      p_title: title,
      p_body: "Synthetic finding for the R6 delivery test",
      p_link: "/security",
      p_dedupe_key: `r6:${org}`,
      p_permission: "security.view",
    });
    expect(error).toBeNull();
    const transport = new MailpitTransport(MAILPIT, FROM);
    for (let i = 0; i < 5; i++) {
      const r = await deliverNotificationEmails(db, transport, { appUrl: APP });
      expect(r.error).toBeUndefined();
      if (r.sent === 0) break;
    }
    const mail = await waitForMail(owner.email, `CloudLedger: ${title}`);
    const raw = await rawMail(mail.id);
    expectCleanHeaders(raw, owner.email);
    expectHtmlAndText(raw);
    expect(mail.html).not.toContain("<b>finding</b>");
    expect(mail.html).toContain("&lt;b&gt;finding&lt;/b&gt;");
    expect(links(mail.html)).toContain(`${APP}/app/security`);
    expect(mail.text).toContain(`${APP}/app/security`);

    // Delivered once.
    await deliverNotificationEmails(db, transport, { appUrl: APP });
    const res = await fetch(
      `${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${owner.email}"`)}`,
    );
    const found = (await res.json()) as { messages: { Subject: string }[] };
    expect(found.messages.filter((m) => m.Subject === `CloudLedger: ${title}`)).toHaveLength(1);
  });
});

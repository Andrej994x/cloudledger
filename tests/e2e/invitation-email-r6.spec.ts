import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { deliveredMail } from "./support/mailpit";
import { signIn } from "./support/sign-in";
import { createUserWithOrganization } from "./support/users";

/**
 * R6 (A09-002, A09-M4): the real invitation route delivers the email (app transport `mailpit`,
 * as CI and the disposable stacks run it), with the organization's name escaped, one-line
 * headers, a plain-text part and the route's own accept link, which opens.
 */
test.describe("invitation email from the real route", () => {
  test.skip(
    process.env.EMAIL_TRANSPORT !== "mailpit",
    "needs EMAIL_TRANSPORT=mailpit (CI and the disposable stacks)",
  );

  test("delivers an escaped invitation with a working accept link", async ({ page }) => {
    const owner = await createUserWithOrganization("invite-mail", `R6 <b>Acme</b> & "Co"`);
    await signIn(page, owner);
    const to = `r6-invitee-${randomUUID().slice(0, 8)}@cloudledger.test`;
    const res = await page.request.post("/api/invitations", {
      headers: { origin: new URL(page.url()).origin },
      data: {
        organizationId: owner.organizationId,
        email: to,
        role: "viewer",
        clientAccess: "all",
        clientIds: [],
      },
    });
    expect(res.status()).toBe(201);
    const { inviteUrl, emailSent } = (await res.json()) as {
      inviteUrl: string;
      emailSent: boolean;
    };
    expect(emailSent).toBe(true);

    const mail = await deliveredMail(to, `Join R6 <b>Acme</b> & "Co" on CloudLedger`);
    expect(mail.html).not.toContain("<b>Acme</b>");
    expect(mail.html).toContain("&lt;b&gt;Acme&lt;/b&gt; &amp; &quot;Co&quot;");
    expect(mail.html.replaceAll("&amp;", "&")).toContain(`href="${inviteUrl}"`);
    expect(mail.raw).toMatch(/multipart\/alternative/i);
    expect(mail.raw).toMatch(/content-type: text\/plain/i);
    const headers = mail.raw
      .split(/\r?\n\r?\n/, 1)[0]!
      .replace(/\r?\n[ \t]+/g, " ")
      .split(/\r?\n/);
    expect(headers.filter((h) => /^subject:/i.test(h))).toHaveLength(1);
    expect(headers.some((h) => /^(bcc|cc):/i.test(h))).toBe(false);

    // The emailed link opens the invitation page for someone not signed in.
    const anonymous = await page.context().browser()!.newContext();
    const invite = await anonymous.newPage();
    const opened = await invite.goto(inviteUrl);
    expect(opened?.status()).toBeLessThan(400);
    await anonymous.close();
  });
});

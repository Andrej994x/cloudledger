import { describe, expect, it } from "vitest";
import {
  escapeHtml,
  formatUtc,
  invitationEmail,
  notificationEmail,
  safeSubject,
} from "@/lib/email/templates";

describe("email templates", () => {
  it("escapes every interpolated value", () => {
    const e = invitationEmail({
      organizationName: `<script>alert("x")</script>`,
      inviterName: "Eve & Co",
      roleLabel: "Viewer",
      url: "http://localhost:3000/invite/abc",
      expiresAt: "2026-12-11T00:00:00Z",
    });
    expect(e.html).not.toContain("<script>");
    expect(e.html).toContain("&lt;script&gt;");
    expect(e.html).toContain("Eve &amp; Co");
    expect(e.text).toContain("http://localhost:3000/invite/abc");
  });

  it("keeps subjects on one line", () => {
    expect(safeSubject("a\r\nBcc: x@y.z")).toBe("a Bcc: x@y.z");
    const n = notificationEmail({ title: "Budget\nreached", body: null, url: null });
    expect(n.subject).not.toMatch(/[\r\n]/);
  });

  it("escapes quotes used in attributes", () => {
    expect(escapeHtml(`"'`)).toBe("&quot;&#39;");
  });
});

describe("shared email layout (application emails)", () => {
  const invite = () =>
    invitationEmail({
      organizationName: "Acme MSP",
      inviterName: "Eve",
      roleLabel: "Viewer",
      url: "http://localhost:3000/invite/TEST_ONLY_token",
      expiresAt: "2026-12-16T14:20:00Z",
    });

  it("is self-contained, responsive and dark-mode aware", () => {
    const { html } = invite();
    expect(html).not.toMatch(/<img|<script|<link|@import|url\(|src=/i);
    expect(html).toContain('<html lang="en"');
    expect(html).toContain('<meta name="viewport"');
    expect(html).toContain("@media only screen and (max-width: 620px)");
    expect(html).toContain("@media (prefers-color-scheme: dark)");
    expect(html).toContain("[data-ogsc]");
    expect(html).toContain('role="presentation"');
  });

  it("shows the action as a button and as a copyable link, with the exact expiry", () => {
    const e = invite();
    const hrefs = [...e.html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
    expect(hrefs).toEqual([
      "http://localhost:3000/invite/TEST_ONLY_token",
      "http://localhost:3000/invite/TEST_ONLY_token",
    ]);
    expect(e.html).toContain("16 December 2026, 14:20 UTC");
    expect(e.text).toContain("Accept invitation: http://localhost:3000/invite/TEST_ONLY_token");
    expect(e.text).toContain("Expires: 16 December 2026, 14:20 UTC");
  });

  it("notification emails keep their link and context", () => {
    const n = notificationEmail({
      title: "Budget reached",
      body: "Spend reached 100% of <budget>",
      url: "http://localhost:3000/app/budgets",
      organizationName: "Acme",
      severity: "high",
    });
    expect(n.subject).toBe("CloudLedger: Budget reached");
    expect(n.html).toContain("Organization: Acme · Severity: High");
    expect(n.html).toContain("&lt;budget&gt;");
    expect(n.html).toContain('href="http://localhost:3000/app/budgets"');
    expect(n.text).toContain("Open in CloudLedger: http://localhost:3000/app/budgets");
  });

  it("formats invalid dates as given", () => {
    expect(formatUtc("not a date")).toBe("not a date");
  });
});

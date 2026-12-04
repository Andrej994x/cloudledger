import { describe, expect, it } from "vitest";
import { escapeHtml, invitationEmail, notificationEmail, safeSubject } from "@/lib/email/templates";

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

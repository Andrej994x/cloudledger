import { describe, expect, it, vi } from "vitest";
import { deliverNotificationEmails } from "@/lib/email/delivery";
import type { EmailMessage, EmailTransport } from "@/lib/email";

/**
 * G-03 (R27): queued notification emails are rendered and sent through the configured
 * transport; an email is recorded as sent only after the transport accepted it, and errors
 * are recorded as short codes only.
 */

const row = (over: Record<string, unknown> = {}) => ({
  id: "e1",
  recipient: "pat@example.test",
  organization_name: "Contoso <Ops>",
  title: "Budget reached",
  body: "Production reached 100% of its budget.",
  link_path: "/budgets",
  severity: "high",
  category: "budget_threshold",
  attempts: 0,
  ...over,
});

function fakeDb(claim: { data: unknown; error: { code?: string } | null }) {
  const calls: [string, unknown][] = [];
  const db = {
    rpc: vi.fn(async (name: string, args: unknown) => {
      calls.push([name, args]);
      return name === "claim_notification_emails" || name === "claim_notification_emails_scoped"
        ? claim
        : { data: null, error: null };
    }),
  };
  return { db: db as never, calls };
}

function recording(name = "file", fail = false) {
  const sent: EmailMessage[] = [];
  const transport: EmailTransport = {
    name,
    send: async (m) => {
      if (fail) throw new Error("SMTP 550 mailbox pat@example.test unavailable");
      sent.push(m);
    },
  };
  return { transport, sent };
}

describe("notification email delivery (G-03)", () => {
  it("sends each claimed email with an application-built link and records it as sent", async () => {
    const { db, calls } = fakeDb({ data: [row()], error: null });
    const { transport, sent } = recording();
    const out = await deliverNotificationEmails(db, transport, {
      appUrl: "http://localhost:3000/",
    });
    expect(out).toEqual({ sent: 1, failed: 0 });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe("pat@example.test");
    expect(sent[0]!.subject).toBe("CloudLedger: Budget reached");
    expect(sent[0]!.text).toContain("http://localhost:3000/app/budgets");
    // Values from the database are escaped in HTML.
    expect(sent[0]!.html).toContain("Contoso &lt;Ops&gt;");
    expect(sent[0]!.html).not.toContain("<Ops>");
    expect(calls.at(-1)).toEqual(["complete_notification_email", { p_id: "e1", p_ok: true }]);
  });

  it("records a failed send as a short code, never the provider's text", async () => {
    const { db, calls } = fakeDb({ data: [row()], error: null });
    const out = await deliverNotificationEmails(db, recording("file", true).transport, {
      appUrl: "http://localhost:3000",
    });
    expect(out).toEqual({ sent: 0, failed: 1 });
    expect(calls.at(-1)).toEqual([
      "complete_notification_email",
      { p_id: "e1", p_ok: false, p_error: "send_failed" },
    ]);
    expect(JSON.stringify(calls)).not.toContain("550");
  });

  it("never reports an email as sent when delivery is turned off", async () => {
    const { db, calls } = fakeDb({ data: [row(), row({ id: "e2" })], error: null });
    const { transport, sent } = recording("none");
    const out = await deliverNotificationEmails(db, transport, { appUrl: "http://x" });
    expect(out).toEqual({ sent: 0, failed: 2 });
    expect(sent).toEqual([]);
    expect(calls.filter(([n]) => n === "complete_notification_email")).toEqual([
      ["complete_notification_email", { p_id: "e1", p_ok: false, p_error: "transport_disabled" }],
      ["complete_notification_email", { p_id: "e2", p_ok: false, p_error: "transport_disabled" }],
    ]);
  });

  it("links to the notification center when a notification has no link", async () => {
    const { db } = fakeDb({ data: [row({ link_path: null })], error: null });
    const { transport, sent } = recording();
    await deliverNotificationEmails(db, transport, { appUrl: "http://localhost:3000" });
    expect(sent[0]!.text).toContain("http://localhost:3000/app/notifications");
  });

  it("reports a queue error by its database code and sends nothing", async () => {
    const { db } = fakeDb({ data: null, error: { code: "42501" } });
    const { transport, sent } = recording();
    expect(await deliverNotificationEmails(db, transport, { appUrl: "http://x" })).toEqual({
      sent: 0,
      failed: 0,
      error: "42501",
    });
    expect(sent).toEqual([]);
  });

  it("in the development-only scoped worker, claims only the scoped connection's emails (C1)", async () => {
    const { db, calls } = fakeDb({ data: [row()], error: null });
    const { transport, sent } = recording();
    await deliverNotificationEmails(db, transport, {
      appUrl: "http://localhost:3000",
      scopeConnectionId: "c0ffee00-0000-4000-8000-000000000001",
    });
    expect(calls[0]).toEqual([
      "claim_notification_emails_scoped",
      { p_connection_id: "c0ffee00-0000-4000-8000-000000000001", p_limit: 25 },
    ]);
    expect(calls.map((c) => c[0])).not.toContain("claim_notification_emails");
    expect(sent).toHaveLength(1);
  });

  it("without a scope, claims from the whole outbox exactly as before", async () => {
    const { db, calls } = fakeDb({ data: [], error: null });
    await deliverNotificationEmails(db, recording().transport, { appUrl: "http://x" });
    expect(calls).toEqual([["claim_notification_emails", { p_limit: 25 }]]);
  });
});

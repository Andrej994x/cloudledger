import { beforeAll, describe, expect, it } from "vitest";
import type { EmailMessage, EmailTransport } from "@/lib/email";
import { deliverNotificationEmails } from "@/lib/email/delivery";
import { addMember, admin, createOrg, createTestUser, type TestUser } from "./helpers";

/**
 * G-03 (R27) end to end: a member who turns on email for a category receives notifications of
 * that category through the configured transport, exactly once, with an application-built,
 * workspace-relative link; a member without the permission receives nothing.
 */
describe("G-03: notification email delivery", () => {
  const db = admin();
  let owner: TestUser;
  let finance: TestUser;
  let orgId: string;
  const sent: EmailMessage[] = [];
  const transport: EmailTransport = { name: "test", send: async (m) => void sent.push(m) };

  beforeAll(async () => {
    owner = await createTestUser("email-owner");
    finance = await createTestUser("email-finance");
    orgId = await createOrg(owner, "Email Org");
    await addMember(orgId, finance, "finance");
    for (const u of [owner, finance]) {
      const { error } = await u.client.from("notification_preferences").insert({
        user_id: u.id,
        organization_id: orgId,
        category: "security_finding",
        in_app: true,
        email: true,
      });
      if (error) throw error;
    }
  }, 120_000);

  it("emails permitted members who asked for it, once, with a working link", async () => {
    const { error } = await db.rpc("create_notification", {
      p_org: orgId,
      p_client: null as unknown as string,
      p_category: "security_finding",
      p_severity: "high",
      p_title: "New high finding",
      p_body: "Storage account allows public blob access",
      p_link: "/security",
      p_dedupe_key: `g03:${orgId}`,
      p_permission: "security.view",
    });
    expect(error).toBeNull();
    // Other organizations' queued emails may be delivered too; only this one's are checked.
    for (let i = 0; i < 5; i++) {
      const r = await deliverNotificationEmails(db, transport, { appUrl: "http://localhost:3000" });
      expect(r.error).toBeUndefined();
      if (r.sent === 0) break;
    }
    const mine = sent.filter((m) => m.subject === "CloudLedger: New high finding");
    const toOwner = mine.filter((m) => m.to === owner.email);
    expect(toOwner).toHaveLength(1);
    expect(toOwner[0]!.text).toContain("http://localhost:3000/app/security");
    expect(toOwner[0]!.text).toContain("Organization: Email Org");
    // Finance has no security.view permission.
    expect(mine.some((m) => m.to === finance.email)).toBe(false);

    const again = await deliverNotificationEmails(db, transport, { appUrl: "http://x" });
    expect(sent.filter((m) => m.to === owner.email && m !== toOwner[0])).toEqual([]);
    expect(again.error).toBeUndefined();
  });

  it("keeps the outbox private to the server", async () => {
    const res = await owner.client.rpc("claim_notification_emails", { p_limit: 5 });
    expect(res.error).not.toBeNull();
  });
});

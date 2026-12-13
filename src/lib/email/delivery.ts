import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import type { EmailTransport } from "./index";
import { notificationEmail } from "./templates";

type Db = SupabaseClient<Database>;

export interface DeliveryResult {
  sent: number;
  failed: number;
  /** Database error code when the queue could not be read (never provider text). */
  error?: string;
}

/**
 * Delivers queued notification emails (G-03, R27) through the configured transport. Run by the
 * worker with the service-role client. The database decides who still receives an email
 * (`claim_notification_emails` re-checks membership, access and the email preference); this
 * function only renders and sends. An email is recorded as sent only after the transport
 * accepted it. Errors are recorded as short codes and never include provider responses or
 * addresses. With the transport turned off (`EMAIL_TRANSPORT=none`) queued emails are dropped
 * as `transport_disabled` instead of being reported as sent.
 */
export async function deliverNotificationEmails(
  db: Db,
  transport: EmailTransport,
  opts: {
    appUrl: string;
    limit?: number;
    /** Development-only scoped worker: deliver only this connection's organization's emails. */
    scopeConnectionId?: string;
  },
): Promise<DeliveryResult> {
  const limit = opts.limit ?? 25;
  const claimed =
    opts.scopeConnectionId === undefined
      ? await db.rpc("claim_notification_emails", { p_limit: limit })
      : await db.rpc("claim_notification_emails_scoped", {
          p_connection_id: opts.scopeConnectionId,
          p_limit: limit,
        });
  if (claimed.error) return { sent: 0, failed: 0, error: claimed.error.code ?? "unknown" };
  let sent = 0;
  let failed = 0;
  const base = opts.appUrl.replace(/\/+$/, "");
  for (const row of claimed.data ?? []) {
    if (transport.name === "none") {
      await db.rpc("complete_notification_email", {
        p_id: row.id,
        p_ok: false,
        p_error: "transport_disabled",
      });
      failed++;
      continue;
    }
    const email = notificationEmail({
      title: row.title,
      body: row.body,
      // Links are relative to the workspace (N-03); the live workspace lives under /app.
      url: row.link_path ? `${base}/app${row.link_path}` : `${base}/app/notifications`,
      organizationName: row.organization_name,
      severity: row.severity,
    });
    let ok = true;
    try {
      await transport.send({ ...email, to: row.recipient });
    } catch {
      ok = false;
    }
    await db.rpc("complete_notification_email", {
      p_id: row.id,
      p_ok: ok,
      ...(ok ? {} : { p_error: "send_failed" }),
    });
    if (ok) sent++;
    else failed++;
  }
  return { sent, failed };
}

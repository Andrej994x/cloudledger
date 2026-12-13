import "server-only";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { RenderedEmail } from "./templates";

/**
 * Email delivery behind a small interface. Local development uses "mailpit" (delivered to the
 * local Mailpit inbox next to the Supabase Auth emails), "file" (rendered emails land in
 * `.email-outbox/`, git-ignored) or "console" (a redacted one-line summary). No production
 * provider is bundled; deployments add one by implementing `EmailTransport` (docs/EMAIL.md).
 */
export interface EmailMessage extends RenderedEmail {
  to: string;
}

export interface EmailTransport {
  readonly name: string;
  send(message: EmailMessage): Promise<void>;
}

const emailEnv = z.object({
  EMAIL_TRANSPORT: z.enum(["file", "console", "mailpit", "none"]).default("console"),
  EMAIL_FROM: z.string().default("CloudLedger <notifications@cloudledger.localhost>"),
  MAILPIT_URL: z.string().default("http://127.0.0.1:54324"),
});

/** `Name <address>` or a bare address. */
export function parseSender(from: string): { name: string; email: string } {
  const m = /^\s*"?([^"<]*?)"?\s*<([^<>\s]+@[^<>\s]+)>\s*$/.exec(from);
  if (m) return { name: m[1]!.trim(), email: m[2]! };
  return { name: "", email: from.trim() };
}

/**
 * The Mailpit URL, only when it points at this machine: the transport exists for local
 * development and must never send rendered emails (one-time links) anywhere else.
 */
export function localMailpitUrl(value: string): URL {
  const url = new URL(value);
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (!local || !["http:", "https:"].includes(url.protocol))
    throw new Error("MAILPIT_URL must be a local http(s) URL (127.0.0.1, localhost or [::1])");
  return url;
}

/** Masks the local part so logs never contain full addresses. */
export function redactEmail(address: string): string {
  const [local = "", domain = ""] = address.split("@");
  return `${local.slice(0, 1)}***@${domain}`;
}

class ConsoleTransport implements EmailTransport {
  readonly name = "console";
  async send(m: EmailMessage) {
    // Bodies can contain one-time links (invitations), so only a summary is logged.
    // eslint-disable-next-line no-console -- the console transport is the local delivery channel
    console.info(`[email] to=${redactEmail(m.to)} subject="${m.subject}"`);
  }
}

class FileTransport implements EmailTransport {
  readonly name = "file";
  constructor(
    private readonly dir: string,
    private readonly from: string,
  ) {}
  async send(m: EmailMessage) {
    await mkdir(this.dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const slug = m.subject
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .slice(0, 40);
    // Keep header values from closing the HTML comment early.
    const c = (v: string) => v.replace(/--/g, "- -");
    const header = `<!-- From: ${c(this.from)}\n     To: ${c(m.to)}\n     Subject: ${c(m.subject)} -->\n`;
    await writeFile(path.join(this.dir, `${stamp}-${slug}.html`), header + m.html, "utf8");
    // eslint-disable-next-line no-console -- local delivery log, address redacted
    console.info(`[email] wrote ${stamp}-${slug}.html for ${redactEmail(m.to)}`);
  }
}

/** The configured Mailpit base URL (default: the local Supabase stack's Mailpit). */
export function configuredMailpitUrl(): string {
  return emailEnv.parse(process.env).MAILPIT_URL;
}

/**
 * Fails unless the Mailpit at `baseUrl` is on this machine and reports that it relays nothing
 * (`GET /api/v1/webui`: `MessageRelay.Enabled` exactly `false`). Redirects are refused, and an
 * unreachable Mailpit or an unreadable or missing setting counts as a failure. The
 * development-only scoped worker checks this before it starts and before every delivery
 * (CX-C1-SW-02).
 */
export async function assertMailpitLocalOnly(
  baseUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const url = new URL("/api/v1/webui", localMailpitUrl(baseUrl));
  let res: Response;
  try {
    res = await fetchImpl(url, { redirect: "error", signal: AbortSignal.timeout(5_000) });
  } catch {
    throw new Error("Mailpit could not be reached to confirm that it relays nothing");
  }
  if (!res.ok)
    throw new Error(`Mailpit answered ${res.status}; its relay setting could not be confirmed`);
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new Error("Mailpit's settings could not be read");
  }
  const relay = (body as { MessageRelay?: { Enabled?: unknown } } | null)?.MessageRelay;
  if (relay?.Enabled !== false)
    throw new Error("Mailpit relay is enabled or unknown: emails could leave this machine");
}

/** Local Mailpit through its HTTP send API (`POST /api/v1/send`). */
export class MailpitTransport implements EmailTransport {
  readonly name = "mailpit";
  private readonly endpoint: URL;
  constructor(
    baseUrl: string,
    private readonly from: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.endpoint = new URL("/api/v1/send", localMailpitUrl(baseUrl));
  }
  async send(m: EmailMessage) {
    const sender = parseSender(this.from);
    const res = await this.fetchImpl(this.endpoint, {
      method: "POST",
      // A redirect could carry the message off this machine (CX-C1-SW-02).
      redirect: "error",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        From: { Email: sender.email, Name: sender.name },
        To: [{ Email: m.to }],
        Subject: m.subject,
        Text: m.text,
        HTML: m.html,
      }),
    });
    // The response body is never logged: it could echo the message.
    if (!res.ok) throw new Error(`mailpit_status_${res.status}`);
    // eslint-disable-next-line no-console -- local delivery log, address redacted
    console.info(`[email] delivered to Mailpit for ${redactEmail(m.to)}`);
  }
}

class NoneTransport implements EmailTransport {
  readonly name = "none";
  async send() {}
}

let cached: EmailTransport | null = null;

export function emailTransport(): EmailTransport {
  if (cached) return cached;
  const env = emailEnv.parse(process.env);
  cached =
    env.EMAIL_TRANSPORT === "file"
      ? new FileTransport(path.join(process.cwd(), ".email-outbox"), env.EMAIL_FROM)
      : env.EMAIL_TRANSPORT === "mailpit"
        ? new MailpitTransport(env.MAILPIT_URL, env.EMAIL_FROM)
        : env.EMAIL_TRANSPORT === "none"
          ? new NoneTransport()
          : new ConsoleTransport();
  return cached;
}

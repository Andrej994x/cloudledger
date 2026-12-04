import "server-only";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { RenderedEmail } from "./templates";

/**
 * Email delivery behind a small interface. Local development uses the "file" transport
 * (rendered emails land in `.email-outbox/`, git-ignored) or "console" (a redacted one-line
 * summary). No production provider is bundled; deployments add one by implementing
 * `EmailTransport`.
 */
export interface EmailMessage extends RenderedEmail {
  to: string;
}

export interface EmailTransport {
  readonly name: string;
  send(message: EmailMessage): Promise<void>;
}

const emailEnv = z.object({
  EMAIL_TRANSPORT: z.enum(["file", "console", "none"]).default("console"),
  EMAIL_FROM: z.string().default("CloudLedger <notifications@cloudledger.localhost>"),
});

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
      : env.EMAIL_TRANSPORT === "none"
        ? new NoneTransport()
        : new ConsoleTransport();
  return cached;
}

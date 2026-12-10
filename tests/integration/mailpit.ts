/**
 * Reads messages that the LOCAL stack delivered to Mailpit (`MAILPIT_URL`). Never point this at
 * a real mailbox: only loopback addresses are accepted.
 */
export const MAILPIT = process.env.MAILPIT_URL ?? "http://127.0.0.1:54324";
{
  const host = new URL(MAILPIT).hostname;
  if (!["127.0.0.1", "localhost", "[::1]"].includes(host))
    throw new Error(`Refusing to read a non-local mailbox (${host}).`);
}

export interface Mail {
  id: string;
  subject: string;
  from: { Name: string; Address: string };
  to: string[];
  html: string;
  text: string;
}

/**
 * The newest message for `to` with `subj`, waiting up to `attempts` × 0.5 s (15 s by default);
 * `skip` ignores earlier ones.
 */
export async function waitForMail(
  to: string,
  subj: string,
  skip: string[] = [],
  attempts = 30,
): Promise<Mail> {
  for (let i = 0; i < attempts; i++) {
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

/** The message exactly as delivered (headers and MIME parts). */
export async function rawMail(id: string): Promise<string> {
  return (await fetch(`${MAILPIT}/api/v1/message/${id}/raw`)).text();
}

/** The header block of a raw message, with folded lines joined. */
export function rawHeaders(raw: string): string[] {
  const head = raw.split(/\r?\n\r?\n/, 1)[0]!;
  return head.replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/);
}

/** Every `href` in the message, HTML entities decoded. */
export function links(html: string): string[] {
  return [...html.matchAll(/href="([^"]*)"/g)].map((m) =>
    m[1]!.replaceAll("&amp;", "&").replaceAll("&#43;", "+"),
  );
}

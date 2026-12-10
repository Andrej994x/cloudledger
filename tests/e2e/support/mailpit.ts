import "./env";

/**
 * Reads emails that the LOCAL Supabase Auth delivered to Mailpit (`MAILPIT_URL`, written to
 * .env.local; CI does the same). Never point this at a real mailbox.
 */
const MAILPIT = process.env.MAILPIT_URL ?? "http://127.0.0.1:54324";

/** The Supabase Auth verification link of the newest `subject` email to `to` (waits up to 15 s). */
export async function emailedAuthLink(to: string, subject: string): Promise<string> {
  const host = new URL(MAILPIT).hostname;
  if (host !== "127.0.0.1" && host !== "localhost")
    throw new Error(`Refusing to read a non-local mailbox (${host}).`);
  for (let i = 0; i < 30; i++) {
    const res = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`);
    const body = (await res.json()) as { messages: { ID: string; Subject: string }[] };
    const hit = body.messages.find((m) => m.Subject === subject);
    if (hit) {
      const full = (await (await fetch(`${MAILPIT}/api/v1/message/${hit.ID}`)).json()) as {
        HTML: string;
      };
      const href = /href="([^"]*\/auth\/v1\/verify[^"]*)"/.exec(full.HTML)?.[1];
      if (!href) throw new Error(`no verification link in "${subject}"`);
      return href.replaceAll("&amp;", "&");
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`no "${subject}" email for ${to}`);
}

export interface DeliveredMail {
  subject: string;
  html: string;
  raw: string;
}

/** The newest `subject` email to `to` with its raw MIME source (waits up to 15 s). */
export async function deliveredMail(to: string, subject: string): Promise<DeliveredMail> {
  const host = new URL(MAILPIT).hostname;
  if (host !== "127.0.0.1" && host !== "localhost")
    throw new Error(`Refusing to read a non-local mailbox (${host}).`);
  for (let i = 0; i < 30; i++) {
    const res = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`);
    const body = (await res.json()) as { messages: { ID: string; Subject: string }[] };
    const hit = body.messages.find((m) => m.Subject === subject);
    if (hit) {
      const full = (await (await fetch(`${MAILPIT}/api/v1/message/${hit.ID}`)).json()) as {
        Subject: string;
        HTML: string;
      };
      const raw = await (await fetch(`${MAILPIT}/api/v1/message/${hit.ID}/raw`)).text();
      return { subject: full.Subject, html: full.HTML, raw };
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`no "${subject}" email for ${to}`);
}

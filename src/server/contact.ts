import "server-only";
import { createHash } from "node:crypto";
import { localMailpitUrl, parseSender } from "@/lib/email";
import { safeSubject } from "@/lib/email/templates";
import { appUrl } from "@/lib/env/public";
import type { ContactValues } from "@/lib/validation/contact";

/**
 * The public contact form (docs/EMAIL.md#contact-form): Turnstile check and delivery to the
 * owner's mailbox. Separate from the app's own `EmailTransport`, so invitations, alerts and the
 * worker are untouched. Nothing is stored, and neither the message nor an address is logged.
 */

export const CONTACT_ACTION = "contact";
const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const RESEND = "https://api.resend.com/emails";
const TIMEOUT_MS = 10_000;

/** Cloudflare's published test keys: `1x…` passes, `2x…` fails, `3x…` is already spent. */
const TEST_KEY = /^[123]x0{10,}[0-9A-F]+$/;
const ALWAYS_PASS_SECRET = "1x0000000000000000000000000000000AA";

export interface ContactConfig {
  /** "mailpit" is the local test inbox; "resend" delivers real email. */
  provider: "mailpit" | "resend";
  to: string;
  from: string;
  apiKey: string;
  mailpitUrl: string;
  /** Null only for a local test inbox on a stack without CAPTCHA. */
  turnstileSecret: string | null;
}

const isAddress = (v: string) => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(v);

/**
 * The configuration, or the names of the variables that are missing. Real delivery needs every
 * one of them, and in production real Turnstile keys: the form is never open without its check.
 */
export function readContactConfig(
  env: Record<string, string | undefined> = process.env,
): { config: ContactConfig } | { missing: string[] } {
  const get = (name: string) => env[name]?.trim() ?? "";
  const provider =
    get("CONTACT_EMAIL_PROVIDER") || (get("EMAIL_TRANSPORT") === "mailpit" ? "mailpit" : "");
  const siteKey = get("NEXT_PUBLIC_TURNSTILE_SITE_KEY");
  const secret = get("TURNSTILE_SECRET_KEY");
  if (provider === "mailpit") {
    const from = get("CONTACT_FROM_EMAIL") || get("EMAIL_FROM");
    return {
      config: {
        provider,
        to: get("CONTACT_TO_EMAIL") || "contact@cloudledger.localhost",
        from: from || "CloudLedger <notifications@cloudledger.localhost>",
        apiKey: "",
        mailpitUrl: get("MAILPIT_URL") || "http://127.0.0.1:54324",
        turnstileSecret: siteKey ? secret || ALWAYS_PASS_SECRET : null,
      },
    };
  }
  if (provider !== "resend") return { missing: ["CONTACT_EMAIL_PROVIDER"] };
  const usable = (key: string) =>
    key !== "" && !(env.NODE_ENV === "production" && TEST_KEY.test(key));
  const missing = [
    ["RESEND_API_KEY", get("RESEND_API_KEY") !== ""],
    ["CONTACT_TO_EMAIL", isAddress(get("CONTACT_TO_EMAIL"))],
    ["CONTACT_FROM_EMAIL", isAddress(parseSender(get("CONTACT_FROM_EMAIL")).email)],
    ["NEXT_PUBLIC_TURNSTILE_SITE_KEY", usable(siteKey)],
    ["TURNSTILE_SECRET_KEY", usable(secret)],
  ] as const;
  const names = missing.filter(([, ok]) => !ok).map(([name]) => name);
  if (names.length > 0) return { missing: names };
  return {
    config: {
      provider,
      to: get("CONTACT_TO_EMAIL"),
      from: get("CONTACT_FROM_EMAIL"),
      apiKey: get("RESEND_API_KEY"),
      mailpitUrl: "",
      turnstileSecret: secret,
    },
  };
}

let reported = false;

/** The configuration, or null when messages cannot be delivered. Logs only variable names. */
export function contactConfig(): ContactConfig | null {
  const result = readContactConfig();
  if ("config" in result) return result.config;
  if (!reported) {
    reported = true;
    // Tells the operator what to set, never a value.
    console.warn(`[contact] form is off, missing or invalid: ${result.missing.join(", ")}`);
  }
  return null;
}

/**
 * Asks Cloudflare whether the token is genuine, unused, made for this form and for this site.
 * Test keys return neither an action nor the real host name, so only `success` counts there.
 */
export async function verifyTurnstile(
  token: string,
  secret: string,
  fetchImpl: typeof fetch = fetch,
): Promise<"ok" | "rejected" | "unavailable"> {
  if (!token || token.length > 2048) return "rejected";
  try {
    const res = await fetchImpl(SITEVERIFY, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ secret, response: token }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return "unavailable";
    const answer = (await res.json()) as {
      success?: boolean;
      action?: string;
      hostname?: string;
    };
    if (answer.success !== true) return "rejected";
    if (TEST_KEY.test(secret)) return "ok";
    const host = new URL(appUrl()).hostname;
    return answer.action === CONTACT_ACTION && answer.hostname === host ? "ok" : "rejected";
  } catch {
    return "unavailable";
  }
}

/** Plain text only: nothing a visitor writes is ever rendered as HTML or as a link of ours. */
export function contactEmail({ email, message }: ContactValues) {
  return {
    subject: safeSubject(`CloudLedger contact form: ${email}`),
    text: [
      `From: ${email}`,
      "The address was typed into the form and is not verified. Reply to answer.",
      "",
      message,
      "",
    ].join("\n"),
  };
}

/** Delivers one message. Throws an error that carries only a status. */
export async function sendContact(
  values: ContactValues,
  config: ContactConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const { subject, text } = contactEmail(values);
  const json = { "content-type": "application/json" };
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let res: Response;
  if (config.provider === "mailpit") {
    const from = parseSender(config.from);
    res = await fetchImpl(new URL("/api/v1/send", localMailpitUrl(config.mailpitUrl)), {
      method: "POST",
      headers: json,
      body: JSON.stringify({
        From: { Email: from.email, Name: from.name },
        To: [{ Email: config.to }],
        ReplyTo: [{ Email: values.email }],
        Subject: subject,
        Text: text,
      }),
      signal,
    });
  } else {
    // The same message sent again within a day (a second click, a retry) is delivered once.
    const key = createHash("sha256").update(`${values.email}\n${values.message}`).digest("hex");
    res = await fetchImpl(RESEND, {
      method: "POST",
      headers: {
        ...json,
        authorization: `Bearer ${config.apiKey}`,
        "idempotency-key": `contact-${key}`,
      },
      body: JSON.stringify({
        from: config.from,
        to: [config.to],
        reply_to: values.email,
        subject,
        text,
      }),
      signal,
    });
  }
  if (!res.ok) throw new Error(`${config.provider}_status_${res.status}`);
}

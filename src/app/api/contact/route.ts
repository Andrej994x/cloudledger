import { NextResponse } from "next/server";
import { RateLimiter, visitorKey } from "@/lib/security/rate-limit";
import { checkContact } from "@/lib/validation/contact";
import { contactConfig, sendContact, verifyTurnstile } from "@/server/contact";
import { jsonError, rejectCrossSite } from "@/server/http";

const HOUR = 3_600_000;
/** Attempts of one visitor, counted before anything else is asked or sent. */
const perVisitor = new RateLimiter(10, HOUR);
/** Delivered messages of all visitors together: protects the mailbox and the provider's quota. */
const everyone = new RateLimiter(80, 24 * HOUR);

/** 4000 characters in UTF-8 and JSON escapes, a token and some room. */
const MAX_BYTES = 32_768;

/** The JSON body, or null when it is too large or not an object. */
async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BYTES || !request.body) return null;
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    for await (const chunk of request.body as unknown as AsyncIterable<Uint8Array>) {
      bytes += chunk.byteLength;
      if (bytes > MAX_BYTES) return null;
      text += decoder.decode(chunk, { stream: true });
    }
    const body: unknown = JSON.parse(text + decoder.decode());
    return typeof body === "object" && body !== null ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Public contact form: anyone may call it, so every step is checked here, whatever the browser
 * did. Same-site JSON only, a limit per visitor, the form's rules, Turnstile, then a daily limit.
 */
export async function POST(request: Request) {
  const rejected = rejectCrossSite(request);
  if (rejected) return rejected;
  const config = contactConfig();
  if (!config) return jsonError(503, "The contact form is not available");
  if (!perVisitor.take(visitorKey(request.headers)))
    return jsonError(429, "Too many messages. Try again in an hour.");

  const body = await readBody(request);
  if (!body) return jsonError(400, "Invalid message");
  const { values, errors } = checkContact(body);
  if (Object.keys(errors).length > 0) return jsonError(400, "Invalid message");

  if (config.turnstileSecret) {
    const token = typeof body.captchaToken === "string" ? body.captchaToken : "";
    const check = await verifyTurnstile(token, config.turnstileSecret);
    if (check === "rejected") return jsonError(403, "The security check did not pass");
    if (check === "unavailable") return jsonError(503, "The security check is not available");
  }
  if (!everyone.take("all")) return jsonError(429, "Too many messages. Try again tomorrow.");

  try {
    await sendContact(values, config);
  } catch (e) {
    const reason = e instanceof Error && /^\w+_status_\d+$/.test(e.message) ? e.message : "network";
    // A status for the operator: no address and no content.
    console.error(`[contact] delivery failed: ${reason}`);
    return jsonError(502, "The message could not be sent");
  }
  return NextResponse.json({ ok: true });
}

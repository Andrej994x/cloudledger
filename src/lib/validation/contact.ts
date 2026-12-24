/**
 * Rules of the public contact form, used by the browser and again by the server. No library, so
 * the home page stays small.
 */
export const CONTACT_MESSAGE_MIN = 10;
export const CONTACT_MESSAGE_MAX = 4000;

export interface ContactValues {
  email: string;
  message: string;
}
export type ContactErrors = Partial<Record<keyof ContactValues, string>>;

const LOCAL_PART = /^[^\s@<>()[\]\\,;:"]{1,64}$/;
const DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/i;
/** Everything in Unicode's control and format classes, except tab and line feed. */
const CONTROL = /(?![\t\n])[\p{Cc}\p{Cf}]/gu;

function validEmail(value: string): boolean {
  const at = value.lastIndexOf("@");
  if (at < 1 || value.length > 254 || /\p{C}/u.test(value)) return false;
  return LOCAL_PART.test(value.slice(0, at)) && DOMAIN.test(value.slice(at + 1));
}

/** The normalized values and what is wrong with them (empty when they may be sent). */
export function checkContact(input: { email?: unknown; message?: unknown }): {
  values: ContactValues;
  errors: ContactErrors;
} {
  const email = typeof input.email === "string" ? input.email.trim() : "";
  const message =
    typeof input.message === "string"
      ? input.message.replace(/\r\n?/g, "\n").replace(CONTROL, "").trim()
      : "";
  const errors: ContactErrors = {};
  if (!email) errors.email = "Enter your email address";
  else if (!validEmail(email)) errors.email = "Enter a valid email address, like name@example.com";
  if (!message) errors.message = "Write a message";
  else if (message.length < CONTACT_MESSAGE_MIN)
    errors.message = `Write at least ${CONTACT_MESSAGE_MIN} characters`;
  else if (message.length > CONTACT_MESSAGE_MAX)
    errors.message = `Use at most ${CONTACT_MESSAGE_MAX} characters. You have ${message.length}.`;
  return { values: { email, message }, errors };
}

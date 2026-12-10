/**
 * The password policy, shared by every password form and enforced identically by Supabase Auth
 * (`minimum_password_length` and `password_requirements` in supabase/config.toml;
 * tests/unit/password-policy.test.ts keeps the two in sync).
 *
 * Supabase Auth measures a password in UTF-8 bytes, not characters (Auth v2.197.0,
 * `checkPasswordStrength`), so this policy does too: 16–72 bytes. A letter, digit or symbol
 * from the basic Latin set is 1 byte; accented letters and other scripts take 2–4 bytes each,
 * so the number of characters a password needs varies. The byte limits say nothing about
 * entropy: the strength meter below guides that.
 */
export const PASSWORD_MIN_BYTES = 16;
/** bcrypt, which Supabase Auth uses, only reads the first 72 bytes; longer passwords are refused. */
export const PASSWORD_MAX_BYTES = 72;

/** Length of a string in UTF-8 bytes, the unit Supabase Auth applies to passwords. */
export function utf8Length(value: string): number {
  return new TextEncoder().encode(value).length;
}

export type PasswordRule = { id: string; label: string; test: (password: string) => boolean };

export const PASSWORD_RULES: readonly PasswordRule[] = [
  {
    id: "length",
    label: `At least ${PASSWORD_MIN_BYTES} bytes (basic letters, digits and symbols are 1 byte each)`,
    test: (p) => utf8Length(p) >= PASSWORD_MIN_BYTES,
  },
  { id: "lower", label: "A lowercase letter (a–z)", test: (p) => /[a-z]/.test(p) },
  { id: "upper", label: "An uppercase letter (A–Z)", test: (p) => /[A-Z]/.test(p) },
  { id: "digit", label: "A number (0–9)", test: (p) => /[0-9]/.test(p) },
];

export function meetsPasswordPolicy(password: string): boolean {
  return (
    PASSWORD_RULES.every((r) => r.test(password)) && utf8Length(password) <= PASSWORD_MAX_BYTES
  );
}

// A short list of the passwords and fragments that attackers try first; a hit caps the score.
const COMMON = [
  "password",
  "passw0rd",
  "qwerty",
  "azerty",
  "letmein",
  "welcome",
  "admin",
  "login",
  "iloveyou",
  "monkey",
  "dragon",
  "sunshine",
  "princess",
  "football",
  "baseball",
  "master",
  "secret",
  "changeme",
  "cloudledger",
  "summer",
  "winter",
  "spring",
  "autumn",
  "123456",
  "abc123",
  "111111",
];

export type PasswordStrength = {
  /** 0 (too weak) – 4 (strong). */
  score: 0 | 1 | 2 | 3 | 4;
  label: "Too weak" | "Weak" | "Fair" | "Good" | "Strong";
  /** One actionable suggestion, or null when there is nothing to add. */
  hint: string | null;
};

const LABELS: PasswordStrength["label"][] = ["Too weak", "Weak", "Fair", "Good", "Strong"];

function hasSequence(p: string): boolean {
  const s = p.toLowerCase();
  for (let i = 0; i + 3 < s.length; i++) {
    const a = s.charCodeAt(i);
    if (
      s.charCodeAt(i + 1) === a + 1 &&
      s.charCodeAt(i + 2) === a + 2 &&
      s.charCodeAt(i + 3) === a + 3
    )
      return true;
    if (
      s.charCodeAt(i + 1) === a - 1 &&
      s.charCodeAt(i + 2) === a - 2 &&
      s.charCodeAt(i + 3) === a - 3
    )
      return true;
  }
  return false;
}

/**
 * Estimates password strength from its length, character variety and well-known weak
 * patterns (common passwords, runs like "1234" or "aaaa", the user's own name or email).
 * It guides the user; the policy above is what is enforced.
 */
export function passwordStrength(password: string, context: string[] = []): PasswordStrength {
  if (!password) return { score: 0, label: LABELS[0]!, hint: null };
  const lower = password.toLowerCase();

  let pool = 0;
  if (/[a-z]/.test(password)) pool += 26;
  if (/[A-Z]/.test(password)) pool += 26;
  if (/[0-9]/.test(password)) pool += 10;
  if (/[^a-zA-Z0-9]/.test(password)) pool += 33;
  const unique = new Set(password).size;
  // Repeated characters add little; count length with diminishing returns for repeats.
  const effectiveLength = Math.min(password.length, unique * 2 + 2);
  let bits = effectiveLength * Math.log2(Math.max(pool, 1));

  let hint: string | null = null;
  const personal = context
    .map((c) => c.toLowerCase().split("@")[0]!.trim())
    .flatMap((c) => c.split(/[\s._-]+/))
    .filter((c) => c.length >= 3);
  if (COMMON.some((w) => lower.includes(w))) {
    bits = Math.min(bits, 30);
    hint = "Avoid common words and passwords.";
  } else if (personal.some((c) => lower.includes(c))) {
    bits = Math.min(bits, 35);
    hint = "Avoid your name or email address.";
  } else if (/(.)\1{2,}/.test(password) || hasSequence(password)) {
    bits -= 15;
    hint = "Avoid repeated characters and sequences like 1234.";
  }

  let score: PasswordStrength["score"] =
    bits < 35 ? 0 : bits < 50 ? 1 : bits < 65 ? 2 : bits < 80 ? 3 : 4;
  if (!meetsPasswordPolicy(password)) score = Math.min(score, 1) as PasswordStrength["score"];
  if (!hint && score < 3)
    hint = /[^a-zA-Z0-9]/.test(password)
      ? "Make it longer: a few unrelated words work well."
      : "Make it longer or add a symbol.";
  return { score, label: LABELS[score]!, hint: score >= 3 ? null : hint };
}

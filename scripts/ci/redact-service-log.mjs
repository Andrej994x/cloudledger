#!/usr/bin/env node
// Filters and redacts a local Supabase service log for the CI failure artifact (C1-CI-01,
// CX-C1-09). Only lines that report an error, a warning or an HTTP 5xx are kept, and in those
// every token, key, password, connection-string password, one-time code and email address is
// replaced. The CI stack is ephemeral and holds only test users and throwaway secrets, but the
// artifact is downloadable, so nothing credential-like is kept on principle.
//
// Usage: docker logs <container> 2>&1 | node scripts/ci/redact-service-log.mjs > out.log

const KEEP =
  /"(?:level|severity)"\s*:\s*"(?:error|fatal|panic|warn|warning)"|"status"\s*:\s*5\d\d|\b(?:ERROR|FATAL|PANIC|WARNING):|\blevel=(?:error|fatal|panic|warn)/i;

const SENSITIVE_FIELD =
  /("?\b[\w.-]*(?:password|passwd|pwd|secret|token|api[_-]?key|apikey|authorization|cookie|session|otp|code|key|jwt|credential|signature)[\w.-]*"?\s*[:=]\s*)("(?:[^"\\]|\\.)*"|'[^']*'|[^\s,}&]+)/gi;

const RULES = [
  // JSON Web Tokens (access, refresh, service-role and anon keys are JWTs or similar).
  [/eyJ[\w-]+\.[\w-]+\.[\w-]*/g, "[REDACTED_JWT]"],
  // Opaque Supabase keys (sb_publishable_…, sb_secret_…).
  [/\bsb_(?:publishable|secret)_[\w-]+/g, "[REDACTED_KEY]"],
  // Authorization header values.
  [/\b(bearer|basic)\s+[^\s"',]+/gi, "$1 [REDACTED]"],
  // Passwords inside connection strings.
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^:/\s@]+:)[^@\s]+@/gi, "$1[REDACTED]@"],
  // Sensitive fields in JSON, key=value and query strings.
  [SENSITIVE_FIELD, '$1"[REDACTED]"'],
  // Email addresses.
  [/[\w.%+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}/gi, "[REDACTED_EMAIL]"],
  // Any other long token-like run (base64 or hex); UUIDs are kept (hyphenated, short groups).
  [/[A-Za-z0-9+/_]{32,}={0,2}/g, "[REDACTED_LONG]"],
];

export function keepLine(line) {
  return KEEP.test(line);
}

export function redactLine(line) {
  let out = line;
  for (const [pattern, replacement] of RULES) out = out.replace(pattern, replacement);
  return out;
}

/** The kept, redacted lines of a whole log, at most `maxLines` (the last ones). */
export function redactLog(text, maxLines = 2000) {
  const kept = text.split(/\r?\n/).filter(keepLine).map(redactLine);
  return kept.slice(-maxLines).join("\n") + (kept.length ? "\n" : "");
}

if (
  import.meta.url === `file://${process.argv[1]}` ||
  process.argv[1]?.endsWith("redact-service-log.mjs")
) {
  let input = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => (input += chunk));
  process.stdin.on("end", () => process.stdout.write(redactLog(input)));
}

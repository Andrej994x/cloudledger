#!/usr/bin/env node
// Builds the CI failure digest of a local Supabase service log (C1-CI-01, CX-C1-09, CX-C1-R-02).
//
// Pattern redaction cannot prove that free text is free of secrets: a password written in prose
// survives any list of patterns. So nothing from the log is copied as text. Each kept event is
// rebuilt from allowlisted fields whose values are either fixed words of this script or checked
// against a strict format:
//
//   time        docker timestamp (ISO 8601, UTC)
//   service     auth | db | rest (given on the command line)
//   level       error | fatal | panic | warning
//   status      three digits
//   method      an HTTP method
//   path        each segment a known API word or a table, view or function name of this
//               repository's migrations; anything else becomes :uuid, :n or :x; no query string
//   sqlstate    five characters [0-9A-Z]
//   event       a fixed label from MESSAGE_CLASSES, or "other" (message withheld)
//   request_id  a UUID
//
// Kept: events of level error, fatal, panic or warning, and responses with status 5xx. Dropped:
// every other line, and all message text, details, statements, headers, query strings and
// addresses. The last line counts the kept and dropped lines.
//
// Usage: docker logs --timestamps <container> 2>&1 | node scripts/ci/service-log-digest.mjs <service>

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const SERVICES = ["auth", "db", "rest"];
export const LEVELS = ["error", "fatal", "panic", "warning"];
export const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

/**
 * Fixed labels for messages (case-insensitive patterns); the first match wins. The message
 * itself is never output.
 */
const MESSAGE_PATTERNS = [
  ["invalid login credentials", "invalid credentials"],
  [
    "password (?:should|cannot|is too|must)|password required|weak password|pwned",
    "password rejected",
  ],
  ["invalid totp|incorrect codes?|invalid (?:mfa|otp) code", "invalid mfa code"],
  ["\\baal2\\b|mfa (?:is )?required", "mfa required"],
  ["captcha", "captcha required"],
  [
    "refresh token|jwt|token (?:has )?(?:expired|invalid)|invalid token|bad token",
    "token rejected",
  ],
  ["is disabled|not enabled", "feature disabled"],
  ["not found", "not found"],
  ["duplicate key value violates unique constraint", "unique violation"],
  ["violates foreign key constraint", "foreign key violation"],
  ["violates check constraint", "check violation"],
  ["violates not-null constraint", "not-null violation"],
  ["violates row-level security", "row-level security violation"],
  ["permission denied", "permission denied"],
  ["deadlock detected", "deadlock"],
  ["could not serialize access", "serialization failure"],
  ["statement timeout", "statement timeout"],
  ["lock timeout", "lock timeout"],
  ["too many connections|remaining connection slots", "too many connections"],
  ["connection refused|could not connect|failed to connect|dial tcp", "connection failed"],
  ["terminating connection|connection reset|broken pipe|unexpected eof", "connection lost"],
  ["out of memory", "out of memory"],
  ["does not exist", "object does not exist"],
  ["syntax error", "syntax error"],
  ["timeout|timed out|deadline exceeded", "timeout"],
  ["rate limit|too many requests", "rate limited"],
  ["database error", "database error"],
  ["smtp|mail|email", "email delivery"],
  ["hook", "auth hook"],
  ["panic|runtime error|nil pointer", "panic"],
  ["unexpected failure|internal server error|internal error", "internal error"],
];
export const MESSAGE_CLASSES = MESSAGE_PATTERNS.map(([p, label]) => [new RegExp(p, "i"), label]);
export const EVENT_LABELS = [...MESSAGE_CLASSES.map(([, label]) => label), "other"];

/** Path words of the Supabase APIs the tests call. Table and function names are added. */
const API_WORDS = [
  "auth",
  "rest",
  "storage",
  "realtime",
  "v1",
  "rpc",
  "admin",
  "users",
  "user",
  "token",
  "verify",
  "signup",
  "otp",
  "magiclink",
  "recover",
  "logout",
  "factors",
  "challenge",
  "settings",
  "health",
  "invite",
  "generate_link",
  "sessions",
  "reauthenticate",
  "callback",
  "authorize",
  "sso",
  "saml",
  "object",
  "bucket",
  "public",
  "sign",
  "upload",
  "info",
  "list",
  "mfa",
  "audit",
  "identities",
  "aal",
  "jwks",
  "well-known",
  "openid-configuration",
];

let vocabulary = null;
/** API words plus every public table, view and function name in the migrations. */
export function pathVocabulary(migrationsDir = "supabase/migrations") {
  if (vocabulary) return vocabulary;
  const words = new Set(API_WORDS);
  try {
    for (const f of readdirSync(migrationsDir)) {
      if (!f.endsWith(".sql")) continue;
      const sql = readFileSync(join(migrationsDir, f), "utf8");
      for (const m of sql.matchAll(
        /create\s+(?:or\s+replace\s+)?(?:table|view|function)\s+(?:if\s+not\s+exists\s+)?public\.([a-z_][a-z0-9_]*)/gi,
      ))
        words.add(m[1].toLowerCase());
    }
  } catch {
    // Without the migrations, only the API words are known; other segments become :x.
  }
  vocabulary = words;
  return words;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DOCKER_TIME = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z)\s/;

export function normalizePath(raw) {
  if (typeof raw !== "string" || !raw.startsWith("/")) return null;
  const words = pathVocabulary();
  const segments = raw
    .split(/[?#]/)[0]
    .split("/")
    .filter(Boolean)
    .slice(0, 12)
    .map((s) => {
      const seg = s.toLowerCase();
      if (words.has(seg)) return seg;
      if (UUID.test(seg)) return ":uuid";
      if (/^\d+$/.test(seg)) return ":n";
      return ":x";
    });
  return "/" + segments.join("/");
}

function classify(text) {
  if (!text) return null;
  for (const [pattern, label] of MESSAGE_CLASSES) if (pattern.test(text)) return label;
  return "other";
}

function normalizeLevel(raw) {
  const l = String(raw ?? "").toLowerCase();
  if (l === "warn") return "warning";
  return LEVELS.includes(l) ? l : null;
}

/** The event fields of one log line, or null when the line is not kept. */
export function parseLine(line) {
  let rest = line;
  const t = DOCKER_TIME.exec(rest);
  const time = t ? t[1] : null;
  if (t) rest = rest.slice(t[0].length);
  rest = rest.trim();
  let level = null;
  let status = null;
  let method = null;
  let path = null;
  let requestId = null;
  let text = "";

  if (rest.startsWith("{")) {
    // Auth (GoTrue) and other JSON lines.
    let j;
    try {
      j = JSON.parse(rest);
    } catch {
      return null;
    }
    if (!j || typeof j !== "object") return null;
    level = normalizeLevel(j.level ?? j.severity);
    const s = Number(j.status ?? j.status_code);
    if (Number.isInteger(s) && s >= 100 && s <= 599) status = s;
    if (METHODS.includes(String(j.method).toUpperCase())) method = String(j.method).toUpperCase();
    path = normalizePath(j.path ?? j.uri ?? j.url);
    const rid = j.request_id ?? j.requestId ?? j.req_id;
    if (typeof rid === "string" && UUID.test(rid)) requestId = rid.toLowerCase();
    text = [j.msg, j.message, j.error, j.err].filter((x) => typeof x === "string").join(" ");
  } else {
    // Postgres: "... ERROR:  message"; PostgREST access lines: "... "GET /path HTTP/1.1" 500 ...".
    const pg = /\b(ERROR|FATAL|PANIC|WARNING):\s/.exec(rest);
    if (pg) {
      level = normalizeLevel(pg[1]);
      text = rest.slice(pg.index + pg[0].length);
    }
    const req = /"([A-Z]+) (\S+) HTTP\/[\d.]+" (\d{3})\b/.exec(rest);
    if (req) {
      if (METHODS.includes(req[1])) method = req[1];
      path = normalizePath(req[2]);
      status = Number(req[3]);
    }
    const kv = /\blevel=(\w+)/.exec(rest);
    if (!level && kv) level = normalizeLevel(kv[1]);
    if (!pg && kv) text = rest;
  }
  if (!level && !(status && status >= 500)) return null;
  const code = /\bSQLSTATE\s*[:=]?\s*\(?([0-9A-Z]{5})\)?/i.exec(text);
  return {
    time,
    level: level ?? "error",
    status,
    method,
    path,
    sqlstate: code ? code[1].toUpperCase() : null,
    event: classify(text),
    requestId,
  };
}

export function formatEvent(service, e) {
  return [
    e.time,
    `service=${service}`,
    `level=${e.level}`,
    e.status ? `status=${e.status}` : null,
    e.method ? `method=${e.method}` : null,
    e.path ? `path=${e.path}` : null,
    e.sqlstate ? `sqlstate=${e.sqlstate}` : null,
    e.event ? `event="${e.event}"` : null,
    e.requestId ? `request_id=${e.requestId}` : null,
  ]
    .filter(Boolean)
    .join(" ");
}

/** The digest of a whole log: at most `maxLines` events (the last ones) and a count line. */
export function digestLog(service, text, maxLines = 2000) {
  if (!SERVICES.includes(service)) throw new Error("unknown service");
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const events = [];
  for (const line of lines) {
    const e = parseLine(line);
    if (e) events.push(formatEvent(service, e));
  }
  const shown = events.slice(-maxLines);
  return [
    ...shown,
    `service=${service} kept=${shown.length} dropped=${lines.length - shown.length}`,
    "",
  ].join("\n");
}

if (process.argv[1]?.endsWith("service-log-digest.mjs")) {
  const service = process.argv[2];
  let input = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => (input += chunk));
  process.stdin.on("end", () => process.stdout.write(digestLog(service, input)));
}

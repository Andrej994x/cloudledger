#!/usr/bin/env node
// Builds the CI failure digest of a local Supabase service log (C1-CI-01, CX-C1-09, CX-C1-R-02).
//
// Pattern redaction cannot prove that free text is free of secrets: a password written in prose
// survives any list of patterns. And a field copied because it "looks like" a format can still
// carry a secret of that format (CX-C1-R2-02). So nothing from the log is copied at all, as text
// or as a formatted value. Each kept event is rebuilt only from values chosen from finite lists
// approved in this script:
//
//   time      the Docker daemon's timestamp of the line, to the second, and only if it lies in
//             the hour around the digest (log content cannot set it: Docker adds it)
//   service   auth | db | rest (given on the command line)
//   level     LEVELS
//   status    HTTP_STATUSES (standard codes)
//   method    METHODS
//   path      each segment one of the API words or a table, view or function name of this
//             repository's migrations; any other segment becomes :uuid, :n or :x
//   sqlstate  a code from SQLSTATES, or "other"
//   event     a label from MESSAGE_CLASSES, or "other"
//
// Never output: message text, details, statements, hints, headers, query strings, addresses,
// request ids and any other identifier. Kept: events of level error, fatal, panic or warning,
// and responses with status 5xx. The last line counts the kept and dropped lines.
//
// Usage: docker logs --timestamps <container> 2>&1 | node scripts/ci/service-log-digest.mjs <service>

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const SERVICES = ["auth", "db", "rest"];
export const LEVELS = ["error", "fatal", "panic", "warning"];
export const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
export const HTTP_STATUSES = [
  100, 101, 200, 201, 202, 204, 206, 301, 302, 303, 304, 307, 308, 400, 401, 402, 403, 404, 405,
  406, 408, 409, 410, 411, 412, 413, 414, 415, 416, 422, 423, 425, 426, 428, 429, 431, 451, 500,
  501, 502, 503, 504, 505, 507, 508, 511,
];
/** PostgreSQL error codes worth telling apart (postgresql.org/docs/current/errcodes-appendix). */
export const SQLSTATES = [
  "08000",
  "08003",
  "08006",
  "0A000",
  "21000",
  "22001",
  "22003",
  "22007",
  "22008",
  "22012",
  "22023",
  "22P02",
  "23502",
  "23503",
  "23505",
  "23514",
  "23P01",
  "25001",
  "25P02",
  "25006",
  "28000",
  "28P01",
  "2BP01",
  "3D000",
  "3F000",
  "40001",
  "40P01",
  "42501",
  "42601",
  "42703",
  "42704",
  "42710",
  "42723",
  "42804",
  "42809",
  "42830",
  "42883",
  "42P01",
  "42P07",
  "42P10",
  "53100",
  "53200",
  "53300",
  "54000",
  "55000",
  "55006",
  "55P03",
  "57014",
  "57P01",
  "57P03",
  "58000",
  "P0001",
  "P0002",
  "P0003",
  "P0004",
  "XX000",
  "XX001",
  "XX002",
];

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
const DOCKER_TIME = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.\d{1,9})?Z\s/;
const TIME_WINDOW_MS = 3_600_000;

/** Docker's timestamp to the second, only if it lies within an hour of `now`. */
function dockerTime(raw, now) {
  const t = Date.parse(`${raw}Z`);
  if (!Number.isFinite(t) || Math.abs(t - now) > TIME_WINDOW_MS) return null;
  return new Date(t).toISOString().slice(0, 19) + "Z";
}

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
export function parseLine(line, now = Date.now()) {
  let rest = line;
  const t = DOCKER_TIME.exec(rest);
  const time = t ? dockerTime(t[1], now) : null;
  if (t) rest = rest.slice(t[0].length);
  rest = rest.trim();
  let level = null;
  let status = null;
  let method = null;
  let path = null;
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
    if (HTTP_STATUSES.includes(s)) status = s;
    if (METHODS.includes(String(j.method).toUpperCase())) method = String(j.method).toUpperCase();
    path = normalizePath(j.path ?? j.uri ?? j.url);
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
      if (HTTP_STATUSES.includes(Number(req[3]))) status = Number(req[3]);
    }
    const kv = /\blevel=(\w+)/.exec(rest);
    if (!level && kv) level = normalizeLevel(kv[1]);
    if (!pg && kv) text = rest;
  }
  if (!level && !(status && status >= 500)) return null;
  const code = /(?<![0-9A-Za-z])SQLSTATE\s*[:=]?\s*\(?([0-9A-Za-z]+)/.exec(text);
  return {
    time,
    level: level ?? "error",
    status,
    method,
    path,
    sqlstate: code
      ? SQLSTATES.includes(code[1].toUpperCase())
        ? code[1].toUpperCase()
        : "other"
      : null,
    event: classify(text),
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
  ]
    .filter(Boolean)
    .join(" ");
}

/** The digest of a whole log: at most `maxLines` events (the last ones) and a count line. */
export function digestLog(service, text, maxLines = 2000, now = Date.now()) {
  if (!SERVICES.includes(service)) throw new Error("unknown service");
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const events = [];
  for (const line of lines) {
    const e = parseLine(line, now);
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

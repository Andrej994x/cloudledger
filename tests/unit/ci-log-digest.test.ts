import { describe, expect, it } from "vitest";
import {
  digestLog,
  EVENT_LABELS,
  LEVELS,
  METHODS,
  normalizePath,
  parseLine,
  pathVocabulary,
  // @ts-expect-error -- plain ES module script without type declarations
} from "../../scripts/ci/service-log-digest.mjs";

/**
 * CX-C1-09, CX-C1-R-02: the CI failure artifact is a digest rebuilt from allowlisted fields, so
 * no free text of a service log, however a secret is written, can reach it. Canary values carry
 * the TEST_ONLY_ marker the secret scanner allows (.gitleaks.toml).
 */
const CANARIES = {
  jwt: "eyJhbGciOiJIUzI1NiJ9.TEST_ONLY_jwt_payload_canary.TEST_ONLY_jwt_signature",
  secretKey: "sb_secret_TESTCANARYabcdefghijklmnop",
  publishable: "sb_publishable_TESTCANARYabcdefghijkl",
  password: "Canary-Pa55word!",
  email: "canary.user+1@cloudledger.test",
  totp: "123456",
  longToken: "TEST_ONLY_QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVowMTIzNDU2",
  dbPassword: "canarydbpass",
  // The counterexample of the independent re-verification: a short secret in prose.
  prose: "short-secret-123",
};

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const words = [...(pathVocabulary() as Set<string>)].map(esc).join("|");
/** The only shape a digest line may have; every value is a fixed word or a checked format. */
const GRAMMAR = new RegExp(
  "^(?:\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d(?:\\.\\d{1,9})?Z )?" +
    "service=(?:auth|db|rest) " +
    `level=(?:${LEVELS.join("|")})` +
    "(?: status=\\d{3})?" +
    `(?: method=(?:${METHODS.join("|")}))?` +
    `(?: path=/(?:(?:${words}|:uuid|:n|:x)(?:/(?:${words}|:uuid|:n|:x))*)?)?` +
    "(?: sqlstate=[0-9A-Z]{5})?" +
    `(?: event="(?:${(EVENT_LABELS as string[]).map(esc).join("|")})")?` +
    "(?: request_id=[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?$",
);
const COUNT_LINE = /^service=(?:auth|db|rest) kept=\d+ dropped=\d+$/;

function assertGrammar(out: string) {
  const lines = out.split("\n").filter(Boolean);
  expect(lines.length).toBeGreaterThan(0);
  for (const l of lines.slice(0, -1)) expect(l).toMatch(GRAMMAR);
  expect(lines.at(-1)).toMatch(COUNT_LINE);
}

const T = "2026-12-11T10:00:00.250000000Z";

describe("CI service log digest (CX-C1-09, CX-C1-R-02)", () => {
  it("keeps only error, warning and HTTP 5xx events", () => {
    expect(parseLine(`${T} {"level":"error","msg":"boom"}`)).not.toBeNull();
    expect(parseLine(`${T} {"level":"info","status":500,"path":"/factors"}`)).not.toBeNull();
    expect(
      parseLine(`${T} 2026-12-11 10:00:00 UTC [42] ERROR:  relation does not exist`),
    ).not.toBeNull();
    expect(parseLine(`${T} {"level":"info","status":200,"path":"/token"}`)).toBeNull();
    expect(parseLine(`${T} LOG:  checkpoint complete`)).toBeNull();
    expect(parseLine(`${T} DETAIL:  Key (email)=(${CANARIES.email}) already exists.`)).toBeNull();
    expect(parseLine(`${T} STATEMENT:  insert into x values ('${CANARIES.password}')`)).toBeNull();
  });

  it("never copies a canary, in any field or in prose", () => {
    const lines = [
      `${T} {"level":"error","status":500,"msg":"verify failed","header":"Authorization: Bearer ${CANARIES.jwt}","apikey":"${CANARIES.publishable}"}`,
      `${T} {"level":"error","msg":"login","email":"${CANARIES.email}","password":"${CANARIES.password}","code":"${CANARIES.totp}"}`,
      `${T} 2026-12-11 10:00:00 UTC [7] FATAL:  could not connect to postgresql://postgres:${CANARIES.dbPassword}@127.0.0.1:54322/postgres`,
      `${T} level=error msg="request" url="/auth/v1/verify?token=${CANARIES.longToken}&type=signup" key=${CANARIES.secretKey}`,
      `${T} 2026-12-11 10:00:00 UTC [9] WARNING:  token ${CANARIES.longToken} for ${CANARIES.email}`,
      `${T} 2026-12-11 10:00:00 UTC [9] ERROR:  upstream says credential is ${CANARIES.prose}`,
      `${T} {"level":"error","msg":"upstream says credential is ${CANARIES.prose}","path":"/auth/v1/${CANARIES.prose}/verify"}`,
      `${T} 172.18.0.1 - - [11/Dec/2026:10:00:00 +0000] "GET /rest/v1/clients?apikey=${CANARIES.secretKey}&name=eq.${CANARIES.prose} HTTP/1.1" 500 - "" "node"`,
    ].join("\n");
    for (const service of ["auth", "db", "rest"]) {
      const out = digestLog(service, lines);
      for (const value of Object.values(CANARIES)) expect(out).not.toContain(value);
      assertGrammar(out);
    }
  });

  it("keeps what is needed to diagnose: time, level, status, method, path shape, SQLSTATE, class and request id", () => {
    const out = digestLog(
      "auth",
      `${T} {"level":"error","status":500,"method":"POST","path":"/auth/v1/factors/9b2f6c1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f/verify?x=1","msg":"500: Database error saving new user","error":"failed: ERROR: duplicate key value violates unique constraint (SQLSTATE 23505)","request_id":"8f14e45f-ceea-467a-a866-051f7d3a0b5e"}`,
    );
    expect(out.split("\n")[0]).toBe(
      `${T} service=auth level=error status=500 method=POST path=/auth/v1/factors/:uuid/verify sqlstate=23505 event="unique violation" request_id=8f14e45f-ceea-467a-a866-051f7d3a0b5e`,
    );
    expect(out).toContain("service=auth kept=1 dropped=0");
  });

  it("keeps table and function names of the migrations in paths, and nothing else", () => {
    expect(normalizePath("/rest/v1/rpc/claim_sync_job")).toBe("/rest/v1/rpc/claim_sync_job");
    expect(normalizePath("/rest/v1/sync_jobs?select=*")).toBe("/rest/v1/sync_jobs");
    expect(normalizePath("/rest/v1/hunter2/42")).toBe("/rest/v1/:x/:n");
    expect(normalizePath("not-a-path")).toBeNull();
  });

  it("keeps only the last events of a long log and counts the rest", () => {
    const text = Array.from({ length: 10 }, (_, i) => `{"level":"error","msg":"e${i}"}`).join("\n");
    const out = digestLog("db", text, 3).trim().split("\n");
    expect(out).toHaveLength(4);
    expect(out.at(-1)).toBe("service=db kept=3 dropped=7");
  });

  it("produces only grammatical lines for random secrets in every position", () => {
    // Deterministic pseudo-random secrets of many shapes, placed in every field and in prose.
    let seed = 42;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    const alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.+/=!@#%";
    const secret = () =>
      "Zq" +
      Array.from(
        { length: 4 + Math.floor(rnd() * 36) },
        () => alphabet[Math.floor(rnd() * alphabet.length)],
      ).join("");
    const lines: string[] = [];
    const secrets: string[] = [];
    for (let i = 0; i < 300; i++) {
      const s = secret();
      secrets.push(s);
      const json = JSON.stringify(s).slice(1, -1);
      lines.push(
        [
          `${T} {"level":"error","msg":"failed for ${json}","error":"${json}","path":"/auth/v1/${json}?t=${json}","request_id":"${json}","status":"${json}","method":"${json}"}`,
          `${T} 2026-12-11 10:00:00 UTC [1] ERROR:  ${s} SQLSTATE ${s}`,
          `${T} x - - [d] "POST /rest/v1/${s} HTTP/1.1" 503 - "${s}" "${s}"`,
          `${T} level=warn msg="${s}" user=${s}`,
        ][i % 4]!,
      );
    }
    for (const service of ["auth", "db", "rest"]) {
      const out = digestLog(service, lines.join("\n"));
      assertGrammar(out);
      for (const s of secrets) expect(out).not.toContain(s);
    }
  });
});

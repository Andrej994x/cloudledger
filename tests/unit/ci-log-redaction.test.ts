import { describe, expect, it } from "vitest";
// @ts-expect-error -- plain ES module script without type declarations
import { keepLine, redactLine, redactLog } from "../../scripts/ci/redact-service-log.mjs";

/**
 * CX-C1-09: the CI failure artifact keeps only error lines of the local Supabase services, and
 * nothing credential-like. Canary values below must never survive. They carry the TEST_ONLY_
 * marker the secret scanner allows (.gitleaks.toml) and keep the shape of what they stand for.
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
};

describe("CI service log redaction (CX-C1-09)", () => {
  it("keeps only error, warning and HTTP 5xx lines", () => {
    expect(keepLine('{"level":"error","msg":"boom"}')).toBe(true);
    expect(keepLine('{"level":"info","status":500,"path":"/factors"}')).toBe(true);
    expect(keepLine("2026-12-11 10:00:00 UTC [42] ERROR:  relation does not exist")).toBe(true);
    expect(keepLine('{"level":"info","status":200,"path":"/token"}')).toBe(false);
    expect(keepLine("LOG:  checkpoint complete")).toBe(false);
  });

  it("removes every canary from realistic error lines", () => {
    const lines = [
      `{"level":"error","status":500,"msg":"verify failed","header":"Authorization: Bearer ${CANARIES.jwt}","apikey":"${CANARIES.publishable}"}`,
      `{"level":"error","msg":"login","email":"${CANARIES.email}","password":"${CANARIES.password}","code":"${CANARIES.totp}"}`,
      `ERROR: could not connect to postgresql://postgres:${CANARIES.dbPassword}@127.0.0.1:54322/postgres`,
      `level=error msg="request" url="/auth/v1/verify?token=${CANARIES.longToken}&type=signup" key=${CANARIES.secretKey}`,
      `WARNING:  token ${CANARIES.longToken} for ${CANARIES.email}`,
    ].join("\n");
    const out = redactLog(lines);
    for (const value of Object.values(CANARIES)) expect(out).not.toContain(value);
    expect(out.split("\n").filter(Boolean)).toHaveLength(5);
  });

  it("keeps what is needed to diagnose: status, path, message and ids", () => {
    const line =
      '{"level":"error","status":500,"path":"/auth/v1/factors/9b2f6c1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f/verify","msg":"Unexpected failure","request_id":"8f14e45f-ceea-467a-a866-051f7d3a0b5e"}';
    const out = redactLine(line);
    expect(out).toContain('"status":500');
    expect(out).toContain("/auth/v1/factors/9b2f6c1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f/verify");
    expect(out).toContain("Unexpected failure");
    expect(out).toContain("8f14e45f-ceea-467a-a866-051f7d3a0b5e");
  });

  it("keeps only the last lines of a long log", () => {
    const text = Array.from({ length: 10 }, (_, i) => `{"level":"error","n":${i}}`).join("\n");
    const out = redactLog(text, 3).trim().split("\n");
    expect(out).toEqual([
      '{"level":"error","n":7}',
      '{"level":"error","n":8}',
      '{"level":"error","n":9}',
    ]);
  });
});

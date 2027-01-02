import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * For the onboarding rehearsal the unmodified application and worker talk to the synthetic
 * Microsoft over HTTPS, under Microsoft's own host names, inside the isolated runner only:
 *
 * - `resolve.cjs`, preloaded into those processes, resolves the three hosts to 127.0.0.1;
 * - they trust the self-signed certificate created here, which exists only in the runner;
 * - `microsoft.ts` answers on 127.0.0.1:443 while the test runs. When it does not run, a request
 *   to Microsoft fails as before.
 *
 * The runner itself still has no route and no name resolution for them (verify-isolation.mjs).
 */
export const MICROSOFT_HOSTS = [
  "login.microsoftonline.com",
  "graph.microsoft.com",
  "management.azure.com",
];
const DIR = "/tmp/cloudledger-isolated-front";
export const KEY = join(DIR, "key.pem");
export const CERT = join(DIR, "cert.pem");

/** Environment of a process that may reach the synthetic Microsoft; empty outside the runner. */
export function frontEnv(): Record<string, string> {
  if (process.env.CLOUDLEDGER_ISOLATED !== "1") return {};
  if (!existsSync(CERT)) {
    mkdirSync(DIR, { recursive: true });
    execFileSync(
      "openssl",
      [
        ...["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2"],
        ...["-keyout", KEY, "-out", CERT, "-subj", "/CN=cloudledger-isolated"],
        ...["-addext", `subjectAltName=${MICROSOFT_HOSTS.map((h) => `DNS:${h}`).join(",")}`],
      ],
      { stdio: "ignore" },
    );
  }
  return {
    NODE_EXTRA_CA_CERTS: CERT,
    NODE_OPTIONS: `--require ${resolve(__dirname, "resolve.cjs")}`,
  };
}

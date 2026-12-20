// Inside the isolated runner: proves there is no way out before any test runs. Exits 1 on any
// violation. Checks: no default route; TCP to a documentation-only address is unreachable;
// Microsoft endpoints neither resolve nor connect; the disposable stack is reachable.
import { readFileSync } from "node:fs";
import net from "node:net";
import dns from "node:dns/promises";

const problems = [];
const evidence = {};

const routes = readFileSync("/proc/net/route", "utf8").trim().split("\n").slice(1);
evidence.defaultRoute = routes.some((l) => l.split(/\s+/)[1] === "00000000");
if (evidence.defaultRoute) problems.push("a default route exists");

evidence.tcp = await new Promise((resolve) => {
  const s = net.connect({ host: "192.0.2.1", port: 443, timeout: 3000 });
  s.on("connect", () => (s.destroy(), resolve("CONNECTED")));
  s.on("timeout", () => (s.destroy(), resolve("TIMEOUT")));
  s.on("error", (e) => resolve(e.code));
});
if (!["ENETUNREACH", "EHOSTUNREACH"].includes(evidence.tcp))
  problems.push(`TCP to 192.0.2.1 was ${evidence.tcp}, expected ENETUNREACH`);

for (const host of [
  "management.azure.com",
  "login.microsoftonline.com",
  "challenges.cloudflare.com",
]) {
  try {
    const a = await dns.lookup(host);
    evidence[host] = `RESOLVED ${a.address}`;
    problems.push(`${host} resolved`);
  } catch (e) {
    evidence[host] = e.code;
  }
}
try {
  await fetch("https://management.azure.com/", { signal: AbortSignal.timeout(3000) });
  evidence.armFetch = "RESPONDED";
  problems.push("management.azure.com answered");
} catch (e) {
  evidence.armFetch = e.cause?.code ?? e.name;
}

const env = Object.fromEntries(
  readFileSync(".test-stack/.env.test", "utf8")
    .split(/\r?\n/)
    .map((l) => /^([A-Z0-9_]+)=(.*)$/.exec(l))
    .filter(Boolean)
    .map((m) => [m[1], m[2].replace(/^"(.*)"$/, "$1")]),
);
try {
  const r = await fetch(`${env.NEXT_PUBLIC_SUPABASE_URL}/auth/v1/health`, {
    headers: { apikey: env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY },
    signal: AbortSignal.timeout(5000),
  });
  evidence.stack = r.status;
  if (!r.ok) problems.push(`disposable stack auth health ${r.status}`);
} catch (e) {
  evidence.stack = e.cause?.code ?? e.name;
  problems.push("disposable stack unreachable");
}

process.stdout.write(
  `${JSON.stringify({ isolated: problems.length === 0, evidence, problems })}\n`,
);
process.exit(problems.length ? 1 : 0);

// Inside the isolated runner only: keeps the disposable stack at the 127.0.0.1 ports its
// settings name (the disposable-database guard requires a local API and database), forwarding
// each to the service container on the internal network. Usage: node forward.mjs <project>
import net from "node:net";
import { readFileSync } from "node:fs";

const project = process.argv[2] ?? "cloudledger-test";
const env = Object.fromEntries(
  readFileSync(".test-stack/.env.test", "utf8")
    .split(/\r?\n/)
    .map((l) => /^([A-Z0-9_]+)=(.*)$/.exec(l))
    .filter(Boolean)
    .map((m) => [m[1], m[2].replace(/^"(.*)"$/, "$1")]),
);
const port = (u) => Number(new URL(u).port);
const routes = [
  [port(env.NEXT_PUBLIC_SUPABASE_URL), `supabase_kong_${project}`, 8000],
  [port(env.SUPABASE_DB_URL), `supabase_db_${project}`, 5432],
  [port(env.MAILPIT_URL), `supabase_inbucket_${project}`, 8025],
];
for (const [local, host, remote] of routes) {
  net
    .createServer((c) => {
      const s = net.connect(remote, host);
      c.pipe(s).pipe(c);
      s.on("error", () => c.destroy());
      c.on("error", () => s.destroy());
    })
    .listen(local, "127.0.0.1", () =>
      process.stdout.write(`forward 127.0.0.1:${local} -> ${host}:${remote}\n`),
    );
}

// Preloaded into the application and the worker of the onboarding rehearsal (front/tls.ts), in
// the isolated runner only: Microsoft's three hosts are looked up as 127.0.0.1, where the
// synthetic Microsoft listens while the test runs. Every other name is looked up as usual.
// eslint-disable-next-line @typescript-eslint/no-require-imports -- preloaded with --require
const dns = require("node:dns");

if (process.env.CLOUDLEDGER_ISOLATED !== "1")
  throw new Error("front/resolve.cjs belongs to the isolated fixture");

const HOSTS = new Set(["login.microsoftonline.com", "graph.microsoft.com", "management.azure.com"]);
const lookup = dns.lookup;
dns.lookup = function (hostname, options, callback) {
  const done = typeof options === "function" ? options : callback;
  if (!HOSTS.has(hostname)) return lookup.call(dns, hostname, options, callback);
  const all = typeof options === "object" && options !== null && options.all;
  process.nextTick(() =>
    all ? done(null, [{ address: "127.0.0.1", family: 4 }]) : done(null, "127.0.0.1", 4),
  );
  return {};
};

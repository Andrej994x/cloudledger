import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * `next build` inlines NEXT_PUBLIC_SUPABASE_URL into the application, so a production build
 * talks to the stack it was built against, whatever the environment of `next start` says. The
 * E2E run must exercise a build made for the disposable stack it checks (CX-VREM-E2E): a build
 * made with the developer settings would sign in and write against the developer database.
 */
export function buildTargetProblem(inlined: readonly string[], expected: string | undefined) {
  if (!expected) return "NEXT_PUBLIC_SUPABASE_URL is not set.";
  if (inlined.length === 0)
    return "No Supabase URL was found in the build (.next); build the application first.";
  const other = [...new Set(inlined)].filter((u) => u !== expected);
  return other.length
    ? `The build talks to ${other.join(", ")}, not the disposable stack ${expected}. Rebuild with the test stack's settings (node scripts/test-stack.mjs run pnpm build).`
    : null;
}

/** Every Supabase URL inlined into the build's client and server bundles. */
export function inlinedSupabaseUrls(dir = ".next"): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const path = join(d, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name.endsWith(".js"))
        for (const m of readFileSync(path, "utf8").matchAll(/supabaseUrl:"([^"]*)"/g))
          out.push(m[1]!);
    }
  };
  for (const sub of ["static", "server"]) {
    try {
      walk(join(dir, sub));
    } catch {
      // A missing directory leaves the list short; an empty list is refused.
    }
  }
  return out;
}

/**
 * Writes the branded Supabase Auth email templates to `supabase/templates/` from
 * `src/lib/email/auth-templates.ts`, using the expiry and email-change settings in
 * `supabase/config.toml`.
 *
 *   pnpm email:templates          regenerate the files
 *   pnpm email:templates --check  exit 1 if a committed file is out of date
 *
 * After regenerating, restart the local stack (`pnpm db:stop && pnpm db:start`, data is kept)
 * so Supabase Auth reads the new files. Hosted projects: see docs/EMAIL.md.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  AUTH_TEMPLATES,
  readAuthEmailSettings,
  renderAuthTemplate,
} from "../src/lib/email/auth-templates";

const root = path.resolve(__dirname, "..");
const dir = path.join(root, "supabase", "templates");
const check = process.argv.includes("--check");

async function main() {
  const settings = readAuthEmailSettings(
    await readFile(path.join(root, "supabase", "config.toml"), "utf8"),
  );
  await mkdir(dir, { recursive: true });
  const stale: string[] = [];
  for (const t of AUTH_TEMPLATES) {
    const file = path.join(dir, t.file);
    const html = renderAuthTemplate(t, settings);
    const current = await readFile(file, "utf8").catch(() => null);
    if (current === html) continue;
    if (check) stale.push(t.file);
    else {
      await writeFile(file, html, "utf8");
      console.info(`wrote supabase/templates/${t.file}`);
    }
  }
  if (stale.length) {
    console.error(`Out of date: ${stale.join(", ")}. Run pnpm email:templates.`);
    process.exit(1);
  }
  if (check) console.info(`${AUTH_TEMPLATES.length} templates up to date.`);
}

void main();

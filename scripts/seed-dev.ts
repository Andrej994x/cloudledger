/**
 * Local development seed: creates (or reuses) a confirmed development account and gives it a
 * synthetic demo workspace. LOCAL ONLY — refuses to run against a non-local Supabase URL.
 *
 *   DEV_USER_EMAIL=... DEV_USER_PASSWORD=... pnpm seed:dev
 *
 * The password is read from the environment and never printed.
 */
import { createClient } from "@supabase/supabase-js";
import { generateDemoDataset } from "@/lib/demo";
import { buildDemoSeedRows, insertDemoSeed } from "@/lib/demo/seed";
import { supabasePublicEnv } from "@/lib/env/public";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Database } from "@/types/database";

const DEMO_NAME = "Atlas Cloud Partners (Demo)";

async function main() {
  const env = supabasePublicEnv();
  const host = new URL(env.supabaseUrl).hostname;
  if (!["127.0.0.1", "localhost", "[::1]"].includes(host))
    throw new Error("seed-dev only runs against a local Supabase instance.");
  const email = process.env.DEV_USER_EMAIL;
  const password = process.env.DEV_USER_PASSWORD;
  if (!email || !password)
    throw new Error("Set DEV_USER_EMAIL and DEV_USER_PASSWORD in .env.local.");

  const admin = createAdminClient();
  const created = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: "Development Owner" },
  });
  if (created.error && !/already/i.test(created.error.message))
    throw new Error(`Creating the development user failed: ${created.error.message}`);
  console.log(created.error ? `Reusing ${email}.` : `Created ${email}.`);

  // Create the organization as the user so ownership, roles and limits apply normally.
  const user = createClient<Database>(env.supabaseUrl, env.supabasePublishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  // The local stack verifies CAPTCHA with Cloudflare's always-pass test secret, which accepts
  // Cloudflare's published dummy token (supabase/config.toml [auth.captcha]).
  const signIn = await user.auth.signInWithPassword({
    email,
    password,
    options: { captchaToken: "XXXX.DUMMY.TOKEN.XXXX" },
  });
  if (signIn.error || !signIn.data.user)
    throw new Error("Signing in as the development user failed.");
  const userId = signIn.data.user.id;

  const { data: existing } = await admin
    .from("organization_members")
    .select("organization_id, organizations!inner(is_demo)")
    .eq("user_id", userId)
    .eq("organizations.is_demo", true)
    .maybeSingle();
  if (existing) {
    console.log("A demo workspace already exists for this user; nothing to do.");
    return;
  }

  const { data: orgId, error } = await user.rpc("create_organization", {
    p_name: DEMO_NAME,
    p_type: "msp",
    p_is_demo: true,
  });
  if (error || !orgId) throw new Error(`Creating the workspace failed: ${error?.message}`);
  const { data: environments } = await admin
    .from("environments")
    .select("id, name")
    .eq("organization_id", orgId);
  const rows = buildDemoSeedRows(generateDemoDataset(new Date()), {
    organizationId: orgId,
    ownerId: userId,
    environments: environments ?? [],
  });
  await insertDemoSeed(admin, rows, orgId, userId);
  console.log(`Seeded demo workspace ${orgId}. Sign in at http://localhost:3000/login.`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});

"use client";

import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabasePublicEnv } from "@/lib/env/public";
import { sessionCookieOptions } from "@/lib/supabase/cookies";
import type { Database } from "@/types/database";

export type BrowserSupabase = SupabaseClient<Database>;

let client: BrowserSupabase | null = null;

/** User-scoped browser client (publishable key + the user's session; RLS applies). */
export function createClient(): BrowserSupabase {
  if (client) return client;
  const env = supabasePublicEnv();
  client = createBrowserClient<Database>(env.supabaseUrl, env.supabasePublishableKey, {
    cookieOptions: sessionCookieOptions(),
  });
  return client;
}

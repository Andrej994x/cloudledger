import "server-only";
import { createServerClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { supabasePublicEnv } from "@/lib/env/public";
import { sessionCookieOptions } from "@/lib/supabase/cookies";
import type { Database } from "@/types/database";

export type ServerSupabase = SupabaseClient<Database>;

/**
 * User-scoped server client for Server Components, Server Functions and Route Handlers.
 * Uses the publishable key and the caller's session cookies, so RLS applies. Create one per
 * request.
 */
export async function createClient(): Promise<ServerSupabase> {
  const cookieStore = await cookies();
  const env = supabasePublicEnv();
  return createServerClient<Database>(env.supabaseUrl, env.supabasePublishableKey, {
    cookieOptions: sessionCookieOptions(),
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet)
            cookieStore.set(name, value, options);
        } catch {
          // Called from a Server Component: cookies are read-only there. The proxy refreshes
          // the session on the next request.
        }
      },
    },
  });
}

/** Verified identity of the caller (JWT signature checked), or null. */
export async function getAuthenticatedUser(
  supabase: ServerSupabase,
): Promise<{ id: string; email: string | null } | null> {
  const { data, error } = await supabase.auth.getClaims();
  if (error || !data?.claims?.sub) return null;
  return { id: data.claims.sub, email: (data.claims.email as string | undefined) ?? null };
}

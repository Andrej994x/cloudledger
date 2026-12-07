import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { isSupabaseConfigured, supabasePublicEnv } from "@/lib/env/public";
import type { Database } from "@/types/database";

type CookieToSet = {
  name: string;
  value: string;
  options?: Parameters<NextResponse["cookies"]["set"]>[2];
};

/**
 * Refreshes the Supabase session cookies for the request and returns the verified user id
 * (or null). Must run on every request that renders authenticated content.
 *
 * `withSession(res)` copies the refreshed cookies (and the cache headers Supabase requires
 * with them) onto a response the caller builds itself, such as a redirect. A refresh rotates
 * the refresh token, so a response without the new cookies would leave the browser holding a
 * spent token (O-02).
 */
export async function updateSession(request: NextRequest): Promise<{
  response: NextResponse;
  userId: string | null;
  withSession: <R extends NextResponse>(res: R) => R;
}> {
  let response = NextResponse.next({ request });
  let refreshed: CookieToSet[] = [];
  let refreshHeaders: Record<string, string> = {};
  const withSession = <R extends NextResponse>(res: R): R => {
    for (const { name, value, options } of refreshed) res.cookies.set(name, value, options);
    for (const [key, value] of Object.entries(refreshHeaders)) res.headers.set(key, value);
    return res;
  };
  if (!isSupabaseConfigured()) return { response, userId: null, withSession };
  const env = supabasePublicEnv();
  const supabase = createServerClient<Database>(env.supabaseUrl, env.supabasePublishableKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, headers) {
        for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
        refreshed = cookiesToSet;
        refreshHeaders = { ...(headers ?? {}) };
        response = withSession(NextResponse.next({ request }));
      },
    },
  });
  // getClaims() validates the JWT signature; never trust getSession() on the server.
  const { data } = await supabase.auth.getClaims();
  return { response, userId: data?.claims?.sub ?? null, withSession };
}

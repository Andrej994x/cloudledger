import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { isSessionEnded } from "@/lib/supabase/session-ended";
import { ACTIVE_ORG_COOKIE } from "@/server/workspace";

/**
 * A token's signature stays valid until it expires, but the database rejects it once its
 * session has ended (`session_ended`). Pages that see that error send the visitor here: the
 * stale cookies are cleared and the visitor signs in again. A session that is still active is
 * left alone, so a link to this route cannot sign anyone out.
 */
export async function GET(request: NextRequest) {
  const supabase = await createClient();
  const { error } = await supabase.from("profiles").select("id").limit(1);
  const target = new URL("/app", request.url);
  if (isSessionEnded(error)) {
    // Supabase Auth answers 403 for a deleted user; the local session is removed regardless.
    await supabase.auth.signOut({ scope: "local" });
    target.pathname = "/login";
    target.searchParams.set("error", "session_ended");
  }
  const response = NextResponse.redirect(target, { status: 303 });
  if (isSessionEnded(error)) response.cookies.delete(ACTIVE_ORG_COOKIE);
  return response;
}

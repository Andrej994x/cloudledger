import "server-only";
import type { ServerSupabase } from "@/lib/supabase/server";

export interface LiveSession {
  sessionId: string;
  /** The assurance level stored for the session (not the token's claim). */
  aal: "aal1" | "aal2";
}

/**
 * The caller's session as the database sees it right now (`public.current_session`, a
 * user-scoped call, so the Data API's pre-request check also applies): null when it has ended,
 * was signed out, is older than the maximum session age, or cannot be confirmed. Server code
 * calls this before any secret-key work done for the user (A06-001, A06-003), and passes the
 * session id on so the database re-checks it atomically. Never treat an error as live.
 */
export async function getLiveSession(supabase: ServerSupabase): Promise<LiveSession | null> {
  try {
    const { data, error } = await supabase.rpc("current_session").maybeSingle();
    if (error || !data?.session_id) return null;
    return { sessionId: data.session_id, aal: data.aal === "aal2" ? "aal2" : "aal1" };
  } catch {
    return null;
  }
}

import "server-only";
import { redirect } from "next/navigation";
import { createClient, getAuthenticatedUser } from "@/lib/supabase/server";

/**
 * Checks shared by the Server Functions of Azure and Microsoft Graph connections. Kept out of
 * `"use server"` files, so none of them is callable from a browser.
 */

export type UserDb = Awaited<ReturnType<typeof createClient>>;

export async function authed(next: string) {
  const supabase = await createClient();
  const user = await getAuthenticatedUser(supabase);
  if (!user) redirect(`/login?next=${encodeURIComponent(next)}`);
  return { supabase, user };
}

/** One limit for both providers: 15 credential checks per user and hour. */
export async function rateLimited(supabase: UserDb) {
  const { data } = await supabase.rpc("check_rate_limit", {
    p_action: "connections.validate",
    p_limit: 15,
    p_window_seconds: 3600,
  });
  return data !== true;
}

export const RATE_LIMITED_RESULT = {
  ok: false as const,
  error: "Too many connection attempts. Try again in an hour.",
};

/** The connection, if the caller may manage it. The database decides both questions. */
export async function manageable(supabase: UserDb, connectionId: string) {
  const { data } = await supabase.rpc("can_manage_connection", { p_connection_id: connectionId });
  if (data !== true) return null;
  const { data: conn } = await supabase
    .from("cloud_connections")
    .select(
      "id, organization_id, client_id, provider, auth_method, external_tenant_id, application_id, permission_check",
    )
    .eq("id", connectionId)
    .maybeSingle();
  return conn;
}

/** The database's code for "one application for both Azure and Microsoft Graph". */
export const SAME_APPLICATION_CODE = "CLG01";
export const SAME_APPLICATION_ERROR =
  "This application is already used for the other Microsoft connection of this tenant. Azure and Microsoft Graph need two separate applications, so that neither can open what the other reads.";

export async function queueInitialSync(supabase: UserDb, connectionId: string) {
  const { error } = await supabase.rpc("request_sync", {
    p_connection_id: connectionId,
    p_kind: "full",
  });
  return !error;
}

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
      "id, organization_id, client_id, provider, auth_method, external_tenant_id, application_id, permission_check, credential_updated_at",
    )
    .eq("id", connectionId)
    .maybeSingle();
  return conn;
}

/**
 * The database's code for one application used for both Azure and Microsoft Graph without that
 * having been chosen, or by two clients. The text names no client: the caller may not see it.
 */
export const SAME_APPLICATION_CODE = "CLG01";
export const SAME_APPLICATION_ERROR =
  // States the rule, not that another connection exists: the person may not see every client.
  "This application cannot be connected here. In one organization, an application serves Azure and Microsoft Graph for one client only, through Add connection, One App Registration. Use a separate application, or ask an owner or administrator who sees every client.";

/** The database's code for the two connections of one application having changed meanwhile. */
export const SHARED_CREDENTIAL_CODE = "CLG02";
export const SHARED_CREDENTIAL_ERROR =
  "This application serves both Azure and Microsoft Graph for this client, and one of the two connections changed meanwhile. Nothing was changed. Reload the page and try again.";

/** `validate` reads only the list of subscriptions of an Azure connection. */
export async function queueSync(
  supabase: UserDb,
  connectionId: string,
  kind: "full" | "validate" = "full",
) {
  const { error } = await supabase.rpc("request_sync", {
    p_connection_id: connectionId,
    p_kind: kind,
  });
  return !error;
}

import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import "./env";

/**
 * Test users for the authenticated E2E flows. They are created through the LOCAL Supabase
 * admin API with a confirmed email, so no inbox is needed. Never point this at a hosted project.
 */

export const E2E_PASSWORD = "E2E_only_Passw0rd";

function admin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) throw new Error("Start local Supabase and create .env.local first.");
  const host = new URL(url).hostname;
  if (host !== "127.0.0.1" && host !== "localhost") {
    throw new Error(`Refusing to create E2E users on non-local Supabase (${host}).`);
  }
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

export async function createConfirmedUser(label: string) {
  const email = `e2e-${label}-${randomUUID().slice(0, 8)}@cloudledger.test`;
  const { error } = await admin().auth.admin.createUser({
    email,
    password: E2E_PASSWORD,
    email_confirm: true,
    user_metadata: { full_name: `E2E ${label}` },
  });
  if (error) throw error;
  return { email, password: E2E_PASSWORD };
}

/** A confirmed user who owns a fresh (empty) organization, created through the user's own session. */
export async function createUserWithOrganization(label: string) {
  const user = await createConfirmedUser(label);
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!key) throw new Error("Start local Supabase and create .env.local first.");
  const client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error: signInError } = await client.auth.signInWithPassword(user);
  if (signInError) throw signInError;
  const { data: organizationId, error } = await client.rpc("create_organization", {
    p_name: `E2E ${label}`,
    p_type: "msp",
    p_is_demo: false,
  });
  if (error) throw error;
  return { ...user, organizationId: organizationId as string };
}

/** Audit events of one organization (read with the local admin API). */
export async function auditEvents(organizationId: string, action: string) {
  const { data, error } = await admin()
    .from("audit_logs")
    .select("action, metadata, actor_id")
    .eq("organization_id", organizationId)
    .eq("action", action);
  if (error) throw error;
  return data ?? [];
}

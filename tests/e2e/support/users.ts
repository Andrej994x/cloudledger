import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { totpCode } from "../../support/totp";
import "./env";
import { TERMS_VERSION } from "../../../src/lib/legal";
import { captcha } from "../../support/captcha";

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

/**
 * Sets up an authenticator app (TOTP) for the user through their own session, as they would
 * on /mfa, and returns its secret so tests can type codes. Members of organizations with real
 * data must have one (migration 20261212000100_mfa_session_security).
 */
export async function enrollAuthenticator(email: string, password: string): Promise<string> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;
  const client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error: signInError } = await client.auth.signInWithPassword({
    email,
    password,
    options: captcha,
  });
  if (signInError) throw signInError;
  const { data, error } = await client.auth.mfa.enroll({
    factorType: "totp",
    friendlyName: "E2E phone",
  });
  if (error || !data) throw error ?? new Error("enroll failed");
  const verified = await client.auth.mfa.challengeAndVerify({
    factorId: data.id,
    code: totpCode(data.totp.secret),
  });
  if (verified.error) throw verified.error;
  await client.auth.signOut({ scope: "local" });
  return data.totp.secret;
}

/**
 * A confirmed user. By default the sign-up asserted the current Terms version (as the sign-up
 * form does once the box is ticked); `{ terms: false }` leaves a user who has not accepted them.
 */
export async function createConfirmedUser(label: string, opts: { terms?: boolean } = {}) {
  const email = `e2e-${label}-${randomUUID().slice(0, 8)}@cloudledger.test`;
  const { data, error } = await admin().auth.admin.createUser({
    email,
    password: E2E_PASSWORD,
    email_confirm: true,
    user_metadata: {
      full_name: `E2E ${label}`,
      ...(opts.terms === false ? {} : { terms_version: TERMS_VERSION }),
    },
  });
  if (error) throw error;
  return { email, password: E2E_PASSWORD, id: data.user.id };
}

/** A confirmed user who owns a fresh (empty) organization, created through the user's own session. */
export async function createUserWithOrganization(
  label: string,
  organizationName = `E2E ${label}`,
  opts: { demo?: boolean; mfa?: boolean } = {},
) {
  const user = await createConfirmedUser(label);
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!key) throw new Error("Start local Supabase and create .env.local first.");
  const client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error: signInError } = await client.auth.signInWithPassword({
    email: user.email,
    password: user.password,
    options: captcha,
  });
  if (signInError) throw signInError;
  const { data: organizationId, error } = await client.rpc("create_organization", {
    p_name: organizationName,
    p_type: "msp",
    p_is_demo: !!opts.demo,
  });
  if (error) throw error;
  // A demo workspace needs no MFA; a real organization does (`mfa: false` leaves the setup to
  // the test, as on a first sign-in).
  const totpSecret =
    opts.demo || opts.mfa === false ? null : await enrollAuthenticator(user.email, user.password);
  return { ...user, organizationId: organizationId as string, totpSecret };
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

/** A client of the organization (created with the local admin API). */
export async function createOrganizationClient(organizationId: string, name: string) {
  const { data, error } = await admin()
    .from("clients")
    .insert({ organization_id: organizationId, name })
    .select("id")
    .single();
  if (error) throw error;
  return data.id as string;
}

type Role = "owner" | "admin" | "cloud_engineer" | "finance" | "security_analyst" | "viewer";

/**
 * A confirmed user added to an existing organization with one role. With `clientIds` the
 * member is restricted to those clients only.
 */
export async function createOrganizationMember(
  organizationId: string,
  label: string,
  role: Role,
  clientIds?: string[],
) {
  const user = await createConfirmedUser(label);
  const userId = user.id;
  const db = admin();
  const { error } = await db.from("organization_members").insert({
    organization_id: organizationId,
    user_id: userId,
    role,
    client_access: clientIds ? "restricted" : "all",
  });
  if (error) throw error;
  for (const clientId of clientIds ?? []) {
    const { error: e } = await db
      .from("client_members")
      .insert({ organization_id: organizationId, client_id: clientId, user_id: userId });
    if (e) throw e;
  }
  return { ...user, totpSecret: await enrollAuthenticator(user.email, user.password) };
}

/**
 * A synthetic-free Azure connection row with the given capability statuses, inserted directly:
 * no credential, no synchronization job and no worker (C1-13 freshness at read time).
 */
export async function createConnectionWithCapabilities(
  organizationId: string,
  clientId: string,
  displayName: string,
  capabilities: Record<string, unknown>,
) {
  const { data, error } = await admin()
    .from("cloud_connections")
    .insert({
      organization_id: organizationId,
      client_id: clientId,
      provider: "azure",
      display_name: displayName,
      auth_method: "service_principal",
      external_tenant_id: randomUUID(),
      application_id: randomUUID(),
      status: "active",
      capabilities: capabilities as never,
    })
    .select("id")
    .single();
  if (error) throw error;
  return data.id as string;
}

/**
 * A synthetic subscription of a connection and one resource in it (local admin API), for
 * surfaces that need an estate without any provider read (CBD-31).
 */
export async function createSubscriptionWithResource(
  organizationId: string,
  clientId: string,
  connectionId: string,
  opts: {
    state?: string | null;
    costCompleteAt?: string | null;
    costHistoryFrom?: string | null;
  } = {},
) {
  const db = admin();
  const sub = await db
    .from("cloud_subscriptions")
    .insert({
      organization_id: organizationId,
      client_id: clientId,
      connection_id: connectionId,
      provider: "azure",
      external_id: randomUUID(),
      display_name: "Synthetic subscription",
      state: opts.state ?? "Enabled",
      cost_complete_at: opts.costCompleteAt ?? null,
      cost_history_from: opts.costHistoryFrom ?? null,
    })
    .select("id")
    .single();
  if (sub.error) throw sub.error;
  const res = await db
    .from("resources")
    .insert({
      organization_id: organizationId,
      client_id: clientId,
      connection_id: connectionId,
      subscription_id: sub.data.id,
      provider: "azure",
      external_id: `/subscriptions/${randomUUID()}/resourceGroups/rg-synthetic/providers/Microsoft.Web/sites/app-${randomUUID().slice(0, 6)}`,
      name: "synthetic-app",
      provider_type: "microsoft.web/sites",
      category: "app_hosting",
      region: "westeurope",
      resource_group: "rg-synthetic",
    })
    .select("id")
    .single();
  if (res.error) throw res.error;
  return { subscriptionId: sub.data.id as string, resourceId: res.data.id as string };
}

/** Rows of `reports` of one organization (local admin API). */
export async function reportRows(organizationId: string) {
  const { data, error } = await admin()
    .from("reports")
    .select("format")
    .eq("organization_id", organizationId);
  if (error) throw error;
  return data ?? [];
}

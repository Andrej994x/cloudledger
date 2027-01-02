import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createHash, randomUUID } from "node:crypto";
import postgres from "postgres";
import { TERMS_VERSION } from "@/lib/legal";
import type { Database } from "@/types/database";
import { captcha } from "../support/captcha";
import { totpCode } from "../support/totp";

export type Db = SupabaseClient<Database>;

const url = () => {
  const value = required("NEXT_PUBLIC_SUPABASE_URL");
  // These tests create users and organizations: never run them against a hosted project.
  const host = new URL(value).hostname;
  if (host !== "127.0.0.1" && host !== "localhost") {
    throw new Error(`Refusing to run integration tests against non-local Supabase (${host}).`);
  }
  return value;
};
const publishableKey = () => required("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY");
const secretKey = () => required("SUPABASE_SECRET_KEY");

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}. Start local Supabase and create .env.local.`);
  return value;
}

const noSession = { auth: { persistSession: false, autoRefreshToken: false } } as const;

/**
 * Direct Postgres connection to the LOCAL test database, for tests that must interleave two
 * open transactions (lock and race regressions). Never used to assert authorization.
 */
export function rawDb(): postgres.Sql {
  const value = required("SUPABASE_DB_URL");
  const host = new URL(value).hostname;
  if (host !== "127.0.0.1" && host !== "localhost") {
    throw new Error(`Refusing to connect to a non-local database (${host}).`);
  }
  return postgres(value, { max: 4, onnotice: () => {} });
}

/**
 * Stores a placeholder encrypted credential for a fixture connection (the private schema is
 * not exposed through the Data API, so this goes through the direct connection).
 */
export async function storeFixtureCredential(orgId: string, connectionId: string) {
  const sql = rawDb();
  try {
    await sql`insert into private.cloud_credentials
                (connection_id, organization_id, key_version, iv, auth_tag, ciphertext)
              values (${connectionId}, ${orgId}, 1, 'Zml4dHVyZS1pdg==', 'Zml4dHVyZS10YWc=',
                      'Zml4dHVyZS1jaXBoZXJ0ZXh0')`;
  } finally {
    await sql.end();
  }
}

/** Privileged client — used ONLY to arrange fixtures, never to assert authorization. */
export function admin(): Db {
  return createClient<Database>(url(), secretKey(), noSession);
}

/**
 * Privileged client carrying a sync-job lease, as the worker builds it for one claimed job
 * (mirrors `createSyncLeaseClient` in src/lib/supabase/admin.ts).
 */
export function leaseClient(lease: string, fetchImpl?: typeof fetch): Db {
  return createClient<Database>(url(), secretKey(), {
    ...noSession,
    global: {
      headers: { "x-cloudledger-lease": lease },
      ...(fetchImpl ? { fetch: fetchImpl } : {}),
    },
  });
}

export function anon(): Db {
  return createClient<Database>(url(), publishableKey(), noSession);
}

export const TEST_PASSWORD = "TEST_ONLY_Passw0rd!x";

export interface TestUser {
  id: string;
  email: string;
  /** Signed in with the password and, unless created with `{ mfa: false }`, a TOTP code (aal2). */
  client: Db;
  /** The user's authenticator (TOTP factor); null for `{ mfa: false }` users. */
  totp: { factorId: string; secret: string } | null;
}

/**
 * Enrolls a TOTP factor for a signed-in client and verifies it, as a user does with an
 * authenticator app: the client then holds an aal2 session.
 */
export async function enrollTotp(client: Db, friendlyName = "Test authenticator") {
  const { data, error } = await client.auth.mfa.enroll({ factorType: "totp", friendlyName });
  if (error || !data) throw error ?? new Error("enroll failed");
  const totp = { factorId: data.id, secret: data.totp.secret };
  await verifyTotp(client, totp);
  return totp;
}

/**
 * Verifies a fresh code (challenge + verify): an aal2 session with a new `totp` timestamp,
 * which is what step-up authentication asks for.
 */
export async function verifyTotp(client: Db, totp: { factorId: string; secret: string }) {
  const { error } = await client.auth.mfa.challengeAndVerify({
    factorId: totp.factorId,
    code: totpCode(totp.secret),
  });
  if (error) throw error;
}

/** A second, password-only session (aal1) of an existing user. */
export async function signInAal1(user: { email: string }): Promise<Db> {
  const client = createClient<Database>(url(), publishableKey(), noSession);
  const { error } = await client.auth.signInWithPassword({
    email: user.email,
    password: TEST_PASSWORD,
    options: captcha,
  });
  if (error) throw error;
  return client;
}

/**
 * A confirmed user signed in with the password. Members of organizations with real data must
 * use two-step verification (migration 20261212000100), so by default the user also sets up a
 * TOTP authenticator and verifies it; `{ mfa: false }` keeps a password-only (aal1) session.
 * The user has accepted the current Terms unless `{ terms: false }`.
 */
/** The Auth session id inside a client's current access token. */
export async function sessionIdOf(client: Db): Promise<string> {
  const { data } = await client.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error("no session");
  const claims = JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString());
  return claims.session_id as string;
}

const sessions = new Map<string, string>();
/**
 * The session a test user signed in with (`createTestUser`). The consent steps that run with the
 * secret key are bound to the user's live session, as the routes pass it (A06-001).
 */
export function sessionOf(userId: string): string {
  const id = sessions.get(userId);
  if (!id) throw new Error(`no recorded session for ${userId}`);
  return id;
}

export async function createTestUser(
  label: string,
  opts: { mfa?: boolean; terms?: boolean } = {},
): Promise<TestUser> {
  const email = `${label}-${randomUUID().slice(0, 8)}@cloudledger.test`;
  const { data, error } = await admin().auth.admin.createUser({
    email,
    password: TEST_PASSWORD,
    email_confirm: true,
    user_metadata: { full_name: label },
  });
  if (error || !data.user) throw error ?? new Error("createUser failed");
  const client = createClient<Database>(url(), publishableKey(), noSession);
  const { error: signInError } = await client.auth.signInWithPassword({
    email,
    password: TEST_PASSWORD,
    options: captcha,
  });
  if (signInError) throw signInError;
  // The synthetic user accepts the current Terms through the acceptance RPC, as on
  // /accept-terms; `{ terms: false }` leaves a user who has not accepted them (OD-03).
  if (opts.terms !== false) {
    const { error: termsError } = await client.rpc("accept_terms", { p_version: TERMS_VERSION });
    if (termsError) throw termsError;
  }
  const totp = opts.mfa === false ? null : await enrollTotp(client);
  sessions.set(data.user.id, await sessionIdOf(client));
  return { id: data.user.id, email, client, totp };
}

export async function createOrg(owner: TestUser, name: string, isDemo = false): Promise<string> {
  const { data, error } = await owner.client.rpc("create_organization", {
    p_name: name,
    p_type: "msp",
    p_is_demo: isDemo,
  });
  if (error) throw error;
  return data as string;
}

export async function addMember(
  orgId: string,
  user: TestUser,
  role: Database["public"]["Tables"]["organization_members"]["Row"]["role"],
  clientAccess: "all" | "restricted" = "all",
  clientIds: string[] = [],
) {
  const db = admin();
  const { error } = await db
    .from("organization_members")
    .insert({ organization_id: orgId, user_id: user.id, role, client_access: clientAccess });
  if (error) throw error;
  for (const clientId of clientIds) {
    const { error: e } = await db
      .from("client_members")
      .insert({ organization_id: orgId, client_id: clientId, user_id: user.id });
    if (e) throw e;
  }
}

export interface EstateFixture {
  clientId: string;
  connectionId: string;
  subscriptionId: string;
  resourceId: string;
  findingId: string;
  recommendationId: string;
  projectId: string;
}

/** Arranges a minimal, fully linked estate for one client using the privileged client. */
export async function seedEstate(
  orgId: string,
  clientName: string,
  synthetic = false,
): Promise<EstateFixture> {
  const db = admin();
  const one = async <R extends { data: unknown; error: unknown }>(
    p: PromiseLike<R>,
  ): Promise<NonNullable<R["data"]>> => {
    const { data, error } = await p;
    if (error) throw error;
    if (data == null) throw new Error("Expected a row");
    return data as NonNullable<R["data"]>;
  };
  const client = await one(
    db.from("clients").insert({ organization_id: orgId, name: clientName }).select("id").single(),
  );
  const connection = await one(
    db
      .from("cloud_connections")
      .insert({
        organization_id: orgId,
        client_id: client.id,
        provider: "azure",
        display_name: `${clientName} Azure`,
        auth_method: synthetic ? "synthetic" : "service_principal",
        // The column is not there yet when an upgrade test seeds the earlier database.
        ...(process.env.UPGRADE_PHASE === "seed" ? {} : { new_subscriptions: "include" }),
        is_synthetic: synthetic,
        external_tenant_id: randomUUID(),
        application_id: randomUUID(),
        status: "active",
      })
      .select("id")
      .single(),
  );
  // A real service-principal connection always has its encrypted credential (both are
  // written in one transaction by create_service_principal_connection), so the fixture does
  // too. The envelope is never decrypted by these tests.
  if (!synthetic) await storeFixtureCredential(orgId, connection.id);
  const subscription = await one(
    db
      .from("cloud_subscriptions")
      .insert({
        organization_id: orgId,
        client_id: client.id,
        connection_id: connection.id,
        provider: "azure",
        external_id: randomUUID(),
        display_name: `${clientName} Production`,
      })
      .select("id")
      .single(),
  );
  const project = await one(
    db
      .from("projects")
      .insert({ organization_id: orgId, client_id: client.id, name: `${clientName} Web` })
      .select("id")
      .single(),
  );
  const resource = await one(
    db
      .from("resources")
      .insert({
        organization_id: orgId,
        client_id: client.id,
        connection_id: connection.id,
        subscription_id: subscription.id,
        provider: "azure",
        external_id: `/subscriptions/x/resourceGroups/rg/providers/Microsoft.Web/sites/${randomUUID()}`,
        name: "app-web",
        provider_type: "microsoft.web/sites",
        category: "app_hosting",
        region: "westeurope",
        resource_group: "rg",
      })
      .select("id, external_id")
      .single(),
  );
  const costInsert = await db.from("cost_records").insert({
    organization_id: orgId,
    client_id: client.id,
    subscription_id: subscription.id,
    resource_id: resource.id,
    usage_date: new Date().toISOString().slice(0, 10),
    service_name: "Azure App Service",
    cost: 42.5,
    currency: "EUR",
    dedupe_key: randomUUID(),
  });
  if (costInsert.error) throw costInsert.error;
  const finding = await one(
    db
      .from("security_findings")
      .insert({
        organization_id: orgId,
        client_id: client.id,
        subscription_id: subscription.id,
        resource_id: resource.id,
        rule_id: "defender.https-only",
        source: "defender",
        external_id: `${resource.external_id}/providers/Microsoft.Security/assessments/https-only`,
        provider_identity:
          `${resource.external_id}/providers/microsoft.security/assessments/https-only`.toLowerCase(),
        provider_status: "Unhealthy",
        provider_status_at: new Date().toISOString(),
        dedupe_key:
          `defender:${resource.external_id}/providers/microsoft.security/assessments/https-only`.toLowerCase(),
        title: "App Service apps should only be accessible over HTTPS",
        severity: "high",
        description: "Microsoft Defender for Cloud reports the app accepts plain HTTP traffic.",
      })
      .select("id")
      .single(),
  );
  const recommendation = await one(
    db
      .from("recommendations")
      .insert({
        organization_id: orgId,
        client_id: client.id,
        resource_id: resource.id,
        // An Azure Advisor record (V1 product contract): CloudLedger rules can no longer be
        // written as current.
        rule_id: "advisor.cost",
        category: "cost",
        priority: "medium",
        title: "Review idle plan",
        explanation: "Low utilization.",
        recommended_action: "Downsize the plan.",
        sources: ["advisor"],
        external_id: `${resource.external_id}/providers/Microsoft.Advisor/recommendations/r1`,
        provider_identity:
          `${resource.external_id}/providers/microsoft.advisor/recommendations/r1`.toLowerCase(),
        provider_status: "New",
        dedupe_key:
          `advisor:${resource.external_id}/providers/microsoft.advisor/recommendations/r1`.toLowerCase(),
      })
      .select("id")
      .single(),
  );
  return {
    clientId: client.id,
    connectionId: connection.id,
    subscriptionId: subscription.id,
    resourceId: resource.id,
    findingId: finding.id,
    recommendationId: recommendation.id,
    projectId: project.id,
  };
}

const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");

/**
 * Drives the server side of the F-155 consent protocol as the routes do: opens the one-time
 * transaction for `actor` and, optionally, records a verified identity. Returns the raw
 * states (the routes keep them in the browser cookie; the database only stores hashes).
 */
export async function consentTransaction(
  connectionId: string,
  actor: string,
  verified?: { tenantId: string; subscriptions: string[]; subject?: string },
) {
  const db = admin();
  const signInState = randomUUID() + randomUUID();
  const nonce = randomUUID();
  const begun = await db.rpc("azure_consent_begin", {
    p_connection_id: connectionId,
    p_actor: actor,
    p_session_id: sessionOf(actor),
    p_state_hash: sha256(signInState),
    p_nonce_hash: sha256(nonce),
  });
  if (begun.error) throw begun.error;
  if (!verified) return { signInState, nonce, consentState: null };
  const consentState = randomUUID() + randomUUID();
  const res = await db.rpc("azure_consent_verified", {
    p_state_hash: sha256(signInState),
    p_actor: actor,
    p_session_id: sessionOf(actor),
    p_tenant_id: verified.tenantId,
    p_subject: verified.subject ?? randomUUID(),
    p_subscription_ids: verified.subscriptions,
    p_next_state_hash: sha256(consentState),
  });
  if (res.error) throw res.error;
  return { signInState, nonce, consentState };
}
export { sha256 as consentHash };

/**
 * Fetch for a test client that fails matching requests with HTTP 500: before sending them, or
 * after sending them (the response is lost). Used to inject write failures (F-505, F-02).
 */
export function failingFetch(rule: { path: string; nth?: number; after?: boolean }) {
  let seen = 0;
  const state = { failed: 0 };
  const impl: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes(rule.path) && ++seen === (rule.nth ?? 1)) {
      state.failed++;
      if (rule.after) await fetch(input, init);
      return new Response(JSON.stringify({ code: "XX000", message: "injected failure" }), {
        status: 500,
        headers: { "content-type": "application/json" },
      });
    }
    return fetch(input, init);
  };
  return { impl, state };
}

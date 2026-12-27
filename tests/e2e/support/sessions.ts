import type { BrowserContext } from "@playwright/test";
import { createServerClient } from "@supabase/ssr";
import postgres from "postgres";
import "./env";

/**
 * Test-only session arrangements against the LOCAL stack.
 *
 * Supabase Auth builds the `amr` timestamp of an access token from `auth.mfa_amr_claims`, so
 * ageing that row and refreshing the browser's session yields a genuinely signed aal2 token
 * whose authenticator verification is old: what a user has 10+ minutes after signing in.
 */
function local(value: string | undefined, name: string): string {
  if (!value) throw new Error(`Missing ${name}. Start local Supabase and create .env.local.`);
  const host = new URL(value).hostname;
  if (host !== "127.0.0.1" && host !== "localhost")
    throw new Error(`Refusing to change sessions on non-local Supabase (${host}).`);
  return value;
}

/** A server client over the browser context's cookies; writes refreshed cookies back. */
function contextClient(context: BrowserContext, baseURL: string) {
  let jar: { name: string; value: string }[] = [];
  const pending: { name: string; value: string; maxAge?: number }[] = [];
  const client = createServerClient(
    local(process.env.NEXT_PUBLIC_SUPABASE_URL, "NEXT_PUBLIC_SUPABASE_URL"),
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      cookies: {
        getAll: () => jar,
        setAll: (cookies) => {
          for (const c of cookies)
            pending.push({ name: c.name, value: c.value, maxAge: c.options?.maxAge });
        },
      },
    },
  );
  return {
    client,
    async load() {
      jar = (await context.cookies(baseURL)).map((c) => ({ name: c.name, value: c.value }));
    },
    async save() {
      const removed = pending.filter((c) => c.maxAge === 0 || c.value === "");
      for (const c of removed) await context.clearCookies({ name: c.name });
      await context.addCookies(
        pending
          .filter((c) => !(c.maxAge === 0 || c.value === ""))
          .map((c) => ({ name: c.name, value: c.value, url: baseURL, sameSite: "Lax" as const })),
      );
    },
  };
}

/** Makes the browser's last authenticator verification `seconds` old (step-up needed). */
export async function ageAuthenticatorVerification(
  context: BrowserContext,
  baseURL: string,
  seconds: number,
) {
  const session = contextClient(context, baseURL);
  await session.load();
  const { data } = await session.client.auth.getClaims();
  const sid = (data?.claims as { session_id?: string } | undefined)?.session_id;
  if (!sid) throw new Error("No signed-in session in this browser context");
  const sql = postgres(local(process.env.SUPABASE_DB_URL, "SUPABASE_DB_URL"), { max: 1 });
  try {
    await sql`update auth.mfa_amr_claims
                 set created_at = now() - make_interval(secs => ${seconds}),
                     updated_at = now() - make_interval(secs => ${seconds})
               where session_id = ${sid} and authentication_method = 'totp'`;
  } finally {
    await sql.end();
  }
  const { error } = await session.client.auth.refreshSession();
  if (error) throw error;
  await session.save();
}

/** Ends every Auth session of the user server-side, as an expired or revoked session looks. */
export async function endAllSessions(userId: string) {
  const sql = postgres(local(process.env.SUPABASE_DB_URL, "SUPABASE_DB_URL"), { max: 1 });
  try {
    await sql`delete from auth.sessions where user_id = ${userId}`;
  } finally {
    await sql.end();
  }
}

/**
 * Stores the placeholder of a secret for a fixture connection, as `storeFixtureCredential` of the
 * integration tests does: without a stored one no synchronization can be asked for.
 */
export async function storePlaceholderSecret(connectionId: string) {
  const sql = postgres(local(process.env.SUPABASE_DB_URL, "SUPABASE_DB_URL"), { max: 1 });
  try {
    await sql`insert into private.cloud_credentials
                (connection_id, organization_id, key_version, iv, auth_tag, ciphertext)
              select id, organization_id, 1, 'Zml4dHVyZS1pdg==', 'Zml4dHVyZS10YWc=',
                     'Zml4dHVyZS1jaXBoZXJ0ZXh0'
                from public.cloud_connections where id = ${connectionId}`;
  } finally {
    await sql.end();
  }
}

/**
 * Calls Supabase Auth directly with the browser's own session (not through the app's pages)
 * to change the password, and returns the error code (null when it was changed).
 */
export async function updatePasswordWithBrowserSession(
  context: BrowserContext,
  baseURL: string,
  password: string,
): Promise<string | null> {
  const { client, load } = contextClient(context, baseURL);
  await load();
  const { error } = await client.auth.updateUser({ password });
  return error ? (error.code ?? `status_${error.status}`) : null;
}

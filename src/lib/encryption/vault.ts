import "server-only";
import { z } from "zod";
import { serverEnv } from "@/lib/env/server";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  credentialAad,
  CredentialDecryptionError,
  decryptSecret,
  encryptSecret,
  reencryptIfStale,
  type EncryptedSecret,
} from "./cipher";

/**
 * Credential vault: encrypts provider secrets with the configured key. Sealed envelopes are
 * written by database functions that the signed-in user calls with their own session
 * (`create_service_principal_connection`, `replace_connection_credential`), so the caller's
 * permission is checked in the same transaction as the write. Reading (sync worker, and
 * `loadShareableCredential` for one application used twice) and key rotation use
 * service-role-only functions.
 *
 * Plaintext secrets exist only in memory for the duration of a request or sync job.
 */

export const credentialPayloadSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("client_secret"), clientSecret: z.string().min(1).max(512) }),
]);
export type CredentialPayload = z.infer<typeof credentialPayloadSchema>;

function currentKey() {
  const env = serverEnv();
  const version = env.CREDENTIAL_ENCRYPTION_KEY_VERSION;
  return { keyVersion: version, key: env.CREDENTIAL_ENCRYPTION_KEYS.get(version)! };
}

export function sealCredential(connectionId: string, payload: CredentialPayload): EncryptedSecret {
  const parsed = credentialPayloadSchema.parse(payload);
  return encryptSecret(JSON.stringify(parsed), {
    ...currentKey(),
    aad: credentialAad(connectionId),
  });
}

export function openCredential(connectionId: string, record: EncryptedSecret): CredentialPayload {
  const plaintext = decryptSecret(
    record,
    serverEnv().CREDENTIAL_ENCRYPTION_KEYS,
    credentialAad(connectionId),
  );
  const parsed = credentialPayloadSchema.safeParse(JSON.parse(plaintext));
  if (!parsed.success)
    throw new CredentialDecryptionError("Stored credential has an unknown format");
  return parsed.data;
}

/** Returns the decrypted credential, or null when none is stored (or it was revoked). */
export async function loadCredential(connectionId: string): Promise<CredentialPayload | null> {
  const { data, error } = await createAdminClient().rpc("get_connection_credential", {
    p_connection_id: connectionId,
  });
  if (error) throw new Error("The credential could not be loaded");
  const row = data?.[0];
  if (!row) return null;
  return openCredential(connectionId, {
    keyVersion: row.key_version,
    iv: row.iv,
    authTag: row.auth_tag,
    ciphertext: row.ciphertext,
  });
}

export type ShareableCredential =
  | { ok: true; revision: number; clientSecret: string }
  | { ok: false; reason: "session" | "not_allowed" | "none" | "failed" };

/**
 * The stored secret of a connection, for checking and connecting the other Microsoft service with
 * the same application (GR-11). The database locks the caller's live aal2 session and re-checks
 * that they may manage the connection now; the later write is tied to `revision`. The result
 * stays in memory on the server: never return, log or store it.
 */
export async function loadShareableCredential(
  connectionId: string,
  actor: string,
  sessionId: string,
): Promise<ShareableCredential> {
  const { data, error } = await createAdminClient().rpc("get_shareable_credential", {
    p_connection_id: connectionId,
    p_actor: actor,
    p_session_id: sessionId,
  });
  if (error)
    return {
      ok: false,
      reason:
        error.code === "CL002" ? "session" : error.code === "42501" ? "not_allowed" : "failed",
    };
  const row = data?.[0];
  if (!row) return { ok: false, reason: "none" };
  try {
    const { clientSecret } = openCredential(connectionId, {
      keyVersion: row.key_version,
      iv: row.iv,
      authTag: row.auth_tag,
      ciphertext: row.ciphertext,
    });
    return { ok: true, revision: row.revision, clientSecret };
  } catch {
    return { ok: false, reason: "failed" };
  }
}

/**
 * Re-encrypts every credential stored with an older key version. Run after adding a new key
 * and switching CREDENTIAL_ENCRYPTION_KEY_VERSION (`pnpm credentials:rotate`).
 *
 * Each write is a compare-and-swap on the credential revision that was listed: a credential
 * replaced, rotated or revoked meanwhile is skipped (never overwritten or re-created) and
 * picked up by the next run if it still uses an old key. Expiry metadata is never touched.
 */
export async function rotateCredentials(): Promise<{
  rotated: number;
  skipped: number;
  failed: number;
}> {
  const db = createAdminClient();
  const current = currentKey();
  const { data, error } = await db.rpc("list_credentials_for_rotation", {
    p_current_version: current.keyVersion,
  });
  if (error) throw new Error("Could not list credentials for rotation");
  let rotated = 0;
  let skipped = 0;
  let failed = 0;
  for (const row of data ?? []) {
    try {
      const next = reencryptIfStale(
        {
          keyVersion: row.key_version,
          iv: row.iv,
          authTag: row.auth_tag,
          ciphertext: row.ciphertext,
        },
        serverEnv().CREDENTIAL_ENCRYPTION_KEYS,
        current,
        credentialAad(row.connection_id),
      );
      if (!next) continue;
      const { data: swapped, error: e } = await db.rpc("rotate_connection_credential", {
        p_connection_id: row.connection_id,
        p_expected_revision: row.revision,
        p_key_version: next.keyVersion,
        p_iv: next.iv,
        p_auth_tag: next.authTag,
        p_ciphertext: next.ciphertext,
      });
      if (e) failed++;
      else if (swapped === true) rotated++;
      else skipped++;
    } catch {
      failed++;
    }
  }
  return { rotated, skipped, failed };
}

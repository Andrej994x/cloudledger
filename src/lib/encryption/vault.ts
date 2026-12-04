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
 * Credential vault: encrypts provider secrets with the configured key and stores them in
 * `private.cloud_credentials` through service-role-only RPCs. Callers MUST have verified that
 * the current user may manage the connection (or be the sync worker) before calling.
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

export async function storeCredential(
  connectionId: string,
  payload: CredentialPayload,
  expiresAt: string | null = null,
): Promise<void> {
  const sealed = sealCredential(connectionId, payload);
  const { error } = await createAdminClient().rpc("store_connection_credential", {
    p_connection_id: connectionId,
    p_key_version: sealed.keyVersion,
    p_iv: sealed.iv,
    p_auth_tag: sealed.authTag,
    p_ciphertext: sealed.ciphertext,
    p_expires_at: expiresAt ?? undefined,
  });
  if (error) throw new Error("The credential could not be stored");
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

export async function revokeCredential(connectionId: string): Promise<void> {
  const { error } = await createAdminClient().rpc("revoke_connection_credential", {
    p_connection_id: connectionId,
  });
  if (error) throw new Error("The credential could not be revoked");
}

/**
 * Re-encrypts every credential stored with an older key version. Run after adding a new key
 * and switching CREDENTIAL_ENCRYPTION_KEY_VERSION (`pnpm credentials:rotate`).
 */
export async function rotateCredentials(): Promise<{ rotated: number; failed: number }> {
  const db = createAdminClient();
  const current = currentKey();
  const { data, error } = await db.rpc("list_credentials_for_rotation", {
    p_current_version: current.keyVersion,
  });
  if (error) throw new Error("Could not list credentials for rotation");
  let rotated = 0;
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
      const { data: conn } = await db
        .from("cloud_connections")
        .select("credential_expires_at")
        .eq("id", row.connection_id)
        .single();
      const { error: e } = await db.rpc("store_connection_credential", {
        p_connection_id: row.connection_id,
        p_key_version: next.keyVersion,
        p_iv: next.iv,
        p_auth_tag: next.authTag,
        p_ciphertext: next.ciphertext,
        p_expires_at: conn?.credential_expires_at ?? undefined,
      });
      if (e) failed++;
      else rotated++;
    } catch {
      failed++;
    }
  }
  return { rotated, failed };
}

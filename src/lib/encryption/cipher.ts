import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * AES-256-GCM envelope for provider credentials.
 *
 * - A fresh 96-bit IV per encryption; the 128-bit authentication tag is stored separately.
 * - Keys are versioned (`CREDENTIAL_ENCRYPTION_KEYS="1:<b64>,2:<b64>"`) so they can be rotated
 *   without downtime: new ciphertext uses the current version, old versions stay decryptable.
 * - Additional authenticated data binds each ciphertext to its connection, so a ciphertext
 *   copied onto another connection row fails authentication instead of decrypting.
 *
 * Pure functions with no environment access; `vault.ts` wires them to configuration and
 * storage. Plaintext is never logged or included in error messages.
 */

const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12;
const TAG_BYTES = 16;

export interface EncryptedSecret {
  keyVersion: number;
  iv: string;
  authTag: string;
  ciphertext: string;
}

export class CredentialDecryptionError extends Error {
  constructor(
    message = "Stored credential could not be decrypted",
    /** The envelope was opened, and what it holds is not a credential this version knows. */
    readonly opened = false,
  ) {
    super(message);
    this.name = "CredentialDecryptionError";
  }
}

function assertKey(key: Buffer) {
  if (key.length !== 32) throw new Error("Encryption keys must be 32 bytes (AES-256)");
}

/** Additional authenticated data for a connection's credential. */
export function credentialAad(connectionId: string): string {
  return `cloudledger:cloud-connection:${connectionId.toLowerCase()}`;
}

export function encryptSecret(
  plaintext: string,
  opts: { key: Buffer; keyVersion: number; aad: string },
): EncryptedSecret {
  assertKey(opts.key);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, opts.key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(opts.aad, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return {
    keyVersion: opts.keyVersion,
    iv: iv.toString("base64"),
    authTag: cipher.getAuthTag().toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  };
}

export function decryptSecret(
  record: EncryptedSecret,
  keys: ReadonlyMap<number, Buffer>,
  aad: string,
): string {
  const key = keys.get(record.keyVersion);
  if (!key) throw new CredentialDecryptionError(`Unknown key version ${record.keyVersion}`);
  assertKey(key);
  try {
    const iv = Buffer.from(record.iv, "base64");
    const tag = Buffer.from(record.authTag, "base64");
    if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) throw new Error("bad envelope");
    const decipher = createDecipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES });
    decipher.setAAD(Buffer.from(aad, "utf8"));
    decipher.setAuthTag(tag);
    return Buffer.concat([
      decipher.update(Buffer.from(record.ciphertext, "base64")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    // Never surface crypto internals (or anything derived from the plaintext).
    throw new CredentialDecryptionError();
  }
}

/**
 * Re-encrypts with the current key when the record uses another version. The new envelope is
 * opened again and compared before it is returned: the caller replaces the only copy with it.
 */
export function reencryptIfStale(
  record: EncryptedSecret,
  keys: ReadonlyMap<number, Buffer>,
  current: { key: Buffer; keyVersion: number },
  aad: string,
): EncryptedSecret | null {
  if (record.keyVersion === current.keyVersion) return null;
  const plaintext = decryptSecret(record, keys, aad);
  const next = encryptSecret(plaintext, { ...current, aad });
  if (decryptSecret(next, new Map([[current.keyVersion, current.key]]), aad) !== plaintext)
    throw new CredentialDecryptionError("The new envelope does not hold the same credential");
  return next;
}

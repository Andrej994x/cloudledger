import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  credentialAad,
  CredentialDecryptionError,
  decryptSecret,
  encryptSecret,
  reencryptIfStale,
} from "@/lib/encryption/cipher";

const k1 = randomBytes(32);
const k2 = randomBytes(32);
const keys = new Map([
  [1, k1],
  [2, k2],
]);
const aad = credentialAad("6f1c2b8e-0000-4000-8000-000000000001");
const SECRET = "TEST_ONLY_client_secret_value";

describe("credential cipher", () => {
  it("round-trips and never stores plaintext", () => {
    const rec = encryptSecret(SECRET, { key: k1, keyVersion: 1, aad });
    expect(rec.keyVersion).toBe(1);
    expect(JSON.stringify(rec)).not.toContain(SECRET);
    expect(Buffer.from(rec.iv, "base64")).toHaveLength(12);
    expect(Buffer.from(rec.authTag, "base64")).toHaveLength(16);
    expect(decryptSecret(rec, keys, aad)).toBe(SECRET);
  });

  it("uses a fresh IV for every encryption", () => {
    const a = encryptSecret(SECRET, { key: k1, keyVersion: 1, aad });
    const b = encryptSecret(SECRET, { key: k1, keyVersion: 1, aad });
    expect(a.iv).not.toBe(b.iv);
    expect(a.ciphertext).not.toBe(b.ciphertext);
  });

  it("rejects tampered ciphertext, tags and IVs", () => {
    const rec = encryptSecret(SECRET, { key: k1, keyVersion: 1, aad });
    const flip = (b64: string) => {
      const b = Buffer.from(b64, "base64");
      b[0] = b[0]! ^ 0xff;
      return b.toString("base64");
    };
    for (const bad of [
      { ...rec, ciphertext: flip(rec.ciphertext) },
      { ...rec, authTag: flip(rec.authTag) },
      { ...rec, iv: flip(rec.iv) },
    ]) {
      expect(() => decryptSecret(bad, keys, aad)).toThrow(CredentialDecryptionError);
    }
  });

  it("binds ciphertext to its connection", () => {
    const rec = encryptSecret(SECRET, { key: k1, keyVersion: 1, aad });
    const other = credentialAad("6f1c2b8e-0000-4000-8000-000000000002");
    expect(() => decryptSecret(rec, keys, other)).toThrow(CredentialDecryptionError);
  });

  it("fails closed on an unknown key version without leaking details", () => {
    const rec = encryptSecret(SECRET, { key: k1, keyVersion: 1, aad });
    const err = (() => {
      try {
        decryptSecret({ ...rec, keyVersion: 9 }, keys, aad);
      } catch (e) {
        return e as Error;
      }
    })();
    expect(err).toBeInstanceOf(CredentialDecryptionError);
    expect(err?.message).not.toContain(SECRET);
  });

  it("rejects keys of the wrong length", () => {
    expect(() => encryptSecret(SECRET, { key: randomBytes(16), keyVersion: 1, aad })).toThrow();
  });

  it("rotates old versions to the current key", () => {
    const old = encryptSecret(SECRET, { key: k1, keyVersion: 1, aad });
    const rotated = reencryptIfStale(old, keys, { key: k2, keyVersion: 2 }, aad);
    expect(rotated?.keyVersion).toBe(2);
    expect(decryptSecret(rotated!, new Map([[2, k2]]), aad)).toBe(SECRET);
    expect(reencryptIfStale(rotated!, keys, { key: k2, keyVersion: 2 }, aad)).toBeNull();
  });
});

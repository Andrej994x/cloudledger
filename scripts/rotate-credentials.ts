/**
 * Re-encrypts stored cloud credentials with the current key version.
 *
 * 1. Add the new key to CREDENTIAL_ENCRYPTION_KEYS (keep the old one), e.g. "1:<old>,2:<new>".
 * 2. Set CREDENTIAL_ENCRYPTION_KEY_VERSION=2 and restart the app and worker.
 * 3. Run `pnpm credentials:rotate` until it reports 0 skipped and 0 failures; then the old key
 *    can be removed.
 *
 * Prints counts only; no credential material is ever written to the console.
 */
import { rotateCredentials } from "@/lib/encryption/vault";

rotateCredentials()
  .then(({ rotated, skipped, failed }) => {
    console.log(
      `Re-encrypted ${rotated} credential(s); ${skipped} changed meanwhile and skipped (run again); ${failed} failure(s).`,
    );
    process.exit(failed > 0 ? 1 : 0);
  })
  .catch((e) => {
    console.error(e instanceof Error ? e.message : "Rotation failed");
    process.exit(1);
  });

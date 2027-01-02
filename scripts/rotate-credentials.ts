/**
 * Stores every cloud credential again with the current encryption key.
 *
 *   pnpm credentials:rotate --check              read and open every credential, change nothing
 *   pnpm credentials:rotate --to <check value>   rotate, then read and open every credential
 *
 * `--to` is the check value of the new key as `--check` prints it on a host of the application. It
 * must be the key configured here: nothing in the database says which key the application has.
 *
 * Follow docs/CREDENTIAL_KEY_ROTATION.md: it says when the versions are switched, what to back up
 * and when the old key can be removed. The script can be stopped (Ctrl+C) and run again.
 *
 * Exit code 0: rotation complete, or with --check every credential can be opened. Otherwise 1.
 * Prints counts, connection ids, key versions and a one-way check value per key; never a key, an
 * envelope or a secret.
 */
import {
  checkCredentials,
  keyCheckValue,
  rotateCredentials,
  RotationRefused,
  type CredentialCheck,
  type KeyRing,
  type UnreadableReason,
} from "@/lib/encryption/rotation";
import { supabasePublicEnv } from "@/lib/env/public";
import { serverEnv } from "@/lib/env/server";
import { createAdminClient } from "@/lib/supabase/admin";

const REASON: Record<UnreadableReason, string> = {
  key_missing: "its key version is not configured here",
  cannot_open: "wrong key, or the record is damaged",
  unknown_format: "opened, but it does not hold a credential",
};
const LISTED = 50;
const say = (line: string) => console.log(line);

function printCheck(check: CredentialCheck, { currentVersion }: KeyRing) {
  say(`Stored credentials: ${check.total}`);
  for (const [version, v] of [...check.versions].sort(([a], [b]) => a - b))
    say(
      `  key version ${version}${version === currentVersion ? " (current)" : ""}: ${v.stored}` +
        (v.unreadable ? `, of which ${v.unreadable} cannot be opened` : ", all can be opened"),
    );
  if (!check.unreadable.length) return;
  say("Cannot be opened (replace the secret of the connection in the application, or revoke it):");
  for (const u of check.unreadable.slice(0, LISTED))
    say(`  connection ${u.connectionId}, key version ${u.keyVersion}: ${REASON[u.reason]}`);
  if (check.unreadable.length > LISTED) say(`  and ${check.unreadable.length - LISTED} more`);
}

async function check(ring: KeyRing): Promise<boolean> {
  const result = await checkCredentials(createAdminClient(), ring);
  printCheck(result, ring);
  const configured = [...ring.keys.keys()].filter((v) => v !== ring.currentVersion);
  for (const v of configured.sort((a, b) => a - b))
    say(
      result.versions.has(v)
        ? `Key version ${v} is still needed.`
        : `Key version ${v} is not used by any stored credential.`,
    );
  say(result.unreadable.length ? "NOT all credentials can be opened." : "Nothing was changed.");
  return result.unreadable.length === 0;
}

async function rotate(ring: KeyRing): Promise<boolean> {
  const controller = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.once(signal, () => {
      say("Stopping after the credentials in progress…");
      controller.abort();
    });
  const r = await rotateCredentials(createAdminClient(), ring, {
    signal: controller.signal,
    onProgress: (n) => say(`  ${n} processed`),
  });
  say(`Processed with an older key: ${r.processed}`);
  say(`  rotated to key version ${ring.currentVersion}: ${r.rotated}`);
  say(`  skipped, changed by someone else meanwhile: ${r.changedMeanwhile}`);
  say(`  failed, cannot be opened and left unchanged: ${r.unreadable}`);
  say(`  failed, write not confirmed by the database: ${r.unconfirmed}`);
  if (r.stopped === "interrupted") say("Stopped before the end on request.");
  if (r.stopped === "database") say("Stopped before the end: the database did not answer.");
  if (r.after) {
    say("Read back from the database:");
    printCheck(r.after, ring);
  } else {
    say("The end state is not known: the database did not answer, or credentials kept changing.");
  }
  say(`Remaining with an older key: ${r.remaining ?? "unknown"}`);
  say(
    r.complete
      ? `COMPLETE: every stored credential uses key version ${ring.currentVersion} and was opened with it.`
      : "NOT COMPLETE. Keep every key. Resolve what is listed above and run it again.",
  );
  return r.complete;
}

async function main(args: string[]): Promise<boolean> {
  const checking = args.length === 1 && args[0] === "--check";
  if (!checking && !(args.length === 2 && args[0] === "--to"))
    throw new RotationRefused(
      "Usage: pnpm credentials:rotate --check | --to <check value of the new key>\n" +
        "The check value is printed by --check on a host of the application.",
    );
  const env = serverEnv();
  say(`Database: ${new URL(supabasePublicEnv().supabaseUrl).host}`);
  const ring = {
    keys: env.CREDENTIAL_ENCRYPTION_KEYS,
    currentVersion: env.CREDENTIAL_ENCRYPTION_KEY_VERSION,
  };
  say("Keys configured here (the check values must be the same on every host):");
  for (const [version, key] of [...ring.keys].sort(([a], [b]) => a - b))
    say(
      `  key version ${version}${version === ring.currentVersion ? " (current)" : ""}: ` +
        `check value ${keyCheckValue(key)}`,
    );
  if (checking) return check(ring);
  const own = ring.keys.get(ring.currentVersion);
  if (own && keyCheckValue(own) !== args[1])
    throw new RotationRefused(
      `The key configured here as version ${ring.currentVersion} is not the one named with --to. ` +
        `The application could not open what would be stored with it.`,
    );
  return rotate(ring);
}

main(process.argv.slice(2))
  .then((ok) => process.exit(ok ? 0 : 1))
  .catch((e) => {
    console.error(e instanceof Error ? e.message : "Rotation failed");
    if (e instanceof RotationRefused) console.error("Nothing was changed.");
    process.exit(1);
  });

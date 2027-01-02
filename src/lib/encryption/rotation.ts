import "server-only";
import { createHmac } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import {
  credentialAad,
  CredentialDecryptionError,
  reencryptIfStale,
  type EncryptedSecret,
} from "./cipher";
import { readCredential } from "./vault";

/**
 * Rotation of CloudLedger's own encryption key: every stored credential that uses an older key
 * version is opened with that key and stored again with the current one. Operator only
 * (`pnpm credentials:rotate`, procedure in docs/CREDENTIAL_KEY_ROTATION.md).
 *
 * What makes it safe:
 * - **All of them.** The Data API returns at most `max_rows` rows of an answer and says nothing
 *   about the rest. Credentials are read by connection id until a page is empty, and what was read
 *   is compared with a count made by the database.
 * - **One at a time.** Each credential is one compare-and-swap on the revision that was read. A run
 *   can stop anywhere: every credential is then complete under the old or the new key, and the next
 *   run continues with those that still use an older one. A credential replaced, revoked or rotated
 *   by someone else meanwhile is left as they made it.
 * - **Nothing that was not opened is written.** The new envelope is opened again and compared
 *   before it replaces the old one. What cannot be opened stays exactly as it is.
 * - **Versions only go up.** A process that still runs with the earlier configuration cannot move
 *   credentials back to the key that is about to be removed.
 * - **The result is read, not assumed.** At the end every credential is read from the database and
 *   opened, and then compared with a second reading: every write of the application gives a
 *   credential a revision that is never used again, so equal readings mean that all of them were
 *   stored like this at one moment. Only then is a rotation called complete. What is stored after
 *   that moment is not covered; the procedure ends with a check for it.
 *
 * Reports hold counts, connection ids and key versions, never a key, an envelope or a secret.
 */

type Db = SupabaseClient<Database>;
type Row = Database["public"]["Functions"]["list_credentials_for_rotation"]["Returns"][number];

export interface KeyRing {
  keys: ReadonlyMap<number, Buffer>;
  currentVersion: number;
}

/**
 * A value to compare the keys of two hosts without showing them. It is one-way: the key cannot be
 * found from it. 64 bits, so two different keys do not share it by chance.
 */
export const keyCheckValue = (key: Buffer): string =>
  createHmac("sha256", key).update("cloudledger-key-check").digest("hex").slice(0, 16);

/** Nothing was changed, and the reason is one the operator has to resolve first. */
export class RotationRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RotationRefused";
  }
}

export type UnreadableReason = "key_missing" | "cannot_open" | "unknown_format";

/** Every stored credential, read and opened once. */
export interface CredentialCheck {
  total: number;
  /** Key version → how many use it, and how many of those could not be opened. */
  versions: Map<number, { stored: number; unreadable: number }>;
  unreadable: { connectionId: string; keyVersion: number; reason: UnreadableReason }[];
}

export interface RotationReport {
  /** Credentials with an older key version that this run looked at. */
  processed: number;
  rotated: number;
  /** Replaced, revoked or rotated by someone else between reading and writing. */
  changedMeanwhile: number;
  /** Could not be opened with the configured keys; left unchanged. */
  unreadable: number;
  /** The database did not confirm the write; `after` says how it ended. */
  unconfirmed: number;
  /** Why the run ended before the last credential. */
  stopped: "interrupted" | "database" | null;
  /** The state read from the database at the end; null if it could not be read. */
  after: CredentialCheck | null;
  /** Credentials that still use an older key; null if the end could not be read. */
  remaining: number | null;
  /** Every stored credential uses the current key and was opened with it. */
  complete: boolean;
}

/** Below the API's row limit; a page that is cut shorter is continued, not taken for the last. */
const PAGE = 500;
const PARALLEL = 8;
/** This many writes in a row without an answer: the database is not reachable. */
const GIVE_UP_AFTER = 20;

const record = (r: Row): EncryptedSecret => ({
  keyVersion: r.key_version,
  iv: r.iv,
  authTag: r.auth_tag,
  ciphertext: r.ciphertext,
});

/** Stored credentials whose key version is not `except`, page by page in the order of their id. */
async function* pages(db: Db, except: number): AsyncGenerator<Row[]> {
  let after = "";
  for (;;) {
    let q = db
      .rpc("list_credentials_for_rotation", { p_current_version: except })
      .order("connection_id")
      .limit(PAGE);
    if (after) q = q.gt("connection_id", after);
    const { data, error } = await q;
    // A page that starts again before the last id would be read for ever.
    if (error || (data.length > 0 && data[0]!.connection_id <= after))
      throw new Error("The stored credentials could not be read");
    if (!data.length) return;
    yield data;
    after = data.at(-1)!.connection_id;
  }
}

/** No key has version 0, so "all except 0" is every credential. */
const ALL = 0;

async function countAll(db: Db): Promise<number> {
  const { count, error } = await db.rpc(
    "list_credentials_for_rotation",
    { p_current_version: ALL },
    { count: "exact", head: true },
  );
  if (error || count === null) throw new Error("The stored credentials could not be counted");
  return count;
}

function whyUnreadable(row: Row, ring: KeyRing): UnreadableReason | null {
  if (!ring.keys.has(row.key_version)) return "key_missing";
  try {
    readCredential(row.connection_id, record(row), ring.keys);
    return null;
  } catch (e) {
    return e instanceof CredentialDecryptionError && e.opened ? "unknown_format" : "cannot_open";
  }
}

/** Everything a stored credential consists of, so a write that kept its revision counts too. */
const contentOf = (r: Row) => [r.revision, r.key_version, r.iv, r.auth_tag, r.ciphertext].join(" ");

/** Whether exactly the same credentials are stored now. */
async function unchanged(db: Db, read: ReadonlyMap<string, string>): Promise<boolean> {
  let same = 0;
  for await (const rows of pages(db, ALL))
    for (const row of rows) {
      if (read.get(row.connection_id) !== contentOf(row)) return false;
      same++;
    }
  return same === read.size;
}

const ATTEMPTS = 8;

/**
 * Reads and opens every stored credential. Changes nothing. The number of credentials read must be
 * the number the database counts, and a second reading must find the same: then the
 * result is the state of one moment. While credentials are being changed it is read again.
 */
export async function checkCredentials(
  db: Db,
  ring: KeyRing,
  /** False where a state that is just being changed is good enough: before a rotation. */
  oneMoment = true,
): Promise<CredentialCheck> {
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, attempt * 100));
    const check: CredentialCheck = { total: 0, versions: new Map(), unreadable: [] };
    const read = new Map<string, string>();
    for await (const rows of pages(db, ALL)) {
      for (const row of rows) {
        read.set(row.connection_id, contentOf(row));
        const reason = whyUnreadable(row, ring);
        const v = check.versions.get(row.key_version) ?? { stored: 0, unreadable: 0 };
        v.stored++;
        if (reason) {
          v.unreadable++;
          check.unreadable.push({
            connectionId: row.connection_id,
            keyVersion: row.key_version,
            reason,
          });
        }
        check.versions.set(row.key_version, v);
        check.total++;
      }
    }
    if ((await countAll(db)) === check.total && (!oneMoment || (await unchanged(db, read))))
      return check;
  }
  throw new Error("The stored credentials kept changing while they were read");
}

const olderThan = (check: CredentialCheck, version: number) =>
  [...check.versions].reduce((n, [v, c]) => (v < version ? n + c.stored : n), 0);

/** Conditions under which writing anything could make credentials unreadable. */
function refuseIfUnsafe(before: CredentialCheck, { keys, currentVersion }: KeyRing) {
  const current = keys.get(currentVersion);
  if (!current) throw new RotationRefused(`Key version ${currentVersion} is not configured.`);
  for (const [version, key] of keys)
    if (version !== currentVersion && key.equals(current))
      throw new RotationRefused(
        `Key versions ${version} and ${currentVersion} are the same key. Generate a new one.`,
      );
  const newer = [...before.versions.keys()].filter((v) => v > currentVersion);
  if (newer.length)
    throw new RotationRefused(
      `Some credentials already use key version ${Math.max(...newer)}, which is newer than the ` +
        `configured version ${currentVersion}. This configuration is out of date.`,
    );
  const own = before.versions.get(currentVersion);
  if (own && own.unreadable === own.stored) {
    const ids = before.unreadable.filter((u) => u.keyVersion === currentVersion);
    throw new RotationRefused(
      `None of the ${own.stored} credential(s) stored with key version ${currentVersion} can be ` +
        `opened with the key configured here. Either it is not the key the application uses, or ` +
        `these records are damaged: compare the check values of the hosts first. If they are the ` +
        `same, replace the secret of these connections or revoke them, and run it again: ` +
        ids
          .slice(0, 10)
          .map((u) => u.connectionId)
          .join(", ") +
        (ids.length > 10 ? ` and ${ids.length - 10} more` : ""),
    );
  }
}

export async function rotateCredentials(
  db: Db,
  ring: KeyRing,
  opts: { signal?: AbortSignal; onProgress?: (processed: number) => void } = {},
): Promise<RotationReport> {
  refuseIfUnsafe(await checkCredentials(db, ring, false), ring);
  const current = { keyVersion: ring.currentVersion, key: ring.keys.get(ring.currentVersion)! };
  const done = { processed: 0, rotated: 0, changedMeanwhile: 0, unreadable: 0, unconfirmed: 0 };
  let stopped: RotationReport["stopped"] = null;
  let unanswered = 0;

  const rotateOne = async (row: Row) => {
    done.processed++;
    let next: EncryptedSecret | null = null;
    if (!whyUnreadable(row, ring))
      try {
        next = reencryptIfStale(record(row), ring.keys, current, credentialAad(row.connection_id));
      } catch {
        // Counted below; the stored envelope stays.
      }
    if (!next) {
      done.unreadable++;
      return;
    }
    const { data: swapped, error } = await db.rpc("rotate_connection_credential", {
      p_connection_id: row.connection_id,
      p_expected_revision: row.revision,
      p_key_version: next.keyVersion,
      p_iv: next.iv,
      p_auth_tag: next.authTag,
      p_ciphertext: next.ciphertext,
    });
    if (error) {
      done.unconfirmed++;
      if (++unanswered >= GIVE_UP_AFTER) stopped = "database";
      return;
    }
    unanswered = 0;
    if (swapped === true) done.rotated++;
    else done.changedMeanwhile++;
  };

  const stop = () => {
    if (!stopped && opts.signal?.aborted) stopped = "interrupted";
    return stopped !== null;
  };

  try {
    for await (const rows of pages(db, ring.currentVersion)) {
      // Stored by a process with a newer configuration since the check: never moved back.
      const queue = rows.filter((r) => r.key_version < ring.currentVersion);
      await Promise.all(
        Array.from({ length: PARALLEL }, async () => {
          while (!stop()) {
            const row = queue.shift();
            if (!row) return;
            await rotateOne(row);
          }
        }),
      );
      opts.onProgress?.(done.processed);
      if (stop()) break;
    }
  } catch {
    stopped = "database";
  }

  const after = await checkCredentials(db, ring).catch(() => null);
  const own = after?.versions.get(ring.currentVersion)?.stored ?? 0;
  return {
    ...done,
    stopped,
    after,
    remaining: after && olderThan(after, ring.currentVersion),
    complete: after !== null && own === after.total && after.unreadable.length === 0,
  };
}

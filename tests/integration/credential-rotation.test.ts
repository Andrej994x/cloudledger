import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  credentialAad,
  decryptSecret,
  encryptSecret,
  type EncryptedSecret,
} from "@/lib/encryption/cipher";
import {
  checkCredentials,
  keyCheckValue,
  rotateCredentials,
  RotationRefused,
} from "@/lib/encryption/rotation";
import { readCredential } from "@/lib/encryption/vault";
import type { Database } from "@/types/database";
import { createOrg, createTestUser, rawDb, type Db, type TestUser } from "./helpers";

/**
 * Rotation of the encryption key over real rows, with synthetic secrets and keys made for this
 * run. The rotation reads every credential of the database, so this file starts from an empty
 * credential table; the setup of these tests refuses any database that is not disposable.
 *
 * Every result is checked with a direct database connection and the cipher alone, not with the
 * functions under test.
 */
const K1 = randomBytes(32);
const K2 = randomBytes(32);
const K3 = randomBytes(32);
const BOTH = {
  keys: new Map([
    [1, K1],
    [2, K2],
  ]),
  currentVersion: 2,
};
const MOST = 10_000;

const sql = rawDb();
let owner: TestUser;
let orgId: string;
let clientId: string;
/** Connection ids in the order the rotation reads them. */
let ids: string[];

const secretOf = (id: string) => `TEST_ONLY_secret_${id}`;
const seal = (id: string, key = K1, keyVersion = 1, text?: string) =>
  encryptSecret(text ?? JSON.stringify({ type: "client_secret", clientSecret: secretOf(id) }), {
    key,
    keyVersion,
    aad: credentialAad(id),
  });

/** A client whose requests pass through `wrap`, to place an event at an exact point of a run. */
function client(wrap?: (send: () => Promise<Response>, call: Call) => Promise<Response>): Db {
  return createClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SECRET_KEY!,
    {
      auth: { persistSession: false, autoRefreshToken: false },
      ...(wrap && {
        global: {
          fetch: (input: RequestInfo | URL, init?: RequestInit) => {
            const url = new URL(String(input instanceof Request ? input.url : input));
            const call = {
              url,
              fn: url.pathname.split("/").pop()!,
              method: init?.method ?? "GET",
              body: init?.body ? JSON.parse(String(init.body)) : {},
            };
            return wrap(() => fetch(call.url, init), call);
          },
        },
      }),
    },
  );
}
interface Call {
  url: URL;
  fn: string;
  method: string;
  body: Record<string, unknown>;
}

interface Stored extends EncryptedSecret {
  id: string;
  revision: string;
  rotated: boolean;
}
const stored = () =>
  sql<Stored[]>`
    select connection_id as id, revision::text, key_version as "keyVersion", iv,
           auth_tag as "authTag", ciphertext, rotated_at is not null as rotated
      from private.cloud_credentials order by connection_id`;

async function put(list: string[], sealed: (id: string) => EncryptedSecret = (id) => seal(id)) {
  for (let i = 0; i < list.length; i += 1000) {
    const rows = list.slice(i, i + 1000).map((id) => {
      const s = sealed(id);
      return {
        connection_id: id,
        organization_id: orgId,
        key_version: s.keyVersion,
        iv: s.iv,
        auth_tag: s.authTag,
        ciphertext: s.ciphertext,
      };
    });
    await sql`insert into private.cloud_credentials ${sql(rows)}`;
  }
}

/** Opened with one key only, and compared with the secret that was stored first. */
function opensWith(row: Stored, key: Buffer) {
  const text = decryptSecret(row, new Map([[row.keyVersion, key]]), credentialAad(row.id));
  return (JSON.parse(text) as { clientSecret: string }).clientSecret === secretOf(row.id);
}

beforeAll(async () => {
  owner = await createTestUser("rotation-owner");
  orgId = await createOrg(owner, "Rotation Org");
  const [c] = await sql<{ id: string }[]>`
    insert into public.clients (organization_id, name) values (${orgId}, 'Rotation client')
    returning id`;
  clientId = c!.id;
  const rows = await sql<{ id: string }[]>`
    insert into public.cloud_connections
           (organization_id, client_id, provider, display_name, auth_method, external_tenant_id,
            application_id, status)
    select ${orgId}, ${clientId}, 'azure', 'Rotation ' || n, 'service_principal',
           gen_random_uuid()::text, gen_random_uuid()::text, 'active'
      from generate_series(1, ${MOST}) n
    returning id`;
  ids = rows.map((r) => r.id).sort();
}, 120_000);

beforeEach(async () => {
  await sql`delete from private.cloud_credentials`;
});

afterAll(async () => {
  await sql`delete from public.cloud_connections where organization_id = ${orgId}`;
  await sql.end();
}, 120_000);

describe("every credential is rotated, however many there are", () => {
  it("the Data API alone answers with 1,000 of 1,001 and reports no error", async () => {
    await put(ids.slice(0, 1001));
    const { data, error } = await client().rpc("list_credentials_for_rotation", {
      p_current_version: 2,
    });
    expect(error).toBeNull();
    expect(data).toHaveLength(1000);
  });

  it.each([0, 1, 999, 1000, 1001, 1172, 5000, 10_000])(
    "%i credentials",
    async (n) => {
      await put(ids.slice(0, n));
      const report = await rotateCredentials(client(), BOTH);
      expect(report).toMatchObject({
        processed: n,
        rotated: n,
        changedMeanwhile: 0,
        unreadable: 0,
        unconfirmed: 0,
        stopped: null,
        remaining: 0,
        complete: true,
      });
      expect(report.after!.total).toBe(n);
      const rows = await stored();
      expect(rows).toHaveLength(n);
      expect(rows.filter((r) => r.keyVersion !== 2 || !r.rotated)).toEqual([]);
      expect(rows.filter((r) => !opensWith(r, K2))).toEqual([]);
      expect(new Set(rows.map((r) => r.iv)).size).toBe(n);

      // Again: nothing is left to do, and nothing is written.
      const again = await rotateCredentials(client(), BOTH);
      expect(again).toMatchObject({ processed: 0, rotated: 0, remaining: 0, complete: true });
      expect(await stored()).toEqual(rows);
    },
    180_000,
  );

  it("a server that cuts pages shorter than asked is read to the end", async () => {
    await put(ids.slice(0, 1172));
    const sizes: number[] = [];
    const db = client(async (send, call) => {
      if (!call.url.searchParams.has("limit")) return send();
      call.url.searchParams.set("limit", "100");
      const answer = await send();
      sizes.push(((await answer.clone().json()) as unknown[]).length);
      return answer;
    });
    expect(await rotateCredentials(db, BOTH)).toMatchObject({ rotated: 1172, complete: true });
    expect(Math.max(...sizes)).toBe(100);
  }, 60_000);

  it("an answer that ends early is never reported as success", async () => {
    await put(ids.slice(0, 1172));
    const early = client(async (send, call) =>
      call.fn === "list_credentials_for_rotation" && call.url.searchParams.has("connection_id")
        ? new Response("[]", { status: 200, headers: { "content-type": "application/json" } })
        : send(),
    );
    await expect(rotateCredentials(early, BOTH)).rejects.toThrow("kept changing");
    expect((await stored()).every((r) => r.keyVersion === 1)).toBe(true);
  }, 60_000);

  it("a server that gives the same page again is an error, not an endless run", async () => {
    await put(ids.slice(0, 1172));
    const same = client((send, call) => {
      call.url.searchParams.delete("connection_id");
      return send();
    });
    await expect(rotateCredentials(same, BOTH)).rejects.toThrow("could not be read");
    expect((await stored()).every((r) => r.keyVersion === 1)).toBe(true);
  }, 60_000);
});

describe("a run that stops, and the next one", () => {
  it("stops on request between two credentials and says what remains", async () => {
    await put(ids.slice(0, 1172));
    const controller = new AbortController();
    let writes = 0;
    const db = client((send, call) => {
      if (call.fn === "rotate_connection_credential" && ++writes === 300) controller.abort();
      return send();
    });
    const report = await rotateCredentials(db, BOTH, { signal: controller.signal });
    expect(report).toMatchObject({ stopped: "interrupted", complete: false });
    expect(report.rotated).toBeGreaterThanOrEqual(300);
    expect(report.rotated).toBeLessThan(320);
    expect(report.processed).toBe(report.rotated);
    expect(report.remaining).toBe(1172 - report.rotated);
    const rows = await stored();
    expect(rows.filter((r) => r.keyVersion === 1)).toHaveLength(report.remaining!);
    expect(rows.filter((r) => !opensWith(r, r.keyVersion === 1 ? K1 : K2))).toEqual([]);

    const next = await rotateCredentials(client(), BOTH);
    expect(next).toMatchObject({ rotated: report.remaining, remaining: 0, complete: true });
    expect((await stored()).filter((r) => !opensWith(r, K2))).toEqual([]);
  }, 60_000);

  it("a killed process leaves every credential readable, and the next run finishes", async () => {
    await put(ids.slice(0, 5000));
    const child = spawn(process.execPath, script(...ROTATE), { env: scriptEnv(BOTH) });
    await new Promise<void>((resolve, reject) => {
      child.stdout.on("data", (d) => String(d).includes("processed") && resolve());
      child.once("exit", () => reject(new Error("finished before it was killed")));
    });
    const ended = new Promise((resolve) => child.once("exit", (_, signal) => resolve(signal)));
    child.kill("SIGKILL");
    expect(await ended).toBe("SIGKILL");
    // What the database had already received is finished by then, and nothing comes after it.
    await new Promise((r) => setTimeout(r, 500));
    const rows = await stored();
    await new Promise((r) => setTimeout(r, 500));
    expect(await stored()).toEqual(rows);
    const left = rows.filter((r) => r.keyVersion === 1).length;
    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThan(5000);
    expect(rows.filter((r) => !opensWith(r, r.keyVersion === 1 ? K1 : K2))).toEqual([]);

    const next = await rotateCredentials(client(), BOTH);
    expect(next).toMatchObject({ rotated: left, remaining: 0, complete: true });
    expect((await stored()).filter((r) => !opensWith(r, K2))).toEqual([]);
  }, 120_000);

  it("gives up when the database stops answering, with nothing half written", async () => {
    await put(ids.slice(0, 1001));
    let writes = 0;
    const db = client((send, call) =>
      call.fn === "rotate_connection_credential" && ++writes > 100
        ? Promise.resolve(new Response("{}", { status: 503 }))
        : send(),
    );
    const report = await rotateCredentials(db, BOTH);
    expect(report).toMatchObject({
      stopped: "database",
      rotated: 100,
      remaining: 901,
      complete: false,
    });
    expect(report.unconfirmed).toBeLessThan(40);
    expect(await rotateCredentials(client(), BOTH)).toMatchObject({ rotated: 901, complete: true });
  }, 60_000);

  it("a write whose answer was lost is settled by reading, not by guessing", async () => {
    await put(ids.slice(0, 50));
    let writes = 0;
    const db = client(async (send, call) => {
      const answer = await send();
      return call.fn === "rotate_connection_credential" && ++writes <= 3
        ? new Response("{}", { status: 502 })
        : answer;
    });
    expect(await rotateCredentials(db, BOTH)).toMatchObject({
      processed: 50,
      rotated: 47,
      unconfirmed: 3,
      remaining: 0,
      complete: true,
    });
  });
});

describe("wrong keys and damaged records", () => {
  it("a wrong old key changes nothing and reports every credential", async () => {
    await put(ids.slice(0, 1001));
    const before = await stored();
    const report = await rotateCredentials(client(), {
      ...BOTH,
      keys: new Map([
        [1, randomBytes(32)],
        [2, K2],
      ]),
    });
    expect(report).toMatchObject({
      processed: 1001,
      rotated: 0,
      unreadable: 1001,
      remaining: 1001,
      complete: false,
    });
    expect(await stored()).toEqual(before);
  }, 60_000);

  it("an old key that is not configured is named as the reason", async () => {
    await put(ids.slice(0, 2));
    const report = await rotateCredentials(client(), { ...BOTH, keys: new Map([[2, K2]]) });
    expect(report).toMatchObject({ rotated: 0, unreadable: 2, complete: false });
    expect(report.after!.unreadable.map((u) => u.reason)).toEqual(["key_missing", "key_missing"]);
  });

  it("refuses a current key that does not open what the application stored with it", async () => {
    await put(ids.slice(0, 10));
    await put(ids.slice(10, 13), (id) => seal(id, K2, 2));
    const before = await stored();
    const wrong = {
      ...BOTH,
      keys: new Map([
        [1, K1],
        [2, randomBytes(32)],
      ]),
    };
    await expect(rotateCredentials(client(), wrong)).rejects.toThrow(RotationRefused);
    expect(await stored()).toEqual(before);

    // The same when the key is right and the only new records are damaged: it names them.
    await sql`delete from private.cloud_credentials where key_version = 2`;
    await put(ids.slice(10, 11), (id) => ({ ...seal(id, K2, 2), authTag: seal(id).authTag }));
    await expect(rotateCredentials(client(), BOTH)).rejects.toThrow(ids[10]);
    const revoked = await owner.client.rpc("revoke_connection_access", {
      p_connection_id: ids[10]!,
    });
    expect(revoked.error).toBeNull();
    expect(await rotateCredentials(client(), BOTH)).toMatchObject({ rotated: 10, complete: true });
  });

  it("two keys under one number lose nothing: a third key takes over both", async () => {
    await put(ids.slice(0, 5), (id) => seal(id, K2, 2));
    await put(ids.slice(5, 10), (id) => seal(id, K1, 2)); // another host, another key
    const next = (two: Buffer) => ({
      keys: new Map([
        [2, two],
        [3, K3],
      ]),
      currentVersion: 3,
    });
    expect(await rotateCredentials(client(), next(K2))).toMatchObject({
      rotated: 5,
      unreadable: 5,
      remaining: 5,
      complete: false,
    });
    expect(await rotateCredentials(client(), next(K1))).toMatchObject({
      rotated: 5,
      unreadable: 0,
      complete: true,
    });
    expect((await stored()).filter((r) => !opensWith(r, K3))).toEqual([]);
  });

  it("refuses one key under two versions, and a configuration older than the data", async () => {
    await put(ids.slice(0, 5));
    await put(ids.slice(5, 6), (id) => seal(id, K3, 3));
    const before = await stored();
    const same = new Map([
      [1, K1],
      [2, Buffer.from(K1)],
    ]);
    await expect(rotateCredentials(client(), { keys: same, currentVersion: 2 })).rejects.toThrow(
      "are the same key",
    );
    await expect(rotateCredentials(client(), BOTH)).rejects.toThrow("out of date");
    expect(await stored()).toEqual(before);
  });

  it("damaged records stay untouched and named; all others are rotated", async () => {
    const [flipped, tag, iv, moved, noJson, other] = ids.slice(0, 6) as [
      string,
      string,
      string,
      string,
      string,
      string,
    ];
    const flip = (v: string) => {
      const b = Buffer.from(v, "base64");
      b[0]! ^= 1;
      return b.toString("base64");
    };
    await put(ids.slice(0, 1172), (id) => {
      const s = seal(id);
      if (id === flipped) return { ...s, ciphertext: flip(s.ciphertext) };
      if (id === tag) return { ...s, authTag: flip(s.authTag) };
      if (id === iv) return { ...s, iv: "AAAA" };
      if (id === moved) return seal(ids[1171]!); // the envelope of another connection
      if (id === noJson) return seal(id, K1, 1, `${secretOf(id)} is not JSON`);
      if (id === other) return seal(id, K1, 1, '{"type":"certificate"}');
      return s;
    });
    const damaged = ids.slice(0, 6);
    const before = (await stored()).filter((r) => damaged.includes(r.id));
    const report = await rotateCredentials(client(), BOTH);
    expect(report).toMatchObject({
      processed: 1172,
      rotated: 1166,
      unreadable: 6,
      remaining: 6,
      complete: false,
    });
    expect(report.after!.unreadable.map((u) => [u.connectionId, u.reason])).toEqual([
      [flipped, "cannot_open"],
      [tag, "cannot_open"],
      [iv, "cannot_open"],
      [moved, "cannot_open"],
      [noJson, "unknown_format"],
      [other, "unknown_format"],
    ]);
    const rows = await stored();
    expect(rows.filter((r) => damaged.includes(r.id))).toEqual(before);
    expect(rows.filter((r) => !damaged.includes(r.id) && !opensWith(r, K2))).toEqual([]);
    expect(() =>
      readCredential(
        noJson,
        before.find((r) => r.id === noJson)!,
        BOTH.keys,
      ),
    ).toThrowError(/^Stored credential has an unknown format$/);

    // The way out named by the script: a new secret, or access revoked.
    for (const id of damaged.slice(0, 5)) {
      const s = seal(id, K2, 2);
      const { error } = await owner.client.rpc("replace_connection_credential", {
        p_connection_id: id,
        p_key_version: s.keyVersion,
        p_iv: s.iv,
        p_auth_tag: s.authTag,
        p_ciphertext: s.ciphertext,
      });
      expect(error).toBeNull();
    }
    const revoked = await owner.client.rpc("revoke_connection_access", { p_connection_id: other });
    expect(revoked.error).toBeNull();
    const next = await rotateCredentials(client(), BOTH);
    expect(next).toMatchObject({ processed: 0, remaining: 0, complete: true });
    expect(next.after!.total).toBe(1171);
  }, 60_000);
});

describe("changes and other processes during a run", () => {
  // A host that was not switched stores with the old key while the end is being checked. The
  // number of credentials stays the same, so counting alone would not see it.
  it.each(["replaced", "deleted and another one added", "damaged by hand, same revision"])(
    "never says complete about a credential behind the final reading: %s",
    async (how) => {
      await put(ids.slice(0, 700));
      let counts = 0;
      const db = client(async (send, call) => {
        if (
          call.fn === "list_credentials_for_rotation" &&
          call.method === "HEAD" &&
          ++counts === 2
        ) {
          if (how.startsWith("damaged"))
            await sql`update private.cloud_credentials set auth_tag = ${seal(ids[3]!).authTag}
                       where connection_id = ${ids[3]!}`;
          else {
            await sql`delete from private.cloud_credentials where connection_id = ${ids[3]!}`;
            await put([how === "replaced" ? ids[3]! : ids[700]!]);
          }
        }
        return send();
      });
      const report = await rotateCredentials(db, BOTH);
      expect(counts).toBeGreaterThan(2);
      const old = how.startsWith("damaged") ? 0 : 1;
      expect(report).toMatchObject({ rotated: 700, remaining: old, complete: false });
      expect(report.after!.unreadable).toHaveLength(1 - old);
      expect(await rotateCredentials(client(), BOTH)).toMatchObject({
        rotated: old,
        complete: old === 1,
      });
    },
    60_000,
  );

  it("keeps what was replaced, revoked or deleted after it was read", async () => {
    await put(ids.slice(0, 200));
    const [replaced, revoked, deleted] = [ids[190]!, ids[191]!, ids[192]!];
    let once: Promise<void> | undefined;
    const db = client(async (send, call) => {
      // All 200 are read. Before the first is written, three of the last ones change.
      if (call.fn === "rotate_connection_credential")
        await (once ??= (async () => {
          const s = seal(
            replaced,
            K1,
            1,
            '{"type":"client_secret","clientSecret":"TEST_ONLY_new"}',
          );
          const r = await owner.client.rpc("replace_connection_credential", {
            p_connection_id: replaced,
            p_key_version: s.keyVersion,
            p_iv: s.iv,
            p_auth_tag: s.authTag,
            p_ciphertext: s.ciphertext,
          });
          expect(r.error).toBeNull();
          const v = await owner.client.rpc("revoke_connection_access", {
            p_connection_id: revoked,
          });
          expect(v.error).toBeNull();
          await sql`delete from private.cloud_credentials where connection_id = ${deleted}`;
        })());
      return send();
    });
    const report = await rotateCredentials(db, BOTH);
    expect(report).toMatchObject({
      processed: 200,
      rotated: 197,
      changedMeanwhile: 3,
      remaining: 1,
      complete: false,
    });
    const byId = new Map((await stored()).map((r) => [r.id, r]));
    expect(byId.has(revoked) || byId.has(deleted)).toBe(false);
    expect(readCredential(replaced, byId.get(replaced)!, BOTH.keys).clientSecret).toBe(
      "TEST_ONLY_new",
    );
    // The replacement was stored by a process that still used the old key: the next run takes it.
    expect(await rotateCredentials(client(), BOTH)).toMatchObject({ rotated: 1, complete: true });
    const after = (await stored()).find((r) => r.id === replaced)!;
    expect(readCredential(replaced, after, new Map([[2, K2]])).clientSecret).toBe("TEST_ONLY_new");
  });

  it("a credential stored with the old key behind the reading position is not forgotten", async () => {
    await put(ids.slice(1, 1001));
    let once: Promise<void> | undefined;
    const db = client(async (send, call) => {
      if (call.fn === "rotate_connection_credential") await (once ??= put([ids[0]!]));
      return send();
    });
    expect(await rotateCredentials(db, BOTH)).toMatchObject({
      rotated: 1000,
      remaining: 1,
      complete: false,
    });
  }, 60_000);

  it("two rotations at once share the work and never undo each other", async () => {
    await put(ids.slice(0, 1172));
    const [a, b] = await Promise.all([
      rotateCredentials(client(), BOTH),
      rotateCredentials(client(), BOTH),
    ]);
    expect(a.rotated + b.rotated).toBe(1172);
    expect([a.complete, b.complete]).toEqual([true, true]);
    expect((await stored()).filter((r) => r.keyVersion !== 2 || !opensWith(r, K2))).toEqual([]);
  }, 60_000);

  it("never moves a credential back that a newer configuration rotated meanwhile", async () => {
    await put(ids.slice(0, 100));
    const newer = ids.slice(40, 60);
    let once: Promise<void> | undefined;
    const db = client(async (send, call) => {
      if (call.fn === "rotate_connection_credential" || call.body.p_current_version === 2)
        await (once ??= (async () => {
          await sql`delete from private.cloud_credentials where connection_id in ${sql(newer)}`;
          await put(newer, (id) => seal(id, K3, 3));
        })());
      return send();
    });
    const report = await rotateCredentials(db, BOTH);
    expect(report).toMatchObject({ processed: 80, rotated: 80, remaining: 0, complete: false });
    const rows = (await stored()).filter((r) => newer.includes(r.id));
    expect(rows.filter((r) => r.keyVersion !== 3 || !opensWith(r, K3))).toEqual([]);
  });

  it("a worker with both keys can read every credential at any moment of the rotation", async () => {
    await put(ids.slice(0, 1172));
    let running = true;
    let reads = 0;
    const failures: string[] = [];
    const worker = (async () => {
      const db = client();
      while (running) {
        const id = ids[Math.floor(Math.random() * 1172)]!;
        const { data } = await db.rpc("get_connection_credential", { p_connection_id: id });
        const r = data![0]!;
        const { clientSecret } = readCredential(
          id,
          { keyVersion: r.key_version, iv: r.iv, authTag: r.auth_tag, ciphertext: r.ciphertext },
          BOTH.keys,
        );
        reads++;
        if (clientSecret !== secretOf(id)) failures.push(id);
      }
    })();
    const report = await rotateCredentials(client(), BOTH);
    running = false;
    await worker;
    expect(report.complete).toBe(true);
    expect(reads).toBeGreaterThan(50);
    expect(failures).toEqual([]);
  }, 60_000);
});

// One process: the `tsx` command starts a second one, which goes on when only the first is killed.
const script = (...args: string[]) => [
  "--conditions=react-server",
  "--import",
  "tsx",
  "scripts/rotate-credentials.ts",
  ...args,
];
const ROTATE = ["--to", keyCheckValue(K2)];
const scriptEnv = (ring: { keys: Map<number, Buffer>; currentVersion: number }) => ({
  ...process.env,
  CREDENTIAL_ENCRYPTION_KEYS: [...ring.keys]
    .map(([v, k]) => `${v}:${k.toString("base64")}`)
    .join(","),
  CREDENTIAL_ENCRYPTION_KEY_VERSION: String(ring.currentVersion),
});

describe("the command and the procedure", () => {
  const run = (ring: Parameters<typeof scriptEnv>[0], ...args: string[]) => {
    const r = spawnSync(process.execPath, script(...args), {
      env: scriptEnv(ring),
      encoding: "utf8",
      timeout: 60_000,
    });
    return { code: r.status, output: `${r.stdout}\n${r.stderr}` };
  };

  it("check, rotate, check with the new key alone, then nothing needs the old key", async () => {
    await put(ids.slice(0, 1001));
    const outputs: string[] = [];
    const step = (ring: Parameters<typeof scriptEnv>[0], ...args: string[]) => {
      const r = run(ring, ...args);
      outputs.push(r.output);
      return r;
    };
    const before = await stored();
    const first = step(BOTH, "--check");
    expect(first.code).toBe(0);
    expect(first.output).toContain("key version 1: 1001, all can be opened");
    expect(first.output).toContain("Key version 1 is still needed.");
    // Hosts are compared by a one-way value, equal only for the same key.
    for (const key of [K1, K2]) expect(first.output).toContain(`check value ${keyCheckValue(key)}`);
    expect(keyCheckValue(K1)).not.toBe(keyCheckValue(K2));
    expect(await stored()).toEqual(before);

    // Too early: without the old key nothing can be read, and the command says so.
    const onlyNew = { keys: new Map([[2, K2]]), currentVersion: 2 };
    const early = step(onlyNew, "--check");
    expect(early.code).toBe(1);
    expect(early.output).toContain("of which 1001 cannot be opened");

    const rotated = step(BOTH, ...ROTATE);
    expect(rotated.code).toBe(0);
    expect(rotated.output).toContain("rotated to key version 2: 1001");
    expect(rotated.output).toContain("Remaining with an older key: 0");
    expect(rotated.output).toContain("COMPLETE");

    const last = step(BOTH, "--check");
    expect(last.output).toContain("Key version 1 is not used by any stored credential.");
    const retired = step(onlyNew, "--check");
    expect(retired.code).toBe(0);

    // Credentials as an older backup holds them need the old key again, and can be rotated.
    await sql`delete from private.cloud_credentials`;
    await put(ids.slice(0, 1001));
    expect(step(onlyNew, "--check").code).toBe(1);
    expect(step(BOTH, ...ROTATE).code).toBe(0);

    const rows = [...before, ...(await stored())];
    for (const output of outputs) {
      for (const key of [K1, K2]) expect(output).not.toContain(key.toString("base64"));
      expect(output).not.toContain("TEST_ONLY_secret");
      expect(output).not.toContain(process.env.SUPABASE_SECRET_KEY!);
      expect(rows.filter((r) => output.includes(r.ciphertext) || output.includes(r.iv))).toEqual(
        [],
      );
    }
  }, 120_000);

  it("ends with an error when a credential remains, and refuses unknown arguments", async () => {
    await put(ids.slice(0, 3));
    await put(ids.slice(3, 4), (id) => ({
      ...seal(id),
      authTag: randomBytes(16).toString("base64"),
    }));
    const r = run(BOTH, ...ROTATE);
    expect(r.code).toBe(1);
    expect(r.output).toContain("NOT COMPLETE");
    expect(r.output).toContain(`connection ${ids[3]}, key version 1`);
    const before = await stored();
    for (const args of [[], ["--force"], ["--to"], ["--check", "--to"]])
      expect(run(BOTH, ...args)).toMatchObject({
        code: 1,
        output: expect.stringContaining("Nothing was changed.") as string,
      });
    expect(await stored()).toEqual(before);
  }, 60_000);

  it("refuses a new key that is not the one of the application", async () => {
    // Nothing is stored with version 2 yet, so only the operator can know which key it is.
    await put(ids.slice(0, 5));
    const before = await stored();
    const other = {
      ...BOTH,
      keys: new Map([
        [1, K1],
        [2, K3],
      ]),
    };
    const r = run(other, ...ROTATE);
    expect(r.code).toBe(1);
    expect(r.output).toContain("is not the one named with --to");
    expect(await stored()).toEqual(before);
  }, 60_000);

  it("reports the state without changing it", async () => {
    await put(ids.slice(0, 2));
    await put(ids.slice(2, 3), (id) => seal(id, K2, 2));
    const before = await stored();
    const check = await checkCredentials(client(), BOTH);
    expect(check.total).toBe(3);
    expect([...check.versions]).toEqual(
      expect.arrayContaining([
        [1, { stored: 2, unreadable: 0 }],
        [2, { stored: 1, unreadable: 0 }],
      ]),
    );
    expect(await stored()).toEqual(before);
  });
});

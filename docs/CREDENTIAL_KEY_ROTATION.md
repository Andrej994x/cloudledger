# Rotating the credential encryption key

CloudLedger encrypts every stored client secret with its own key (AES-256-GCM,
[SECURITY.md](./SECURITY.md) §3). This is the procedure for replacing that key. It does not change
anything at Microsoft: the customers' client secrets stay the same.

Applies to `private.cloud_credentials`, the only place where data encrypted with this key is
stored. Azure and Microsoft Graph credentials are both in it.

## The command

| Command                                      | What it does                                                             | Exit code 0 means                                 |
| -------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------- |
| `pnpm credentials:rotate --check`            | Reads and opens every stored credential. Changes nothing                 | Every credential can be opened with the keys here |
| `pnpm credentials:rotate --to <check value>` | Encrypts every credential of an older key again, then checks all of them | Every credential uses the current key and opens   |

Both print the address of the database, counts, connection IDs, key versions and a check value for
each configured key. They never print a key, an encrypted value or a secret.

The **check value** shows whether two hosts have the same key. It is one-way: the key cannot be found
from it. `--to` is the check value of the new key as `--check` prints it with the settings of the
**application**. Nothing in the database says which key the application has, so a rotation with
another key under the same number would store credentials that the application cannot open. The
command refuses to start when its own key has another check value.

It needs the settings of a worker: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`,
`SUPABASE_SECRET_KEY`, `CREDENTIAL_ENCRYPTION_KEYS` and `CREDENTIAL_ENCRYPTION_KEY_VERSION`. On a
developer machine it reads `.env.local`, so check the printed address before going on.

The report of a rotation:

| Line                             | Meaning                                                                                                             |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Processed with an older key      | Credentials this run looked at                                                                                      |
| rotated                          | Stored with the current key; the database confirmed it                                                              |
| skipped, changed by someone else | Replaced, revoked or rotated while this run was at it. What the other one stored stays                              |
| failed, cannot be opened         | Wrong or missing key, or a damaged record. The record is unchanged                                                  |
| failed, write not confirmed      | The database did not answer. The check at the end says what is really stored                                        |
| Read back from the database      | Every credential, read and opened again after the run                                                               |
| Remaining with an older key      | What the next run still has to do; "unknown" when the end could not be read                                         |
| COMPLETE / NOT COMPLETE          | Complete only if **every** stored credential uses the current key **and** was opened with it at the end of this run |

## Before you start

1. **Back up the database**, and check that the backup can be restored.
2. **Write down which backup needs which key**, in the secret store beside the keys. A backup made
   before the rotation needs the old key, one made during it needs both, a later one only the new
   key. Never put a key in the backup itself, in the repository, in a ticket or in a chat.
3. Run `pnpm credentials:rotate --check`. Resolve what it lists first: a credential that cannot be
   opened now cannot be rotated.

## Rotation

Versions are whole numbers and only go up. In this example 1 is the old key and 2 the new one.

1. **Generate the new key** and put it in the secret store without showing it on a screen or in a log
   of the terminal. For example write it to a file that only you can read
   (`(umask 077; set -C; openssl rand -base64 32 > new-key)`, which refuses a file that already exists),
   load it into the secret store and delete it.
2. **Add it everywhere, without using it.** On every host of the application and of the worker:
   `CREDENTIAL_ENCRYPTION_KEYS="1:<old>,2:<new>"`, with `CREDENTIAL_ENCRYPTION_KEY_VERSION=1` as
   before. Restart them all. Now every process can open what the others will store. Run `--check` with
   the settings of **every** host and compare the check values of both keys. The command cannot do this
   for you: it knows only the key of the place where it runs and the value you give it.
3. **Switch.** Set `CREDENTIAL_ENCRYPTION_KEY_VERSION=2` on every host and restart them all. New and
   replaced secrets are stored with key 2 from now on.
4. **Rotate.** Run `pnpm credentials:rotate --to <check value of key 2 from the application>` until it
   says `COMPLETE`. The application and the worker can keep running.
5. **Check with the new key alone.** Run `--check` once with `CREDENTIAL_ENCRYPTION_KEYS="2:<new>"`. It
   must say that every credential can be opened.
6. **Remove the old key** from the settings of every host (`CREDENTIAL_ENCRYPTION_KEYS="2:<new>"`) and
   restart them all. From now on no process can store anything with the old key.
7. **Check once more**, and start a synchronization of one Azure and one Microsoft Graph connection.
   Only this check is final: the earlier ones describe the moment in which they ran, and a host that
   was forgotten in step 3 can store with key 1 after them. If a credential with key version 1 is
   listed, add the old key again on every host, switch the forgotten one and go back to step 4.
8. **Keep the old key in the secret store** as long as a backup is kept that needs it. Then destroy
   both.

If a host was forgotten in step 2, its jobs fail with "Stored credential could not be decrypted".
Nothing is lost; it needs the new key.

## Interruption, repetition, two runs at once

- **It can stop anywhere**: Ctrl+C, a crash, a lost connection. Each credential is changed in one
  step, so it is stored either with the old or with the new key, and complete in both cases. Keep
  both keys configured and run the command again; it continues with what is left.
- **A command ended by force** (`kill -9`, Task Manager) can leave its Node process working, because
  `tsx` starts it as a second process. That is the case "two runs at once" below. Before the old key is
  removed, see that no such process is left, then run `--check`.
- **It can be repeated.** After a complete rotation another run processes nothing and says
  `COMPLETE` again.
- **Two runs at once** with the same keys do not harm each other: one of them stores a credential, the
  other one counts it as changed by someone else. One run is enough; a second one makes nothing faster.
- **Secrets that are added, replaced or revoked during a run** are never overwritten and never come
  back.

## It refuses to start

Nothing is changed when the command says one of these:

| Message                                                             | What to do                                                                                                                                                                                                  |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Key version N is not configured                                     | Add the key of `CREDENTIAL_ENCRYPTION_KEY_VERSION` to `CREDENTIAL_ENCRYPTION_KEYS`                                                                                                                          |
| Invalid server configuration: CREDENTIAL_ENCRYPTION_KEYS            | Two keys have the same number, or a key is not 32 bytes in base64. Give the new one the next number                                                                                                         |
| Key versions N and M are the same key                               | A copied key would be no rotation. Generate a new one                                                                                                                                                       |
| Some credentials already use key version N, which is newer          | These are the settings from before another rotation. Use the current ones                                                                                                                                   |
| None of the credential(s) stored with key version N can be opened   | Compare the check values of the hosts. Another key: use the one of the application. The same key: the listed records are damaged; replace the secret of these connections or revoke them, then run it again |
| The key configured here as version N is not the one named with --to | Take the key of the application from the secret store. Do not change `--to` to fit                                                                                                                          |

## Recovery

| Situation                                                     | What to do                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Some credentials cannot be opened: key version not configured | Add that key again, from the secret store, and rotate again                                                                                                                                                                                                                                                                                      |
| Some credentials cannot be opened: damaged record             | Replace the client secret of that connection in CloudLedger (Connections, Authentication), or disconnect it. The stored record is not repaired and the other credentials are not affected                                                                                                                                                        |
| Two hosts had different keys under the same number            | The rotation ends with NOT COMPLETE, because it cannot open what the other host stored. Nothing is lost while both keys exist. Take a new key with the next number and rotate twice: once with `2:<one>,3:<new>` and once with `2:<other>,3:<new>`. Each run leaves untouched what it cannot open; the second one ends with COMPLETE             |
| The new key is lost before the rotation was complete          | Nothing stored with key 1 is affected. Go on with a third key (`1:<old>,3:<newer>`). The secrets already stored with key 2 have to be replaced one by one; `--check` names their connections                                                                                                                                                     |
| The rotation has to be undone                                 | Not back to the old key: finish it, then rotate again to another new key with the next number. Versions never go down                                                                                                                                                                                                                            |
| An older backup is restored                                   | Stop the application and the worker first. Add the keys that this backup needs, under their old numbers, restore, and run `--check` before anything is started. Then rotate again and remove the old key as above. The database then holds the secrets as they were on the day of the backup: replace those that were changed at Microsoft since |
| A key is lost and no copy exists                              | The credentials encrypted with it cannot be recovered. Every client secret has to be entered again, connection by connection. Synchronized data is not affected                                                                                                                                                                                  |
| A key may have been seen by someone                           | Rotate. Then also create new client secrets at Microsoft and replace them in CloudLedger: whoever has the old key and a copy of the database can read the old ones                                                                                                                                                                               |

## How it is tested

`tests/integration/credential-rotation.test.ts` runs against the disposable database with synthetic
secrets: 0 to 10,000 credentials, interruption, a killed process, lost answers of the database, wrong
and missing keys, damaged records, changes during the run and during the final check, two runs at once,
repetition, and steps 3 to 6 of this procedure with the command itself, also for credentials as an older
backup holds them. Restoring a real backup and restarting real hosts are not part of the tests: rehearse
them once before the first rotation in production.

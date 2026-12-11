/**
 * Integration tests write users, organizations, connections and jobs and do not remove all of
 * them, so they run only against a database positively identified as disposable (C1-17,
 * CX-C1-R2-05). An environment flag alone is not proof: it can be stale or copied. The test
 * environment must hold a random token, and the database itself must carry the label with
 * that same token; the label is written only by `scripts/test-stack.mjs` on its own stack and
 * by CI on its ephemeral stack, never on the developer database. The REST API the tests call
 * must belong to that same database (the API port is the database port minus one, on the same
 * local host), so a mixed environment fails as well.
 */
export const DISPOSABLE_LABEL = "cloudledger-disposable:";
const TOKEN = /^[a-f0-9]{48}$/;

export function disposableDatabaseProblem(input: {
  token: string | undefined;
  databaseComment: string | null;
  apiUrl: string | undefined;
  dbUrl: string | undefined;
}): string | null {
  if (!input.token || !TOKEN.test(input.token))
    return "CLOUDLEDGER_DISPOSABLE_DB does not hold a disposable-database token.";
  if (!input.apiUrl || !input.dbUrl) return "The Supabase API or database URL is missing.";
  let api: URL, db: URL;
  try {
    api = new URL(input.apiUrl);
    db = new URL(input.dbUrl);
  } catch {
    return "The Supabase API or database URL is not a URL.";
  }
  const local = (h: string) => ["127.0.0.1", "localhost", "[::1]"].includes(h);
  if (!local(api.hostname) || !local(db.hostname))
    return "Integration tests run only against a local stack.";
  if (Number(api.port) !== Number(db.port) - 1)
    return "The Supabase API and the database belong to different stacks.";
  if (input.databaseComment !== `${DISPOSABLE_LABEL}${input.token}`)
    return "The database is not labelled disposable with this token.";
  return null;
}

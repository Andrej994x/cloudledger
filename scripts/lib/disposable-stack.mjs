// Safety checks for the disposable integration-test stack (C1-17, CX-C1-R2-05).
//
// Every destructive step (replacing the copied migrations, `supabase db reset`, running the
// integration tests) happens only after the target is positively identified as a dedicated
// test stack. Anything not proven fails closed:
//
// - Folder: never the repository, a folder containing it, or a folder inside it other than
//   `.test-stack`; symbolic links and junctions are resolved first. A folder becomes a test
//   stack only when it is empty at creation; it then carries an ownership marker naming its
//   project id, and every later command requires that marker.
// - Contents (CX-C1-R3-02): nothing inside the stack folder may be a symbolic link or junction,
//   and every path the script writes, replaces or removes is checked immediately before use:
//   it lies inside the folder, and each of its parts is the real directory or file it names,
//   so no part can redirect a write elsewhere (for example a `supabase` junction pointing at
//   the repository).
// - Project: the project id differs from the repository's own (the developer stack), and the
//   copied configuration names exactly the marker's project.
// - Running stack: identified (`supabase status` for this folder; API and database on the
//   offset local ports) before anything is copied into the folder or its database is reset.
//   The database is labelled disposable with a random token that the tests must hold, and the
//   tests check that the REST API serves that same database (tests/integration/setup.ts); the
//   developer database never carries the label.

import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";

export const MARKER_FILE = ".cloudledger-test-stack.json";
export const DISPOSABLE_LABEL = "cloudledger-disposable:";
export const TOKEN_PATTERN = /^[a-f0-9]{48}$/;

export class StackSafetyError extends Error {
  constructor(message) {
    super(message);
    this.name = "StackSafetyError";
  }
}

const refuse = (message) => {
  throw new StackSafetyError(message);
};

/** The real path, following links, for a path whose tail may not exist yet. */
export function canonicalPath(path, platform = process.platform) {
  let existing = resolve(path);
  const rest = [];
  while (!existsSync(existing)) {
    const parent = dirname(existing);
    if (parent === existing) break;
    rest.unshift(basename(existing));
    existing = parent;
  }
  const real = join(existsSync(existing) ? realpathSync.native(existing) : existing, ...rest);
  return platform === "win32" ? real.toLowerCase() : real;
}

const within = (child, parent) => child.startsWith(parent.endsWith(sep) ? parent : parent + sep);

/** The folder may hold a test stack: not the repository, above it, or elsewhere inside it. */
export function checkStackDir({ root, dir, platform = process.platform }) {
  const r = canonicalPath(root, platform);
  const d = canonicalPath(dir, platform);
  if (parse(d).root === d) refuse(`${dir} is a filesystem root.`);
  if (d === r) refuse(`${dir} is the repository itself.`);
  if (within(r, d)) refuse(`${dir} contains the repository.`);
  if (within(d, r) && d !== canonicalPath(join(root, ".test-stack"), platform))
    refuse(`${dir} is inside the repository; only .test-stack may be used there.`);
  return d;
}

/**
 * The folder belongs to this test stack. When `creating`, an empty or missing folder is
 * accepted (the caller then writes the marker); otherwise the marker must name `project`.
 */
export function checkOwnership({ dir, project, creating }) {
  const marker = join(dir, MARKER_FILE);
  if (existsSync(marker)) {
    let owner;
    try {
      owner = JSON.parse(readFileSync(marker, "utf8"));
    } catch {
      refuse(`${marker} is not readable.`);
    }
    if (owner?.project !== project)
      refuse(`${dir} belongs to test stack "${owner?.project}", not "${project}".`);
    return "owned";
  }
  if (!creating)
    refuse(`${dir} is not a test stack folder (no ${MARKER_FILE}); run "up" on an empty folder.`);
  if (existsSync(dir) && readdirSync(dir).length > 0)
    refuse(`${dir} already holds files and is not a test stack; use an empty folder.`);
  return "new";
}

const lstatOrNull = (path) => {
  try {
    return lstatSync(path);
  } catch (e) {
    if (e && e.code === "ENOENT") return null;
    throw e;
  }
};

/** Nothing inside `dir` (at any depth) is a symbolic link or junction. */
export function checkNoLinks({ dir, platform = process.platform }) {
  const base = canonicalPath(dir, platform);
  const walk = (path) => {
    for (const name of readdirSync(path)) {
      const child = join(path, name);
      const st = lstatOrNull(child);
      if (!st) continue;
      const expected = join(
        canonicalPath(path, platform),
        platform === "win32" ? name.toLowerCase() : name,
      );
      if (st.isSymbolicLink() || canonicalPath(child, platform) !== expected)
        refuse(`${child} is a link; a test stack folder may not contain links.`);
      if (st.isDirectory()) walk(child);
    }
  };
  if (existsSync(base)) walk(dir);
}

/**
 * `target` may be written, replaced or removed: it lies inside the stack folder `dir`, no part
 * of it is a link, and nothing below it is a link. Call immediately before the operation.
 */
export function checkWriteTarget({ dir, target, platform = process.platform }) {
  const rel = relative(resolve(dir), resolve(target));
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel))
    refuse(`${target} is outside the test stack folder.`);
  const base = canonicalPath(dir, platform);
  let current = resolve(dir);
  let expected = base;
  for (const part of rel.split(sep)) {
    current = join(current, part);
    expected = join(expected, platform === "win32" ? part.toLowerCase() : part);
    const st = lstatOrNull(current);
    if (!st) return;
    if (st.isSymbolicLink() || canonicalPath(current, platform) !== expected)
      refuse(`${current} is a link; the test stack writes only to its own folder.`);
  }
  if (lstatSync(current).isDirectory()) checkNoLinks({ dir: current, platform });
}

const projectIdOf = (configText) => /^project_id\s*=\s*"([^"]*)"\s*$/m.exec(configText)?.[1];

/** The copied configuration names this stack, and this stack is not the developer stack. */
export function checkProject({ project, rootConfig, stackConfig }) {
  if (!/^[a-z0-9][a-z0-9-]{2,40}$/.test(project)) refuse("The project id is not valid.");
  const developer = projectIdOf(rootConfig);
  if (!developer) refuse("The repository's supabase/config.toml has no project_id.");
  if (project === developer)
    refuse(`The project id must differ from the developer stack's (${developer}).`);
  if (stackConfig !== undefined && projectIdOf(stackConfig) !== project)
    refuse("The test stack's config.toml does not name its own project id.");
}

/** The running stack answers on the offset ports of the local machine. */
export function checkEndpoints({ apiUrl, dbUrl, offset }) {
  const api = new URL(apiUrl);
  const db = new URL(dbUrl);
  const local = (h) => ["127.0.0.1", "localhost", "[::1]"].includes(h);
  if (!local(api.hostname) || !local(db.hostname))
    refuse("The test stack must run on this machine.");
  if (Number(api.port) !== 54321 + offset || Number(db.port) !== 54322 + offset)
    refuse(
      `The stack's ports (${api.port}, ${db.port}) are not the test stack's (${54321 + offset}, ${54322 + offset}).`,
    );
}

/** Labels the database disposable with `token`. Only for a database already identified. */
export async function labelDatabase(dbUrl, token) {
  if (!TOKEN_PATTERN.test(token)) refuse("The disposable-database token is malformed.");
  const { default: postgres } = await import("postgres");
  const sql = postgres(dbUrl, { max: 1, onnotice: () => {} });
  try {
    // The label is a literal built from a checked hex token; COMMENT takes no parameters.
    await sql.unsafe(`comment on database postgres is '${DISPOSABLE_LABEL}${token}'`);
  } finally {
    await sql.end();
  }
}

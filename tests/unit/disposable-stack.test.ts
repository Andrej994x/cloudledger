import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  MARKER_FILE,
  checkEndpoints,
  checkOwnership,
  checkProject,
  checkStackDir,
} from "../../scripts/lib/disposable-stack.mjs";
import { disposableDatabaseProblem } from "../integration/disposable-guard";

// Disposable fixtures only: every folder below lives in a fresh temporary directory (CX-C1-R2-05).
let tmp: string;
let repo: string;
const ROOT_CONFIG = 'project_id = "cloudledger"\n[api]\nport = 54321\n[db]\nport = 54322\n';

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), "cl-stack-safety-"));
  repo = join(tmp, "repo");
  mkdirSync(join(repo, "supabase", "migrations"), { recursive: true });
  mkdirSync(join(repo, "docs", "audit", "tmp"), { recursive: true });
  writeFileSync(join(repo, "supabase", "config.toml"), ROOT_CONFIG);
  writeFileSync(join(repo, "supabase", "migrations", "0001_init.sql"), "select 1;\n");
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("test stack folder (CX-C1-R2-05)", () => {
  it("refuses the repository, a folder containing it and folders inside it", () => {
    expect(() => checkStackDir({ root: repo, dir: repo })).toThrow(/repository itself/);
    expect(() => checkStackDir({ root: repo, dir: tmp })).toThrow(/contains the repository/);
    for (const inside of ["supabase", "docs/audit/tmp", ".test-stack/../supabase", "scripts"])
      expect(() => checkStackDir({ root: repo, dir: join(repo, inside) })).toThrow(
        /inside the repository|repository itself/,
      );
    expect(() => checkStackDir({ root: repo, dir: resolve("/") })).toThrow(/filesystem root/);
  });

  it("accepts .test-stack and a separate folder", () => {
    expect(() => checkStackDir({ root: repo, dir: join(repo, ".test-stack") })).not.toThrow();
    expect(() => checkStackDir({ root: repo, dir: join(tmp, "elsewhere") })).not.toThrow();
  });

  it("resolves links before deciding", () => {
    const alias = join(tmp, "alias-of-repo");
    symlinkSync(repo, alias, "junction");
    expect(() => checkStackDir({ root: repo, dir: alias })).toThrow(/repository itself/);
    expect(() => checkStackDir({ root: repo, dir: join(alias, "supabase") })).toThrow(
      /inside the repository/,
    );
    if (process.platform === "win32")
      expect(() => checkStackDir({ root: repo, dir: repo.toUpperCase() })).toThrow(
        /repository itself/,
      );
  });

  it("takes over only an empty folder, and afterwards requires its own marker", () => {
    const empty = join(tmp, "empty");
    mkdirSync(empty);
    expect(checkOwnership({ dir: empty, project: "cloudledger-test", creating: true })).toBe("new");
    expect(checkOwnership({ dir: join(tmp, "missing"), project: "x-test", creating: true })).toBe(
      "new",
    );

    const foreign = join(tmp, "other-project");
    mkdirSync(join(foreign, "supabase"), { recursive: true });
    writeFileSync(join(foreign, "supabase", "config.toml"), ROOT_CONFIG);
    expect(() =>
      checkOwnership({ dir: foreign, project: "cloudledger-test", creating: true }),
    ).toThrow(/already holds files/);
    expect(() =>
      checkOwnership({ dir: foreign, project: "cloudledger-test", creating: false }),
    ).toThrow(/not a test stack folder/);

    const stack = join(tmp, "stack");
    mkdirSync(stack);
    writeFileSync(join(stack, MARKER_FILE), JSON.stringify({ project: "cloudledger-a" }));
    expect(checkOwnership({ dir: stack, project: "cloudledger-a", creating: false })).toBe("owned");
    expect(() => checkOwnership({ dir: stack, project: "cloudledger-b", creating: false })).toThrow(
      /belongs to test stack "cloudledger-a"/,
    );
  });

  it("refuses the developer project id and a configuration naming another project", () => {
    expect(() => checkProject({ project: "cloudledger", rootConfig: ROOT_CONFIG })).toThrow(
      /differ from the developer stack/,
    );
    expect(() =>
      checkProject({
        project: "cloudledger-test",
        rootConfig: ROOT_CONFIG,
        stackConfig: ROOT_CONFIG,
      }),
    ).toThrow(/does not name its own project/);
    expect(() =>
      checkProject({
        project: "cloudledger-test",
        rootConfig: ROOT_CONFIG,
        stackConfig: 'project_id = "cloudledger-test"\n',
      }),
    ).not.toThrow();
  });

  it("refuses a running stack on the developer ports or another machine", () => {
    const ok = {
      apiUrl: "http://127.0.0.1:57321",
      dbUrl: "postgresql://p:p@127.0.0.1:57322/postgres",
    };
    expect(() => checkEndpoints({ ...ok, offset: 3000 })).not.toThrow();
    expect(() =>
      checkEndpoints({
        apiUrl: "http://127.0.0.1:54321",
        dbUrl: "postgresql://p:p@127.0.0.1:54322/postgres",
        offset: 3000,
      }),
    ).toThrow(/not the test stack's/);
    expect(() =>
      checkEndpoints({
        ...ok,
        dbUrl: "postgresql://p:p@db.example.com:57322/postgres",
        offset: 3000,
      }),
    ).toThrow(/this machine/);
  });
});

describe("test-stack.mjs on disposable copies of a repository (CX-C1-R2-05)", () => {
  const script = (fake: string) => join(fake, "scripts", "test-stack.mjs");
  const copyScripts = (fake: string) => {
    mkdirSync(join(fake, "scripts", "lib"), { recursive: true });
    cpSync(resolve("scripts/test-stack.mjs"), script(fake));
    cpSync(
      resolve("scripts/lib/disposable-stack.mjs"),
      join(fake, "scripts", "lib", "disposable-stack.mjs"),
    );
  };
  const runScript = (fake: string, args: string[], env: Record<string, string>) =>
    spawnSync(process.execPath, [script(fake), ...args], {
      cwd: fake,
      env: {
        PATH: process.env.PATH ?? "",
        SystemRoot: process.env.SystemRoot ?? "",
        ...env,
      } as unknown as NodeJS.ProcessEnv,
      encoding: "utf8",
      timeout: 30_000,
    });

  it("refuses every unsafe target before changing a file", () => {
    copyScripts(repo);
    const foreign = join(tmp, "foreign-workdir");
    mkdirSync(join(foreign, "supabase", "migrations"), { recursive: true });
    writeFileSync(join(foreign, "supabase", "config.toml"), ROOT_CONFIG);
    writeFileSync(join(foreign, "supabase", "migrations", "keep.sql"), "select 2;\n");
    const snapshot = (dir: string) =>
      readdirSync(dir, { recursive: true }).map(String).sort().join("|");
    const before = { repo: snapshot(repo), foreign: snapshot(foreign) };

    const cases: [string[], Record<string, string>, RegExp][] = [
      [["reset"], { TEST_STACK_DIR: repo }, /repository itself/],
      [["up"], { TEST_STACK_DIR: repo }, /repository itself/],
      [
        ["run", "node", "-e", "0"],
        { TEST_STACK_DIR: join(repo, "supabase") },
        /inside the repository/,
      ],
      [["reset"], { TEST_STACK_DIR: tmp }, /contains the repository/],
      [["reset"], { TEST_STACK_DIR: foreign }, /not a test stack folder/],
      [["up"], { TEST_STACK_DIR: foreign }, /already holds files/],
      [["down"], { TEST_STACK_DIR: foreign }, /not a test stack folder/],
      [
        ["reset"],
        { TEST_STACK_DIR: join(tmp, "new"), TEST_STACK_PROJECT: "cloudledger" },
        /developer stack/,
      ],
    ];
    for (const [args, env, message] of cases) {
      const r = runScript(repo, args, env);
      expect(r.status, `${args.join(" ")} ${JSON.stringify(env)}`).toBe(1);
      expect(r.stderr).toMatch(message);
    }
    expect(snapshot(repo)).toBe(before.repo);
    expect(snapshot(foreign)).toBe(before.foreign);
    expect(readFileSync(join(repo, "supabase", "migrations", "0001_init.sql"), "utf8")).toBe(
      "select 1;\n",
    );
    expect(existsSync(join(tmp, "new"))).toBe(false);
  });
});

describe("integration-test database guard (C1-17, CX-C1-R2-05)", () => {
  const token = "a".repeat(48);
  const ok = {
    token,
    databaseComment: `cloudledger-disposable:${token}`,
    apiUrl: "http://127.0.0.1:57321",
    dbUrl: "postgresql://postgres:postgres@127.0.0.1:57322/postgres",
  };

  it("accepts only a labelled database with the same token and a matching API", () => {
    expect(disposableDatabaseProblem(ok)).toBeNull();
  });

  it("refuses the old flag, an unlabelled or differently labelled database, and mixed stacks", () => {
    expect(disposableDatabaseProblem({ ...ok, token: "1" })).toMatch(/token/);
    expect(disposableDatabaseProblem({ ...ok, token: undefined })).toMatch(/token/);
    expect(
      disposableDatabaseProblem({
        ...ok,
        databaseComment: "default administrative connection database",
      }),
    ).toMatch(/not labelled/);
    expect(disposableDatabaseProblem({ ...ok, databaseComment: null })).toMatch(/not labelled/);
    expect(
      disposableDatabaseProblem({
        ...ok,
        databaseComment: `cloudledger-disposable:${"b".repeat(48)}`,
      }),
    ).toMatch(/not labelled/);
    expect(disposableDatabaseProblem({ ...ok, apiUrl: "http://127.0.0.1:54321" })).toMatch(
      /different stacks/,
    );
    expect(disposableDatabaseProblem({ ...ok, apiUrl: "https://x.supabase.co" })).toMatch(/local/);
  });
});

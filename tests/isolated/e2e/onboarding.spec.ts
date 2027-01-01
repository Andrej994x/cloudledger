import { spawn, type ChildProcess } from "node:child_process";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { createOrganizationMember, createUserWithOrganization } from "../../e2e/support/users";
import { signIn } from "../../e2e/support/sign-in";
import { admin, rawDb } from "../../integration/helpers";
import { LINKED_DIRECTORIES, ONBOARDING_CONNECTIONS } from "../azure-fixtures";
import { DIRECTORIES, type Directory } from "../front/directories";
import { frontEnv } from "../front/tls";

/**
 * Rehearsal of the first real connections, from the browser to the stored data: a client with
 * Azure and Microsoft Graph gets a second, independent directory; a second client gets a tenant
 * of its own. Everything is the real product (forms, server actions, Microsoft's sign-in
 * library, `scripts/dev-worker.ts`); only Microsoft is synthetic (front/microsoft.ts). It shows
 * that CloudLedger is ready for such connections, not how Microsoft answers.
 */
test.skip(process.env.CLOUDLEDGER_ISOLATED !== "1", "isolated fixture only");
test.describe.configure({ mode: "serial" });

const CONTROL = "http://127.0.0.1:4430";
const { staff, shoppers, other } = DIRECTORIES;
const A = ONBOARDING_CONNECTIONS.a;
const B = ONBOARDING_CONNECTIONS.b;
const linked = LINKED_DIRECTORIES.connected;
const REQUIRED = ["User.ReadBasic.All", "Group.ReadBasic.All", "Application.Read.All"];
const n = (value: number) => value.toLocaleString("en-US");

let microsoft: ChildProcess;
let owner: Awaited<ReturnType<typeof createUserWithOrganization>>;

interface Calls {
  signIns: { tenant: string; app: string; for: "azure" | "graph"; ok: boolean }[];
  graph: { tenant: string; app: string; method: string; source: string; status: number }[];
  azure: { tenant: string | null; crossTenant: boolean; method: string }[];
}
const calls = () => fetch(`${CONTROL}/calls`).then((r) => r.json() as Promise<Calls>);
const change = (path: "/app" | "/fault", body: object) =>
  fetch(`${CONTROL}${path}`, { method: "POST", body: JSON.stringify(body) }).then((r) => {
    if (!r.ok) throw new Error(`control answered ${r.status}`);
  });

test.beforeAll(async () => {
  microsoft = spawn(
    process.execPath,
    [
      "node_modules/tsx/dist/cli.mjs",
      "--conditions=react-server",
      "tests/isolated/front/microsoft.ts",
      new URL(CONTROL).port,
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  await new Promise<void>((resolve, reject) => {
    microsoft.stdout!.on("data", (d) => String(d).includes("ready") && resolve());
    microsoft.on("exit", (code) => reject(new Error(`the synthetic Microsoft ended (${code})`)));
  });
  owner = await createUserWithOrganization("onboarding", "Rehearsal organization");
});
test.afterAll(() => {
  microsoft?.kill();
});

/** The development worker as it is used by hand, until no job of the organization is due. */
async function work(organizationId = owner.organizationId): Promise<string> {
  const child = spawn(
    process.execPath,
    [
      "node_modules/tsx/dist/cli.mjs",
      "--conditions=react-server",
      "scripts/dev-worker.ts",
      ...["start", "--organization", organizationId, "--once"],
    ],
    { env: { ...process.env, ...frontEnv() }, stdio: ["ignore", "pipe", "pipe"] },
  );
  let out = "";
  for (const s of [child.stdout, child.stderr]) s.on("data", (d) => (out += d));
  const code = await new Promise((resolve) => child.on("close", resolve));
  expect(code, out).toBe(0);
  for (const s of [staff, shoppers, other]) expect(out).not.toContain(s.secret);
  return out;
}

const enter = (page: Page) => signIn(page, owner);
const main = (page: Page) => page.locator("main");
const connectionId = async (displayName: string) => {
  const { data, error } = await admin()
    .from("cloud_connections")
    .select("id")
    .eq("organization_id", owner.organizationId)
    .eq("display_name", displayName)
    .single();
  if (error) throw error;
  return data.id;
};

/** Where Microsoft was asked for a token of this tenant. */
const signInsOf = async (tenantId: string) =>
  (await calls()).signIns
    .filter((s) => s.tenant === tenantId)
    .map((s) => `${s.for} ${s.app} ${s.ok ? "accepted" : "refused"}`);
const connections = async () => {
  const { data, error } = await admin()
    .from("cloud_connections")
    .select("id")
    .eq("organization_id", owner.organizationId);
  if (error) throw error;
  return data;
};
/** The stored envelopes of the organization, to see which of them an action changes. */
const credentials = async () => {
  const sql = rawDb();
  try {
    return (
      await sql<{ connection_id: string; ciphertext: string; revision: string }[]>`
        select connection_id, ciphertext, revision::text from private.cloud_credentials
         where organization_id = ${owner.organizationId} order by connection_id`
    ).map((r) => ({ ...r }));
  } finally {
    await sql.end();
  }
};
const azureRow = (page: Page, id: string) => page.getByTestId(`azure-connection-${id}`);
/** One number of a directory on the client's page, by its label. */
const numberIn = (row: Locator, label: string) =>
  row
    .locator("dl > div")
    .filter({ has: row.page().getByText(label, { exact: true }) })
    .locator("dd")
    .first();
/** The numbers of one directory, as Identity shows them. */
async function expectNumbers(page: Page, id: string, numbers: Record<string, string>) {
  await page.goto(`/app/identity?connection=${id}`);
  for (const [list, text] of Object.entries(numbers))
    await expect(
      main(page).getByRole("button", { name: new RegExp(`^${list} ${text}`) }),
    ).toBeVisible();
  await page.goto("/app/connections");
}
const numbersOf = (d: Directory) => ({
  Users: `${n(d.users)}$`,
  Groups: `${n(d.groups)}$`,
  "App registrations": `${n(d.applications)}$`,
  "Enterprise applications": `${n(d.servicePrincipals)}$`,
});
/** A connected directory with every list current and its own numbers. */
async function expectDirectory(page: Page, id: string, d: Directory) {
  const row = page.getByTestId(`tenant-${d.tenantId}`).getByTestId(`graph-connection-${id}`);
  await expect(row.getByTestId("connection-status")).toHaveText("Connected");
  await expect(row.getByTestId("last-sync")).toBeVisible();
  await expect(row.getByTestId("data-notice")).toHaveCount(0);
  await expectNumbers(page, id, numbersOf(d));
}
async function chooseScope(page: Page, name: string) {
  await page.goto("/app/clients");
  await page
    .getByRole("combobox", { name: /Select client scope/ })
    .filter({ visible: true })
    .first()
    .click();
  await page.getByRole("option", { name }).click();
}

async function fill(form: Locator | Page, d: Pick<Directory, "tenantId" | "appId" | "secret">) {
  await form.getByLabel("Tenant ID").fill(d.tenantId);
  await form.getByLabel("Client ID").fill(d.appId);
  await form.getByLabel("Client secret").fill(d.secret);
}
async function newClient(page: Page, name: string) {
  await page.goto("/app/connections/new");
  await page.getByRole("button", { name: "New client" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill(name);
  await dialog.getByRole("button", { name: "Create client", exact: true }).click();
  await expect(page.getByTestId("chosen-client")).toContainText(name);
}
const verify = (form: Locator | Page) =>
  form.getByRole("button", { name: "Verify & connect" }).click();
const step3 = (page: Page) =>
  expect(page.getByRole("heading", { level: 2, name: /^Step 3 of 3/ })).toBeVisible({
    timeout: 30_000,
  });

test("a client gets Azure and Microsoft Graph with one App Registration", async ({ page }) => {
  test.setTimeout(180_000);
  await enter(page);
  await newClient(page, A.client);
  await page.getByRole("radio", { name: /^Azure \+ Entra ID/ }).check();
  await page.getByRole("radio", { name: /^One App Registration/ }).check();
  await page.getByRole("button", { name: "Continue" }).click();
  await fill(page, staff);
  await page.getByRole("checkbox", { name: /may read this directory/ }).check();
  await page.getByRole("checkbox", { name: /share one secret/ }).check();
  await verify(page);
  await step3(page);
  for (const s of A.subscriptions)
    await page.getByRole("checkbox", { name: s.name, exact: true }).check();
  await page.getByRole("button", { name: "Save & Sync" }).click();
  await expect(page).toHaveURL(/\/app\/connections$/);
  await work();

  await page.reload();
  await expectDirectory(page, await connectionId(`${A.client} (Microsoft Graph)`), staff);
  const azure = azureRow(page, await connectionId(A.client));
  await expect(azure.getByTestId("connection-status")).toHaveText("Connected");
  await expect(azure.getByTestId("subscription-notice")).toHaveCount(0);
  // Azure names two customer directories. Both are shown and nobody has signed in to them.
  for (const d of Object.values(LINKED_DIRECTORIES)) {
    const found = page.getByTestId(`tenant-${d.tenantId}`);
    await expect(found).toContainText(d.name);
    await expect(found.getByTestId("service-state")).toHaveText("Not connected");
    await expect(found).toContainText("Found in Azure. Nothing was read from it.");
    expect(await signInsOf(d.tenantId)).toEqual([]);
  }
  expect(await connections()).toHaveLength(2);
});

test("a second directory of the same client gets its own App Registration", async ({ page }) => {
  test.setTimeout(180_000);
  await enter(page);
  const before = await credentials();
  await page.goto("/app/connections");
  await page.getByRole("link", { name: `Connect Microsoft Graph for ${linked.name}` }).click();
  await expect(page.getByTestId("chosen-client")).toContainText(A.client);
  await expect(page.getByLabel("Tenant ID")).toHaveValue(shoppers.tenantId);
  await page.getByRole("checkbox", { name: /may read this directory/ }).check();

  // The application of the first directory does not exist in this one: nothing is stored.
  await fill(page, { ...shoppers, appId: staff.appId, secret: staff.secret });
  await verify(page);
  await expect(page.getByRole("heading", { name: "Confirm this tenant" })).toBeVisible();
  expect(await signInsOf(shoppers.tenantId)).toEqual([]);
  await page.getByRole("button", { name: "Confirm & connect" }).click();
  await expect(page.getByTestId("access-graph")).toBeVisible({ timeout: 30_000 });
  expect(await signInsOf(shoppers.tenantId)).toEqual([`graph ${staff.appId} refused`]);
  expect(await credentials()).toEqual(before);

  await page.getByLabel("Connection name").fill("Shoppers directory");
  await fill(page, shoppers);
  await verify(page);
  await page.getByRole("button", { name: "Confirm & connect" }).click();
  await step3(page);
  await page.getByRole("button", { name: "Start sync" }).click();
  await expect(page).toHaveURL(/\/app\/connections$/);
  await work();

  await page.reload();
  await expectDirectory(page, await connectionId("Shoppers directory"), shoppers);
  await expectDirectory(page, await connectionId(`${A.client} (Microsoft Graph)`), staff);
  // The other detected directory is still only detected.
  const detected = page.getByTestId(`tenant-${LINKED_DIRECTORIES.onlyDetected.tenantId}`);
  await expect(detected.getByTestId("service-state")).toHaveText("Not connected");
  expect(await signInsOf(LINKED_DIRECTORIES.onlyDetected.tenantId)).toEqual([]);
  // A credential of its own; those that were there are untouched.
  const after = await credentials();
  expect(after).toHaveLength(before.length + 1);
  expect(after).toEqual(expect.arrayContaining(before));
});

test("a second client gets an independent tenant, first with a permission missing", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const before = await credentials();
  await change("/app", {
    directory: "other",
    change: { permissions: ["User.ReadBasic.All", "Application.Read.All"] },
  });
  await enter(page);
  await newClient(page, B.client);
  await page.getByRole("radio", { name: /^Azure \+ Entra ID/ }).check();
  await page.getByRole("radio", { name: /^Two App Registrations/ }).check();
  await page.getByRole("button", { name: "Continue" }).click();
  const azure = page.getByRole("region", { name: "Azure", exact: true });
  const graph = page.getByRole("region", { name: "Microsoft Entra ID", exact: true });
  await fill(azure, B);
  await verify(azure);
  await expect(azure.getByRole("status")).toContainText("Azure connected", { timeout: 30_000 });
  await fill(graph, other);
  await graph.getByRole("checkbox", { name: /may read this directory/ }).check();
  await verify(graph);
  await step3(page);
  // What Microsoft did not allow is said before anything is read.
  const access = page.getByRole("region", { name: "Microsoft Graph" });
  await access.getByText("Access per list").click();
  await expect(access.getByTestId("check-group")).toContainText(/Group\.ReadBasic\.All/);
  await page.getByRole("checkbox", { name: B.subscriptions[0]!.name, exact: true }).check();
  await expect(page.getByTestId("review-summary")).toContainText("1 subscription, 1 not monitored");
  await page.getByRole("button", { name: "Save & Sync" }).click();
  await expect(page).toHaveURL(/\/app\/connections$/);
  await work();

  await page.reload();
  const id = await connectionId(`${B.client} Entra ID`);
  const row = page.getByTestId(`graph-connection-${id}`);
  await expect(row.getByTestId("connection-status")).toHaveText("Connected");
  await expect(row.getByTestId("data-notice")).toContainText("Data incomplete.");
  await expectNumbers(page, id, { ...numbersOf(other), Groups: "Unavailable$" });
  await page.goto(`/app/identity?connection=${id}`);
  await expect(page.getByTestId("read-group")).toContainText(
    /refused access to groups.*Group\.ReadBasic\.All.*No groups were read yet/,
  );
  await page.goto("/app/connections");

  // An administrator of that tenant grants it; the next synchronization completes the list.
  await change("/app", { directory: "other", change: { permissions: [...REQUIRED] } });
  await row.getByRole("button", { name: /^Sync now/ }).click();
  await expect(row.getByTestId("sync-activity")).toHaveText("Waiting to start");
  await work();
  await page.reload();
  await expectDirectory(page, id, other);
  expect(await credentials()).toEqual(expect.arrayContaining(before));
});

const TO = new Date().toISOString().slice(0, 10);
const FROM = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
const report = (type: string, client?: string) =>
  `/app/reports/view?type=${type}&from=${FROM}&to=${TO}${client ? `&client=${client}` : ""}`;
const clientId = async (name: string) => {
  const { data, error } = await admin()
    .from("clients")
    .select("id")
    .eq("organization_id", owner.organizationId)
    .eq("name", name)
    .single();
  if (error) throw error;
  return data.id;
};
const names = {
  staff: `${A.client} (Microsoft Graph)`,
  shoppers: "Shoppers directory",
  other: `${B.client} Entra ID`,
};
const NUMBERS = [
  ["user", "users"],
  ["group", "groups"],
  ["application", "applications"],
  ["service_principal", "servicePrincipals"],
] as const;
const LISTS = {
  user: "Users",
  group: "Groups",
  application: "App registrations",
  service_principal: "Enterprise applications",
} as const;
/** The text of a page once nothing is loading and it no longer changes. */
async function textOf(page: Page, url: string) {
  await page.goto(url);
  await page.waitForLoadState("networkidle");
  let text = "";
  await expect(async () => {
    const before = text;
    text = (await main(page).innerText()).replace(/\s+/g, " ");
    expect(await page.locator("main .animate-pulse").count()).toBe(0);
    expect(text).toBe(before);
  }).toPass({ intervals: [300, 500, 500, 1000], timeout: 30_000 });
  return text;
}

test("every page shows the same numbers, for all clients and for each one", async ({ page }) => {
  test.setTimeout(240_000);
  // What is stored: every object under its own connection and tenant, nothing more or less.
  const ids = Object.fromEntries(
    await Promise.all(Object.entries(names).map(async ([k, v]) => [k, await connectionId(v)])),
  ) as Record<keyof typeof names, string>;
  const sql = rawDb();
  const stored = await sql<{ row: string }[]>`
    select concat_ws(' ', connection_id, tenant_id, object_type, count(*)) as row
      from public.directory_objects where organization_id = ${owner.organizationId}
     group by connection_id, tenant_id, object_type`.finally(() => sql.end());
  expect(stored.map((r) => r.row).sort()).toEqual(
    (Object.keys(names) as (keyof typeof names)[])
      .flatMap((k) =>
        NUMBERS.map(
          ([type, key]) => `${ids[k]} ${DIRECTORIES[k].tenantId} ${type} ${DIRECTORIES[k][key]}`,
        ),
      )
      .sort(),
  );

  await enter(page);
  for (const [scope, keys, facts] of [
    ["All clients", ["staff", "shoppers", "other"], ["Resources 11", "€83.83 + $51.51"]],
    [A.client, ["staff", "shoppers"], ["Resources 6", "€83.83"]],
    [B.client, ["other"], ["Resources 5", "$51.51"]],
  ] as const) {
    await chooseScope(page, scope);
    await page.goto("/app/identity");
    await expect(page.getByTestId(/^tenant-/)).toHaveCount(keys.length);
    for (const k of keys)
      for (const [type, key] of NUMBERS)
        await expect(
          page.getByTestId(`tenant-${ids[k]}`).getByTestId(`list-${type}`),
        ).toContainText(n(DIRECTORIES[k][key]));
    const dashboard = await textOf(page, "/app");
    for (const f of facts) expect(dashboard, scope).toContain(f);
    // Azure and every directory: a connection that is not listed here would not be missed.
    for (const k of Object.keys(names) as (keyof typeof names)[])
      expect(dashboard.includes(names[k]), `${scope}: ${names[k]}`).toBe(
        (keys as readonly string[]).includes(k),
      );
    const reports = await textOf(
      page,
      report("identity", scope === "All clients" ? undefined : await clientId(scope)),
    );
    for (const d of Object.values(DIRECTORIES)) {
      const shown = keys.some((k) => DIRECTORIES[k] === d);
      expect(reports.includes(d.tenantId), `${scope} ${d.key}`).toBe(shown);
      if (!shown) continue;
      // Each number in the row of its own directory and list, and one row per list.
      const rows = main(page).getByRole("row").filter({ hasText: d.tenantId });
      await expect(rows).toHaveCount(NUMBERS.length);
      for (const [type, key] of NUMBERS)
        await expect(
          rows
            .filter({ has: page.getByRole("cell", { name: LISTS[type], exact: true }) })
            .getByRole("cell")
            .nth(3), // Client, Directory, List, Count
        ).toHaveText(n(d[key]));
    }
    // Azure names it, so the report says that it is missing.
    expect(reports.includes(LINKED_DIRECTORIES.onlyDetected.name)).toBe(scope !== B.client);
  }

  const clients = await textOf(page, "/app/clients");
  expect(clients).toMatch(
    /Rehearsal Client A .* 6 resources .*\(2 directories\).*Rehearsal Client B/,
  );
  expect(clients).toMatch(/Rehearsal Client B .* 5 resources .* Microsoft Graph connected/);
  for (const [client, keys] of [
    [A.client, ["staff", "shoppers"]],
    [B.client, ["other"]],
  ] as const) {
    await page.goto(`/app/clients/${await clientId(client)}`);
    // The directories themselves: the badge with their type is called "directory-type".
    await expect(page.getByTestId(/^directory-[0-9a-f]{8}-/)).toHaveCount(keys.length);
    for (const k of keys)
      for (const [type, key] of NUMBERS)
        await expect(numberIn(page.getByTestId(`directory-${ids[k]}`), LISTS[type])).toHaveText(
          n(DIRECTORIES[k][key]),
        );
  }

  // Beyond the first 1,000: the total, and a person who stands behind them.
  const list = `/app/identity?tab=users&connection=${ids.shoppers}`;
  // The scope is still client B: a link to a directory of client A shows whose it is, not its data.
  const elsewhere = await textOf(page, list);
  expect(elsewhere).toContain(`This directory belongs to ${A.client}, not to the selected client.`);
  expect(elsewhere).not.toContain("DIR-E2");
  await chooseScope(page, A.client);
  expect(await textOf(page, list)).toContain(n(shoppers.users));
  await main(page).getByRole("searchbox").fill("Person2310");
  await expect(main(page).getByRole("row")).toHaveCount(2); // the header and the one found
  await expect(main(page).getByRole("row").last()).toContainText("DIR-E2 Person2310");
});

test("members see only their clients, and another organization nothing", async ({ browser }) => {
  test.setTimeout(240_000);
  const b = await clientId(B.client);
  const [engineer, finance, stranger] = await Promise.all([
    createOrganizationMember(owner.organizationId, "onboarding-b", "cloud_engineer", [b]),
    createOrganizationMember(owner.organizationId, "onboarding-finance", "finance"),
    createUserWithOrganization("onboarding-stranger"),
  ]);
  const a = await clientId(A.client);
  const shoppersId = await connectionId(names.shoppers);
  const pages = [
    "/app",
    "/app/identity",
    "/app/identity?tab=users",
    `/app/identity?tab=users&connection=${shoppersId}`,
    "/app/connections",
    `/app/connections?connection=${shoppersId}`,
    "/app/clients",
    `/app/clients/${a}`,
    "/app/actions",
    "/app/notifications",
    report("identity"),
    report("identity", a),
    report("executive"),
  ];
  const secretOf = (d: Directory) => [`${d.key} Person`, `${d.key} App`, `${d.key} Enterprise`];
  const cases = [
    [
      engineer,
      [other.tenantId, `${other.key} Person`, n(other.users)],
      [
        ...[staff, shoppers].flatMap((d) => [...secretOf(d), d.tenantId]),
        ...[A.client, names.shoppers, linked.name, LINKED_DIRECTORIES.onlyDetected.name],
      ],
    ],
    // Sees every client, and nothing of what is inside a directory.
    [finance, [A.client, B.client], [staff, shoppers, other].flatMap(secretOf)],
    [
      stranger,
      [],
      [
        ...[staff, shoppers, other].flatMap((d) => [...secretOf(d), d.tenantId]),
        ...[A.client, B.client, names.shoppers],
      ],
    ],
  ] as const;
  const look = async ([user, sees, never]: (typeof cases)[number]) => {
    const page = await (await browser.newContext()).newPage();
    await signIn(page, user);
    let all = "";
    for (const url of pages) {
      const text = await textOf(page, url);
      for (const word of never) expect(text, `${user.email} ${url}`).not.toContain(word);
      all += text;
    }
    for (const word of sees) expect(all, user.email).toContain(word);
    await page.context().close();
  };
  await Promise.all(cases.map(look));
});

test("a directory that fails leaves the other connections alone, and gets its own new secret", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await enter(page);
  const before = await credentials();
  const ids = {
    staff: await connectionId(names.staff),
    shoppers: await connectionId(names.shoppers),
    other: await connectionId(names.other),
  };
  const row = page.getByTestId(`graph-connection-${ids.shoppers}`);
  const buttons = page.getByRole("button", { name: /^Sync now/ });
  /** A connection that already has a synchronization waiting offers no second one. */
  const syncAll = async (waiting: number) => {
    await page.goto("/app/connections");
    await expect(buttons).toHaveCount(5);
    await expect(page.getByText("A sync is already queued.")).toHaveCount(waiting);
    await expect(page.getByText("Checking whether a sync is already active.")).toHaveCount(0);
    for (const b of await buttons.all()) if (await b.isEnabled()) await b.click();
    await expect(
      page.getByTestId("sync-activity").filter({ hasText: "Waiting to start" }),
    ).toHaveCount(5);
    await work();
    await page.reload();
  };

  // Microsoft no longer accepts the secret of one directory; a page of another one is missing.
  await change("/app", { directory: "shoppers", change: { signIn: "secret_expired" } });
  await change("/fault", {
    directory: "staff",
    source: "servicePrincipals",
    fault: { status: 503, code: "ServiceUnavailable", fromPage: 1 },
  });
  await syncAll(0);
  // It says what happened, and keeps showing what was read before, with its age.
  await expect(row.getByTestId("connection-status")).not.toHaveText("Connected");
  await expect(row.getByTestId("status-detail")).toContainText("What to check");
  await expectNumbers(page, ids.shoppers, { Users: n(shoppers.users) });
  await expectDirectory(page, ids.other, other);
  for (const name of [A.client, `${B.client} Azure`])
    await expect(
      azureRow(page, await connectionId(name)).getByTestId("connection-status"),
    ).toHaveText("Connected");
  const staffRow = page.getByTestId(`graph-connection-${ids.staff}`);
  await expect(staffRow.getByTestId("data-notice")).toContainText("Data incomplete.");
  // Only its first page arrived; the older complete list stays whole and says that it is older.
  await expectNumbers(page, ids.staff, numbersOf(staff));
  await page.goto(`/app/identity?connection=${ids.staff}`);
  await expect(page.getByTestId("read-service_principal")).toContainText(
    /Showing data of \d+ \w+ \d{4}/,
  );
  await expect(page.getByTestId("read-user")).toHaveCount(0);
  await page.goto("/app/connections");
  // That list and the two relations of the same objects are tried again by themselves, nothing else. The time until then is skipped here.
  const { data: retry, error } = await admin()
    .from("sync_jobs")
    .update({ run_after: new Date().toISOString() })
    .eq("organization_id", owner.organizationId)
    .eq("status", "queued")
    .select("connection_id, retry_capabilities");
  expect(error).toBeNull();
  expect(retry).toEqual([
    {
      connection_id: ids.staff,
      retry_capabilities: [
        "directory_granted_permissions",
        "directory_service_principal_owners",
        "directory_service_principals",
      ],
    },
  ]);

  // A new secret for that directory only.
  await change("/fault", { directory: "staff", source: "servicePrincipals", fault: null });
  await work();
  await page.reload();
  await expectDirectory(page, ids.staff, staff);
  const renewed = "TEST_ONLY_mock_graph_e2_renewed";
  await change("/app", { directory: "shoppers", change: { signIn: null, secret: renewed } });
  await page.goto(`/app/connections?connection=${ids.shoppers}`);
  const sheet = page.getByRole("dialog");
  await sheet.getByRole("tab", { name: "Authentication" }).click();
  await sheet.getByRole("button", { name: /^Replace secret/ }).click();
  const dialog = page.getByRole("dialog").last();
  await dialog.getByLabel(/^New client secret/).fill(renewed);
  await dialog.getByRole("button", { name: "Verify and replace" }).click();
  await expect(page.getByText("Secret replaced", { exact: true })).toBeVisible({ timeout: 30_000 });
  const after = await credentials();
  const changed = after.filter((c) => !before.some((x) => x.ciphertext === c.ciphertext));
  expect(changed.map((c) => c.connection_id)).toEqual([ids.shoppers]);
  expect(after).toHaveLength(before.length);
  // The new secret queued a synchronization of that directory by itself.
  await syncAll(1);
  await expectDirectory(page, ids.staff, staff);
  await expectDirectory(page, ids.shoppers, shoppers);
  await expectDirectory(page, ids.other, other);
});

test("Microsoft was asked only for connected tenants, only to read", async () => {
  const { signIns, graph, azure } = await calls();
  const pairs = new Set(signIns.filter((s) => s.ok).map((s) => `${s.for} ${s.tenant} ${s.app}`));
  expect([...pairs].sort()).toEqual(
    [
      `azure ${A.tenantId} ${A.appId}`,
      `azure ${B.tenantId} ${B.appId}`,
      ...[staff, shoppers, other].map((d) => `graph ${d.tenantId} ${d.appId}`),
    ].sort(),
  );
  expect(await signInsOf(LINKED_DIRECTORIES.onlyDetected.tenantId)).toEqual([]);
  expect(new Set(graph.map((c) => c.method))).toEqual(new Set(["GET"]));
  expect(azure.filter((c) => c.crossTenant)).toEqual([]);
});

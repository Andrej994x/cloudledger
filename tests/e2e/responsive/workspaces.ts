import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, type Browser, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { generateDemoDataset } from "../../../src/lib/demo";
import { buildDemoSeedRows, insertDemoSeed } from "../../../src/lib/demo/seed";
import "../support/env";
import { emailedAuthLink } from "../support/mailpit";
import { signIn } from "../support/sign-in";
import {
  createConfirmedUser,
  createOrganizationClient,
  createOrganizationMember,
  createUserWithOrganization,
} from "../support/users";
import type { Access } from "./screens";

/**
 * Signed-in browser states for the responsive suite, on the disposable stack only (the global
 * setup has checked it). Every state is created once per test run and shared by its workers.
 * All data is synthetic: no connection has a credential and no synchronization is requested.
 */

/** Names as long as Azure and CloudLedger allow, with and without places to break a line. */
export const LONG = {
  organization: "Northwind Managed Cloud Services Holdings International (EMEA and APAC) GmbH",
  client: "Contoso Pharmaceuticals Research & Manufacturing International Holdings B.V.",
  resource:
    "a-very-long-virtual-machine-scale-set-name-for-the-production-payment-gateway-westeurope-01",
  unbroken:
    "AApplicationGatewayPublicIpAddressConfigurationForProductionWestEuropePrimaryRegion0001",
  group:
    "rg-contoso-pharmaceuticals-production-payment-gateway-shared-services-westeurope-primary-01",
  subscription: "Contoso Pharmaceuticals Production Shared Services Subscription EMEA",
  project: "Payment gateway replatforming and regional failover programme 2026–2028",
};

function admin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const host = new URL(url).hostname;
  if (host !== "127.0.0.1" && host !== "localhost")
    throw new Error(`Refusing to seed non-local Supabase (${host}).`);
  return createClient(url, process.env.SUPABASE_SECRET_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/** A workspace with the full synthetic estate, where some names are as long as possible. */
async function createDenseWorkspace() {
  const user = await createUserWithOrganization("dense", LONG.organization, { demo: true });
  const db = admin();
  const { data: environments, error } = await db
    .from("environments")
    .select("id, name")
    .eq("organization_id", user.organizationId);
  if (error) throw error;
  const rows = buildDemoSeedRows(generateDemoDataset(new Date()), {
    organizationId: user.organizationId,
    ownerId: user.id,
    environments,
  });
  rows.clients[0]!.name = LONG.client;
  rows.subscriptions[0]!.display_name = LONG.subscription;
  rows.projects[0]!.name = LONG.project;
  rows.resources[0]!.name = LONG.resource;
  rows.resources[1]!.name = LONG.unbroken;
  for (const r of rows.resources.slice(0, 12)) r.resource_group = LONG.group;
  await insertDemoSeed(db as never, rows, user.organizationId, user.id);
  // A member restricted to one client: signs in as `viewer`, and fills the list of members.
  const viewer = await createOrganizationMember(user.organizationId, "viewer", "viewer", [
    rows.clients[0]!.id!,
  ]);
  return { ...user, viewer };
}

const DIR = path.join("tests", "e2e", ".auth");
/** One folder per test run: every worker has the same parent process. */
const RUN = path.join(DIR, `responsive-${process.ppid}`);

async function once(name: string, create: () => Promise<unknown>): Promise<unknown> {
  mkdirSync(RUN, { recursive: true });
  const file = path.join(RUN, `${name}.json`);
  const lock = path.join(RUN, `${name}.lock`);
  for (let i = 0; i < 600; i++) {
    if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8"));
    try {
      mkdirSync(lock);
    } catch {
      await new Promise((r) => setTimeout(r, 250));
      continue;
    }
    try {
      const value = await create();
      writeFileSync(`${file}.part`, JSON.stringify(value));
      renameSync(`${file}.part`, file);
      return value;
    } finally {
      rmSync(lock, { recursive: true, force: true });
    }
  }
  throw new Error(`Timed out waiting for the ${name} workspace.`);
}

type Dense = Awaited<ReturnType<typeof createDenseWorkspace>>;
const dense = () => once("dense-user", createDenseWorkspace) as Promise<Dense>;

async function password(page: Page, user: { email: string; password: string }) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password", { exact: true }).fill(user.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

const SIGN_IN: Record<Exclude<Access, "public" | "demo">, (page: Page) => Promise<void>> = {
  dense: async (page) => signIn(page, await dense()),
  sparse: async (page) => signIn(page, await createUserWithOrganization("sparse", "Empty Org")),
  "first-client": async (page) => {
    const owner = await createUserWithOrganization("first-client", LONG.organization);
    await createOrganizationClient(owner.organizationId, LONG.client);
    await signIn(page, owner);
  },
  viewer: async (page) => signIn(page, (await dense()).viewer),
  "new-user": async (page) => {
    await password(page, await createConfirmedUser("responsive-new"));
    await page.waitForURL(/\/onboarding/);
  },
  "no-terms": async (page) => {
    await password(page, await createConfirmedUser("responsive-terms", { terms: false }));
    await page.waitForURL(/\/accept-terms/);
  },
  "mfa-challenge": async (page) => {
    await password(page, await createUserWithOrganization("responsive-mfa"));
    await page.waitForURL(/\/mfa/);
  },
  "mfa-enroll": async (page) => {
    await password(
      page,
      await createUserWithOrganization("responsive-enroll", undefined, { mfa: false }),
    );
    await page.waitForURL(/\/mfa/);
  },
  recovery: async (page) => {
    const user = await createConfirmedUser("responsive-recovery");
    await page.goto("/forgot-password");
    await page.getByLabel("Email address").fill(user.email);
    await page.getByRole("button", { name: "Send reset link" }).click();
    await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
    await page.goto(await emailedAuthLink(user.email, "Reset your CloudLedger password"));
    await page.waitForURL(/\/reset-password/);
  },
};

type StorageState = Awaited<ReturnType<Awaited<ReturnType<Browser["newContext"]>>["storageState"]>>;

/** Cookies of a browser signed in for this kind of access, plus "demo tour already seen". */
export async function storageFor(
  browser: Browser,
  baseURL: string,
  access: Access,
): Promise<StorageState> {
  const local = {
    origin: baseURL,
    localStorage: [{ name: "cloudledger.demo.tour.v1", value: "done" }],
  };
  if (access === "public" || access === "demo") return { cookies: [], origins: [local] };
  const state = (await once(access, async () => {
    const context = await browser.newContext({ baseURL });
    try {
      const page = await context.newPage();
      await SIGN_IN[access](page);
      return await context.storageState();
    } finally {
      await context.close();
    }
  })) as StorageState;
  return { cookies: state.cookies, origins: [local] };
}

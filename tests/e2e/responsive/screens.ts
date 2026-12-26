import type { Page } from "@playwright/test";

/**
 * Every user-facing screen of CloudLedger (C7.1 coverage inventory). A screen is a route, or
 * a tab or view of it that has its own layout. `tests/unit/responsive-screens.test.ts` fails
 * when a page exists in `src/app` that no screen covers.
 */
export type Access =
  /** No session. */
  | "public"
  /** The browser-only public demo. */
  | "demo"
  /** Owner of a workspace filled with the synthetic estate and very long names. */
  | "dense"
  /** Owner of an organization without any data (every empty state). */
  | "sparse"
  /** Owner of an organization with one client and no connection: the start of a connection. */
  | "first-client"
  /** Signed in, no organization yet. */
  | "new-user"
  /** Signed in, current Terms not accepted. */
  | "no-terms"
  /** Password accepted, authenticator code missing. */
  | "mfa-challenge"
  /** Password accepted, authenticator not set up. */
  | "mfa-enroll"
  /** Signed in through a password reset link. */
  | "recovery"
  /** Read-only member restricted to one client. */
  | "viewer";

export interface Screen {
  id: string;
  /** `src/app` page this screen covers, for the inventory check. */
  route: string;
  access: Access;
  path: string;
  /** Tab to open after loading, for tabs that are not in the URL. */
  tab?: string | RegExp;
  /** Follows the first matching link (detail pages, whose ids are not known before). */
  follow?: string;
  /** Extra step before measuring. */
  prepare?: (page: Page) => Promise<void>;
}

const s = (screen: Screen) => screen;

const PUBLIC: Screen[] = [
  s({ id: "landing", route: "/", access: "public", path: "/" }),
  s({ id: "security-trust", route: "/security", access: "public", path: "/security" }),
  s({ id: "login", route: "/login", access: "public", path: "/login" }),
  s({ id: "signup", route: "/signup", access: "public", path: "/signup" }),
  s({
    id: "signup-errors",
    route: "/signup",
    access: "public",
    path: "/signup",
    prepare: async (page) => {
      await page.getByRole("button", { name: "Create account", exact: true }).click();
      await page.locator("[aria-invalid=true]").first().waitFor();
    },
  }),
  s({
    id: "forgot-password-sent",
    route: "/forgot-password",
    access: "public",
    path: "/forgot-password",
    prepare: async (page) => {
      // Supabase answers the same way for an address without an account and sends nothing.
      await page.getByLabel("Email address").fill("nobody-with-a-long-address@cloudledger.test");
      await page.getByRole("button", { name: "Send reset link" }).click();
      await page.getByRole("heading", { name: "Check your email" }).waitFor();
    },
  }),
  s({
    id: "forgot-password",
    route: "/forgot-password",
    access: "public",
    path: "/forgot-password",
  }),
  s({
    id: "reset-password",
    route: "/reset-password",
    access: "recovery",
    path: "/reset-password",
  }),
  s({ id: "verify-email", route: "/verify-email", access: "public", path: "/verify-email" }),
  s({
    id: "verify-email-error",
    route: "/verify-email",
    access: "public",
    path: "/verify-email?error=link",
  }),
  s({ id: "terms", route: "/terms", access: "public", path: "/terms" }),
  s({ id: "privacy", route: "/privacy", access: "public", path: "/privacy" }),
  s({ id: "not-found", route: "/not-found", access: "public", path: "/no-such-page" }),
  s({
    id: "invite",
    route: "/invite/[token]",
    access: "new-user",
    path: "/invite/not-a-real-invitation-token",
  }),
  s({
    id: "invite-invalid",
    route: "/invite/[token]",
    access: "new-user",
    path: "/invite/not-a-real-invitation-token",
    prepare: async (page) => {
      await page.getByRole("button", { name: "Accept invitation" }).click();
      await page.getByRole("link", { name: "Go to CloudLedger" }).waitFor();
    },
  }),
  s({
    id: "email-verified",
    route: "/auth/verified",
    access: "new-user",
    path: "/auth/verified",
  }),
  s({ id: "onboarding", route: "/onboarding", access: "new-user", path: "/onboarding" }),
  s({ id: "accept-terms", route: "/accept-terms", access: "no-terms", path: "/accept-terms" }),
  s({ id: "mfa-challenge", route: "/mfa", access: "mfa-challenge", path: "/mfa" }),
  s({ id: "mfa-enroll", route: "/mfa", access: "mfa-enroll", path: "/mfa" }),
  s({
    id: "mfa-enroll-code",
    route: "/mfa",
    access: "mfa-enroll",
    path: "/mfa",
    prepare: async (page) => {
      await page.getByRole("button", { name: "Set up authenticator app" }).click();
      await page.getByRole("img", { name: /QR/i }).waitFor();
    },
  }),
];

/** Add connection: the client, what to see, how to sign in and what has to be approved. */
const CONNECT_START: Screen[] = (["client", "azure", "directory", "both"] as const).map((step) => ({
  id: `connect-start-${step}`,
  route: "/app/connections/new",
  access: "first-client",
  path: "/app/connections/new",
  prepare: async (page) => {
    if (step === "client") return;
    await page.getByRole("combobox", { name: "Client", exact: true }).click();
    await page.getByRole("option").first().click();
    const see = { azure: /^Azure resources/, directory: /^A Microsoft Entra/, both: /^Both/ };
    await page.getByRole("radio", { name: see[step] }).check();
    if (step === "both") await page.getByRole("radio", { name: /^Two App Registrations/ }).check();
    await page.getByRole("link", { name: "Continue" }).waitFor();
  },
}));

/** The steps of "Connect Azure" before CloudLedger would contact Azure. Nothing is submitted. */
const CONNECT: Screen[] = (["details", "prepare", "credentials", "errors"] as const).map(
  (step, i) => ({
    id: `connect-azure-${step}`,
    route: "/app/connections/new",
    access: "first-client",
    path: "/app/connections/new?type=azure",
    prepare: async (page) => {
      await page.getByRole("combobox", { name: "Client", exact: true }).click();
      await page.getByRole("option").first().click();
      await page.getByLabel("Connection name").fill("Contoso production tenant, Western Europe");
      if (i >= 1) await page.getByRole("button", { name: /Continue/ }).click();
      if (i >= 2) await page.getByRole("button", { name: /Enter credentials/ }).click();
      if (i >= 3) {
        await page.getByLabel("Directory (tenant) ID").fill("not-a-guid");
        await page.getByRole("button", { name: "Verify and connect" }).click();
        await page.getByText("Enter a GUID").first().waitFor();
      }
    },
  }),
);

/** The steps of "Connect Microsoft Graph" before Microsoft would be contacted. */
const CONNECT_GRAPH: Screen[] = (
  ["scope", "prepare", "credentials", "errors", "review"] as const
).map((step, i) => ({
  id: `connect-graph-${step}`,
  route: "/app/connections/new",
  access: "first-client",
  path: "/app/connections/new?type=graph",
  prepare: async (page) => {
    if (i >= 1) await page.getByRole("button", { name: /^Continue/ }).click();
    if (i >= 2) await page.getByRole("button", { name: /^Enter credentials/ }).click();
    if (step === "errors") {
      await page.getByLabel("Directory (tenant) ID").fill("not-a-guid");
      await page.getByRole("button", { name: /^Continue to review/ }).click();
      await page.getByText("Enter a GUID").first().waitFor();
    }
    if (step === "review") {
      await page.getByRole("combobox", { name: "Client", exact: true }).click();
      await page.getByRole("option").first().click();
      const guid = "00000000-0000-4000-8000-0000000000e1";
      await page.getByLabel("Connection name").fill("Contoso customers, Western Europe");
      await page.getByLabel("Directory (tenant) ID").fill(guid);
      await page.getByLabel("Application (client) ID").fill(guid);
      await page.getByLabel("Client secret value").fill("E2E_ONLY_not_a_secret");
      await page.getByRole("checkbox", { name: /whole tenant may be read/ }).check();
      await page.getByRole("button", { name: /^Continue to review/ }).click();
      await page.getByRole("heading", { name: "Review" }).waitFor();
    }
  },
}));

/** The steps of "One App Registration" with a new application, and its guide (GR-11). */
const CONNECT_SHARED: Screen[] = (
  ["application", "approvals", "guide", "credentials", "errors"] as const
).map((step) => ({
  id: `connect-shared-${step}`,
  route: "/app/connections/new",
  access: "first-client",
  path: "/app/connections/new?type=shared",
  prepare: async (page) => {
    await page.getByRole("radio", { name: /A new application/ }).check();
    if (step === "application") return;
    await page.getByRole("button", { name: /^Continue/ }).click();
    if (step === "approvals") return;
    if (step === "guide") {
      await page.getByRole("button", { name: "View guide" }).click();
      await page.getByRole("dialog").waitFor();
      return;
    }
    await page.getByRole("button", { name: /^Continue/ }).click();
    if (step === "credentials") return;
    await page.getByLabel("Directory (tenant) ID").fill("not-a-guid");
    await page.getByRole("button", { name: "Check and connect" }).click();
    await page.getByText("Enter a GUID").first().waitFor();
  },
}));

const REPORTS = [
  "executive",
  "client_infrastructure",
  "monthly_cost",
  "security_posture",
  "operational_health",
  "infrastructure_changes",
  "optimization",
  "governance",
  "identity",
] as const;

/** With several directories one is chosen first; with one directory its list is already open. */
async function chooseDirectory(page: Page) {
  const choose = page.getByRole("region", { name: "Choose a directory" });
  const table = page.locator("main tbody tr").first();
  await choose.or(table).first().waitFor({ timeout: 20_000 });
  if (await choose.isVisible()) await choose.getByRole("button").first().click();
  await table.waitFor({ timeout: 20_000 });
}

/** The 19 modules, their tabs and detail pages. The same for the demo and the product. */
function modules(access: "demo" | "dense" | "sparse" | "viewer"): Screen[] {
  const base = access === "demo" ? "/demo" : "/app";
  const m = (id: string, path: string, extra: Partial<Screen> = {}): Screen => ({
    id: `${access}-${id}`,
    route: `${base}${path.split("?")[0]}`,
    access,
    path: `${base}${path}`,
    ...extra,
  });
  const pages = [
    m("dashboard", ""),
    m("actions", "/actions"),
    m("clients", "/clients"),
    m("inventory", "/inventory"),
    m("map", "/map"),
    m("projects", "/projects"),
    m("costs", "/costs"),
    m("budgets", "/budgets"),
    m("security", "/security"),
    m("identity", "/identity"),
    m("monitoring", "/monitoring"),
    m("changes", "/changes"),
    m("recommendations", "/recommendations"),
    m("governance", "/governance"),
    m("connections", "/connections"),
    m("reports", "/reports"),
    m("notifications", "/notifications"),
    m("audit", "/audit"),
    m("settings", "/settings"),
  ];
  if (access === "viewer") return pages;
  if (access === "sparse") return [...pages, m("connections-new", "/connections/new")];
  const client = { route: `${base}/clients/[id]`, follow: `main a[href^="${base}/clients/"]` };
  const resource = {
    route: `${base}/inventory/[id]`,
    follow: `main tbody a[href^="${base}/inventory/"]`,
  };
  const tabs: Screen[] = [
    m("security-plans", "/security?tab=plans"),
    m("security-access", "/security?tab=access"),
    m("identity-choose", "/identity?tab=users"),
    m("identity-users", "/identity?tab=users", { prepare: chooseDirectory }),
    m("identity-groups", "/identity?tab=groups", { prepare: chooseDirectory }),
    m("identity-applications", "/identity?tab=applications", { prepare: chooseDirectory }),
    m("identity-enterprise", "/identity?tab=applications&view=enterprise", {
      prepare: chooseDirectory,
    }),
    m("identity-details", "/identity?tab=applications", {
      prepare: async (page) => {
        await chooseDirectory(page);
        await page.locator("main tbody button").first().click();
        await page.getByRole("dialog").waitFor();
      },
    }),
    m("monitoring-alerts", "/monitoring?tab=alerts"),
    m("monitoring-backup", "/monitoring?tab=backup"),
    m("monitoring-updates", "/monitoring?tab=updates"),
    m("monitoring-maintenance", "/monitoring?tab=maintenance"),
    m("monitoring-history", "/monitoring", { tab: /^Event history/ }),
    m("changes-azure", "/changes?tab=azure"),
    m("changes-activity", "/changes?tab=activity"),
    m("governance-policy", "/governance?tab=policy"),
    m("governance-locks", "/governance?tab=locks"),
    m("settings-members", "/settings?tab=members"),
    m("settings-data", "/settings?tab=data"),
    m("settings-profile", "/settings?tab=profile"),
    m("client-overview", "/clients", client),
    m("client-cloud", "/clients", { ...client, tab: "Connections & subscriptions" }),
    m("client-projects", "/clients", { ...client, tab: "Projects" }),
    ...[
      "Overview",
      "Relationships",
      "Costs",
      "Metrics",
      "Security & recommendations",
      "Changes",
      "Microsoft records",
      "Configuration",
    ].map((tab) =>
      m(`resource-${tab.toLowerCase().split(" ")[0]}`, "/inventory", { ...resource, tab }),
    ),
    m("map-list", "/map", {
      prepare: async (page) => {
        await page.getByRole("button", { name: "Relationships" }).click();
      },
    }),
    ...REPORTS.map((type) =>
      m(`report-${type.replaceAll("_", "-")}`, `/reports/view?type=${type}&from=FROM&to=TO`),
    ),
  ];
  const appOnly: Screen[] =
    access === "dense" ? [m("settings-security", "/settings?tab=security")] : [];
  return [...pages, ...tabs, ...appOnly];
}

export const SCREENS: Screen[] = [
  ...PUBLIC,
  ...CONNECT_START,
  ...CONNECT,
  ...CONNECT_GRAPH,
  ...CONNECT_SHARED,
  ...modules("demo"),
  ...modules("dense"),
  ...modules("sparse"),
  ...modules("viewer"),
];

const IDS = new Set(SCREENS.map((x) => x.id));

/**
 * Without `RESPONSIVE_FULL` (CI) a demo page is left out when the same page is measured in the
 * product with longer names; `tests/e2e/demo.spec.ts` opens the demo pages on small screens.
 */
export const SELECTED_SCREENS = SCREENS.filter(
  (x) =>
    process.env.RESPONSIVE_FULL === "1" ||
    x.access !== "demo" ||
    !IDS.has(x.id.replace(/^demo-/, "dense-")),
);

/** The current month to date, which the demo data always covers. */
export function resolvePath(path: string, today = new Date()): string {
  const iso = today.toISOString().slice(0, 10);
  const from = new Date(today.getTime() - 29 * 86_400_000).toISOString().slice(0, 10);
  return path.replace("FROM", from).replace("TO", iso);
}

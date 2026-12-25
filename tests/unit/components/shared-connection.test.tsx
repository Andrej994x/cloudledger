import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Plus } from "lucide-react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EstateRepository, Workspace } from "@/lib/data/repository";
import { WorkspaceProvider } from "@/lib/data/workspace-context";
import { failedCheckHealth } from "@/lib/domain/access-health";
import { MICROSOFT_DOCS } from "@/lib/domain/microsoft-docs";
import { SIGN_IN_MESSAGE } from "@/lib/domain/sign-in";
import type { Connection, GraphConnection } from "@/lib/domain/types";
import { ROLE_PERMISSIONS } from "@/lib/permissions";

/**
 * One or two App Registrations (GR-11): what each choice says, the guide behind it, one result
 * per service, and what disconnecting and replacing the secret mean when it is shared.
 */
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/app/connections/new",
  useSearchParams: () => new URLSearchParams(),
}));
const connectNew = vi.fn<(v: Record<string, unknown>) => Promise<unknown>>();
const connectStored = vi.fn<(v: Record<string, unknown>) => Promise<unknown>>();
const replaceShared = vi.fn<(v: Record<string, unknown>) => Promise<unknown>>();
vi.mock("@/server/shared-application-actions", () => ({
  connectSharedApplication: connectNew,
  connectWithStoredApplication: connectStored,
  replaceSharedSecret: replaceShared,
}));
const replaceAzure = vi.fn();
const revoke = vi.fn(async () => ({ ok: true }));
vi.mock("@/server/connection-actions", () => ({
  replaceConnectionSecret: replaceAzure,
  revokeConnectionCredential: revoke,
  deleteConnection: vi.fn(),
}));
vi.mock("@/server/graph-connection-actions", () => ({ replaceGraphSecret: vi.fn() }));
const success = vi.fn();
vi.mock("sonner", () => ({ toast: { success, error: vi.fn() } }));
const CLIENT = "00000000-0000-4000-8000-0000000000b1";
vi.mock("@/lib/data/scope-context", () => ({ useScope: () => ({ clientId: CLIENT }) }));

const { ChooseConnection } = await import("@/features/connections/choose-connection");
const { ConnectSharedWizard } = await import("@/features/connections/connect-shared-wizard");
const { ConnectionManagement } = await import("@/features/connections/connection-management");
const { ApplicationSection } = await import("@/features/connections/application-section");
const { AccessHealthLine, AccessHealthView } = await import("@/features/connections/access-health");
const { ConnectionBasics } = await import("@/features/connections/setup-guide");
const { ClientField, OptionCard } = await import("@/features/connections/wizard-parts");

const TENANT = "00000000-0000-4000-8000-0000000000d1";
const APP = "00000000-0000-4000-8000-0000000000e1";
const AZ = "00000000-0000-4000-8000-0000000000c1";
const GR = "00000000-0000-4000-8000-0000000000c2";
const base = {
  clientId: CLIENT,
  authMethod: "service_principal",
  externalTenantId: TENANT,
  applicationId: APP,
  status: "active",
  statusMessage: null,
  isSynthetic: false,
  capabilities: {},
  lastSyncAt: null,
};
const azure = (o: Partial<Connection> = {}) =>
  ({ ...base, id: AZ, provider: "azure", displayName: "Contoso", ...o }) as Connection;
const graph = (o: Partial<GraphConnection> = {}) =>
  ({
    ...base,
    id: GR,
    provider: "microsoft_graph",
    displayName: "Contoso Entra ID",
    permissionCheck: null,
    ...o,
  }) as GraphConnection;
const listClients = vi.fn<() => Promise<{ id: string; name: string }[]>>();
let rows: { azure: Connection[]; graph: GraphConnection[] };

function show(node: ReactNode) {
  const workspace = {
    mode: "live",
    basePath: "/app",
    organization: { id: "o", name: "Org", isDemo: false, settings: { stale_after_hours: 48 } },
    user: { id: "u", email: "u@one.example", fullName: "U" },
    role: "owner",
    permissions: ROLE_PERMISSIONS.owner,
    memberships: [],
  } as unknown as Workspace;
  const repository = {
    listClients,
    listConnections: async () => rows.azure,
    listGraphConnections: async () => rows.graph,
  } as unknown as EstateRepository;
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <WorkspaceProvider workspace={workspace} repository={repository}>
        {node}
      </WorkspaceProvider>
    </QueryClientProvider>,
  );
}
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const pick = async (name: RegExp) => fireEvent.click(await screen.findByRole("radio", { name }));
const tick = (name: RegExp) => fireEvent.click(screen.getByRole("checkbox", { name }));
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const text = () => document.body.textContent ?? "";

class NoResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
const available = { status: "available", source: "connection_check" };
const azureSide = {
  connected: true,
  connectionId: AZ,
  syncQueued: true,
  subscriptions: 2,
  capabilities: { inventory: available },
};
const graphSide = {
  connected: true,
  connectionId: GR,
  syncQueued: true,
  sources: { directory_users: available, directory_groups: available },
  permissions: {
    result: "read_only",
    checkedAt: "2026-12-25T10:00:00Z",
    write: [],
    extraRead: [],
    unclear: [],
    missing: [],
  },
};
const noConsent = {
  connected: false,
  error: "Microsoft refused every list.",
  health: failedCheckHealth("graph", {
    reason: "permission",
    message: "Microsoft refused every list.",
  }),
};

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", NoResizeObserver);
  vi.clearAllMocks();
  rows = { azure: [], graph: [] };
  listClients.mockResolvedValue([{ id: CLIENT, name: "Contoso Ltd" }]);
  connectNew.mockResolvedValue({ ok: true, azure: azureSide, graph: graphSide });
  connectStored.mockResolvedValue({ ok: true, graph: graphSide });
});

describe("the choice", () => {
  it("offers one or two applications and says what an exposed secret affects", () => {
    show(<ChooseConnection />);
    const card = (name: string) =>
      within(screen.getByRole("heading", { name: new RegExp(`^${name}`) }).closest("li")!);
    const two = card("Two App Registrations");
    expect(two.getByText("Only the service it belongs to is affected")).toBeVisible();
    expect(two.getByRole("link", { name: "Connect Azure" })).toHaveAttribute(
      "href",
      "/app/connections/new?type=azure",
    );
    expect(two.getByRole("link", { name: "Connect Microsoft Graph" })).toHaveAttribute(
      "href",
      "/app/connections/new?type=graph",
    );
    const one = card("One App Registration");
    expect(one.getByText("Azure and Microsoft Graph are both affected")).toBeVisible();
    expect(one.getByRole("link")).toHaveAttribute("href", "/app/connections/new?type=shared");
    expect(text()).toMatch(/Azure works without Microsoft Graph/);
    expect(text()).toMatch(/One\s+never includes the other/);
  });
});

describe("guidance in the wizards", () => {
  const open = () => {
    click("View guide");
    return within(screen.getByRole("dialog"));
  };
  const MODELS = [
    ["one", "both"],
    ["two", "azure"],
    ["two", "graph"],
  ] as const;

  it.each(MODELS)("%s application(s), %s: the short facts fit the choice", (model, service) => {
    show(<ConnectionBasics model={model} service={service} />);
    const facts = within(screen.getByRole("region", { name: "In short" }));
    expect(facts.getByText(/Directory \(tenant\) ID, Application \(client\) ID/)).toBeVisible();
    expect(!!facts.queryByText(/Azure RBAC role/)).toBe(service !== "graph");
    expect(!!facts.queryByText("Application permissions")).toBe(service !== "azure");
    expect(!!facts.queryByText(/in the background, without a signed-in/)).toBe(service !== "azure");
    expect(facts.getByText(/Azure works without/)).toBeVisible();
  });

  it.each(MODELS)("%s application(s), %s: the guide has only its own steps", (model, service) => {
    show(<ConnectionBasics model={model} service={service} />);
    const guide = open();
    const body = screen.getByRole("dialog").textContent ?? "";
    expect(guide.getByRole("heading", { name: /1\. Register the application/ })).toBeVisible();
    expect(body.includes("Access control (IAM)")).toBe(service !== "graph");
    expect(body.includes("Grant admin consent for")).toBe(service !== "azure");
    expect(body.includes("Why Application permissions")).toBe(service !== "azure");
    for (const p of ["User.ReadBasic.All", "Group.ReadBasic.All", "Application.Read.All"])
      expect(body.includes(p)).toBe(service !== "azure");
    // GR-02: nowhere is a broader permission suggested.
    expect(body).not.toContain("User.Read.All");
    if (model === "one") {
      expect(body).toMatch(/Whoever obtains the secret can use everything approved for Azure and/);
      expect(body).not.toMatch(/isolated/i);
    } else expect(body).toMatch(/An exposed secret opens only its own service/);
    expect(body).toMatch(/stay in Microsoft until they are removed there/);
    // Step numbers follow the chosen services without a gap.
    const numbers = [...body.matchAll(/(\d)\. (?:Register|Create|Azure:|Microsoft Graph:)/g)];
    expect(numbers.map((m) => Number(m[1]))).toEqual(service === "both" ? [1, 2, 3, 4] : [1, 2, 3]);
  });

  it.each(["azure", "graph"] as const)(
    "a connected application, adding %s: only its approval, no new application or secret (CX-Z-03)",
    (service) => {
      show(<ConnectionBasics model="one" service={service} existing />);
      expect(screen.getByText(/^Nothing to enter: the IDs and the secret/)).toBeVisible();
      const guide = open();
      const body = screen.getByRole("dialog").textContent ?? "";
      expect(guide.getByRole("heading", { name: "1. Find the application" })).toBeVisible();
      expect(body).toMatch(/Do not register another application and do not create another secret/);
      expect(body).not.toMatch(/New registration|New client secret/);
      expect(body.includes("2. Azure: assign the role")).toBe(service === "azure");
      expect(body.includes("2. Microsoft Graph: add")).toBe(service === "graph");
      expect(body).toMatch(/Whoever obtains the secret can use everything approved for Azure and/);
    },
  );

  it("a choice shows its radio button, not only a color", () => {
    const card = (checked: boolean) => (
      <OptionCard
        name="x"
        checked={checked}
        onSelect={() => {}}
        icon={Plus}
        title="A new application"
        description="…"
      />
    );
    const { rerender } = render(card(false));
    const radio = screen.getByRole("radio", { name: /A new application/ });
    expect(radio).not.toHaveClass("sr-only");
    expect(radio).not.toBeChecked();
    rerender(card(true));
    expect(radio).toBeChecked();
  });

  it("a failed list of clients is not shown as no client (CX-Z-05)", async () => {
    listClients.mockRejectedValueOnce(new Error("x"));
    show(<ClientField id="c" value="" onChange={() => {}} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load this data");
    expect(screen.queryByText(/Create a client first/)).toBeNull();
    click("Try again");
    expect(await screen.findByLabelText("Client")).toBeVisible();
  });

  it("links to Microsoft's own pages, opened separately and announced", () => {
    show(<ConnectionBasics model="one" service="both" />);
    const links = open().getAllByRole("link");
    const pages: string[] = Object.values(MICROSOFT_DOCS);
    expect(new Set(links.map((l) => l.getAttribute("href")))).toEqual(new Set(pages));
    for (const l of links) {
      expect(l).toHaveAccessibleName(/^Microsoft: .+opens in a new tab/);
      expect(l).toHaveAttribute("rel", expect.stringContaining("noreferrer"));
    }
    expect(pages.every((p) => p.startsWith("https://learn.microsoft.com/en-us/"))).toBe(true);
  });
});

describe("one new application", () => {
  async function fill() {
    show(<ConnectSharedWizard />);
    await pick(/A new application/);
    click(/^Continue/);
    click(/^Continue/);
    type("Connection name", "Contoso");
    type("Directory (tenant) ID", TENANT);
    type("Application (client) ID", APP);
    type("Client secret value", "TEST_ONLY_secret");
    tick(/whole tenant may be read/);
    tick(/One secret will open both/);
  }

  it("says that the identity is shared before anything is chosen", async () => {
    show(<ConnectSharedWizard />);
    expect(await screen.findByText("One identity for both")).toBeVisible();
    expect(text()).toMatch(/not isolated from each other/);
    await pick(/A new application/);
    click(/^Continue/);
    for (const name of [/Azure: a role/, /Microsoft Graph: application permissions/])
      expect(screen.getByRole("heading", { name })).toBeVisible();
  });

  it("shows one result per service and drops the secret", async () => {
    await fill();
    click("Check and connect");
    for (const name of ["Azure", "Microsoft Graph"]) {
      const side = within(await screen.findByRole("region", { name }));
      expect(side.getByText("Connected")).toBeVisible();
      expect(side.getByText(/Access confirmed, not read yet/)).toBeVisible();
    }
    expect(connectNew.mock.calls[0]![0]).toMatchObject({ clientId: CLIENT, sharedIdentity: true });
    expect(document.body.innerHTML).not.toContain("TEST_ONLY");
  });

  it("missing consent: Azure is connected, Graph names possible causes and checks", async () => {
    connectNew.mockResolvedValue({ ok: true, azure: azureSide, graph: noConsent });
    await fill();
    click("Check and connect");
    expect(await screen.findByText("One of two connected")).toBeVisible();
    const side = within(screen.getByRole("region", { name: "Microsoft Graph" }));
    expect(side.getByText("Not connected")).toBeVisible();
    expect(side.getByText(/Missing permission or consent/)).toBeVisible();
    expect(side.getByText("Possible causes")).toBeVisible();
    expect(side.getByText("What you can check")).toBeVisible();
    expect(
      within(screen.getByRole("region", { name: "Azure" })).getByText("Connected"),
    ).toBeVisible();
  });

  it("both refused: the answer of each service is announced and the form stays", async () => {
    connectNew.mockResolvedValue({
      ok: false,
      error: "Nothing was saved.",
      field: "clientSecret",
      health: {
        azure: failedCheckHealth("azure", {
          reason: "secret",
          message: SIGN_IN_MESSAGE.credential_rejected,
        }),
        graph: failedCheckHealth("graph", {
          reason: "secret",
          message: SIGN_IN_MESSAGE.secret_rejected,
        }),
      },
    });
    await fill();
    click("Check and connect");
    const alert = (await screen.findByTestId("access-azure")).closest('[role="alert"]')!;
    expect(alert).toHaveTextContent("Azure: Sign-in failed");
    expect(alert).toHaveTextContent("Microsoft Graph: Sign-in failed");
    expect(screen.getByLabelText("Client secret value")).toHaveAttribute("aria-invalid", "true");
  });

  it("is not sent without both confirmations", async () => {
    await fill();
    tick(/One secret will open both/);
    click("Check and connect");
    await waitFor(() => expect(screen.getAllByRole("alert").length).toBeGreaterThan(0));
    expect(connectNew).not.toHaveBeenCalled();
  });
});

describe("an application that is connected already", () => {
  async function toConnect() {
    click(/^Continue/);
    expect(text()).toMatch(/Do not create\s+another secret/);
    click(/^Continue/);
  }

  it("adds Microsoft Graph to Azure without asking for the secret", async () => {
    rows.azure = [azure()];
    show(<ConnectSharedWizard sourceId={AZ} />);
    expect(await screen.findByRole("radio", { name: /^Contoso/ })).toBeChecked();
    await toConnect();
    expect(screen.queryByLabelText(/secret/i, { selector: "input[type=password]" })).toBeNull();
    tick(/One secret will open both/);
    click("Check and connect Microsoft Graph");
    expect(await screen.findByText(/^Confirm that the whole tenant/)).toBeVisible();
    expect(connectStored).not.toHaveBeenCalled();
    tick(/whole tenant may be read/);
    click("Check and connect Microsoft Graph");
    await screen.findByRole("region", { name: "Microsoft Graph" });
    expect(connectStored.mock.calls[0]![0]).toMatchObject({ sourceId: AZ, wholeTenant: true });
    expect(screen.queryByRole("region", { name: "Azure" })).toBeNull();
  });

  it("adds Azure to Graph without the whole-tenant question", async () => {
    rows.graph = [graph()];
    connectStored.mockResolvedValue({ ok: true, azure: azureSide });
    show(<ConnectSharedWizard sourceId={GR} />);
    await screen.findByRole("radio", { name: /^Contoso Entra ID/ });
    await toConnect();
    expect(screen.queryByRole("checkbox", { name: /whole tenant/ })).toBeNull();
    tick(/One secret will open both/);
    click("Check and connect Azure");
    expect(await screen.findByRole("region", { name: "Azure" })).toBeVisible();
  });

  it("does not offer connections that cannot share", async () => {
    rows.azure = [
      azure({ id: "a1", displayName: "Both already" }),
      azure({ id: "a2", displayName: "Off", status: "disabled", applicationId: "x" }),
      azure({ id: "a3", displayName: "Consent", authMethod: "multi_tenant_consent" }),
    ];
    rows.graph = [graph()];
    show(<ConnectSharedWizard sourceId="a3" />);
    expect(await screen.findByText(/cannot be used here/)).toBeVisible();
    expect(screen.getAllByRole("radio")).toHaveLength(1);
  });
});

describe("managing a connection", () => {
  const manage = (c: Connection | GraphConnection, partner: Connection | GraphConnection | null) =>
    show(<ConnectionManagement connection={c} partner={partner} onRemoved={() => {}} />);

  it.each([
    ["Azure", azure(), graph(), "Microsoft Graph", /role assignments/],
    ["Microsoft Graph", graph(), azure(), "Azure", /revokes the consent/],
  ] as const)(
    "disconnecting %s: what changes here, what stays in Microsoft",
    async (own, c, partner, other, stays) => {
      manage(c, partner);
      click(`Disconnect ${own}`);
      const dialog = await screen.findByRole("alertdialog", { name: `Disconnect ${own}?` });
      expect(dialog).toHaveTextContent(`${other} continues with the same application`);
      expect(dialog).toHaveTextContent("In Microsoft Entra and Azure");
      expect(dialog).toHaveTextContent(stays);
      expect(dialog).toHaveTextContent(`Do not delete the application or its secret: ${other}`);
      fireEvent.click(within(dialog).getByRole("button", { name: "Disconnect" }));
      await waitFor(() => expect(revoke).toHaveBeenCalledWith(c.id));
      expect(revoke).toHaveBeenCalledOnce();
    },
  );

  it("replaces the secret for both and keeps a problem of one service on the screen", async () => {
    replaceShared.mockResolvedValue({
      ok: true,
      azure: { problem: null, syncQueued: true },
      graph: { problem: noConsent.health, syncQueued: true },
    });
    manage(azure(), graph());
    click("Replace secret for both");
    expect(await screen.findByRole("dialog")).toHaveTextContent(
      /for both connections or for neither/,
    );
    type("New client secret value", "TEST_ONLY_new");
    click("Verify and replace");
    const answers = await screen.findByRole("dialog", { name: "The secret was replaced for both" });
    expect(within(answers).getByTestId("access-graph")).toHaveTextContent("Missing permission");
    expect(within(answers).queryByTestId("access-azure")).toBeNull();
    expect(replaceAzure).not.toHaveBeenCalled();
  });

  it("a rejected secret names each service and keeps the form (CX-Y-03)", async () => {
    replaceShared.mockResolvedValue({
      ok: false,
      error: "Microsoft rejected the sign-in for Microsoft Graph and accepted it for Azure.",
      health: { graph: noConsent.health },
    });
    manage(azure(), graph());
    click("Replace secret for both");
    type("New client secret value", "TEST_ONLY_new");
    click("Verify and replace");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("accepted it for Azure");
    expect(within(alert).getByTestId("access-graph")).toBeVisible();
    expect(screen.getByLabelText("New client secret value")).not.toHaveAttribute(
      "aria-invalid",
      "true",
    );
  });

  it("a refused secret of a separate application shows the state of its own service", async () => {
    replaceAzure.mockResolvedValue({
      ok: false,
      error: SIGN_IN_MESSAGE.secret_expired,
      health: failedCheckHealth("azure", {
        reason: "invalid_credentials",
        message: SIGN_IN_MESSAGE.secret_expired,
      }),
    });
    manage(azure(), null);
    click("Replace secret");
    type("New client secret value", "TEST_ONLY_new");
    click("Verify and replace");
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByTestId("access-azure")).toHaveTextContent("Sign-in failed");
    expect(within(alert).queryByTestId("access-graph")).toBeNull();
  });

  it("says for which service no synchronization was queued (CX-Y-04)", async () => {
    replaceShared.mockResolvedValue({
      ok: true,
      azure: { problem: null, syncQueued: true },
      graph: { problem: null, syncQueued: false },
    });
    manage(azure(), graph());
    click("Replace secret for both");
    type("New client secret value", "TEST_ONLY_new");
    click("Verify and replace");
    await waitFor(() =>
      expect(success).toHaveBeenCalledWith(expect.any(String), {
        description: "No synchronization was queued for Microsoft Graph. Select Sync now there.",
      }),
    );
  });

  it("a disconnected service is reconnected with the shared secret, not with a new one", () => {
    manage(graph({ status: "disabled" }), azure());
    expect(screen.getByRole("link", { name: "Reconnect" })).toHaveAttribute(
      "href",
      `/app/connections/new?type=shared&source=${AZ}`,
    );
    expect(screen.queryByRole("button", { name: /Replace secret/ })).toBeNull();
  });

  it("an application of its own is managed as before", async () => {
    manage(azure(), null);
    expect(screen.getByRole("button", { name: "Replace secret" })).toBeVisible();
    click("Revoke credential");
    expect(await screen.findByRole("alertdialog")).not.toHaveTextContent("Microsoft Graph");
  });
});

describe("which application a connection uses", () => {
  const section = (
    c: Connection | GraphConnection,
    partner: Connection | GraphConnection | null | undefined,
    separate = false,
  ) => show(<ApplicationSection connection={c} partner={partner} separate={separate} manageable />);

  it("two applications", () => {
    section(azure(), null, true);
    expect(text()).toMatch(/Two App Registrations: this one serves only Azure/);
    expect(screen.queryByRole("link")).toBeNull();
  });
  it("one application, not described as isolated", () => {
    section(azure(), graph());
    expect(screen.getByRole("link", { name: "Contoso Entra ID" })).toBeVisible();
    expect(text()).toMatch(/separate; the identity is not/);
  });
  it("offers to add Graph to an existing Azure connection", () => {
    section(azure(), null);
    expect(
      screen.getByRole("link", { name: "Add Microsoft Graph with this application" }),
    ).toHaveAttribute("href", `/app/connections/new?type=shared&source=${AZ}`);
  });
  it("does not guess while the other list is unknown", () => {
    section(azure(), undefined);
    expect(text()).toMatch(/could not be read/);
    expect(screen.queryByRole("link")).toBeNull();
  });
});

describe("the state of a service on the screen", () => {
  it("shows words, possible causes and technical details on request", async () => {
    const health = { ...noConsent.health, detail: "groups: HTTP 403" };
    show(
      <>
        <AccessHealthLine health={health} service="Microsoft Graph" />
        <AccessHealthView health={health} service="Microsoft Graph" />
      </>,
    );
    expect(screen.getByTestId("access-state")).toHaveTextContent(
      "Microsoft Graph access: Missing permission or consent",
    );
    expect(text()).not.toContain("HTTP 403");
    click("View details: Microsoft Graph access");
    expect(await screen.findByText("groups: HTTP 403")).toBeVisible();
  });
  it("says nothing about causes when Microsoft named the reason", () => {
    const health = failedCheckHealth("azure", {
      reason: "secret",
      message: SIGN_IN_MESSAGE.secret_expired,
    });
    show(<AccessHealthView health={health} service="Azure" />);
    expect(text()).toMatch(/reports that the client secret has expired/);
    expect(text()).not.toMatch(/Possible cause/);
  });
});

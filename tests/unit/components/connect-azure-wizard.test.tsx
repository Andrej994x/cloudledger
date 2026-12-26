import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EstateRepository, SubscriptionChoiceInput, Workspace } from "@/lib/data/repository";
import { WorkspaceProvider } from "@/lib/data/workspace-context";
import { ROLE_PERMISSIONS } from "@/lib/permissions";

/** From the credential to the first synchronization: no data is collected before the choice. */
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/app/connections/new",
  useSearchParams: () => new URLSearchParams(),
}));
const connectServicePrincipal = vi.fn<(v: Record<string, unknown>) => Promise<unknown>>();
vi.mock("@/server/connection-actions", () => ({
  connectServicePrincipal,
  startMultiTenantConsent: vi.fn(),
}));
const connectSharedApplication = vi.fn<(v: Record<string, unknown>) => Promise<unknown>>();
vi.mock("@/server/shared-application-actions", () => ({
  connectSharedApplication,
  connectWithStoredApplication: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/data/scope-context", () => ({ useScope: () => ({ clientId: null }) }));
const { ConnectAzureWizard } = await import("@/features/connections/connect-azure-wizard");
const { ConnectSharedWizard } = await import("@/features/connections/connect-shared-wizard");

const CLIENT = "00000000-0000-4000-8000-0000000000b1";
const CONN = "00000000-0000-4000-8000-0000000000c1";
const GUID = "00000000-0000-4000-8000-0000000000d1";
const available = { status: "available", source: "connection_check" };
const connected = {
  ok: true,
  connectionId: CONN,
  next: "choose",
  syncQueued: false,
  capabilities: { inventory: available },
  subscriptions: [
    { subscriptionId: "s1", displayName: "Production", state: "Enabled" },
    { subscriptionId: "s2", displayName: "Sandbox", state: "Enabled" },
  ],
};
let subscriptions: object[];
const chooseSubscriptions = vi.fn<(v: SubscriptionChoiceInput) => Promise<void>>();
const requestSync = vi.fn<(id: string, kind?: string) => Promise<void>>();

function show(node: ReactNode) {
  const workspace = {
    mode: "live",
    basePath: "/app",
    organization: { id: "o", name: "Org", isDemo: false, settings: {} },
    user: { id: "u", email: "u@one.example", fullName: "U" },
    role: "owner",
    permissions: ROLE_PERMISSIONS.owner,
    memberships: [],
  } as unknown as Workspace;
  const repository = {
    listClients: async () => [{ id: CLIENT, name: "Contoso Ltd" }],
    listGraphConnections: async () => [],
    listConnections: async () => [
      {
        id: CONN,
        clientId: CLIENT,
        provider: "azure",
        displayName: "Contoso",
        status: "pending",
        isSynthetic: false,
        capabilities: {},
        lastSuccessfulSyncAt: null,
        newSubscriptions: "ask",
      },
    ],
    listSubscriptions: async () => subscriptions,
    getSyncStates: async () => ({ connections: [] }),
    chooseSubscriptions,
    requestSync,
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
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const row = (id: string, displayName: string) => ({
    id,
    clientId: CLIENT,
    connectionId: CONN,
    externalId: id,
    displayName,
    state: "Enabled",
    isSelected: false,
    choice: "waiting",
  });
  subscriptions = [row("s1", "Production"), row("s2", "Sandbox")];
  connectServicePrincipal.mockResolvedValue(connected);
  chooseSubscriptions.mockResolvedValue();
  requestSync.mockResolvedValue();
});

async function connect(props: { thenDirectory?: boolean } = {}) {
  show(<ConnectAzureWizard initialClientId={CLIENT} consentAvailable={false} {...props} />);
  expect(await screen.findByTestId("chosen-client")).toHaveTextContent("Client: Contoso Ltd");
  type("Connection name", "Contoso");
  click(/^Continue/);
  await waitFor(() => screen.getByRole("button", { name: /Enter credentials/ }));
  click(/Enter credentials/);
  type("Directory (tenant) ID", GUID);
  type("Application (client) ID", GUID);
  type("Client secret value", "TEST_ONLY_secret");
  click("Verify and connect");
}

describe("Connect Azure", () => {
  it("shows the found subscriptions before anything is read, and starts only what was chosen", async () => {
    await connect();
    expect(await screen.findByRole("checkbox", { name: "Production" })).not.toBeChecked();
    expect(connectServicePrincipal.mock.calls[0]![0]).toMatchObject({ clientId: CLIENT });
    expect(document.body).toHaveTextContent(
      /No data of a subscription is collected before you choose/,
    );
    expect(requestSync).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("checkbox", { name: "Production" }));
    click(/^Continue to review/);
    // Everything once more; the choice is not saved and nothing is read.
    const review = within(await screen.findByTestId("choice-review"));
    for (const t of [
      "Contoso Ltd",
      "Production",
      "1, nothing is read from them",
      "Require approval",
    ])
      expect(review.getByText(t)).toBeVisible();
    expect(chooseSubscriptions).not.toHaveBeenCalled();
    click("Back");
    expect(await screen.findByRole("checkbox", { name: "Production" })).toBeChecked();
    click(/^Continue to review/);
    click("Save and start the first synchronization");
    expect(
      await screen.findByText(/1 subscription monitored\. The first synchronization is queued/),
    ).toBeVisible();
    expect(chooseSubscriptions.mock.calls[0]![0]).toMatchObject({
      monitored: ["s1"],
      seen: { s1: "waiting", s2: "waiting" },
      newSubscriptions: "ask",
    });
    expect(requestSync).toHaveBeenCalledExactlyOnceWith(CONN);
    expect(document.body.innerHTML).not.toContain("TEST_ONLY");
  });

  it("the choice can wait; then nothing is said to be read", async () => {
    await connect();
    await screen.findByRole("checkbox", { name: "Production" });
    click("Choose later");
    expect(
      await screen.findByText(/No subscription is chosen, so no data is collected yet/),
    ).toBeVisible();
    expect(chooseSubscriptions).not.toHaveBeenCalled();
    expect(requestSync).not.toHaveBeenCalled();
    expect(screen.queryByRole("link", { name: /Continue with the directory/ })).toBeNull();
  });

  it("no subscription returned: the role is named and the list can be read again", async () => {
    subscriptions = [];
    connectServicePrincipal.mockResolvedValue({ ...connected, next: "look", subscriptions: [] });
    await connect();
    expect(await screen.findByText(/Either Azure returned none, or the list was/)).toBeVisible();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getByRole("button", { name: "Look for subscriptions" })).toBeInTheDocument();
  });

  it("two App Registrations: Azure is part 1, the directory of the same client follows", async () => {
    await connect({ thenDirectory: true });
    expect(screen.getByText(/Part 1 of 2: Azure/)).toBeVisible();
    await screen.findByRole("checkbox", { name: "Production" });
    click("Choose later");
    expect(
      await screen.findByRole("link", { name: /Continue with the directory/ }),
    ).toHaveAttribute("href", `/app/connections/new?type=graph&client=${CLIENT}`);
  });

  it("a client of the address that the reader does not see cannot be carried on", async () => {
    show(
      <ConnectAzureWizard
        initialClientId="00000000-0000-4000-8000-0000000000ff"
        consentAvailable={false}
      />,
    );
    expect(await screen.findByLabelText("Client")).toBeVisible();
    type("Connection name", "Contoso");
    click(/^Continue/);
    expect(await screen.findByText("Choose a client", { selector: "p" })).toBeVisible();
    expect(screen.queryByRole("button", { name: /Enter credentials/ })).toBeNull();
  });
});

describe("one App Registration for both", () => {
  it("the client comes from the start; Graph and Azure have their own result, Azure with its choice", async () => {
    connectSharedApplication.mockResolvedValue({
      ok: true,
      azure: {
        connected: true,
        connectionId: CONN,
        next: "choose",
        syncQueued: false,
        subscriptions: 2,
        capabilities: { inventory: available },
      },
      graph: {
        connected: true,
        connectionId: "g",
        syncQueued: true,
        sources: { directory_users: available },
        permissions: {
          result: "read_only",
          checkedAt: "2026-12-25T10:00:00Z",
          write: [],
          extraRead: [],
          unclear: [],
          missing: [],
        },
      },
    });
    show(<ConnectSharedWizard initialClientId={CLIENT} />);
    expect(await screen.findByTestId("chosen-client")).toHaveTextContent("Contoso Ltd");
    // The application was chosen at the start: the steps begin with the two approvals.
    expect(screen.getByRole("heading", { name: /Azure: a role/ })).toBeVisible();
    click(/^Continue/);
    type("Connection name", "Contoso");
    type("Directory (tenant) ID", GUID);
    type("Application (client) ID", GUID);
    type("Client secret value", "TEST_ONLY_secret");
    fireEvent.click(screen.getByRole("checkbox", { name: /whole tenant may be read/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /One secret will open both/ }));
    click("Check and connect");
    const azure = within(await screen.findByRole("region", { name: "Azure" }));
    expect(await azure.findByRole("checkbox", { name: "Sandbox" })).not.toBeChecked();
    expect(screen.getByRole("region", { name: "Microsoft Graph" })).toHaveTextContent("Connected");
    expect(connectSharedApplication.mock.calls[0]![0]).toMatchObject({ clientId: CLIENT });
    expect(requestSync).not.toHaveBeenCalled();
    fireEvent.click(azure.getByRole("checkbox", { name: "Sandbox" }));
    fireEvent.click(azure.getByRole("button", { name: /^Continue to review/ }));
    expect(await azure.findByText("Connected, with the same App Registration")).toBeVisible();
    fireEvent.click(azure.getByRole("button", { name: /start the first synchronization/ }));
    await waitFor(() => expect(requestSync).toHaveBeenCalledExactlyOnceWith(CONN));
    expect(chooseSubscriptions.mock.calls[0]![0]).toMatchObject({ monitored: ["s2"] });
  });
});

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Workspace } from "@/lib/data/repository";
import { WorkspaceProvider } from "@/lib/data/workspace-context";

import { ROLE_PERMISSIONS, type Role } from "@/lib/permissions";

/** Connecting Microsoft Graph (plan 6.1): what is said first, what is confirmed, what is kept. */
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/app/connections/new",
  useSearchParams: () => new URLSearchParams(),
}));
const CLIENT = vi.hoisted(() => "00000000-0000-4000-8000-0000000000b1");
const TENANT = "00000000-0000-4000-8000-0000000000d1";
const connect = vi.fn<(v: Record<string, unknown>) => Promise<unknown>>();
vi.mock("@/server/graph-connection-actions", () => ({
  connectMicrosoftGraph: connect,
  replaceGraphSecret: vi.fn(),
}));
vi.mock("@/server/connection-actions", () => ({}));
vi.mock("@/lib/data/hooks", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useClients: () => ({ data: [{ id: CLIENT, name: "Contoso" }], isLoading: false }),
}));
vi.mock("@/lib/data/scope-context", () => ({ useScope: () => ({ clientId: CLIENT }) }));
const { ConnectGraphWizard } = await import("@/features/connections/connect-graph-wizard");

function show({ role = "owner", isDemo = false }: { role?: Role; isDemo?: boolean } = {}) {
  const workspace = {
    mode: "live",
    basePath: "/app",
    organization: { id: "o", name: "Org", isDemo, settings: { stale_after_hours: 48 } },
    user: { id: "u", email: "u@one.example", fullName: "U" },
    role,
    permissions: ROLE_PERMISSIONS[role],
    memberships: [],
  } as unknown as Workspace;
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <WorkspaceProvider workspace={workspace} repository={{} as never}>
        <ConnectGraphWizard />
      </WorkspaceProvider>
    </QueryClientProvider>,
  );
}
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
/** The button shows "Checking access…" until the previous answer is processed. */
const confirm = async () =>
  fireEvent.click(await screen.findByRole("button", { name: "Confirm and connect" }));
const secretField = () => screen.getByLabelText("Client secret value") as HTMLInputElement;
async function fill({ whole = true } = {}) {
  click(/^Continue/);
  click(/^Enter credentials/);
  const type = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  type("Connection name", "Contoso Entra ID");
  type("Directory (tenant) ID", TENANT);
  type("Application (client) ID", "00000000-0000-4000-8000-0000000000e1");
  type("Client secret value", "TEST_ONLY_secret");
  if (whole) fireEvent.click(screen.getByRole("checkbox", { name: /whole tenant may be read/ }));
}
const done = {
  ok: true,
  connectionId: "c",
  syncQueued: true,
  sources: {
    directory_users: { status: "available", source: "connection_check" },
    directory_groups: {
      status: "missing_permission",
      source: "connection_check",
      message: "Needs Group.ReadBasic.All.",
    },
    directory_applications: { status: "available", source: "connection_check" },
    directory_service_principals: { status: "available", source: "connection_check" },
  },
  permissions: {
    result: "read_only",
    checkedAt: "2026-12-24T10:00:00Z",
    write: [],
    extraRead: [],
    unclear: [],
    missing: ["Group.ReadBasic.All"],
  },
};

// jsdom has no ResizeObserver, which the checkbox uses to measure itself.
class NoResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", NoResizeObserver);
  connect.mockReset();
  connect.mockResolvedValue(done);
});

describe("Connect Microsoft Graph", () => {
  it("first says what is read, that it is the whole tenant, and who approves it", () => {
    show();
    for (const p of ["User.ReadBasic.All", "Group.ReadBasic.All", "Application.Read.All"])
      expect(screen.getByText(p)).toBeInTheDocument();
    // GR-02 stays open: no broader permission is requested anywhere.
    expect(document.body.textContent).not.toContain("User.Read.All");
    expect(screen.getByText("This covers the whole tenant")).toBeInTheDocument();
    expect(
      screen.getByText(/Privileged Role Administrator or Global Administrator/),
    ).toBeInTheDocument();
  });

  it("asks for a separate application and warns against permissions that allow changes", () => {
    show();
    click(/^Continue/);
    expect(screen.getByText(/Do not use the application of the Azure connection/)).toBeVisible();
    expect(screen.getByText(/refuses an application when it finds one/)).toHaveTextContent(
      /If the permissions cannot be checked, the connection says .Not checked. instead of read-only/,
    );
    expect(document.body.textContent).not.toContain("User.Read.All");
  });

  it("does not submit without the confirmation for the whole tenant", async () => {
    show();
    await fill({ whole: false });
    click("Check and connect");
    expect(
      await screen.findByText(
        "Confirm that the whole tenant may be read and shown for this client",
      ),
    ).toBeInTheDocument();
    expect(connect).not.toHaveBeenCalled();
  });

  it("shows each list's result and does not keep the secret", async () => {
    show();
    await fill();
    click("Check and connect");
    expect(await screen.findByText("Connected", { exact: true })).toBeInTheDocument();
    expect(connect).toHaveBeenCalledOnce();
    expect(connect.mock.calls[0]![0]).toMatchObject({ clientId: CLIENT, tenantId: TENANT });
    expect(screen.getByTestId("check-group")).toHaveTextContent("Needs Group.ReadBasic.All.");
    expect(screen.getByText(/Until it finishes, Identity shows no counts/)).toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain("TEST_ONLY_secret");
  });

  it("a tenant that needs confirmation is sent again only after it, with the same codes", async () => {
    connect.mockResolvedValueOnce({
      ok: false,
      error: "Confirm",
      confirm: [
        { code: "tenant_in_other_clients", text: "This tenant is already used by Two." },
        { code: "unseen_clients", text: "You see only some clients." },
      ],
    });
    show();
    await fill();
    click("Check and connect");
    expect(await screen.findByText("This tenant is already used by Two.")).toBeInTheDocument();
    expect(screen.getByText("You see only some clients.")).toBeInTheDocument();
    expect(screen.getByText(/Nothing was sent to Microsoft or saved yet/)).toBeInTheDocument();
    expect(connect).toHaveBeenCalledOnce();
    await confirm();
    await waitFor(() => expect(connect).toHaveBeenCalledTimes(2));
    expect(connect.mock.calls[1]![0]).toMatchObject({
      confirmed: ["tenant_in_other_clients", "unseen_clients"],
    });
  });

  it("going back and submitting another tenant drops an earlier confirmation", async () => {
    connect.mockResolvedValue({
      ok: false,
      error: "Confirm",
      confirm: [{ code: "other_tenant", text: "Different tenant." }],
    });
    show();
    await fill();
    click("Check and connect");
    await screen.findByText("Different tenant.");
    await confirm();
    await waitFor(() => expect(connect).toHaveBeenCalledTimes(2));
    // Disabled until the second attempt has been answered.
    const back = screen.getByRole("button", { name: "Back" });
    await waitFor(() => expect(back).toBeEnabled());
    fireEvent.click(back);
    fireEvent.change(await screen.findByLabelText("Directory (tenant) ID"), {
      target: { value: "00000000-0000-4000-8000-0000000000d2" },
    });
    click("Check and connect");
    await waitFor(() => expect(connect).toHaveBeenCalledTimes(3));
    expect(connect.mock.calls[2]![0]).toMatchObject({ confirmed: [] });
  });

  it("a refusal is announced and stays on the form with the field marked", async () => {
    connect.mockResolvedValue({
      ok: false,
      error: "Microsoft rejected the client secret.",
      field: "clientSecret",
    });
    show();
    await fill();
    click("Check and connect");
    // Announced above the form, and named at the field.
    expect((await screen.findAllByRole("alert")).map((a) => a.textContent)).toContain(
      "Microsoft rejected the client secret.",
    );
    expect(secretField()).toHaveAttribute("aria-invalid", "true");
    expect(secretField().type).toBe("password");
  });

  it("not in a demo workspace and not without permission", () => {
    show({ isDemo: true });
    expect(screen.getByText("Not available in a demo workspace")).toBeInTheDocument();
    show({ role: "security_analyst" });
    expect(screen.getByText("You cannot connect tenants")).toBeInTheDocument();
    expect(screen.queryByLabelText("Client secret value")).toBeNull();
  });
});

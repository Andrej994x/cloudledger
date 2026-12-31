import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EstateRepository, SubscriptionChoiceInput, Workspace } from "@/lib/data/repository";
import { WorkspaceProvider } from "@/lib/data/workspace-context";
import type { Connection, ConnectionSyncState, Subscription } from "@/lib/domain/types";
import { ROLE_PERMISSIONS, type Role } from "@/lib/permissions";

/** Choosing what is read of an Azure connection, before the first synchronization and later. */
const toast = { success: vi.fn(), warning: vi.fn(), error: vi.fn() };
vi.mock("sonner", () => ({ toast }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/data/scope-context", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useScope: () => ({ clientId: null, setClientId: vi.fn(), setRefinement: vi.fn() }),
}));
const { SubscriptionChoice } = await import("@/features/connections/subscription-choice");

const connection = (o: Partial<Connection> = {}) =>
  ({
    id: "c",
    clientId: "client",
    provider: "azure",
    displayName: "Contoso",
    status: "pending",
    isSynthetic: false,
    capabilities: {},
    lastSyncAt: null,
    lastSuccessfulSyncAt: null,
    newSubscriptions: "ask",
    ...o,
  }) as Connection;
const sub = (n: number, o: Partial<Subscription> = {}) =>
  ({
    id: `s${n}`,
    clientId: "client",
    connectionId: "c",
    provider: "azure",
    externalId: `0000000${n}-0000-4000-8000-000000000000`,
    displayName: `Sub ${n}`,
    state: "Enabled",
    isSelected: false,
    choice: "waiting",
    ...o,
  }) as Subscription;
const chosen = { isSelected: true, choice: "person" } as const;

let conn: Connection;
let subs: Subscription[];
const chooseSubscriptions = vi.fn<(v: SubscriptionChoiceInput) => Promise<void>>();
const requestSync = vi.fn<(id: string, kind?: string) => Promise<void>>();
const listSubscriptions = vi.fn<() => Promise<Subscription[]>>();
const idle: ConnectionSyncState = {
  connectionId: "c",
  active: [],
  lastFinished: null,
  capabilities: {},
} as unknown as ConnectionSyncState;

function show({
  role = "owner",
  manageable = true,
  state = idle,
}: { role?: Role; manageable?: boolean; state?: ConnectionSyncState | undefined | null } = {}) {
  const workspace = {
    mode: "live",
    basePath: "/app",
    organization: { id: "o", name: "Org", isDemo: false, settings: {} },
    user: { id: "u", email: "u@one.example", fullName: "U" },
    role,
    permissions: ROLE_PERMISSIONS[role],
    memberships: [],
  } as unknown as Workspace;
  const repository = {
    listConnections: async () => [conn],
    listSubscriptions,
    chooseSubscriptions,
    requestSync,
  } as unknown as EstateRepository;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <WorkspaceProvider workspace={workspace} repository={repository}>
        <SubscriptionChoice
          connectionId="c"
          clientId="client"
          state={state}
          manageable={manageable}
        />
      </WorkspaceProvider>
    </QueryClientProvider>,
  );
  return { client };
}
const box = (name: string) => screen.findByRole("checkbox", { name });
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));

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
  conn = connection();
  subs = [sub(1), sub(2), sub(3)];
  listSubscriptions.mockImplementation(async () => subs);
  chooseSubscriptions.mockResolvedValue();
  requestSync.mockResolvedValue();
});

describe("before the first synchronization", () => {
  it("nothing is selected in advance, and nothing is read until it is saved", async () => {
    show();
    for (const n of [1, 2, 3]) expect(await box(`Sub ${n}`)).not.toBeChecked();
    expect(screen.getByTestId("subscriptions-waiting")).toHaveTextContent(
      "3 subscriptions found. Nothing is read before you choose.",
    );
    expect(screen.getByRole("radio", { name: /^Require approval/ })).toBeChecked();
    expect(screen.queryByRole("button", { name: "Save & Sync" })).toBeNull();
    expect(chooseSubscriptions).not.toHaveBeenCalled();
    expect(requestSync).not.toHaveBeenCalled();
  });

  it("saves exactly what was selected, then asks for the synchronization", async () => {
    show();
    fireEvent.click(await box("Sub 2"));
    expect(document.body).toHaveTextContent("1 of 3 selected");
    click("Save & Sync");
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("1 subscription monitored", {
        description: "The sync is queued.",
      }),
    );
    expect(chooseSubscriptions).toHaveBeenCalledExactlyOnceWith({
      connectionId: "c",
      seen: { s1: "waiting", s2: "waiting", s3: "waiting" },
      seenNewSubscriptions: "ask",
      monitored: ["s2"],
      newSubscriptions: "ask",
    });
    expect(requestSync.mock.calls).toEqual([["c"]]);
    expect(chooseSubscriptions.mock.invocationCallOrder[0]).toBeLessThan(
      requestSync.mock.invocationCallOrder[0]!,
    );
  });

  it("can be saved without starting anything", async () => {
    show();
    fireEvent.click(await box("Sub 1"));
    click("Save only");
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("1 subscription monitored", {
        description: undefined,
      }),
    );
    expect(requestSync).not.toHaveBeenCalled();
  });

  it("a choice that was not saved starts nothing and stays on the screen", async () => {
    chooseSubscriptions.mockRejectedValue(new Error("offline"));
    show();
    fireEvent.click(await box("Sub 1"));
    click("Save & Sync");
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(requestSync).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    expect(await box("Sub 1")).toBeChecked();
  });

  it("a saved choice without a queued synchronization is not reported as started", async () => {
    requestSync.mockRejectedValue(new Error("limit"));
    show();
    fireEvent.click(await box("Sub 1"));
    click("Save & Sync");
    await waitFor(() =>
      expect(toast.warning).toHaveBeenCalledWith(
        "1 subscription monitored, but not every sync was queued",
        { description: "limit" },
      ),
    );
    expect(chooseSubscriptions).toHaveBeenCalledOnce();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("choosing none is possible, said, and starts nothing", async () => {
    show();
    await box("Sub 1");
    expect(screen.getByText(/Nothing is selected, so nothing is read/)).toBeVisible();
    click("Save choice");
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("0 subscriptions monitored", {
        description: undefined,
      }),
    );
    expect(chooseSubscriptions.mock.calls[0]![0]).toMatchObject({ monitored: [] });
    expect(requestSync).not.toHaveBeenCalled();
  });

  it("a long list can be filtered; select all then means what is shown", async () => {
    subs = Array.from({ length: 12 }, (_, i) =>
      sub(i + 1, { displayName: i < 2 ? `Prod ${i}` : `Dev ${i}` }),
    );
    show();
    const filter = await screen.findByRole("searchbox", { name: /Filter by name/ });
    fireEvent.change(filter, { target: { value: "prod" } });
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
    click("Select shown");
    // Hidden ones are not changed, and Enter in the filter saves nothing.
    expect(document.body).toHaveTextContent("2 of 12 selected");
    expect(fireEvent.keyDown(filter, { key: "Enter" })).toBe(false);
    fireEvent.change(filter, { target: { value: "" } });
    expect(await box("Dev 5")).not.toBeChecked();
    expect(await box("Prod 1")).toBeChecked();
  });
});

describe("later", () => {
  beforeEach(() => {
    conn = connection({ status: "active", lastSuccessfulSyncAt: "2026-12-25T10:00:00Z" });
    subs = [sub(1, chosen), sub(2, { isSelected: false, choice: "person" }), sub(3)];
  });

  it("a new subscription waits; earlier decisions are shown as they are", async () => {
    show();
    expect(await screen.findByTestId("subscriptions-waiting")).toHaveTextContent(
      "1 new subscription waits for your choice.",
    );
    expect(await box("Sub 1")).toBeChecked();
    expect(await box("Sub 2")).not.toBeChecked();
    const row = (n: number) => within(screen.getByText(`Sub ${n}`).closest("li")!);
    expect(row(3).getByText("New")).toBeVisible();
    expect(row(2).queryByText("New")).toBeNull();
    fireEvent.click(await box("Sub 3"));
    click("Save choice");
    await waitFor(() => expect(chooseSubscriptions).toHaveBeenCalledOnce());
    expect(chooseSubscriptions.mock.calls[0]![0]).toMatchObject({ monitored: ["s1", "s3"] });
    // The next run is the schedule's or a person's; saving does not start one.
    expect(requestSync).not.toHaveBeenCalled();
  });

  it("including later ones is a choice with its meaning written out", async () => {
    subs = [sub(1, chosen)];
    show();
    await box("Sub 1");
    expect(screen.getByRole("button", { name: "Save choice" })).toBeDisabled();
    fireEvent.click(
      screen.getByRole("radio", { name: /^Monitor automatically.*included at the next sync/ }),
    );
    click("Save choice");
    await waitFor(() =>
      expect(chooseSubscriptions.mock.calls[0]![0]).toMatchObject({ newSubscriptions: "include" }),
    );
  });

  it("a subscription that arrives while the form is open is not decided unseen", async () => {
    subs = [sub(1, chosen)];
    show();
    fireEvent.click(await box("Sub 1"));
    // Stored by a job in the meantime; the form was not refreshed.
    subs = [...subs, sub(9)];
    click("Save choice");
    await waitFor(() => expect(chooseSubscriptions).toHaveBeenCalledOnce());
    expect(chooseSubscriptions.mock.calls[0]![0].seen).toEqual({ s1: "monitored" });
  });

  it("sends the choice as it was when the person began, also after the list was refreshed", async () => {
    const { client } = show();
    fireEvent.click(await box("Sub 3"));
    // Somebody else excludes the first one, and the list on the screen is refreshed.
    subs = [sub(1, { isSelected: false, choice: "person" }), ...subs.slice(1)];
    await act(() => client.invalidateQueries());
    await waitFor(async () => expect(await box("Sub 1")).not.toBeChecked());
    click("Save choice");
    await waitFor(() => expect(chooseSubscriptions).toHaveBeenCalledOnce());
    // The database compares this with what is stored and refuses.
    expect(chooseSubscriptions.mock.calls[0]![0].seen).toMatchObject({ s1: "monitored" });
  });

  it("one that appears in the list meanwhile is said and not decided, unless it is selected", async () => {
    const { client } = show();
    fireEvent.click(await box("Sub 3"));
    expect(screen.queryByTestId("subscriptions-found-since")).toBeNull();
    subs = [...subs, sub(8), sub(9)];
    await act(() => client.invalidateQueries());
    expect(await screen.findByTestId("subscriptions-found-since")).toHaveTextContent(
      "2 subscriptions were found while you were choosing. They stay as listed unless you select them.",
    );
    fireEvent.click(await box("Sub 9"));
    expect(screen.getByTestId("subscriptions-found-since")).toHaveTextContent(
      /^1 subscription was/,
    );
    click("Save choice");
    await waitFor(() => expect(chooseSubscriptions).toHaveBeenCalledOnce());
    const sent = chooseSubscriptions.mock.calls[0]![0];
    expect(sent.seen).toEqual({ s1: "monitored", s2: "excluded", s3: "waiting", s9: "waiting" });
    expect(sent.monitored).toEqual(["s1", "s3", "s9"]);
  });

  it("one that was selected after it appeared is sent as it was then, not as somebody left it", async () => {
    const { client } = show();
    fireEvent.click(await box("Sub 3"));
    subs = [...subs, sub(9)];
    await act(() => client.invalidateQueries());
    fireEvent.click(await box("Sub 9"));
    // Somebody else excludes it, and the list is refreshed once more.
    subs = [...subs.slice(0, 3), sub(9, { choice: "person" })];
    await act(() => client.invalidateQueries());
    click("Save choice");
    await waitFor(() => expect(chooseSubscriptions).toHaveBeenCalledOnce());
    // Not "excluded": the database refuses what was not seen.
    expect(chooseSubscriptions.mock.calls[0]![0].seen).toMatchObject({ s9: "waiting" });
  });

  it("one that is included automatically meanwhile is counted and not decided", async () => {
    subs = [sub(3)];
    const { client } = show();
    fireEvent.click(await box("Sub 3"));
    fireEvent.click(await box("Sub 3"));
    subs = [sub(3), sub(9, { isSelected: true, choice: "automatic" })];
    await act(() => client.invalidateQueries());
    await waitFor(() => expect(document.body).toHaveTextContent("1 of 2 selected"));
    click("Save choice");
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("1 subscription monitored", expect.anything()),
    );
    expect(chooseSubscriptions.mock.calls[0]![0]).toMatchObject({
      seen: { s3: "waiting" },
      monitored: [],
    });
  });

  it("a choice that somebody else changed is not overwritten; the person starts from it", async () => {
    chooseSubscriptions.mockRejectedValueOnce(
      Object.assign(new Error("Somebody changed this choice in the meantime."), { code: "CL003" }),
    );
    show();
    fireEvent.click(await box("Sub 3"));
    subs = [sub(1, { isSelected: false, choice: "person" }), ...subs.slice(1)];
    click("Save choice");
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(await box("Sub 1")).not.toBeChecked();
    expect(await box("Sub 3")).not.toBeChecked();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("cannot be saved while data is read, and says why", async () => {
    show({
      state: {
        ...idle,
        active: [{ kind: "full", status: "running" }],
      } as unknown as ConnectionSyncState,
    });
    fireEvent.click(await box("Sub 3"));
    expect(screen.getByText(/sync with the earlier choice is running/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Save choice" })).toBeDisabled();
  });

  it("asks Azure only for the list", async () => {
    show();
    await box("Sub 1");
    click("Look for subscriptions");
    await waitFor(() => expect(requestSync).toHaveBeenCalledExactlyOnceWith("c", "validate"));
  });

  it.each([
    ["queued", /^Queued\. Azure is asked when the job starts/],
    ["running", /^Asking Azure for the list/],
  ])("while that job is %s it is said and not asked for twice", async (status, words) => {
    show({
      state: { ...idle, active: [{ kind: "validate", status }] } as unknown as ConnectionSyncState,
    });
    await box("Sub 1");
    expect(screen.getByRole("button", { name: "Look for subscriptions" })).toBeDisabled();
    expect(screen.getByText(words)).toBeVisible();
    expect(document.body.textContent?.match(/Queued\. Azure|Asking Azure/g)).toHaveLength(1);
  });

  it("jobs that could not be loaded are unknown: nothing is asked, and it is said why", async () => {
    show({ state: null });
    await box("Sub 1");
    expect(screen.getByRole("button", { name: "Look for subscriptions" })).toBeDisabled();
    expect(screen.getByText(/^Current syncs could not be loaded/)).toBeVisible();
  });
});

describe("limits and failures", () => {
  it.each(["viewer", "cloud_engineer"] as const)("%s sees the list and no choice", async (role) => {
    show({ role, manageable: false });
    expect(await screen.findByText("Sub 1")).toBeVisible();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /Save/ })).toBeNull();
    expect(screen.getByText(/New subscriptions: require approval/)).toBeVisible();
  });

  it("no subscription: says what may be the reason and how to look again", async () => {
    subs = [];
    show();
    expect(await screen.findByText(/Azure returned none, or the list was not read/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Look for subscriptions" })).toBeEnabled();
  });

  it("a failed read is an error, not an empty list", async () => {
    listSubscriptions.mockRejectedValueOnce(new Error("offline"));
    show();
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load this data");
    expect(screen.queryByText(/No subscriptions stored/)).toBeNull();
    click("Try again");
    expect(await box("Sub 1")).toBeVisible();
  });
});

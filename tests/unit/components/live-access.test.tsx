import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Toaster } from "@/components/ui/sonner";
import type * as LiveAccess from "@/features/live/live-access";
import { ForgetOnLeave } from "@/features/live/forget-on-leave";
import { LiveRoot } from "@/features/live/live-root";
import { useRepoMutation, useRepoQuery } from "@/lib/data/hooks";
import type { LiveWorkspace } from "@/lib/data/live-workspace";
import type { EstateRepository } from "@/lib/data/repository";
import { useScope } from "@/lib/data/scope-context";
import { useRepository, useWorkspace } from "@/lib/data/workspace-context";
import { ROLE_PERMISSIONS, type Role } from "@/lib/permissions";

/**
 * What an open page does when the member's access changes (CX-J-01). Every module is drawn inside
 * LiveRoot and reads through its repository, so one page that stands for all of them is enough
 * here; `tests/e2e/access-changes.spec.ts` opens the real ones.
 */

const server = vi.hoisted(() => ({
  workspace: null as unknown,
  userId: "me" as string | null,
  fail: null as Error | null,
  sessionError: null as Error | null,
  /** The check gets no answer at all. */
  silent: false,
  /** How long the check waits for its answer. */
  delay: 0,
  signals: [] as AbortSignal[],
  checks: 0,
  /** Names the "database" returns, and answers still on their way. */
  names: [] as string[],
  wait: null as Promise<void> | null,
  refuse: false,
  left: [] as string[],
  path: "/app/identity",
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getSession: async () => {
        if (server.silent) await new Promise(() => {});
        const user = server.userId && !server.sessionError ? { id: server.userId } : null;
        return { data: { session: user && { user } }, error: server.sessionError };
      },
    },
  }),
}));
vi.mock("@/lib/data/live-workspace", () => ({
  loadLiveWorkspace: async (_db: unknown, _user: string, _org: string, signal: AbortSignal) => {
    server.checks++;
    server.signals.push(signal);
    if (server.delay) await new Promise((done) => setTimeout(done, server.delay));
    if (server.fail) throw server.fail;
    return server.workspace;
  },
}));
vi.mock("@/lib/data/live-repository", () => ({
  LiveRepository: class {
    async listClients() {
      const names = [...server.names];
      if (server.wait) await server.wait;
      if (server.refuse) throw Object.assign(new Error("refused"), { code: "42501" });
      return names.map((name) => ({ id: name, name }));
    }
  },
}));
vi.mock("@/features/live/live-access", async (original) => ({
  ...(await original<typeof LiveAccess>()),
  leaveOrganization: (state: string) => server.left.push(state),
}));
vi.mock("@/components/layout/app-shell", () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));
vi.mock("@/server/actions", () => ({}));
vi.mock("next/navigation", () => ({ usePathname: () => server.path }));

const workspace = (role: Role, clientIds: string[] | null = null): LiveWorkspace => ({
  mode: "live",
  basePath: "/app",
  organization: { id: "org", name: "Organization", isDemo: false } as never,
  user: { id: "me", email: "me@example.com", fullName: null },
  role,
  permissions: ROLE_PERMISSIONS[role],
  clientAccess: clientIds ? "restricted" : "all",
  clientIds,
  memberships: [],
});

let repository: EstateRepository;

/** A page with a list, something typed and an open dialog that holds a copy of a record. */
function SamplePage() {
  const { role } = useWorkspace();
  const { clientId } = useScope();
  const list = useRepoQuery(["clients", "sample"], (r) => r.listClients());
  const save = useRepoMutation((r, _: string) => r.listClients(), {
    success: (_, name) => `Saved ${name}`,
  });
  const [typed, setTyped] = useState("");
  const [opened, setOpened] = useState<string | null>(null);
  const current = useRepository();
  useEffect(() => {
    repository = current;
  }, [current]);
  return (
    <>
      <p>Role: {role}</p>
      <p>Scope: {clientId ?? "none"}</p>
      <ul>
        {list.data?.map((c) => (
          <li key={c.id}>
            <button onClick={() => setOpened(c.name)}>{c.name}</button>
          </li>
        ))}
      </ul>
      <button onClick={() => save.mutate("Beta")}>Save</button>
      <input aria-label="Note" value={typed} onChange={(e) => setTyped(e.target.value)} />
      <Dialog open={!!opened} onOpenChange={() => setOpened(null)}>
        <DialogContent>
          <DialogTitle>Details of {opened}</DialogTitle>
          <DialogDescription>Record</DialogDescription>
        </DialogContent>
      </Dialog>
    </>
  );
}

function open(initial: LiveWorkspace) {
  server.workspace = initial;
  // As in `src/components/providers.tsx`, where a page's data is not read again on focus.
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 60_000, refetchOnWindowFocus: false } },
  });
  const tree = (w: LiveWorkspace) => (
    <QueryClientProvider client={client}>
      <LiveRoot initialWorkspace={w}>
        <SamplePage />
      </LiveRoot>
      <ForgetOnLeave />
      <Toaster />
    </QueryClientProvider>
  );
  const view = render(tree(initial));
  return { ...view, client, show: (w: LiveWorkspace) => view.rerender(tree(w)) };
}

/** The tab is looked at again, which asks for the access at once. */
const lookAgain = () => act(async () => void window.dispatchEvent(new Event("visibilitychange")));
const transition = (type: "pagehide" | "pageshow") => {
  const event = new Event(type);
  Object.defineProperty(event, "persisted", { value: true });
  return act(async () => void window.dispatchEvent(event));
};
/** What the page held each time the cover was taken away. */
const uncovered: string[] = [];
const veil = () => document.querySelector<HTMLDialogElement>("[data-access-veil]")!;
const memory = (client: QueryClient) =>
  JSON.stringify(
    client
      .getQueryCache()
      .getAll()
      .map((q) => [q.queryKey, q.state.data]),
  );

beforeEach(() => {
  Object.assign(server, {
    userId: "me",
    fail: null,
    sessionError: null,
    silent: false,
    delay: 0,
    signals: [],
    checks: 0,
    names: ["Alpha", "Beta"],
    wait: null,
    refuse: false,
    left: [],
    path: "/app/identity",
  });
  window.localStorage.clear();
  window.sessionStorage.clear();
  // jsdom has neither.
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as never;
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    uncovered.push(document.body.textContent ?? "");
    this.open = false;
  };
  uncovered.length = 0;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("less access while a page is open", () => {
  const cases: [string, LiveWorkspace, LiveWorkspace][] = [
    ["a role with fewer permissions", workspace("security_analyst"), workspace("finance")],
    ["one of two clients taken away", workspace("viewer", ["a", "b"]), workspace("viewer", ["a"])],
    ["every client, now only some", workspace("viewer"), workspace("viewer", ["a"])],
    ["another client instead", workspace("viewer", ["b"]), workspace("viewer", ["a"])],
  ];
  it.each(cases)("%s: nothing loaded before stays", async (_, before, after) => {
    const { client } = open(before);
    fireEvent.click(await screen.findByRole("button", { name: "Beta" }));
    expect(await screen.findByText("Details of Beta")).toBeInTheDocument();
    client.setQueryData(["live", "org", "directory", "page visited before"], "Beta Person");
    client.setQueryData(["avatar-url", "x"], "Beta picture");

    server.workspace = after;
    server.names = ["Alpha"];
    await lookAgain();

    expect(await screen.findByText("Your access has changed")).toBeInTheDocument();
    expect(await screen.findByText(`Role: ${after.role}`)).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Alpha" })).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("Beta");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(memory(client)).not.toContain("Beta");
    expect(server.left).toEqual([]);
  });

  it("the data is gone before the new answer is there", async () => {
    const { client } = open(workspace("security_analyst"));
    await screen.findByRole("button", { name: "Beta" });
    let answer = () => {};
    server.wait = new Promise((done) => (answer = done));
    server.workspace = workspace("finance");
    await lookAgain();
    expect(await screen.findByText("Role: finance")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Alpha|Beta/);
    expect(memory(client)).not.toMatch(/Alpha|Beta/);
    await act(async () => answer());
  });

  it("a request still running, and the old repository, give no data", async () => {
    open(workspace("security_analyst"));
    await screen.findByRole("button", { name: "Beta" });
    const old = repository;
    let answer = () => {};
    server.wait = new Promise((done) => (answer = done));
    const running = old.listClients().then(
      () => "data",
      (e: Error) => e.name,
    );
    server.workspace = workspace("finance");
    await lookAgain();
    await screen.findByText("Role: finance");
    await act(async () => answer());
    expect(await running).toBe("AccessChangedError");
    await expect(old.listClients()).rejects.toThrow("Your access changed");
    await expect(repository.listClients()).resolves.toHaveLength(2);
  });

  it("requests get no data from the moment of the answer, before the page is drawn", async () => {
    const { client } = open(workspace("security_analyst"));
    await screen.findByRole("button", { name: "Beta" });
    const old = repository;
    const answers: Promise<string>[] = [];
    let drawn = "";
    const stop = client.getQueryCache().subscribe(() => {
      const check = client.getQueryData([
        "live",
        "org",
        "workspace",
        "me",
      ]) as LiveAccess.AccessCheck;
      if (check?.state !== "member" || check.workspace.role !== "finance" || answers.length) return;
      drawn = document.body.textContent ?? "";
      expect(veil().open).toBe(true);
      answers.push(
        old.listClients().then(
          () => "data",
          (e: Error) => e.name,
        ),
      );
    });
    server.workspace = workspace("finance");
    await lookAgain();
    await screen.findByText("Role: finance");
    stop();
    expect(drawn).toContain("Role: security_analyst");
    expect(await Promise.all(answers)).toEqual(["AccessChangedError"]);
    expect(veil().open).toBe(false);
  });

  it("a change that is still being saved ends without its success message", async () => {
    open(workspace("security_analyst"));
    await screen.findByRole("button", { name: "Beta" });
    let answer = () => {};
    server.wait = new Promise((done) => (answer = done));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    server.workspace = workspace("finance");
    await lookAgain();
    await screen.findByText("Role: finance");
    await act(async () => answer());
    expect(
      await screen.findByText("Check whether your last change was saved."),
    ).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("Saved Beta");
  });

  it("the chosen client is given up when it was taken away, and kept when not", async () => {
    window.localStorage.setItem("cloudledger.scope.org.me", JSON.stringify({ clientId: "b" }));
    open(workspace("viewer", ["a", "b", "c"]));
    expect(await screen.findByText("Scope: b")).toBeInTheDocument();
    server.workspace = workspace("viewer", ["a", "b"]);
    await lookAgain();
    await screen.findByText("Your access has changed");
    expect(await screen.findByText("Scope: b")).toBeInTheDocument();
    server.workspace = workspace("viewer", ["a"]);
    await lookAgain();
    expect(await screen.findByText("Scope: none")).toBeInTheDocument();
    expect(window.localStorage.getItem("cloudledger.scope.org.me")).toBeNull();
  });

  it("a refused request asks for the access at once", async () => {
    open(workspace("security_analyst"));
    await screen.findByRole("button", { name: "Beta" });
    server.refuse = true;
    server.workspace = workspace("finance");
    await act(async () => void (await repository.listClients().catch(() => undefined)));
    expect(await screen.findByText("Role: finance")).toBeInTheDocument();
  });
});

describe("no access any more", () => {
  const cases: [string, () => void, string][] = [
    ["removed from the organization", () => (server.workspace = null), "left"],
    [
      "removed, but a member of another one",
      () =>
        (server.workspace = {
          ...workspace("owner"),
          organization: { id: "other", name: "Other", isDemo: false },
        }),
      "left",
    ],
    ["signed out in another tab", () => (server.userId = null), "other_session"],
    ["another person signed in", () => (server.userId = "somebody"), "other_session"],
    [
      "the session was ended",
      () => (server.fail = Object.assign(new Error("x"), { code: "session_ended" })),
      "ended",
    ],
  ];
  it.each(cases)("%s: the page is emptied and left", async (_, change, state) => {
    window.localStorage.setItem("cloudledger.scope.org.me", JSON.stringify({ clientId: "b" }));
    const { client } = open(workspace("owner"));
    fireEvent.click(await screen.findByRole("button", { name: "Beta" }));
    change();
    await lookAgain();
    await waitFor(() => expect(server.left).toEqual([state]));
    expect(document.body.textContent).not.toMatch(/Alpha|Beta|Role:/);
    expect(memory(client)).not.toMatch(/Alpha|Beta/);
    await expect(repository.listClients()).rejects.toThrow("Your access changed");
    expect(window.localStorage.getItem("cloudledger.scope.org.me") === null).toBe(state === "left");
  });

  it("the next organization explains it once; the same one does not", async () => {
    window.sessionStorage.setItem("cl_access_lost", "org");
    open(workspace("owner")).unmount();
    expect(window.sessionStorage.getItem("cl_access_lost")).toBeNull();
    window.sessionStorage.setItem("cl_access_lost", "before");
    open(workspace("owner"));
    expect(
      await screen.findByText("You no longer have access to the organization that was open"),
    ).toBeInTheDocument();
  });
});

describe("access that was not taken away", () => {
  it("the same access: the page, its dialog and what was typed stay", async () => {
    open(workspace("viewer", ["a"]));
    fireEvent.click(await screen.findByRole("button", { name: "Beta" }));
    const note = screen.getByLabelText("Note");
    fireEvent.change(note, { target: { value: "not saved yet" } });
    server.workspace = workspace("viewer", ["a"]);
    const before = server.checks;
    await lookAgain();
    await waitFor(() => expect(server.checks).toBeGreaterThan(before));
    expect(screen.getByLabelText("Note")).toBe(note);
    expect(note).toHaveValue("not saved yet");
    expect(screen.getByText("Details of Beta")).toBeInTheDocument();
    expect(screen.queryByText("Your access has changed")).toBeNull();
  });

  const wider: [string, LiveWorkspace, LiveWorkspace][] = [
    ["one more client", workspace("viewer", ["a"]), workspace("viewer", ["a", "b"])],
    ["every client", workspace("viewer", ["a"]), workspace("viewer")],
    ["a role with more permissions", workspace("viewer"), workspace("owner")],
  ];
  it.each(wider)(
    "%s: what was typed stays and the data is read again",
    async (_, before, after) => {
      server.names = ["Alpha"];
      open(before);
      await screen.findByRole("button", { name: "Alpha" });
      const note = screen.getByLabelText("Note");
      fireEvent.change(note, { target: { value: "not saved yet" } });
      server.names = ["Alpha", "Beta"];
      server.workspace = after;
      await lookAgain();
      expect(await screen.findByRole("button", { name: "Beta" })).toBeInTheDocument();
      expect(screen.getByLabelText("Note")).toBe(note);
      expect(note).toHaveValue("not saved yet");
    },
  );
});

describe("access that cannot be confirmed", () => {
  it("the page is hidden after five minutes without an answer, and kept underneath", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    open(workspace("owner"));
    await screen.findByRole("button", { name: "Beta" });
    fireEvent.change(screen.getByLabelText("Note"), { target: { value: "not saved yet" } });
    server.fail = new Error("offline");
    await act(() => vi.advanceTimersByTimeAsync(4 * 60_000));
    expect(veil().open).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(61_000));
    expect(veil().open).toBe(true);
    expect(screen.getByText("Your access could not be checked")).toBeInTheDocument();

    server.fail = null;
    await act(() => vi.advanceTimersByTimeAsync(31_000));
    expect(veil().open).toBe(false);
    expect(screen.getByLabelText("Note")).toHaveValue("not saved yet");
  });

  it("an open page asks again by itself within half a minute", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    open(workspace("security_analyst"));
    await screen.findByRole("button", { name: "Beta" });
    server.workspace = workspace("finance");
    await act(() => vi.advanceTimersByTimeAsync(31_000));
    expect(await screen.findByText("Role: finance")).toBeInTheDocument();
  });

  it("a tab in the background asks every two minutes, and at once when it is shown", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const state = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    open(workspace("security_analyst"));
    await screen.findByRole("button", { name: "Beta" });
    const before = server.checks;
    await act(() => vi.advanceTimersByTimeAsync(110_000));
    expect(server.checks).toBe(before);
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(server.checks).toBe(before + 1);
    server.workspace = workspace("finance");
    state.mockReturnValue("visible");
    await lookAgain();
    expect(await screen.findByText("Role: finance")).toBeInTheDocument();
    state.mockRestore();
  });

  it("a check that never gets an answer does not stop the next ones", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    open(workspace("security_analyst"));
    await screen.findByRole("button", { name: "Beta" });
    server.silent = true;
    await act(() => vi.advanceTimersByTimeAsync(31_000));
    server.silent = false;
    server.workspace = workspace("finance");
    await act(() => vi.advanceTimersByTimeAsync(52_000));
    expect(await screen.findByText("Role: finance")).toBeInTheDocument();
  });

  it("the requests of a check without an answer are stopped", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    open(workspace("owner"));
    await screen.findByRole("button", { name: "Beta" });
    server.delay = 10 * 60_000;
    await act(() => vi.advanceTimersByTimeAsync(31_000));
    const signal = server.signals.at(-1)!;
    expect(signal.aborted).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(signal.aborted).toBe(true);
  });

  it("many failed requests do not break off a slow check", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    open(workspace("security_analyst"));
    await screen.findByRole("button", { name: "Beta" });
    server.delay = 12_000;
    server.refuse = true;
    server.workspace = workspace("finance");
    for (let second = 0; second < 15; second++) {
      await act(async () => {
        await repository.listClients().catch(() => undefined);
        await vi.advanceTimersByTimeAsync(1_000);
      });
    }
    expect(await screen.findByText("Role: finance")).toBeInTheDocument();
  });

  it("an error while the session is read is not a sign-out", async () => {
    open(workspace("owner"));
    await screen.findByRole("button", { name: "Beta" });
    fireEvent.change(screen.getByLabelText("Note"), { target: { value: "not saved yet" } });
    server.sessionError = new Error("unexpected answer");
    await lookAgain();
    expect(server.left).toEqual([]);
    expect(screen.getByLabelText("Note")).toHaveValue("not saved yet");
    // Without an error, no session means signed out.
    server.sessionError = null;
    server.userId = null;
    await lookAgain();
    await waitFor(() => expect(server.left).toEqual(["other_session"]));
  });

  it("a page from the browser's history is hidden until a new answer", async () => {
    open(workspace("owner"));
    await screen.findByRole("button", { name: "Beta" });
    fireEvent.click(screen.getByRole("button", { name: "Beta" }));
    await transition("pagehide");
    expect(veil().open).toBe(true);
    // The open dialog does not hide it from screen readers.
    expect(veil()).not.toHaveAttribute("aria-hidden");
    server.fail = new Error("offline");
    await transition("pageshow");
    expect(veil().open).toBe(true);
    server.fail = null;
    fireEvent.click(screen.getByRole("button", { name: /Check/, hidden: true }));
    await waitFor(() => expect(veil().open).toBe(false));
    expect(screen.getByText("Details of Beta")).toBeInTheDocument();
  });

  it("nothing uncovers the page between leaving it and the browser keeping it", async () => {
    const { client } = open(workspace("owner"));
    await screen.findByRole("button", { name: "Beta" });
    await transition("pagehide");
    await act(async () => void client.setQueryData(["something", "else"], 1));
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    expect(veil().open).toBe(true);
    await transition("pageshow");
    await waitFor(() => expect(veil().open).toBe(false));
  });

  it("the cover stays until what was taken away is gone from the page", async () => {
    open(workspace("security_analyst"));
    await screen.findByRole("button", { name: "Beta" });
    await transition("pagehide");
    server.workspace = workspace("finance");
    server.names = ["Alpha"];
    await transition("pageshow");
    await waitFor(() => expect(veil().open).toBe(false));
    expect(uncovered).toHaveLength(1);
    expect(uncovered[0]).toContain("Role: finance");
    expect(uncovered[0]).not.toContain("Beta");
  });

  it("a removed member gets nothing back from the browser's history", async () => {
    open(workspace("owner"));
    await screen.findByRole("button", { name: "Beta" });
    await transition("pagehide");
    server.workspace = null;
    await transition("pageshow");
    await waitFor(() => expect(server.left).toEqual(["left"]));
    expect(document.body.textContent).not.toContain("Beta");
  });
});

describe("the memory of the tab", () => {
  it("leaving the application forgets everything that was loaded", async () => {
    const { client, rerender } = open(workspace("owner"));
    await screen.findByRole("button", { name: "Beta" });
    expect(memory(client)).toContain("Beta");
    // Signing out opens /login without a new document.
    server.path = "/login";
    rerender(
      <QueryClientProvider client={client}>
        <ForgetOnLeave />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(client.getQueryCache().getAll()).toEqual([]));
  });

  it("another organization starts without the open dialog of the one before", async () => {
    const { client, show } = open(workspace("owner"));
    client.setQueryData(["avatar-url", "x"], "Beta");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Saved Beta");
    fireEvent.click(await screen.findByRole("button", { name: "Beta" }));
    server.names = ["Gamma"];
    const other = {
      ...workspace("owner"),
      organization: { id: "other", name: "Other", isDemo: false } as never,
    };
    server.workspace = other;
    show(other);
    expect(await screen.findByRole("button", { name: "Gamma" })).toBeInTheDocument();
    await waitFor(() => expect(document.body.textContent).not.toContain("Beta"));
    expect(memory(client)).not.toContain("Beta");
  });
});

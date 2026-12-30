import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GraphDetail } from "@/features/connections/connection-detail";
import { GraphRow } from "@/features/connections/graph-row";
import { ClientIdentityCard, graphStatusWord } from "@/features/identity/client-identity-card";
import { IdentityPage } from "@/features/identity/identity-page";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { DemoRepository, memoryOverlayStore } from "@/lib/data/demo-repository";
import type { EstateRepository, Workspace } from "@/lib/data/repository";
import { ScopeProvider } from "@/lib/data/scope-context";
import { WorkspaceProvider } from "@/lib/data/workspace-context";
import { generateDemoDataset } from "@/lib/demo";
import { POSSIBLY_ANOTHER_API } from "@/lib/domain/directory";
import type { GraphConnection } from "@/lib/domain/types";
import { ROLE_PERMISSIONS, type Role } from "@/lib/permissions";

/**
 * Identity screens (plan 6.2) on the synthetic directories: every state has its own words, a
 * number exists only for a complete read, and a role without `identity.view` causes no request.
 */
const nav = vi.hoisted(() => ({ params: "", replace: vi.fn(), push: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: nav.replace, push: nav.push }),
  usePathname: () => "/app/identity",
  useSearchParams: () => new URLSearchParams(nav.params),
}));

let repo: EstateRepository;
let workspace: Workspace;
let graph: GraphConnection[];
beforeAll(async () => {
  const data = generateDemoDataset(new Date());
  repo = new DemoRepository(data, memoryOverlayStore());
  graph = await repo.listGraphConnections(null);
  const me = data.members.find((m) => m.userId === data.currentUserId)!;
  workspace = {
    mode: "live",
    basePath: "/app",
    organization: { ...data.organization, isDemo: false },
    user: { id: me.userId, email: me.email, fullName: me.fullName },
    role: "owner",
    permissions: ROLE_PERMISSIONS.owner,
    clientAccess: "all",
    memberships: [],
  };
});
beforeEach(() => {
  nav.params = "";
  nav.replace.mockClear();
  nav.push.mockClear();
  window.localStorage.clear();
});

type Overrides = Partial<Record<keyof EstateRepository, (...args: never[]) => unknown>>;
function show(node: ReactNode, o: Overrides = {}, role: Role = "owner") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const repository = new Proxy(repo, {
    get(target, key, receiver) {
      const replaced = o[key as keyof EstateRepository];
      if (replaced) return replaced;
      const value = Reflect.get(target, key, receiver) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as EstateRepository;
  const page = (as: Role) => (
    <QueryClientProvider client={client}>
      <WorkspaceProvider
        workspace={{ ...workspace, role: as, permissions: ROLE_PERMISSIONS[as] }}
        repository={repository}
      >
        <ScopeProvider storageKey="test">{node}</ScopeProvider>
      </WorkspaceProvider>
    </QueryClientProvider>
  );
  const view = render(page(role));
  /** The same open page, with everything it has loaded, for a member whose role was changed. */
  return { ...view, changeRole: (to: Role) => view.rerender(page(to)) };
}
const connections = (rows: GraphConnection[]) => ({
  listGraphConnections: () => Promise.resolve(rows),
});
const tenant = async (c: GraphConnection) => within(await screen.findByTestId(`tenant-${c.id}`));
/** The fully read tenant and the one whose groups are refused. */
const full = () => graph.find((c) => c.capabilities.directory_groups?.status === "available")!;
const refused = () => graph.find((c) => c.capabilities.directory_groups?.status !== "available")!;

describe("Identity overview", () => {
  it("shows each tenant by itself, with counts of complete reads and their dates", async () => {
    show(<IdentityPage />);
    const t = await tenant(full());
    for (const type of ["user", "group", "application", "service_principal"])
      await waitFor(() =>
        expect(
          within(t.getByTestId(`list-${type}`)).getByTitle(/^As of .* UTC$/),
        ).toHaveTextContent(/^[1-9]\d*$/),
      );
    expect(await tenant(refused())).toBeTruthy();
    expect(screen.getByText(/Microsoft Graph is not connected for .*Azure works/)).toBeVisible();
  });

  it("a refused list has no number and names the permission", async () => {
    show(<IdentityPage />);
    const row = (await tenant(refused())).getByTestId("list-group");
    expect(row).toHaveTextContent("Unavailable");
    expect(row).toHaveTextContent("Group.ReadBasic.All");
    expect(row).toHaveTextContent("None yet");
    expect(within(row).queryByText(/^\d+$/)).toBeNull();
  });

  it("connected but not read: words, and credentials are unknown", async () => {
    show(<IdentityPage />, connections([{ ...full(), capabilities: {}, lastSyncAt: null }]));
    const t = await tenant(full());
    expect(t.getAllByText("Not read yet").length).toBeGreaterThanOrEqual(4);
    expect(t.getByText(/^Unknown: .*no complete read/)).toBeInTheDocument();
    expect(t.queryByText(/^\d+$/)).toBeNull();
  });

  it("a failed read keeps the count with its date and says so", async () => {
    const c = full();
    const users = { ...c.capabilities.directory_users!, status: "error" as const };
    show(
      <IdentityPage />,
      connections([{ ...c, capabilities: { ...c.capabilities, directory_users: users } }]),
    );
    const row = (await tenant(c)).getByTestId("list-user");
    await waitFor(() => expect(within(row).getByTitle(/^As of/)).toBeInTheDocument());
    expect(row).toHaveTextContent(/The last read failed\. Showing data of/);
  });

  describe("application credentials", () => {
    const alerts = (n: number) => ({
      listCredentialAlerts: async () => {
        const [one] = (await repo.listCredentialAlerts(null)).filter(
          (a) => a.connectionId === full().id,
        );
        return Array.from({ length: n }, (_, i) => ({
          ...one!,
          appKey: `app-${i}`,
          displayName: `Application ${i}`,
        }));
      },
    });
    const names = (t: Awaited<ReturnType<typeof tenant>>) =>
      t.queryAllByRole("button", { name: /^Application \d+$/ }).map((b) => b.textContent);

    it("the rest is listed in place, exactly as many as announced (C-12)", async () => {
      show(<IdentityPage />, alerts(32));
      const t = await tenant(full());
      fireEvent.click(await t.findByRole("button", { name: "Show 20 more of 27" }));
      expect(names(t)).toHaveLength(25);
      expect(document.activeElement).toHaveTextContent("Application 5");
      fireEvent.click(t.getByRole("button", { name: "Show 7 more" }));
      expect(names(t)).toEqual(Array.from({ length: 32 }, (_, i) => `Application ${i}`));
      expect(document.activeElement).toHaveTextContent("Application 25");
      expect(t.queryByRole("button", { name: /^Show/ })).toBeNull();
      expect(nav.replace).not.toHaveBeenCalled();
    });

    it("expired ones of any age stay visible when no alert names them (C-05)", async () => {
      show(<IdentityPage />, {
        ...alerts(0),
        searchDirectory: (q: Parameters<EstateRepository["searchDirectory"]>[0]) =>
          Promise.resolve({ rows: [], total: q.type === "application" ? 21 : 0 }),
      });
      const t = await tenant(full());
      const any = within(await t.findByTestId("expired-any-age"));
      expect(any.getByText(/still work is not known/)).toBeVisible();
      expect(any.queryByText(/enterprise application/i)).toBeNull();
      fireEvent.click(any.getByRole("button", { name: "21 app registrations" }));
      const to = new URLSearchParams(String(nav.replace.mock.calls[0]![0]).split("?")[1]);
      expect(Object.fromEntries(to)).toEqual({
        tab: "applications",
        connection: full().id,
        filter: "expired",
      });
    });

    it("a number that cannot be loaded is said, never none", async () => {
      show(<IdentityPage />, {
        ...alerts(0),
        searchDirectory: () => Promise.reject(new Error("refused")),
      });
      const any = within(await (await tenant(full())).findByTestId("expired-any-age"));
      expect(any.getAllByText(/could not be loaded/)).toHaveLength(2);
    });
  });

  it("a disconnected tenant keeps its data with the date it is kept until", async () => {
    show(
      <IdentityPage />,
      connections([{ ...full(), status: "disabled", disconnectedAt: new Date().toISOString() }]),
    );
    const t = await tenant(full());
    expect(t.getByText(/^Disconnected on .*no longer updated/)).toBeInTheDocument();
  });

  it("not connected: explains it and offers to connect only to those who may", async () => {
    show(<IdentityPage />, connections([]));
    expect(await screen.findByText("Microsoft Graph is not connected")).toBeVisible();
    expect(screen.getByRole("link", { name: "Connect Microsoft Graph" })).toHaveAttribute(
      "href",
      "/app/connections/new?see=directory",
    );
  });
  it("not connected, Security Analyst: no connect button", async () => {
    show(<IdentityPage />, connections([]), "security_analyst");
    expect(await screen.findByText("Microsoft Graph is not connected")).toBeVisible();
    expect(screen.queryByRole("link", { name: "Connect Microsoft Graph" })).toBeNull();
  });

  it("a failed request is an error with a retry, never 'not connected'", async () => {
    show(<IdentityPage />, { listGraphConnections: () => Promise.reject(new Error("x")) });
    expect(await screen.findByRole("button", { name: /retry|try again/i })).toBeVisible();
    expect(screen.queryByText("Microsoft Graph is not connected")).toBeNull();
  });

  it.each(["finance", "viewer"] as const)("%s: an explanation and no request", async (role) => {
    const asked = vi.fn(() => Promise.resolve([]));
    show(
      <IdentityPage />,
      { directoryCounts: asked, listCredentialAlerts: asked, searchDirectory: asked },
      role,
    );
    expect(await screen.findByText("Your role does not include Identity")).toBeVisible();
    expect(asked).not.toHaveBeenCalled();
  });
});

describe("Identity lists", () => {
  it("Users: names without a file to download", async () => {
    nav.params = `tab=users&connection=${full().id}`;
    show(<IdentityPage />);
    expect((await screen.findAllByRole("button", { name: /Keller/ })).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: /CSV/i })).toBeNull();
    expect(screen.getByRole("searchbox", { name: "Search users" })).toBeInTheDocument();
  });

  it("Groups and applications can be exported", async () => {
    nav.params = `tab=groups&connection=${full().id}`;
    show(<IdentityPage />);
    expect(await screen.findByRole("button", { name: /CSV/i })).toBeInTheDocument();
  });

  describe("the file", () => {
    const files: { name: string; text: Promise<string> }[] = [];
    beforeEach(() => {
      files.length = 0;
      let blob: Blob | null = null;
      URL.createObjectURL = vi.fn((b: Blob) => ((blob = b), "blob:x"));
      URL.revokeObjectURL = vi.fn();
      vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
        this: HTMLAnchorElement,
      ) {
        // jsdom has no Blob.text().
        const reader = new FileReader();
        const text = new Promise<string>((done) => {
          reader.onload = () => done(reader.result as string);
        });
        reader.readAsText(blob!);
        files.push({ name: this.download, text });
      });
    });
    const exported = async (o: Overrides) => {
      nav.params = `tab=groups&connection=${full().id}`;
      show(<IdentityPage />, o);
      const button = await screen.findByRole("button", { name: /CSV/i });
      await waitFor(() => expect(button).toBeEnabled());
      fireEvent.click(button);
      await waitFor(() => expect(files).toHaveLength(1));
      return { name: files[0]!.name, lines: (await files[0]!.text).trim().split(/\r?\n/) };
    };

    it("says when the list is complete, old or no longer updated", async () => {
      const now = await exported({});
      expect(now.lines[0]).toMatch(/Last complete read of the list,State of the list$/);
      expect(now.lines[1]).toMatch(/,Complete$/);
      const c = full();
      const groups = c.capabilities.directory_groups!;
      files.length = 0;
      cleanup();
      const failed = await exported(
        connections([
          {
            ...c,
            capabilities: {
              ...c.capabilities,
              directory_groups: { ...groups, status: "error", message: "HTTP 503" },
            },
          },
        ]),
      );
      expect(failed.lines[1]).toContain("The last read failed. Showing data of");
      files.length = 0;
      cleanup();
      const gone = await exported(
        connections([{ ...c, status: "disabled", disconnectedAt: new Date().toISOString() }]),
      );
      expect(gone.lines[1]).toContain("no longer updated");
    });

    it.each([
      ["tab=applications", "Reporting export"],
      ["tab=applications&view=enterprise", "ServicePrincipalId|Type"],
    ])("applications (%s) are exported with ids and credentials", async (query, expected) => {
      nav.params = `${query}&connection=${full().id}`;
      show(<IdentityPage />);
      const button = await screen.findByRole("button", { name: /CSV/i });
      await waitFor(() => expect(button).toBeEnabled());
      fireEvent.click(button);
      await waitFor(() => expect(files).toHaveLength(1));
      const text = await files[0]!.text;
      expect(text).toMatch(/^.?Name,Application \(client\) ID,Object ID,/);
      expect(text.split(/\r?\n/)[0]).toMatch(/,Credentials,Tenant ID,/);
      expect(text).toMatch(new RegExp(expected));
      expect(text).toMatch(/Client secret: 20\d\d-|Certificate: 20\d\d-|renewed by Microsoft/);
    });

    describe("a list that a synchronization replaces while it is exported (C-09)", () => {
      const later = (c: GraphConnection): GraphConnection => ({
        ...c,
        capabilities: {
          ...c.capabilities,
          directory_groups: {
            ...c.capabilities.directory_groups!,
            lastCompleteAt: new Date(Date.now() + 60_000).toISOString(),
          },
        },
      });
      /** The page's own read, then one answer before and one after the rows. */
      const answers = (...given: GraphConnection[]) => {
        const c = [full(), ...given];
        return { listGraphConnections: () => Promise.resolve([c.length > 1 ? c.shift()! : c[0]!]) };
      };

      it("during the export: the same number of rows is not enough to call it complete", async () => {
        const file = await exported(answers(full(), later(full())));
        expect(file.name).toContain("partial");
        expect(file.lines.length).toBeGreaterThan(1);
      });

      it("before the export: no file with the date of an earlier read", async () => {
        nav.params = `tab=groups&connection=${full().id}`;
        show(<IdentityPage />, answers(later(full())));
        const button = await screen.findByRole("button", { name: /CSV/i });
        await waitFor(() => expect(button).toBeEnabled());
        fireEvent.click(button);
        await waitFor(() => expect(button).toHaveTextContent("Export CSV"));
        await waitFor(() => expect(button).toBeEnabled());
        expect(files).toHaveLength(0);
      });
    });

    it("an export that ends early is a partial file", async () => {
      const list = (q: Parameters<EstateRepository["searchDirectory"]>[0]) =>
        repo.searchDirectory(q);
      const cut = await exported({
        searchDirectory: async (q: Parameters<EstateRepository["searchDirectory"]>[0]) =>
          (q.pageSize ?? 0) < 500
            ? list(q)
            : q.page === 1
              ? { ...(await list(q))!, total: 9_999 }
              : { rows: [], total: 9_999 },
      });
      expect(cut.name).toContain("partial");
    });
  });

  describe("the filter is part of the address (C-12)", () => {
    const filters = (query: string) => {
      const seen: string[] = [];
      nav.params = `${query}&connection=${full().id}`;
      show(<IdentityPage />, {
        searchDirectory: (q: Parameters<EstateRepository["searchDirectory"]>[0]) => {
          seen.push(`${q.type}:${q.filter}`);
          return repo.searchDirectory(q);
        },
      });
      return seen;
    };

    it("a link opens the applications it speaks about", async () => {
      const seen = filters("tab=applications&filter=expired");
      expect(
        await screen.findByRole("combobox", { name: "Filter app registrations" }),
      ).toHaveTextContent("Expired credential");
      await waitFor(() => expect(seen).toContain("application:expired"));
      expect(seen.every((x) => x === "application:expired")).toBe(true);
    });

    it.each(["tab=groups&filter=expired", "tab=applications&filter=anything"])(
      "a filter the list does not have (%s) is not applied",
      async (query) => {
        const seen = filters(query);
        await waitFor(() => expect(seen.length).toBeGreaterThan(0));
        expect(new Set(seen.map((x) => x.split(":")[1]))).toEqual(new Set(["returned"]));
      },
    );
  });

  it("the search names what it compares, and passes a guest's name unchanged (C-01)", async () => {
    const guest = "ana.petrova_example.com#EXT#@contoso.example";
    const seen: (string | undefined)[] = [];
    nav.params = `tab=users&connection=${full().id}`;
    show(<IdentityPage />, {
      searchDirectory: (q: Parameters<EstateRepository["searchDirectory"]>[0]) => {
        seen.push(q.search);
        return repo.searchDirectory(q);
      },
    });
    const box = await screen.findByRole("searchbox", { name: "Search users" });
    expect(box).toHaveAttribute("placeholder", expect.stringContaining("user principal name"));
    fireEvent.change(box, { target: { value: guest } });
    await waitFor(() => expect(seen).toContain(guest));
    // Names of people are personal data: they are searched for, never put into the address.
    expect(nav.replace).not.toHaveBeenCalled();
  });

  it("a refused list asks for nothing and explains itself", async () => {
    nav.params = `tab=groups&connection=${refused().id}`;
    const searchDirectory = vi.fn();
    show(<IdentityPage />, { searchDirectory });
    expect((await screen.findAllByText(/Group\.ReadBasic\.All/)).length).toBeGreaterThan(0);
    expect(searchDirectory).not.toHaveBeenCalled();
    expect(screen.queryByText("No groups")).toBeNull();
  });

  it("an empty complete read is empty as of its date", async () => {
    nav.params = `tab=groups&connection=${full().id}`;
    show(<IdentityPage />, { searchDirectory: () => Promise.resolve({ rows: [], total: 0 }) });
    expect(await screen.findByText(/^Microsoft returned no groups on /)).toBeVisible();
  });

  it("details open from the name and end with both ids of an application", async () => {
    nav.params = `tab=applications&connection=${full().id}`;
    show(<IdentityPage />);
    fireEvent.click((await screen.findAllByRole("button", { name: /Reporting export/ }))[0]!);
    const sheet = within(await screen.findByRole("dialog"));
    expect(sheet.getAllByText("Application (client) ID").length).toBeGreaterThan(0);
    expect(sheet.getByText("Object ID")).toBeInTheDocument();
  });

  it("a connection id the reader cannot see is said so; no other directory takes its place", async () => {
    nav.params = "tab=users&connection=00000000-0000-4000-8000-00000000ffff";
    const searchDirectory = vi.fn();
    show(<IdentityPage />, { searchDirectory });
    expect(await screen.findByText(/^This directory is not available\./)).toBeVisible();
    expect(screen.getByRole("heading", { name: "Choose a directory" })).toBeVisible();
    expect(searchDirectory).not.toHaveBeenCalled();
  });
});

/** Several directories of one client, and those Azure names without a connection (plan 3.10). */
describe("Several directories", () => {
  /** The client with two directories: its organization's and its customers'. */
  const two = () => {
    const c = graph.find((g) => graph.filter((x) => x.clientId === g.clientId).length === 2)!;
    const own = graph.filter((g) => g.clientId === c.clientId);
    const customers = own.find((g) => /Customers/.test(g.displayName))!;
    return { clientId: c.clientId, customers, staff: own.find((g) => g !== customers)! };
  };
  const scopeTo = (clientId: string) =>
    window.localStorage.setItem("test", JSON.stringify({ clientId }));
  const FOUND = "meridian-shoppers.example";

  it("a list needs a chosen directory: nothing is read and nothing is mixed before", async () => {
    const { clientId, customers, staff } = two();
    scopeTo(clientId);
    nav.params = "tab=users";
    const searchDirectory = vi.fn();
    show(<IdentityPage />, { searchDirectory });
    expect(await screen.findByRole("combobox", { name: "Directory" })).toHaveTextContent(
      "Choose a directory",
    );
    expect(searchDirectory).not.toHaveBeenCalled();
    for (const c of [customers, staff])
      expect(screen.getAllByText(c.displayName).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: new RegExp(customers.displayName) }));
    expect(nav.replace).toHaveBeenLastCalledWith(
      `/app/identity?tab=users&connection=${customers.id}`,
      { scroll: false },
    );
    // The button goes away with the choice; the keyboard focus is on what names it now.
    expect(screen.getByRole("combobox", { name: "Directory" })).toHaveFocus();
  });

  it("a found directory leaves the open page when the role no longer includes Identity", async () => {
    const { changeRole } = show(<ClientIdentityCard clientId={refused().clientId} />);
    expect(await screen.findByText(FOUND)).toBeVisible();
    changeRole("viewer");
    await waitFor(() => expect(screen.queryByText(FOUND)).toBeNull());
  });

  it("the same person in two directories is two accounts; each list asks only its own", async () => {
    const { clientId, customers, staff } = two();
    scopeTo(clientId);
    const asked: string[] = [];
    const searchDirectory = (q: Parameters<EstateRepository["searchDirectory"]>[0]) => {
      asked.push(q.connectionId);
      return repo.searchDirectory(q);
    };
    const upn = async (c: GraphConnection) => {
      asked.length = 0;
      nav.params = `tab=users&connection=${c.id}`;
      show(<IdentityPage />, { searchDirectory });
      const names = await screen.findAllByRole("button", { name: /Mara Keller/ });
      expect(new Set(asked)).toEqual(new Set([c.id]));
      expect(names.length).toBeGreaterThan(0);
      const domain = document.body.textContent!;
      cleanup();
      return domain;
    };
    const first = await upn(staff);
    const second = await upn(customers);
    expect(first).toContain("@northstar.example");
    expect(first).not.toContain("@northstar-customers.example");
    expect(second).toContain("@northstar-customers.example");
    expect(second).not.toContain("@northstar.example");
  });

  it("a customer directory explains the missing email address", async () => {
    const { clientId, customers, staff } = two();
    scopeTo(clientId);
    const note = /^In a customer directory, the address a customer signs in with/;
    nav.params = `tab=users&connection=${customers.id}`;
    show(<IdentityPage />);
    expect(await screen.findByText(note)).toBeVisible();
    cleanup();
    nav.params = `tab=users&connection=${staff.id}`;
    show(<IdentityPage />);
    await screen.findAllByRole("button", { name: /Keller/ });
    expect(screen.queryByText(note)).toBeNull();
  });

  it("one that fails does not touch the other: own state, counts and dates", async () => {
    const { clientId, customers, staff } = two();
    scopeTo(clientId);
    const error = { status: "error" as const, message: "HTTP 503", checkedAt: null };
    const broken: GraphConnection = {
      ...customers,
      status: "error",
      lastSuccessfulSyncAt: null,
      capabilities: Object.fromEntries(
        Object.keys(customers.capabilities).map((k) => [k, error]),
      ) as unknown as GraphConnection["capabilities"],
    };
    show(<IdentityPage />, connections([broken, staff]));
    const good = await tenant(staff);
    await waitFor(() =>
      expect(within(good.getByTestId("list-user")).getByTitle(/^As of/)).toHaveTextContent(
        /^[1-9]\d*$/,
      ),
    );
    const bad = await tenant(broken);
    expect(within(bad.getByTestId("list-user")).queryByText(/^\d+$/)).toBeNull();
    expect(bad.getByText(/No list was read completely yet/)).toBeInTheDocument();
    expect(graphStatusWord([broken, staff])).toBe("needs attention (1 of 2 directories)");
    expect(graphStatusWord([customers, staff])).toBe("connected (2 directories)");
  });

  it("a link to another client's directory names that client and offers to switch", async () => {
    const { customers, staff } = two();
    const other = graph.find((g) => g.clientId !== staff.clientId)!;
    scopeTo(other.clientId);
    nav.params = `tab=users&connection=${customers.id}`;
    const searchDirectory = vi.fn();
    show(<IdentityPage />, { searchDirectory });
    expect(await screen.findByText(/^This directory belongs to .*, not to/)).toBeVisible();
    expect(screen.getByRole("button", { name: /^Switch to / })).toBeVisible();
    expect(
      searchDirectory.mock.calls.some(
        ([q]) => (q as { connectionId: string }).connectionId === customers.id,
      ),
    ).toBe(false);
  });

  it("a found directory has its source, its state and a way to connect it", async () => {
    show(<IdentityPage />);
    const s = within(await screen.findByRole("region", { name: "Found in Azure, not connected" }));
    const item = s.getByText(FOUND).closest("li")!;
    fireEvent.click(within(item).getByRole("button", { name: /^About/ }));
    expect(await screen.findByText(/^Azure inventory, resource type/)).toHaveTextContent(
      /ciamDirectories\. Not connected to Microsoft Graph\. Azure last returned the link on/,
    );
    const link = within(item).getByRole("link", { name: `Connect ${FOUND}` });
    const query = new URL(link.getAttribute("href")!, "http://x").searchParams;
    expect(query.get("see")).toBe("directory");
    expect(query.get("direct")).toBe("1");
    expect(query.get("client")).toBe(refused().clientId);
    expect(
      within(item).getByRole("button", { name: `Copy tenant ID ${query.get("tenant")}` }),
    ).toBeVisible();
    fireEvent.click(s.getByRole("button", { name: /^How detection works/ }));
    expect(await screen.findByText(/This list can be incomplete/)).toBeVisible();
    // The connected directory that Azure names as well is not listed as found.
    expect(s.queryByText(/northstar-customers/)).toBeNull();
    expect(screen.getByRole("link", { name: "Add another directory" })).toBeVisible();
  });

  it("Security Analyst: sees it, but no way to connect", async () => {
    show(<IdentityPage />, {}, "security_analyst");
    expect(await screen.findByText(FOUND)).toBeVisible();
    expect(screen.queryByRole("link", { name: /^Connect |Add another/ })).toBeNull();
    expect(screen.getByText(/An owner or administrator can connect one/)).toBeVisible();
  });

  it("nothing found is not 'there is none', and a failed look is not 'nothing found'", async () => {
    show(<IdentityPage />, { listResources: () => Promise.resolve({ rows: [], total: 0 }) });
    expect(await screen.findByTestId("found-none")).toHaveTextContent(
      /No further directory was found in the Azure inventory\./,
    );
    fireEvent.click(screen.getByRole("button", { name: /^How detection works/ }));
    expect(await screen.findByText(/This list can be incomplete/)).toBeVisible();
    cleanup();
    show(<IdentityPage />, { listResources: () => Promise.reject(new Error("x")) });
    expect(
      await screen.findByText(/^Whether Azure names further directories could not be checked/),
    ).toBeVisible();
    expect(screen.queryByTestId("found-none")).toBeNull();
  });

  it.each(["finance", "viewer"] as const)(
    "%s: the client page names no found directory and asks for none",
    async (role) => {
      const listResources = vi.fn(() => Promise.resolve({ rows: [], total: 0 }));
      show(<ClientIdentityCard clientId={refused().clientId} />, { listResources }, role);
      const card = within(await screen.findByTestId("client-identity"));
      expect(await card.findByText(refused().displayName)).toBeInTheDocument();
      expect(listResources).not.toHaveBeenCalled();
      expect(card.queryByText(FOUND)).toBeNull();
      expect(card.queryByRole("link", { name: /directory/ })).toBeNull();
    },
  );

  it("client page: both directories in one place, each with its state and last read", async () => {
    const { clientId, customers, staff } = two();
    show(
      <ClientIdentityCard clientId={clientId} />,
      connections([{ ...customers, status: "error" }, staff]),
    );
    const bad = within(await screen.findByTestId(`directory-${customers.id}`));
    const good = within(screen.getByTestId(`directory-${staff.id}`));
    expect(bad.getByText("Failed")).toBeInTheDocument();
    expect(good.getByText("Synced")).toBeInTheDocument();
    expect(good.getByText(/Last complete read|lists read completely/)).toBeInTheDocument();
    fireEvent.click(good.getByRole("button", { name: `Open Identity: ${staff.displayName}` }));
    expect(nav.push).toHaveBeenLastCalledWith(`/app/identity?connection=${staff.id}`);
  });
});

describe("Clients and connections", () => {
  it("one word per state", () => {
    const c = full();
    expect(graphStatusWord([])).toBe("not connected");
    expect(graphStatusWord([c])).toBe("connected");
    expect(graphStatusWord([{ ...c, lastSuccessfulSyncAt: null }])).toBe("not read yet");
    expect(graphStatusWord([{ ...c, status: "error" }])).toBe("needs attention");
    expect(graphStatusWord([{ ...c, status: "disabled" }])).toBe("disconnected");
  });

  it("client page: counts for a role with Identity", async () => {
    show(<ClientIdentityCard clientId={full().clientId} />);
    const card = within(await screen.findByTestId("client-identity"));
    expect(
      await card.findByRole("button", { name: `Open Identity: ${full().displayName}` }),
    ).toBeInTheDocument();
    expect(
      (await card.findAllByText(/applications? with a credential that ends/)).length,
    ).toBeGreaterThan(0);
  });

  it("client page: a Viewer sees the state but no names, counts or requests", async () => {
    const asked = vi.fn(() => Promise.resolve([]));
    show(
      <ClientIdentityCard clientId={full().clientId} />,
      { directoryCounts: asked, listCredentialAlerts: asked },
      "viewer",
    );
    const card = within(await screen.findByTestId("client-identity"));
    expect(
      (await card.findAllByText(/Your role does not include users, groups/)).length,
    ).toBeGreaterThan(0);
    expect(card.queryByRole("button", { name: /^Open Identity/ })).toBeNull();
    expect(asked).not.toHaveBeenCalled();
  });

  it("client page: 0 applications only for lists that were read", async () => {
    const c = full();
    const { directory_service_principals: _unread, ...rest } = c.capabilities;
    show(<ClientIdentityCard clientId={c.clientId} />, {
      ...connections([{ ...c, capabilities: rest }]),
      listCredentialAlerts: () => Promise.resolve([]),
    });
    expect(
      await screen.findByText(/^0 applications .*in the lists that were read completely\.$/),
    ).toBeInTheDocument();
  });

  const state = { connectionId: "x", active: [], lastFinished: null, capabilities: {} };
  it("client page: expired credentials of any age, although none is due (C-05)", async () => {
    show(<ClientIdentityCard clientId={full().clientId} />, {
      ...connections([full()]),
      listCredentialAlerts: () => Promise.resolve([]),
      searchDirectory: (q: Parameters<EstateRepository["searchDirectory"]>[0]) =>
        q.type === "application"
          ? Promise.resolve({ rows: [], total: 3 })
          : Promise.reject(new Error("refused")),
    });
    expect(await screen.findByTestId("expired-any-age")).toHaveTextContent(
      "With an expired credential of any age: 3 app registrations. Expired credentials of any age could not be loaded for enterprise applications.",
    );
  });

  it("the card belongs to Microsoft Graph and does not speak about Azure's state", () => {
    show(
      <GraphRow
        connection={refused()}
        of="the tenant"
        state={state}
        syncing={false}
        onSync={vi.fn()}
        onOpen={vi.fn()}
      />,
      {},
      "viewer",
    );
    const card = within(screen.getByTestId(`graph-connection-${refused().id}`));
    expect(card.getAllByText("Read")).toHaveLength(3);
    expect(card.getByText("No access")).toBeInTheDocument();
    expect(card.getByTestId("connection-status")).toHaveTextContent("Connected");
    expect(card.getByTestId("data-state")).toHaveTextContent("3 of 4 up to date");
    expect(card.queryByRole("link", { name: "Open Identity" })).toBeNull();
    expect(card.queryByRole("button", { name: /Sync now/ })).toBeNull();
  });

  it.each([
    [null, "Not checked yet."],
    [
      { result: "not_checked", checkedAt: "2026-12-24T10:00:00Z" },
      /Whether it can change anything is unknown/,
    ],
    [
      { result: "unclear", checkedAt: "2026-12-24T10:00:00Z", unclear: ["Sites.Selected"] },
      /Not certain that these only read: Sites\.Selected/,
    ],
    [
      { result: "read_only", checkedAt: "2026-12-24T10:00:00Z", extraRead: ["AuditLog.Read.All"] },
      /Read permissions CloudLedger does not use: AuditLog\.Read\.All/,
    ],
    [
      { result: "write", checkedAt: "2026-12-24T10:00:00Z", write: ["Mail.Send"] },
      /application has permissions that allow changes or actions: Mail\.Send/,
    ],
    [
      {
        result: "write",
        checkedAt: "2026-12-24T10:00:00Z",
        write: [`Mail.Send ${POSSIBLY_ANOTHER_API}`],
      },
      /application may have permissions that allow changes or actions: Mail\.Send \(possibly of another API/,
    ],
  ])("details say what the permission check established: %j", (check, text) => {
    const permissionCheck = check && {
      write: [],
      unclear: [],
      extraRead: [],
      missing: [],
      ...check,
    };
    show(
      <GraphDetailOpen
        connection={{ ...full(), permissionCheck } as GraphConnection}
        sync={state}
      />,
    );
    expect(screen.getByText(text)).toBeInTheDocument();
    if (check) expect(screen.getByText(/ownership given to the application/)).toBeInTheDocument();
    else expect(screen.queryByText(/only read permissions/i)).toBeNull();
  });
});

/** The detail view uses the title parts of a sheet, which need a dialog around them. */
function GraphDetailOpen(p: {
  connection: GraphConnection;
  sync: Parameters<typeof GraphDetail>[0]["sync"];
}) {
  return (
    <Sheet open>
      <SheetContent>
        <GraphDetail
          {...p}
          tab="access"
          onTab={() => {}}
          partner={null}
          separate={false}
          manageable={false}
          onRemoved={() => {}}
        />
      </SheetContent>
    </Sheet>
  );
}

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DemoRepository, memoryOverlayStore } from "@/lib/data/demo-repository";
import type { EstateRepository, Workspace } from "@/lib/data/repository";
import { WorkspaceProvider } from "@/lib/data/workspace-context";
import { generateDemoDataset } from "@/lib/demo";
import { eachDay } from "@/lib/domain/dates";
import { PERMISSIONS } from "@/lib/permissions";

/** The amounts of this and of last month say what is not known, instead of leaving it out. */
vi.mock("@/components/shared/charts", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  TimeSeriesChart: () => null,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/demo/costs",
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({}),
}));
vi.mock("@/lib/data/scope-context", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useScope: () => ({
    clientId: null,
    subscriptionId: null,
    projectId: null,
    environmentId: null,
    setClientId: vi.fn(),
    setRefinement: vi.fn(),
  }),
}));
const { CostsPage } = await import("@/features/costs/costs-page");
const { DashboardPage } = await import("@/features/dashboard/dashboard-page");

const NOW = new Date("2026-12-10T12:00:00Z");
let repo: EstateRepository;
let workspace: Workspace;
beforeAll(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  const data = generateDemoDataset(NOW);
  repo = new DemoRepository(data, memoryOverlayStore());
  const me = data.members.find((m) => m.userId === data.currentUserId)!;
  workspace = {
    mode: "demo",
    basePath: "/demo",
    organization: data.organization,
    user: { id: me.userId, email: me.email, fullName: me.fullName },
    role: "owner",
    permissions: PERMISSIONS,
    clientAccess: "all",
    memberships: [],
  };
});
afterAll(() => vi.useRealTimers());

const days = (currency: string, from: string, to: string, amount: number) =>
  eachDay(from, to).map((key) => ({ key, currency, amount }));

/** The page with these daily costs; every subscription was read from `since` until `read`. */
async function show(page: ReactNode, rows: { key: string }[], since: string, read: string) {
  const subscriptions = (await repo.listSubscriptions(null)).map((s) => ({
    ...s,
    costHistoryFrom: since,
    costCompleteAt: `${read}T06:00:00Z`,
  }));
  const replaced: Partial<Record<keyof EstateRepository, unknown>> = {
    listSubscriptions: async () => subscriptions,
    costSummary: async (q: { groupBy: string; from: string; to: string }) =>
      q.groupBy === "day" ? rows.filter((r) => r.key >= q.from && r.key <= q.to) : [],
  };
  const repository = new Proxy(repo, {
    get(target, key, receiver) {
      if (key in replaced) return replaced[key as keyof EstateRepository];
      const value = Reflect.get(target, key, receiver) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <WorkspaceProvider workspace={workspace} repository={repository}>
        {page}
      </WorkspaceProvider>
    </QueryClientProvider>,
  );
}

describe("costs of this and of last month", () => {
  it("unknown days of last month are named beside its amount, also when there is a comparison", async () => {
    await show(
      <CostsPage />,
      [
        ...days("EUR", "2026-11-04", "2026-11-30", 10),
        ...days("EUR", "2026-12-01", "2026-12-09", 20),
      ],
      "2026-11-04",
      "2026-12-10",
    );
    const hint = await screen.findByText(/^3 days not known and not counted as zero\./);
    expect(hint).toHaveTextContent(/This month .+ vs\. same days/);
  });

  it("a last month without a known day is unknown, not a dash or a zero", async () => {
    await show(
      <CostsPage />,
      days("EUR", "2026-12-01", "2026-12-09", 20),
      "2026-12-01",
      "2026-12-10",
    );
    expect(await screen.findByText("Unknown")).toBeInTheDocument();
  });

  it("a currency without a known day this month is named, not left out", async () => {
    await show(
      <DashboardPage />,
      [
        ...days("USD", "2026-11-01", "2026-12-08", 10),
        ...days("EUR", "2026-11-01", "2026-11-30", 10),
      ],
      "2026-11-01",
      // Costs count as settled three days later, so for EUR no day of December is known.
      "2026-12-02",
    );
    const note = await screen.findByText("EUR: not reported yet");
    expect(note.parentElement).toHaveTextContent(/\$80/);
    expect(note.parentElement).not.toHaveTextContent(/€/);
  });
});

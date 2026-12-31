import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { RecommendationsPage } from "@/features/recommendations/recommendations-page";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/components/shared/page-header", () => ({ PageHeader: () => null }));
vi.mock("@/lib/data/hooks", () => ({
  useClientName: () => () => "",
  useResourcesById: () => new Map(),
  useMembers: () => ({ data: [] }),
  useMemberName: () => () => "",
  useRepoMutation: () => ({}),
  useRepoQuery: () => ({ data: [] }),
}));
vi.mock("@/lib/data/scope-context", () => ({ useScope: () => ({ clientId: null }) }));
vi.mock("@/lib/data/use-query-param", () => ({
  useQueryParam: () => [null, vi.fn()],
  useQueryParams: () => [new URLSearchParams(), vi.fn()],
}));
vi.mock("@/lib/data/workspace-context", () => ({
  useCan: () => () => false,
  useHref: () => (s: string) => s,
  useWorkspace: () => ({ organization: { settings: { stale_after_hours: 48 } } }),
}));
vi.mock("@/features/shared/scope-filter", () => ({
  useScopeFilter: () => ({ ready: true, filter: (xs: unknown[]) => xs }),
}));

it("explains missing Advisor coverage without implying Microsoft returned zero", () => {
  render(<RecommendationsPage />);
  expect(screen.getByText(/No enabled Azure connection/)).toBeTruthy();
  expect(screen.queryByText("Current recommendations")).toBeNull();
  expect(screen.queryByText("High impact")).toBeNull();
  expect(screen.queryByText(/match these filters/)).toBeNull();
});

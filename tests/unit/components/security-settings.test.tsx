import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Settings → Security (Phase 6): signing out one specific session through
 * `revoke_my_session`, and the security activity labels for CloudLedger's own events
 * (failed sign-ins, throttling). The database is a scripted fake.
 */
const sessions = [
  {
    id: "00000000-0000-4000-8000-0000000000a1",
    created_at: "2026-12-01T10:00:00Z",
    last_active_at: "2026-12-09T10:00:00Z",
    aal: "aal2",
    user_agent: "Mozilla/5.0 (Windows NT 10.0) Chrome/140.0",
    ip: "192.0.2.1",
    is_current: true,
  },
  {
    id: "00000000-0000-4000-8000-0000000000b2",
    created_at: "2026-12-05T10:00:00Z",
    last_active_at: "2026-12-08T10:00:00Z",
    aal: "aal1",
    user_agent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/605.1",
    ip: "198.51.100.7",
    is_current: false,
  },
];
const rpc = vi.fn();
const auth = {
  signOut: vi.fn(),
  mfa: { listFactors: vi.fn().mockResolvedValue({ data: { totp: [] }, error: null }) },
};
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ rpc, auth }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const { SecuritySettings } = await import("@/features/mfa/security-settings");

function renderSettings() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <SecuritySettings />
    </QueryClientProvider>,
  );
}

let live = [...sessions];
beforeEach(() => {
  live = [...sessions];
  rpc.mockReset().mockImplementation(async (name: string, args?: { p_session_id?: string }) => {
    if (name === "my_sessions") return { data: live, error: null };
    if (name === "my_security_activity")
      return {
        data: [
          { occurred_at: "2026-12-09T09:00:00Z", action: "password_throttled", ip: null },
          { occurred_at: "2026-12-09T08:59:00Z", action: "password_failed", ip: null },
          { occurred_at: "2026-12-09T08:00:00Z", action: "mfa_throttled", ip: null },
          { occurred_at: "2026-12-09T07:00:00Z", action: "session_revoked", ip: null },
        ],
        error: null,
      };
    if (name === "revoke_my_session") {
      live = live.filter((s) => s.id !== args?.p_session_id);
      return { data: true, error: null };
    }
    throw new Error(`unexpected rpc ${name}`);
  });
});

describe("active sessions", () => {
  it("signs out one other session, never the current one", async () => {
    renderSettings();
    const list = await screen.findByRole("list", { name: "Active sessions" });
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    // The current session has no per-session button (that is an ordinary sign-out).
    expect(within(items[0]!).queryByRole("button")).toBeNull();
    fireEvent.click(within(items[1]!).getByRole("button", { name: /Sign out Safari on iOS/ }));
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith("revoke_my_session", {
        p_session_id: "00000000-0000-4000-8000-0000000000b2",
      }),
    );
    await waitFor(() => expect(within(list).getAllByRole("listitem")).toHaveLength(1));
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it("reports a refused revocation without details", async () => {
    rpc.mockImplementation(async (name: string) => {
      if (name === "my_sessions") return { data: sessions, error: null };
      if (name === "my_security_activity") return { data: [], error: null };
      return { data: null, error: { code: "42501", message: "TEST_ONLY_db_detail" } };
    });
    renderSettings();
    const list = await screen.findByRole("list", { name: "Active sessions" });
    fireEvent.click(within(list).getByRole("button", { name: /Sign out Safari/ }));
    const alert = await screen.findByText("The session could not be signed out. Try again.");
    expect(alert).toBeVisible();
    expect(screen.queryByText(/TEST_ONLY_db_detail/)).toBeNull();
  });
});

describe("security activity", () => {
  it("names failed sign-ins, throttling and revoked sessions", async () => {
    renderSettings();
    const list = await screen.findByRole("list", { name: "Security activity" });
    expect(list).toHaveTextContent("Password sign-in paused after repeated failed attempts");
    expect(list).toHaveTextContent("Failed sign-in attempt (wrong password)");
    expect(list).toHaveTextContent(
      "Authenticator code entry paused after repeated incorrect codes",
    );
    expect(list).toHaveTextContent("A session was signed out");
  });
});

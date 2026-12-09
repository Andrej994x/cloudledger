import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * "Continue with Google": inactive (Soon) until the deployment enables it; when enabled it
 * starts Supabase's PKCE OAuth flow with a callback that keeps `next`, shows progress,
 * recovers from errors and from the Back button. Microsoft sign-in stays hidden. The callback
 * carries the Terms version shown in the "By continuing with Google" notice.
 */
const flags = { google: false };
const signInWithOAuth = vi.fn();
const search = { value: "" };

vi.mock("@/lib/env/public", () => ({
  appUrl: () => "http://localhost:3000",
  googleLoginEnabled: () => flags.google,
  microsoftLoginEnabled: () => false,
  // No CAPTCHA configured: these tests are about the provider buttons.
  turnstileSiteKey: () => null,
}));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { signInWithOAuth, signInWithPassword: vi.fn() } }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(search.value),
}));

const { GoogleButton } = await import("@/features/auth/auth-inputs");
const { LoginForm, SignupForm } = await import("@/features/auth/auth-forms");

const googleButton = () => screen.getByRole("button", { name: /google/i });

beforeEach(() => {
  flags.google = false;
  search.value = "";
  signInWithOAuth.mockReset().mockReturnValue(new Promise(() => {})); // navigating away
  window.history.replaceState(null, "", "/login");
});

describe("Google button — not configured", () => {
  it("is visibly inactive with a Soon badge and does nothing", () => {
    render(<GoogleButton next="/app" />);
    const button = googleButton();
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).toHaveAccessibleDescription("Google sign-in is not available yet.");
    expect(screen.getByText("Soon")).toBeInTheDocument();
    fireEvent.click(button);
    expect(signInWithOAuth).not.toHaveBeenCalled();
  });
});

describe("Google button — configured", () => {
  beforeEach(() => {
    flags.google = true;
  });

  it("drops the Soon badge and starts the OAuth flow with a callback that keeps next", async () => {
    render(<GoogleButton next="/invite/abc" />);
    expect(screen.queryByText("Soon")).not.toBeInTheDocument();
    expect(googleButton()).not.toHaveAttribute("aria-disabled");
    fireEvent.click(googleButton());
    expect(signInWithOAuth).toHaveBeenCalledExactlyOnceWith({
      provider: "google",
      options: {
        redirectTo:
          "http://localhost:3000/auth/callback?next=%2Finvite%2Fabc&flow=oauth&terms=2026-12-09",
        queryParams: { prompt: "select_account" },
      },
    });
    expect(await screen.findByRole("button", { name: "Redirecting to Google…" })).toBeDisabled();
  });

  it("starts only one flow on repeated clicks", async () => {
    render(<GoogleButton next="/app" />);
    fireEvent.click(googleButton());
    fireEvent.click(googleButton());
    await screen.findByText("Redirecting to Google…");
    expect(signInWithOAuth).toHaveBeenCalledTimes(1);
  });

  it("shows an error and lets the user retry when the flow cannot start", async () => {
    signInWithOAuth.mockResolvedValue({ data: null, error: { message: "provider down" } });
    render(<GoogleButton next="/app" />);
    fireEvent.click(googleButton());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Google sign-in is unavailable right now. Try again or use your email.",
    );
    expect(screen.getByRole("alert")).not.toHaveTextContent("provider down");
    expect(googleButton()).toBeEnabled();
  });

  it("resets when the page comes back from the back-forward cache", async () => {
    render(<GoogleButton next="/app" />);
    fireEvent.click(googleButton());
    await screen.findByText("Redirecting to Google…");
    act(() => {
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });
    await waitFor(() => expect(googleButton()).toHaveTextContent("Continue with Google"));
    expect(googleButton()).toBeEnabled();
  });
});

describe("sign-in and sign-up pages", () => {
  beforeEach(() => {
    flags.google = true;
  });

  it("offer Google on both pages and keep Microsoft hidden", () => {
    const { unmount } = render(<LoginForm />);
    expect(googleButton()).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /microsoft/i })).not.toBeInTheDocument();
    unmount();
    search.value = "next=%2Finvite%2Fxyz";
    render(<SignupForm />);
    fireEvent.click(googleButton());
    expect(signInWithOAuth.mock.calls[0]![0].options.redirectTo).toBe(
      "http://localhost:3000/auth/callback?next=%2Finvite%2Fxyz&flow=oauth&terms=2026-12-09",
    );
  });

  it("shows the Terms notice with links next to an enabled Google button", () => {
    render(<GoogleButton next="/app" />);
    expect(screen.getByText(/By continuing with Google, you agree to the/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Terms of Service/ })).toHaveAttribute(
      "href",
      "/terms",
    );
    expect(screen.getByRole("link", { name: /Privacy Policy/ })).toHaveAttribute(
      "href",
      "/privacy",
    );
  });

  it("explains a cancelled Google sign-in reported by the callback", () => {
    search.value = "error=oauth_cancelled";
    render(<LoginForm />);
    expect(screen.getByRole("alert")).toHaveTextContent("Sign-in was cancelled.");
  });

  it("reads a cancellation reported in the URL fragment and clears it", () => {
    search.value = "error=oauth";
    window.history.replaceState(null, "", "/login?error=oauth#error=access_denied&error_code=x");
    render(<LoginForm />);
    expect(screen.getByRole("alert")).toHaveTextContent("Sign-in was cancelled.");
    expect(window.location.hash).toBe("");
  });

  it("does not treat an expired email link as a cancellation", () => {
    search.value = "error=link";
    window.history.replaceState(
      null,
      "",
      "/login?error=link#error=access_denied&error_code=otp_expired",
    );
    render(<LoginForm />);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "That link is invalid, has expired or was already used.",
    );
  });
});

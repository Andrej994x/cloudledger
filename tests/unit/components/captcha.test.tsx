import { act, fireEvent, render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * useCaptcha (src/features/auth/captcha.tsx) against a fake Turnstile API: rendering options,
 * single-use tokens, expiry, failures, and no widget when no site key is configured.
 */
const site = { key: "1x00000000000000000000AA" as string | null };
vi.mock("@/lib/env/public", () => ({ turnstileSiteKey: () => site.key }));

const {
  useCaptcha,
  TURNSTILE_SCRIPT,
  CAPTCHA_UNAVAILABLE,
  CAPTCHA_LOAD_TIMEOUT_MS,
  CAPTCHA_TOKEN_TIMEOUT_MS,
} = await import("@/features/auth/captcha");

type Options = Record<string, unknown> & {
  callback: (token: string) => void;
  "expired-callback": () => void;
  "error-callback": () => void;
};
let rendered: Options | null = null;
const turnstile = {
  render: vi.fn((_el: HTMLElement, options: Options) => {
    rendered = options;
    return "widget-1";
  }),
  reset: vi.fn(),
  remove: vi.fn(),
};

let latest: ReturnType<typeof useCaptcha> | null = null;
const seen = (captcha: ReturnType<typeof useCaptcha>) => {
  latest = captcha;
};
function Probe({ enabled }: { enabled?: boolean }) {
  const captcha = useCaptcha("login", enabled);
  useEffect(() => seen(captcha));
  return <div>{captcha.element}</div>;
}

beforeEach(() => {
  site.key = "1x00000000000000000000AA";
  rendered = null;
  latest = null;
  window.turnstile = turnstile;
  for (const fn of Object.values(turnstile)) fn.mockClear();
});
afterEach(() => {
  delete window.turnstile;
  vi.useRealTimers();
  document.head.querySelectorAll("script[src*='turnstile']").forEach((s) => s.remove());
});

describe("useCaptcha", () => {
  it("renders an interaction-only widget for the action and is not ready before a token", async () => {
    render(<Probe />);
    await act(async () => {});
    expect(turnstile.render).toHaveBeenCalledTimes(1);
    expect(rendered).toMatchObject({
      sitekey: "1x00000000000000000000AA",
      action: "login",
      appearance: "interaction-only",
      "refresh-expired": "auto",
    });
    expect(latest!.ready).toBe(false);
    expect(latest!.options).toEqual({});
    expect(screen.getByRole("status")).toHaveTextContent("Running a quick security check");
  });

  it("is ready with the token, and reset asks Turnstile for a new single-use token", async () => {
    render(<Probe />);
    await act(async () => {});
    act(() => rendered!.callback("TEST_ONLY_token"));
    expect(latest!.ready).toBe(true);
    expect(latest!.options).toEqual({ captchaToken: "TEST_ONLY_token" });
    act(() => latest!.reset());
    expect(turnstile.reset).toHaveBeenCalledWith("widget-1");
    expect(latest!.ready).toBe(false);
    expect(latest!.options).toEqual({});
  });

  it("drops an expired token and reports a widget failure", async () => {
    render(<Probe />);
    await act(async () => {});
    act(() => rendered!.callback("TEST_ONLY_token"));
    act(() => rendered!["expired-callback"]());
    expect(latest!.ready).toBe(false);
    act(() => rendered!["error-callback"]());
    expect(screen.getByRole("alert")).toHaveTextContent(CAPTCHA_UNAVAILABLE);
  });

  it("removes the widget on unmount", async () => {
    const { unmount } = render(<Probe />);
    await act(async () => {});
    unmount();
    expect(turnstile.remove).toHaveBeenCalledWith("widget-1");
  });

  it("does nothing without a site key", async () => {
    site.key = null;
    render(<Probe />);
    await act(async () => {});
    expect(turnstile.render).not.toHaveBeenCalled();
    expect(latest!.required).toBe(false);
    expect(latest!.ready).toBe(true);
    expect(latest!.element).toBeNull();
  });

  it("waits until it is enabled, and is not ready before that", async () => {
    const { rerender } = render(<Probe enabled={false} />);
    await act(async () => {});
    expect(turnstile.render).not.toHaveBeenCalled();
    expect(latest!.required).toBe(true);
    expect(latest!.ready).toBe(false);
    rerender(<Probe enabled />);
    await act(async () => {});
    expect(turnstile.render).toHaveBeenCalledTimes(1);
  });

  it("loads the explicit-render script from Cloudflare only", () => {
    expect(TURNSTILE_SCRIPT).toBe(
      "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit",
    );
  });

  describe("a check that hangs or fails is recoverable (A07-NV-2)", () => {
    it("reports a script that never loads, then loads it again on retry", async () => {
      vi.useFakeTimers();
      delete window.turnstile;
      render(<Probe />);
      await act(async () => {});
      expect(document.head.querySelectorAll("script[src*='turnstile']")).toHaveLength(1);
      await act(async () => vi.advanceTimersByTime(CAPTCHA_LOAD_TIMEOUT_MS + 1));
      expect(screen.getByRole("alert")).toHaveTextContent(CAPTCHA_UNAVAILABLE);
      expect(document.head.querySelectorAll("script[src*='turnstile']")).toHaveLength(0);
      expect(latest!.ready).toBe(false);

      window.turnstile = turnstile;
      fireEvent.click(screen.getByRole("button", { name: "Try the security check again" }));
      await act(async () => {});
      expect(turnstile.render).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("alert")).toBeNull();
      act(() => rendered!.callback("TEST_ONLY_token"));
      expect(latest!.ready).toBe(true);
    });

    it("reports a widget that produces no token, unless Cloudflare asked for an interaction", async () => {
      vi.useFakeTimers();
      render(<Probe />);
      await act(async () => {});
      await act(async () => vi.advanceTimersByTime(CAPTCHA_TOKEN_TIMEOUT_MS + 1));
      expect(screen.getByRole("alert")).toHaveTextContent(CAPTCHA_UNAVAILABLE);

      fireEvent.click(screen.getByRole("button", { name: "Try the security check again" }));
      await act(async () => {});
      expect(turnstile.remove).toHaveBeenCalledWith("widget-1");
      expect(turnstile.render).toHaveBeenCalledTimes(2);
      act(() => (rendered!["before-interactive-callback"] as () => void)());
      await act(async () => vi.advanceTimersByTime(CAPTCHA_TOKEN_TIMEOUT_MS * 4));
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("offers a retry after a widget error", async () => {
      render(<Probe />);
      await act(async () => {});
      act(() => rendered!["error-callback"]());
      fireEvent.click(screen.getByRole("button", { name: "Try the security check again" }));
      await act(async () => {});
      expect(turnstile.render).toHaveBeenCalledTimes(2);
      expect(screen.getByRole("status")).toHaveTextContent("Running a quick security check");
    });
  });
});

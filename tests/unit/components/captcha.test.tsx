import { act, render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * useCaptcha (src/features/auth/captcha.tsx) against a fake Turnstile API: rendering options,
 * single-use tokens, expiry, failures, and no widget when no site key is configured.
 */
const site = { key: "1x00000000000000000000AA" as string | null };
vi.mock("@/lib/env/public", () => ({ turnstileSiteKey: () => site.key }));

const { useCaptcha, TURNSTILE_SCRIPT, CAPTCHA_UNAVAILABLE } =
  await import("@/features/auth/captcha");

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
function Probe() {
  const captcha = useCaptcha("login");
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

  it("loads the explicit-render script from Cloudflare only", () => {
    expect(TURNSTILE_SCRIPT).toBe(
      "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit",
    );
  });
});

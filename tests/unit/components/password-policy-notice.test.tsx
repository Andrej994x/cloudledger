import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** OD-04: after signing in with a password below the 16-byte policy, the app asks once for a new one. */
const nav = { pathname: "/app" };
const push = vi.fn();
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useRouter: () => ({ push }),
}));
const warning = vi.fn();
vi.mock("sonner", () => ({ toast: { warning } }));

const { PasswordPolicyNotice, markPasswordPolicyUpgrade, PASSWORD_POLICY_FLAG } =
  await import("@/features/auth/password-policy-notice");

beforeEach(() => {
  window.sessionStorage.clear();
  warning.mockReset();
  push.mockReset();
  nav.pathname = "/app";
});

describe("password policy notice", () => {
  it("asks once, inside the app, and links to the password form", () => {
    markPasswordPolicyUpgrade();
    const { rerender } = render(<PasswordPolicyNotice />);
    expect(warning).toHaveBeenCalledOnce();
    expect(warning.mock.calls[0]![1].description).toMatch(/16 bytes/);
    expect(window.sessionStorage.getItem(PASSWORD_POLICY_FLAG)).toBeNull();
    warning.mock.calls[0]![1].action.onClick();
    expect(push).toHaveBeenCalledWith("/app/settings?tab=profile");
    rerender(<PasswordPolicyNotice />);
    expect(warning).toHaveBeenCalledOnce();
  });

  it("waits until the user is in the app, and stays silent without the flag", () => {
    nav.pathname = "/mfa";
    markPasswordPolicyUpgrade();
    render(<PasswordPolicyNotice />);
    expect(warning).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem(PASSWORD_POLICY_FLAG)).toBe("1");
    window.sessionStorage.clear();
    nav.pathname = "/app";
    render(<PasswordPolicyNotice />);
    expect(warning).not.toHaveBeenCalled();
  });
});

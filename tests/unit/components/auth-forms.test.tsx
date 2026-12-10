import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Registration, sign-in, verification resend and password recovery forms against a scripted
 * Supabase Auth client: live password guidance, Terms acceptance, enumeration-safe answers,
 * resend countdowns, error mapping and protection against duplicate submissions.
 */
const auth = {
  signUp: vi.fn(),
  signInWithPassword: vi.fn(),
  signInWithOAuth: vi.fn(),
  resend: vi.fn(),
  resetPasswordForEmail: vi.fn(),
  updateUser: vi.fn(),
  signOut: vi.fn(),
};
const mfa = { getAuthenticatorAssuranceLevel: vi.fn() };
const router = { replace: vi.fn(), refresh: vi.fn() };
const search = { value: "" };

vi.mock("@/lib/env/public", () => ({
  appUrl: () => "http://localhost:3000",
  googleLoginEnabled: () => false,
  microsoftLoginEnabled: () => false,
}));
// Cloudflare Turnstile (src/features/auth/captcha.tsx): a fake that hands out one token and
// records resets, so the tests can check every protected request carries it.
const captchaState = { ready: true };
const captchaReset = vi.fn();
vi.mock("@/features/auth/captcha", () => ({
  CAPTCHA_FAILED: "The security check did not pass. Wait for it to finish, then try again.",
  useCaptcha: () => ({
    required: true,
    ready: captchaState.ready,
    options: captchaState.ready ? { captchaToken: "TEST_ONLY_captcha_token" } : {},
    reset: captchaReset,
    element: null,
  }),
}));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ auth: { ...auth, mfa } }) }));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(search.value),
}));

const { LoginForm, SignupForm, ForgotPasswordForm, ResendVerificationForm, ResetPasswordForm } =
  await import("@/features/auth/auth-forms");
const { ResendButton } = await import("@/features/auth/email-sent");

// Fake passwords that meet the policy. The TEST_ONLY_ prefix marks them as test values for
// secret scanning (.gitleaks.toml); they are never real credentials.
const TEST_PASSWORD = "TEST_ONLY_Tulip7vase";
const TEST_PASSWORD_TYPO = "TEST_ONLY_Tulip7vas";

const type = (label: RegExp | string, value: string) =>
  fireEvent.input(screen.getByLabelText(label, { selector: "input" }), {
    target: { value },
  });
const blur = (label: RegExp | string) =>
  fireEvent.blur(screen.getByLabelText(label, { selector: "input" }));

beforeEach(() => {
  captchaState.ready = true;
  captchaReset.mockReset();
  search.value = "";
  for (const fn of Object.values(auth)) fn.mockReset();
  mfa.getAuthenticatorAssuranceLevel
    .mockReset()
    .mockResolvedValue({ data: { currentLevel: "aal1", nextLevel: "aal1" }, error: null });
  router.replace.mockReset();
  router.refresh.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

function fillSignup(password = TEST_PASSWORD) {
  type("Full name", "Ana Jovanovic");
  type("Email address", " Ana@Example.com ");
  type(/^Password$/, password);
  type("Confirm password", password);
}

describe("sign-up", () => {
  it("shows live requirements, strength and confirmation matching", () => {
    render(<SignupForm />);
    const requirements = screen.getByRole("list", { name: "Password requirements" });
    expect(within(requirements).getAllByText("(not yet)")).toHaveLength(4);

    type(/^Password$/, "tulip7vase");
    expect(within(requirements).getByText(/At least 16 bytes/)).toHaveTextContent("(not yet)");
    type(/^Password$/, "tulip7vase-orbit");
    expect(within(requirements).getByText(/At least 16 bytes/)).toHaveTextContent("(done)");
    // Bytes, not characters: 9 characters, 7 of them 2-byte letters, are 16 bytes.
    type(/^Password$/, "t7ééééééé");
    expect(within(requirements).getByText(/At least 16 bytes/)).toHaveTextContent("(done)");
    type(/^Password$/, "tulip7vase");
    expect(within(requirements).getByText(/An uppercase letter/)).toHaveTextContent("(not yet)");
    expect(screen.getByText(/Strength:/)).toHaveTextContent("Weak");

    type(/^Password$/, "Tulip7vase-Orbit!Quarry");
    expect(within(requirements).queryByText("(not yet)")).not.toBeInTheDocument();
    expect(screen.getByText(/Strength:/)).toHaveTextContent("Strong");

    type("Confirm password", "Tulip7");
    expect(screen.getByText("Passwords do not match yet")).toBeInTheDocument();
    type("Confirm password", "Tulip7vase-Orbit!Quarry");
    expect(screen.getByText("Passwords match")).toBeInTheDocument();
    expect(screen.getByLabelText(/^Password$/, { selector: "input" })).toHaveAttribute(
      "autocomplete",
      "new-password",
    );
    expect(screen.getByLabelText(/^Password$/, { selector: "input" })).toHaveAccessibleDescription(
      /Strength/,
    );
  });

  it("requires the Terms checkbox and explains why", async () => {
    render(<SignupForm />);
    fillSignup();
    fireEvent.click(screen.getByRole("button", { name: /create account/i }));
    const checkbox = screen.getByRole("checkbox", { name: /I agree to the Terms of Service/ });
    expect(await screen.findByText(/Accept the Terms of Service and Privacy Policy/)).toBeVisible();
    expect(checkbox).toHaveAttribute("aria-invalid", "true");
    expect(checkbox).not.toBeChecked();
    expect(auth.signUp).not.toHaveBeenCalled();
    for (const name of [/Terms of Service/, /Privacy Policy/]) {
      const link = screen.getByRole("link", { name });
      expect(link).toHaveAttribute("target", "_blank");
      expect(link).toHaveAccessibleName(/opens in a new tab/);
    }
  });

  it("validates on blur with field-level messages", async () => {
    render(<SignupForm />);
    type("Email address", "ana@");
    blur("Email address");
    expect(
      await screen.findByText("Enter a valid email address, like name@example.com"),
    ).toBeVisible();
    expect(screen.getByLabelText("Email address", { selector: "input" })).toHaveAttribute(
      "aria-invalid",
      "true",
    );
  });

  it("creates the account once with the Terms version and a verification redirect", async () => {
    search.value = "next=%2Finvite%2Ftok123";
    let resolve!: (v: unknown) => void;
    auth.signUp.mockReturnValue(new Promise((r) => (resolve = r)));
    render(<SignupForm />);
    fillSignup();
    fireEvent.click(screen.getByRole("checkbox"));
    const submit = screen.getByRole("button", { name: /create account/i });
    fireEvent.click(submit);
    fireEvent.click(submit);
    fireEvent.submit(submit.closest("form")!);
    expect(await screen.findByRole("button", { name: /Creating account/ })).toBeDisabled();
    expect(auth.signUp).toHaveBeenCalledExactlyOnceWith({
      email: "ana@example.com",
      password: TEST_PASSWORD,
      options: {
        data: { full_name: "Ana Jovanovic", terms_version: "2026-12-09" },
        emailRedirectTo: "http://localhost:3000/auth/callback?next=%2Finvite%2Ftok123&flow=signup",
        captchaToken: "TEST_ONLY_captcha_token",
      },
    });
    await act(async () => resolve({ data: { user: {}, session: null }, error: null }));
    expect(await screen.findByRole("heading", { name: "Check your email" })).toBeVisible();
    expect(screen.getByText("ana@example.com")).toBeVisible();
    expect(screen.getByRole("button", { name: /Resend email in 60s/ })).toBeDisabled();
  });

  it("gives an existing address the same answer (no account enumeration)", async () => {
    auth.signUp.mockResolvedValue({
      data: { user: null, session: null },
      error: { code: "user_already_exists", status: 422, message: "User already registered" },
    });
    render(<SignupForm />);
    fillSignup();
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: /create account/i }));
    expect(await screen.findByRole("heading", { name: "Check your email" })).toBeVisible();
    expect(screen.queryByText(/already/i, { selector: "[role=alert]" })).not.toBeInTheDocument();
  });

  it("maps server errors without echoing provider text", async () => {
    auth.signUp.mockResolvedValue({
      data: { user: null, session: null },
      error: { code: "over_request_rate_limit", status: 429, message: "<raw>" },
    });
    render(<SignupForm />);
    fillSignup();
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: /create account/i }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Too many attempts. Wait a minute and try again.");
    expect(alert).not.toHaveTextContent("<raw>");

    auth.signUp.mockRejectedValue(new TypeError("Failed to fetch"));
    fireEvent.click(screen.getByRole("button", { name: /create account/i }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("CloudLedger could not be reached."),
    );
  });
});

describe("sign-in", () => {
  const signIn = (email = "ana@example.com", password = "whatever") => {
    type("Email address", email);
    type("Password", password);
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
  };

  it("offers to resend the verification email for an unverified account", async () => {
    auth.signInWithPassword.mockResolvedValue({
      data: {},
      error: { code: "email_not_confirmed", status: 400, message: "Email not confirmed" },
    });
    auth.resend.mockResolvedValue({ data: {}, error: null });
    search.value = "next=%2Finvite%2Ftok123";
    render(<LoginForm />);
    signIn();
    expect(await screen.findByText(/Verify your email address first/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Resend verification email" }));
    await screen.findByText("A new email is on its way.");
    expect(auth.resend).toHaveBeenCalledExactlyOnceWith({
      type: "signup",
      email: "ana@example.com",
      options: {
        emailRedirectTo: "http://localhost:3000/auth/callback?next=%2Finvite%2Ftok123&flow=signup",
        captchaToken: "TEST_ONLY_captcha_token",
      },
    });
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("uses one message for wrong email or password", async () => {
    auth.signInWithPassword.mockResolvedValue({
      data: {},
      error: { code: "invalid_credentials", status: 400, message: "Invalid login credentials" },
    });
    render(<LoginForm />);
    signIn();
    expect(await screen.findByRole("alert")).toHaveTextContent("Email or password is incorrect.");
  });

  it("signs in once and continues to a safe destination", async () => {
    search.value = "next=%2F%2Fevil.example";
    auth.signInWithPassword.mockResolvedValue({ data: {}, error: null });
    render(<LoginForm />);
    type("Email address", "ana@example.com");
    type("Password", "whatever");
    const submit = screen.getByRole("button", { name: "Sign in" });
    fireEvent.click(submit);
    fireEvent.click(submit);
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/app"));
    expect(auth.signInWithPassword).toHaveBeenCalledTimes(1);
  });

  it("continues to the authenticator step when the account has one", async () => {
    search.value = "next=%2Fapp%2Fcosts";
    auth.signInWithPassword.mockResolvedValue({ data: {}, error: null });
    mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: "aal1", nextLevel: "aal2" },
      error: null,
    });
    render(<LoginForm />);
    type("Email address", "ana@example.com");
    type("Password", "whatever");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/mfa?next=%2Fapp%2Fcosts"));
    expect(router.replace).not.toHaveBeenCalledWith("/app/costs");
  });

  it("keeps a password set under the earlier policy working and flags it for a change (OD-04)", async () => {
    window.sessionStorage.clear();
    search.value = "next=%2Fapp%2Fcosts";
    auth.signInWithPassword.mockResolvedValue({
      data: { weakPassword: { reasons: ["length"], message: "weak" } },
      error: null,
    });
    mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({
      data: { currentLevel: "aal1", nextLevel: "aal1" },
      error: null,
    });
    render(<LoginForm />);
    type("Email address", "ana@example.com");
    type("Password", "whatever");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/app/costs"));
    expect(window.sessionStorage.getItem("cl_password_policy_upgrade")).toBe("1");
  });

  it("confirms a verified email and explains invalid links", () => {
    search.value = "notice=verified";
    const { unmount } = render(<LoginForm />);
    expect(screen.getByRole("status")).toHaveTextContent("Your email address is verified.");
    unmount();
    search.value = "error=link";
    render(<LoginForm />);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "That link is invalid, has expired or was already used.",
    );
  });
});

describe("password recovery", () => {
  it("answers the same for any address and sends the reset link through the callback", async () => {
    auth.resetPasswordForEmail.mockResolvedValue({ data: {}, error: null });
    render(<ForgotPasswordForm />);
    type("Email address", "nobody@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));
    expect(await screen.findByText(/If an account exists for/)).toBeVisible();
    expect(auth.resetPasswordForEmail).toHaveBeenCalledExactlyOnceWith("nobody@example.com", {
      redirectTo: "http://localhost:3000/auth/callback?next=%2Freset-password&flow=recovery",
      captchaToken: "TEST_ONLY_captcha_token",
    });
  });

  it("explains expired links and links opened in another browser", () => {
    const { unmount } = render(<ForgotPasswordForm error="link" />);
    expect(screen.getByRole("alert")).toHaveTextContent(/invalid, has expired or was already used/);
    unmount();
    render(<ForgotPasswordForm error="browser" />);
    expect(screen.getByRole("alert")).toHaveTextContent(/same browser/);
  });

  it("shows the server's wait time when rate limited", async () => {
    auth.resetPasswordForEmail.mockResolvedValue({
      data: null,
      error: {
        status: 429,
        code: "over_email_send_rate_limit",
        message: "For security purposes, you can only request this after 37 seconds.",
      },
    });
    render(<ForgotPasswordForm />);
    type("Email address", "ana@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Please wait 37 seconds before requesting another email.",
    );
  });

  it("sets a new password with guidance and confirms success", async () => {
    auth.updateUser.mockResolvedValue({ data: {}, error: null });
    const { container } = render(<ResetPasswordForm email="ana@example.com" />);
    // Password managers file the new password under this account.
    expect(container.querySelector("input[autocomplete=username]")).toHaveValue("ana@example.com");
    expect(screen.getByRole("list", { name: "Password requirements" })).toBeInTheDocument();
    type("New password", TEST_PASSWORD);
    type("Confirm password", TEST_PASSWORD);
    fireEvent.click(screen.getByRole("button", { name: "Update password" }));
    expect(await screen.findByRole("heading", { name: "Password updated" })).toBeVisible();
    expect(auth.updateUser).toHaveBeenCalledExactlyOnceWith({ password: TEST_PASSWORD });
    expect(screen.getByRole("link", { name: "Continue to CloudLedger" })).toHaveAttribute(
      "href",
      "/app",
    );
  });

  it("rejects a mismatched confirmation and maps an expired reset session", async () => {
    auth.updateUser.mockResolvedValue({
      data: {},
      error: { status: 401, code: "session_not_found", message: "x" },
    });
    render(<ResetPasswordForm email="ana@example.com" />);
    type("New password", TEST_PASSWORD);
    type("Confirm password", TEST_PASSWORD_TYPO);
    fireEvent.click(screen.getByRole("button", { name: "Update password" }));
    expect(await screen.findByText("Passwords do not match")).toBeVisible();
    expect(auth.updateUser).not.toHaveBeenCalled();
    type("Confirm password", TEST_PASSWORD);
    fireEvent.click(screen.getByRole("button", { name: "Update password" }));
    await waitFor(() => expect(auth.updateUser).toHaveBeenCalled());
    expect(await screen.findByRole("alert")).toHaveTextContent("Your reset session has expired.");
    // The ended recovery session is cleared first, or the auth pages would send the visitor
    // into the app (Phase 5 manual-testing regression).
    auth.signOut.mockResolvedValue({ error: null });
    fireEvent.click(screen.getByRole("button", { name: "Request a new link" }));
    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledExactlyOnceWith("/forgot-password?error=session"),
    );
    expect(auth.signOut).toHaveBeenCalledExactlyOnceWith({ scope: "local" });
    expect(auth.signOut.mock.invocationCallOrder[0]!).toBeLessThan(
      router.replace.mock.invocationCallOrder[0]!,
    );
  });

  it("treats a session ended on the server (no local session left) as expired", async () => {
    const { AuthSessionMissingError } = await import("@supabase/supabase-js");
    auth.updateUser.mockResolvedValue({ data: {}, error: new AuthSessionMissingError() });
    render(<ResetPasswordForm email="ana@example.com" />);
    type("New password", TEST_PASSWORD);
    type("Confirm password", TEST_PASSWORD);
    fireEvent.click(screen.getByRole("button", { name: "Update password" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Your reset session has expired.");
    expect(screen.getByRole("button", { name: "Request a new link" })).toBeVisible();
  });

  it("sends an account with an authenticator to verify a code, not to an expired-session message", async () => {
    auth.updateUser.mockResolvedValue({
      data: {},
      error: {
        status: 401,
        code: "insufficient_aal",
        message: "AAL2 session is required to update email or password when MFA is enabled.",
      },
    });
    render(<ResetPasswordForm email="ana@example.com" />);
    type("New password", TEST_PASSWORD);
    type("Confirm password", TEST_PASSWORD);
    fireEvent.click(screen.getByRole("button", { name: "Update password" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Confirm with your authenticator app");
    expect(alert).not.toHaveTextContent(/expired|AAL2/);
    expect(screen.getByRole("link", { name: "Continue to two-step verification" })).toHaveAttribute(
      "href",
      "/mfa?next=%2Freset-password",
    );
    expect(auth.signOut).not.toHaveBeenCalled();
  });
});

describe("verification resend", () => {
  it("requests a new verification link after an expired one, keeping the destination", async () => {
    auth.resend.mockResolvedValue({ data: {}, error: null });
    render(<ResendVerificationForm error="link" next="/invite/tok123" />);
    expect(screen.getByRole("alert")).toHaveTextContent(/verification link is invalid/);
    type("Email address", "ana@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Send verification link" }));
    expect(await screen.findByText(/We've sent a verification link to/)).toBeVisible();
    expect(auth.resend.mock.calls[0]![0].options.emailRedirectTo).toBe(
      "http://localhost:3000/auth/callback?next=%2Finvite%2Ftok123&flow=signup",
    );
  });

  it("counts down before allowing another email and sends only once per click", async () => {
    vi.useFakeTimers();
    auth.resend.mockResolvedValue({ data: {}, error: null });
    render(
      <ResendButton kind="signup" email="ana@example.com" next="/onboarding" initialCooldown={2} />,
    );
    const button = screen.getByRole("button");
    expect(button).toHaveTextContent("Resend email in 2s");
    expect(button).toBeDisabled();
    act(() => vi.advanceTimersByTime(1000));
    expect(button).toHaveTextContent("Resend email in 1s");
    act(() => vi.advanceTimersByTime(1000));
    expect(button).toHaveTextContent("Resend email");
    expect(button).toBeEnabled();
    await act(async () => {
      fireEvent.click(button);
      fireEvent.click(button);
    });
    expect(auth.resend).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status")).toHaveTextContent("A new email is on its way.");
    expect(button).toHaveTextContent("Resend email in 60s");
  });
});

describe("CAPTCHA (Cloudflare Turnstile, verified by Supabase Auth)", () => {
  const fillLogin = () => {
    type("Email address", "ana@example.com");
    type("Password", "whatever");
  };

  it("sends the token with every protected request and takes a fresh one afterwards", async () => {
    auth.signInWithPassword.mockResolvedValue({ data: {}, error: null });
    render(<LoginForm />);
    fillLogin();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/app"));
    expect(auth.signInWithPassword).toHaveBeenCalledExactlyOnceWith({
      email: "ana@example.com",
      password: "whatever",
      options: { captchaToken: "TEST_ONLY_captcha_token" },
    });
    // Tokens are single-use.
    expect(captchaReset).toHaveBeenCalledTimes(1);
  });

  it("keeps the submit buttons disabled until the security check has a token", () => {
    captchaState.ready = false;
    const { unmount } = render(<LoginForm />);
    expect(screen.getByRole("button", { name: "Sign in" })).toBeDisabled();
    unmount();
    const signup = render(<SignupForm />);
    expect(screen.getByRole("button", { name: "Create account" })).toBeDisabled();
    signup.unmount();
    const forgot = render(<ForgotPasswordForm />);
    expect(screen.getByRole("button", { name: "Send reset link" })).toBeDisabled();
    forgot.unmount();
    render(<ResendButton kind="recovery" email="ana@example.com" next="/" initialCooldown={0} />);
    expect(screen.getByRole("button", { name: /Resend email/ })).toBeDisabled();
  });

  it("explains a refused security check without provider text and allows another try", async () => {
    auth.signInWithPassword.mockResolvedValue({
      data: {},
      error: {
        code: "captcha_failed",
        status: 400,
        message: "captcha protection: request disallowed (TEST_ONLY_provider_text)",
      },
    });
    render(<LoginForm />);
    fillLogin();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("The security check did not pass.");
    expect(alert).not.toHaveTextContent(/TEST_ONLY_provider_text/);
    expect(captchaReset).toHaveBeenCalledTimes(1);
  });

  it("answers a paused account exactly like a wrong password (no account enumeration)", async () => {
    // The Password Verification Attempt hook refuses with Supabase Auth's own wording.
    const refusal = {
      code: "invalid_credentials",
      status: 400,
      message: "Invalid login credentials",
    };
    auth.signInWithPassword.mockResolvedValue({ data: {}, error: refusal });
    const first = render(<LoginForm />);
    fillLogin();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    const wrong = (await screen.findByRole("alert")).textContent;
    first.unmount();
    render(<LoginForm />);
    type("Email address", "nobody@example.com");
    type("Password", "whatever");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect((await screen.findByRole("alert")).textContent).toBe(wrong);
    expect(wrong).toMatch(/paused for up to 15 minutes/);
  });

  it("sends the token with reset and resend requests", async () => {
    auth.resetPasswordForEmail.mockResolvedValue({ data: {}, error: null });
    render(<ForgotPasswordForm />);
    type("Email address", "ana@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));
    await screen.findByText(/If an account exists for/);
    expect(auth.resetPasswordForEmail.mock.calls[0]![1]).toMatchObject({
      captchaToken: "TEST_ONLY_captcha_token",
    });
    expect(captchaReset).toHaveBeenCalled();
  });
});

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountInfo } from "@/features/account/use-account";

/**
 * Account settings forms against scripted Supabase Auth and Server Functions: email change
 * with double confirmation, password change (current password, reauthentication code) and
 * first password for Google accounts (confirmed by an emailed code, OD-09), read-only sign-in
 * methods (OD-06), and account deletion (last-owner block, password or emailed-code
 * confirmation, typed confirmation).
 */
const auth = {
  updateUser: vi.fn(),
  reauthenticate: vi.fn(),
  linkIdentity: vi.fn(),
  signInWithPassword: vi.fn(),
  signInWithOAuth: vi.fn(),
  signInWithOtp: vi.fn(),
  verifyOtp: vi.fn(),
  getClaims: vi.fn(),
};
const rpc = vi.fn();
const actions = { deleteAccount: vi.fn() };
const router = { replace: vi.fn() };
const search = { value: "" };
const env = { google: true };

vi.mock("@/lib/env/public", () => ({
  appUrl: () => "http://localhost:3000",
  googleLoginEnabled: () => env.google,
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
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ auth, rpc }) }));
vi.mock("@/server/account", () => actions);
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/app/settings",
  useSearchParams: () => new URLSearchParams(search.value),
}));

const { EmailSection } = await import("@/features/account/email-section");
const { PasswordSection } = await import("@/features/account/password-section");
const { ConnectedAccounts } = await import("@/features/account/connected-accounts");
const { DeleteAccountSection } = await import("@/features/account/delete-account");

// Fake passwords meeting the policy; TEST_ONLY_ marks them for secret scanning.
const TEST_CURRENT = "TEST_ONLY_Maple7leaf";
const TEST_NEW = "TEST_ONLY_Cedar8bark";

const account = (over: Partial<AccountInfo> = {}): AccountInfo => ({
  id: "00000000-0000-4000-8000-0000000000a1",
  email: "me@example.com",
  newEmail: null,
  emailConfirmed: true,
  hasPassword: true,
  identities: [{ identityId: "e1", provider: "email", email: "me@example.com" }],
  lastSignInAt: Math.floor(Date.now() / 1000) - 3600,
  mfaRequired: false,
  ...over,
});
const google = { identityId: "g1", provider: "google", email: "me@gmail.com" };

function wrap(ui: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}
const type = (label: RegExp | string, value: string) =>
  fireEvent.input(screen.getByLabelText(label, { selector: "input" }), { target: { value } });

beforeEach(() => {
  captchaState.ready = true;
  captchaReset.mockReset();
  search.value = "";
  env.google = true;
  for (const fn of [...Object.values(auth), ...Object.values(actions), rpc, router.replace])
    fn.mockReset();
});

describe("email change", () => {
  it("starts a confirmed change to the new address and explains both links", async () => {
    auth.updateUser.mockResolvedValue({ data: {}, error: null });
    wrap(<EmailSection account={account()} />);
    expect(screen.getByText("Verified")).toBeInTheDocument();
    type("New email address", " New@Example.com ");
    fireEvent.click(screen.getByRole("button", { name: "Change email" }));
    await screen.findByText("Confirmation emails sent.");
    expect(auth.updateUser).toHaveBeenCalledExactlyOnceWith(
      { email: "new@example.com" },
      {
        emailRedirectTo:
          "http://localhost:3000/auth/callback?next=%2Fapp%2Fsettings%3Ftab%3Dprofile&flow=email_change",
      },
    );
    expect(screen.getByText(/both your current and your new address/)).toBeInTheDocument();
  });

  it("refuses the current address without calling Supabase", async () => {
    wrap(<EmailSection account={account()} />);
    type("New email address", "ME@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Change email" }));
    expect(await screen.findByText("That is already your email address")).toBeInTheDocument();
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it("explains an address in use and the resend limit", async () => {
    auth.updateUser.mockResolvedValueOnce({ error: { code: "email_exists", status: 422 } });
    wrap(<EmailSection account={account()} />);
    type("New email address", "taken@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Change email" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/already used by another account/);

    auth.updateUser.mockResolvedValueOnce({
      error: {
        code: "over_email_send_rate_limit",
        status: 429,
        message: "For security purposes, you can only request this after 42 seconds.",
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Change email" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/Wait 42 seconds/));
  });

  it("shows a pending change from Supabase Auth", () => {
    wrap(<EmailSection account={account({ newEmail: "next@example.com" })} />);
    expect(screen.getByText("next@example.com")).toBeInTheDocument();
  });
});

describe("password change", () => {
  function fill(current = TEST_CURRENT, next = TEST_NEW) {
    type("Current password", current);
    type("New password", next);
    type("Confirm password", next);
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));
  }

  it("sends the current password for verification by Supabase Auth", async () => {
    auth.updateUser.mockResolvedValue({ data: {}, error: null });
    wrap(<PasswordSection account={account()} />);
    expect(screen.getByRole("list", { name: "Password requirements" })).toBeInTheDocument();
    fill();
    await screen.findByText(/Your password was changed/);
    expect(auth.updateUser).toHaveBeenCalledExactlyOnceWith({
      password: TEST_NEW,
      current_password: TEST_CURRENT,
    });
  });

  it("marks a wrong current password on its field", async () => {
    auth.updateUser.mockResolvedValue({
      error: { code: "current_password_invalid", status: 400 },
    });
    wrap(<PasswordSection account={account()} />);
    fill();
    expect(await screen.findByText("Your current password is incorrect")).toBeInTheDocument();
    expect(screen.getByLabelText("Current password", { selector: "input" })).toHaveAttribute(
      "aria-invalid",
      "true",
    );
  });

  it("asks for an emailed code when Supabase Auth requires reauthentication", async () => {
    auth.updateUser
      .mockResolvedValueOnce({ error: { code: "reauthentication_needed", status: 400 } })
      .mockResolvedValueOnce({ data: {}, error: null });
    auth.reauthenticate.mockResolvedValue({ error: null });
    wrap(<PasswordSection account={account()} />);
    fill();
    const code = await screen.findByLabelText("Verification code");
    expect(auth.reauthenticate).toHaveBeenCalledOnce();
    fireEvent.input(code, { target: { value: "12 34 56" } });
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));
    await screen.findByText(/Your password was changed/);
    expect(auth.updateUser).toHaveBeenLastCalledWith({
      password: TEST_NEW,
      current_password: TEST_CURRENT,
      nonce: "123456",
    });
  });

  it("does not submit twice", async () => {
    let resolve!: (v: unknown) => void;
    auth.updateUser.mockReturnValue(new Promise((r) => (resolve = r)));
    wrap(<PasswordSection account={account()} />);
    fill();
    await waitFor(() => expect(auth.updateUser).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: /Changing password/ }));
    resolve({ data: {}, error: null });
    await screen.findByText(/Your password was changed/);
    expect(auth.updateUser).toHaveBeenCalledTimes(1);
  });
});

describe("first password for a Google account", () => {
  const recent = () => Math.floor(Date.now() / 1000) - 30;

  it("confirms with an emailed code, not Google, before offering a password (OD-09)", async () => {
    auth.signInWithOtp.mockResolvedValue({ data: {}, error: null });
    auth.verifyOtp.mockResolvedValue({ data: {}, error: null });
    // A recent Google sign-in does not count: lastSignInAt only reflects password/otp.
    wrap(<PasswordSection account={account({ hasPassword: false, identities: [google] })} />);
    expect(screen.getByRole("heading", { name: "Set a password" })).toBeInTheDocument();
    expect(screen.queryByLabelText("New password")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Google/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Email me a code" }));
    await waitFor(() =>
      expect(auth.signInWithOtp).toHaveBeenCalledExactlyOnceWith({
        email: "me@example.com",
        options: { shouldCreateUser: false, captchaToken: "TEST_ONLY_captcha_token" },
      }),
    );
    expect(captchaReset).toHaveBeenCalled();
    type("Sign-in code", "12345");
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(await screen.findByText("Enter the 6-digit code from the email")).toBeInTheDocument();
    auth.verifyOtp.mockResolvedValueOnce({ data: {}, error: { code: "otp_expired", status: 403 } });
    type("Sign-in code", "111111");
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(await screen.findByText(/invalid or has expired/)).toBeInTheDocument();
    type("Sign-in code", "654321");
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() =>
      expect(auth.verifyOtp).toHaveBeenLastCalledWith({
        email: "me@example.com",
        token: "654321",
        type: "email",
      }),
    );
    expect(auth.signInWithOAuth).not.toHaveBeenCalled();
  });

  it("with two-step verification, a recent authenticator code confirms the first password", async () => {
    auth.getClaims.mockResolvedValue({
      data: {
        claims: {
          aal: "aal2",
          amr: [{ method: "totp", timestamp: Math.floor(Date.now() / 1000) - 30 }],
        },
      },
    });
    auth.updateUser.mockResolvedValue({ data: {}, error: null });
    wrap(
      <PasswordSection
        account={account({ hasPassword: false, identities: [google], mfaRequired: true })}
      />,
    );
    expect(screen.queryByRole("button", { name: "Email me a code" })).not.toBeInTheDocument();
    type("New password", TEST_NEW);
    type("Confirm password", TEST_NEW);
    fireEvent.click(screen.getByRole("button", { name: "Set password" }));
    await waitFor(() =>
      expect(auth.updateUser).toHaveBeenCalledExactlyOnceWith({ password: TEST_NEW }),
    );
  });

  it("sets the password right after confirming, without a current password", async () => {
    auth.updateUser.mockResolvedValue({ data: {}, error: null });
    wrap(
      <PasswordSection
        account={account({ hasPassword: false, identities: [google], lastSignInAt: recent() })}
      />,
    );
    expect(screen.queryByLabelText("Current password")).not.toBeInTheDocument();
    type("New password", TEST_NEW);
    type("Confirm password", TEST_NEW);
    fireEvent.click(screen.getByRole("button", { name: "Set password" }));
    await waitFor(() =>
      expect(auth.updateUser).toHaveBeenCalledExactlyOnceWith({ password: TEST_NEW }),
    );
  });

  it("asks for the emailed code when Supabase Auth requires it, and explains a wrong code", async () => {
    auth.reauthenticate.mockResolvedValue({ error: null });
    auth.updateUser
      .mockResolvedValueOnce({ error: { code: "reauthentication_needed", status: 400 } })
      .mockResolvedValueOnce({ error: { code: "reauthentication_not_valid", status: 400 } })
      .mockResolvedValueOnce({ data: {}, error: null });
    wrap(
      <PasswordSection
        account={account({ hasPassword: false, identities: [google], lastSignInAt: recent() })}
      />,
    );
    type("New password", TEST_NEW);
    type("Confirm password", TEST_NEW);
    fireEvent.click(screen.getByRole("button", { name: "Set password" }));
    await screen.findByLabelText("Verification code");
    expect(auth.reauthenticate).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole("button", { name: "Set password" }));
    expect(await screen.findByText("Enter the 6-digit code from the email")).toBeInTheDocument();

    type("Verification code", "111111");
    fireEvent.click(screen.getByRole("button", { name: "Set password" }));
    expect(await screen.findByText(/invalid or has expired/)).toBeInTheDocument();

    type("Verification code", "654321");
    fireEvent.click(screen.getByRole("button", { name: "Set password" }));
    await waitFor(() =>
      expect(auth.updateUser).toHaveBeenLastCalledWith({ password: TEST_NEW, nonce: "654321" }),
    );
  });
});

describe("sign-in methods (read-only, OD-06)", () => {
  it("shows the connected methods and offers no link or unlink action", () => {
    wrap(
      <ConnectedAccounts account={account({ identities: [account().identities[0]!, google] })} />,
    );
    expect(screen.getByText("me@gmail.com")).toBeInTheDocument();
    expect(screen.getAllByText("Connected").length).toBeGreaterThan(0);
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(auth.linkIdentity).not.toHaveBeenCalled();
  });

  it("shows Google as not connected without offering to connect it", () => {
    wrap(<ConnectedAccounts account={account()} />);
    expect(screen.getByText("Not connected")).toBeInTheDocument();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(screen.getByText(/cannot be connected or removed here/)).toBeInTheDocument();
  });
});

describe("account deletion", () => {
  it("blocks the last owner of an organization with other members", async () => {
    search.value = "tab=profile&confirm=delete";
    rpc.mockResolvedValue({
      data: [{ organization_id: "o1", name: "Acme MSP", other_members: 3, blocking: true }],
      error: null,
    });
    wrap(<DeleteAccountSection account={account()} />);
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText(/Acme MSP \(3 other members\)/)).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: /Delete my account/ })).toBeNull();
    expect(within(dialog).getByRole("link", { name: /Members/ })).toHaveAttribute(
      "href",
      "/app/settings?tab=members",
    );
  });

  it("reauthenticates with the password, then deletes with the typed email", async () => {
    search.value = "tab=profile&confirm=delete";
    rpc.mockResolvedValue({
      data: [{ organization_id: "o1", name: "Just Me", other_members: 0, blocking: false }],
      error: null,
    });
    auth.signInWithPassword.mockResolvedValue({ data: {}, error: null });
    actions.deleteAccount.mockResolvedValue({ error: "boom", code: "failed" });
    wrap(<DeleteAccountSection account={account()} />);
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("Just Me")).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: /Delete my account/ }));
    expect(
      await within(dialog).findByText("Type your email address to confirm"),
    ).toBeInTheDocument();
    expect(actions.deleteAccount).not.toHaveBeenCalled();

    type("Your password", TEST_CURRENT);
    type(/Type me@example.com to confirm/, "me@example.com");
    fireEvent.click(within(dialog).getByRole("button", { name: /Delete my account/ }));
    await waitFor(() =>
      expect(actions.deleteAccount).toHaveBeenCalledExactlyOnceWith("me@example.com"),
    );
    expect(auth.signInWithPassword).toHaveBeenCalledWith({
      email: "me@example.com",
      password: TEST_CURRENT,
      options: { captchaToken: "TEST_ONLY_captcha_token" },
    });
    expect(captchaReset).toHaveBeenCalled();
    expect(auth.signInWithPassword.mock.invocationCallOrder[0]!).toBeLessThan(
      actions.deleteAccount.mock.invocationCallOrder[0]!,
    );
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("boom");
  });

  it("stops on a wrong password", async () => {
    search.value = "tab=profile&confirm=delete";
    rpc.mockResolvedValue({ data: [], error: null });
    auth.signInWithPassword.mockResolvedValue({
      error: { code: "invalid_credentials", status: 400 },
    });
    wrap(<DeleteAccountSection account={account()} />);
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByLabelText("Your password", { selector: "input" });
    type("Your password", "TEST_ONLY_Wrong1pass");
    type(/Type me@example.com to confirm/, "me@example.com");
    fireEvent.click(within(dialog).getByRole("button", { name: /Delete my account/ }));
    expect(await within(dialog).findByText("That password is not correct")).toBeInTheDocument();
    expect(actions.deleteAccount).not.toHaveBeenCalled();
  });

  it("asks a Google-only user for an emailed code, not Google, when not recently confirmed", async () => {
    search.value = "tab=profile&confirm=delete";
    rpc.mockResolvedValue({ data: [], error: null });
    auth.signInWithOtp.mockResolvedValue({ data: {}, error: null });
    wrap(<DeleteAccountSection account={account({ hasPassword: false, identities: [google] })} />);
    const dialog = await screen.findByRole("dialog");
    const submit = await within(dialog).findByRole("button", { name: /Delete my account/ });
    expect(submit).toBeDisabled();
    expect(within(dialog).queryByRole("button", { name: /Google/ })).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Email me a code" }));
    await waitFor(() => expect(auth.signInWithOtp).toHaveBeenCalledOnce());
    expect(await within(dialog).findByLabelText("Sign-in code")).toBeInTheDocument();
    expect(submit).toBeDisabled();
    expect(auth.signInWithOAuth).not.toHaveBeenCalled();
  });

  it("lets a Google-only user delete right after an emailed-code confirmation", async () => {
    search.value = "tab=profile&confirm=delete";
    rpc.mockResolvedValue({ data: [], error: null });
    actions.deleteAccount.mockResolvedValue({});
    wrap(
      <DeleteAccountSection
        account={account({
          hasPassword: false,
          identities: [google],
          lastSignInAt: Math.floor(Date.now() / 1000) - 20,
        })}
      />,
    );
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText(/Confirmed with the emailed code/)).toBeInTheDocument();
    type(/Type me@example.com to confirm/, "me@example.com");
    fireEvent.click(within(dialog).getByRole("button", { name: /Delete my account/ }));
    await waitFor(() => expect(actions.deleteAccount).toHaveBeenCalledOnce());
    expect(auth.signInWithPassword).not.toHaveBeenCalled();
  });

  it("with two-step verification, confirms with the authenticator instead of a password sign-in", async () => {
    search.value = "tab=profile&confirm=delete";
    rpc.mockResolvedValue({ data: [], error: null });
    // No step-up prompt is mounted here, so a refusal is reported back as it is.
    actions.deleteAccount.mockResolvedValue({
      error: "Confirm with your authenticator app to continue.",
      stepUp: true,
    });
    wrap(<DeleteAccountSection account={account({ mfaRequired: true, identities: [google] })} />);
    const dialog = await screen.findByRole("dialog");
    expect(
      await within(dialog).findByText(
        "You confirm the deletion with a code from your authenticator app.",
      ),
    ).toBeInTheDocument();
    expect(within(dialog).queryByLabelText("Your password")).toBeNull();
    expect(within(dialog).queryByRole("button", { name: /Confirm with Google/ })).toBeNull();
    type(/Type me@example.com to confirm/, "me@example.com");
    fireEvent.click(within(dialog).getByRole("button", { name: /Delete my account/ }));
    await waitFor(() => expect(actions.deleteAccount).toHaveBeenCalledOnce());
    expect(auth.signInWithPassword).not.toHaveBeenCalled();
    expect(
      await within(dialog).findByText("Confirm with your authenticator app to continue."),
    ).toBeInTheDocument();
  });
});

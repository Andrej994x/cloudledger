import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Two-step verification UI against a scripted Supabase Auth client: the step-up prompt that
 * repeats a refused operation, and adding an authenticator (QR code, setup key, one code).
 * Supabase Auth and the database enforce the rules (integration tests and pgTAP 023).
 */
const mfa = {
  listFactors: vi.fn(),
  enroll: vi.fn(),
  unenroll: vi.fn(),
  challengeAndVerify: vi.fn(),
};
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ auth: { mfa } }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const { StepUpDialog } = await import("@/features/mfa/step-up-dialog");
const { EnrollFlow } = await import("@/features/mfa/enroll-flow");
const { requestStepUp, settleStepUp } = await import("@/lib/mfa/step-up");

function renderWithQuery(ui: ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

const PHONE = { id: "f-1", friendly_name: "Phone", status: "verified", factor_type: "totp" };

beforeEach(() => {
  settleStepUp(false);
  mfa.listFactors.mockReset().mockResolvedValue({
    data: { all: [PHONE], totp: [PHONE] },
    error: null,
  });
  mfa.enroll.mockReset();
  mfa.unenroll.mockReset().mockResolvedValue({ data: {}, error: null });
  mfa.challengeAndVerify.mockReset().mockResolvedValue({ data: {}, error: null });
});

describe("step-up prompt", () => {
  it("verifies a code from the user's authenticator and reports success", async () => {
    renderWithQuery(<StepUpDialog />);
    let verified: Promise<boolean>;
    act(() => {
      verified = requestStepUp();
    });
    expect(await screen.findByRole("dialog", { name: "Confirm it’s you" })).toBeVisible();
    fireEvent.change(await screen.findByLabelText("Authentication code"), {
      target: { value: "123 456" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await expect(verified!).resolves.toBe(true);
    expect(mfa.challengeAndVerify).toHaveBeenCalledWith({ factorId: "f-1", code: "123456" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("explains a wrong code and stays open; dismissing answers false", async () => {
    mfa.challengeAndVerify.mockResolvedValue({
      data: null,
      error: { code: "mfa_verification_failed", status: 422 },
    });
    renderWithQuery(<StepUpDialog />);
    let verified: Promise<boolean>;
    act(() => {
      verified = requestStepUp();
    });
    fireEvent.change(await screen.findByLabelText("Authentication code"), {
      target: { value: "000000" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(await screen.findByText(/That code did not work/)).toBeVisible();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await expect(verified!).resolves.toBe(false);
  });

  it("does not send an incomplete code", async () => {
    renderWithQuery(<StepUpDialog />);
    act(() => {
      void requestStepUp();
    });
    fireEvent.change(await screen.findByLabelText("Authentication code"), {
      target: { value: "12" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(await screen.findByText(/Enter the 6-digit code/)).toBeVisible();
    expect(mfa.challengeAndVerify).not.toHaveBeenCalled();
  });
});

describe("adding an authenticator", () => {
  it("clears an abandoned setup, shows the QR code and the grouped key, and verifies one code", async () => {
    mfa.listFactors.mockResolvedValue({
      data: {
        all: [PHONE, { id: "stale", status: "unverified", factor_type: "totp" }],
        totp: [PHONE],
      },
      error: null,
    });
    mfa.enroll.mockResolvedValue({
      data: {
        id: "f-2",
        totp: {
          qr_code: "data:image/svg+xml;utf-8,<svg/>",
          secret: "JBSWY3DPEHPK3PXP",
          uri: "otpauth://totp/x",
        },
      },
      error: null,
    });
    const onEnrolled = vi.fn();
    renderWithQuery(<EnrollFlow idPrefix="t" askName onEnrolled={onEnrolled} />);
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Work phone" } });
    fireEvent.click(screen.getByRole("button", { name: "Set up authenticator app" }));

    expect(await screen.findByTestId("mfa-qr")).toHaveAttribute(
      "src",
      "data:image/svg+xml;utf-8,<svg/>",
    );
    expect(screen.getByTestId("mfa-setup-key")).toHaveTextContent("JBSW Y3DP EHPK 3PXP");
    // An entry scanned during an earlier, unfinished setup has another secret and never works.
    expect(screen.getByTestId("mfa-stale-entry-hint")).toHaveTextContent(
      /setup you did not finish, delete it/,
    );
    expect(mfa.unenroll).toHaveBeenCalledWith({ factorId: "stale" });
    expect(mfa.enroll).toHaveBeenCalledWith({
      factorType: "totp",
      friendlyName: "Work phone",
      issuer: "CloudLedger",
    });

    fireEvent.change(screen.getByLabelText("Authentication code"), {
      target: { value: "654321" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Verify and turn on" }));
    await waitFor(() => expect(onEnrolled).toHaveBeenCalled());
    expect(mfa.challengeAndVerify).toHaveBeenCalledWith({ factorId: "f-2", code: "654321" });
    // The secret is gone from the page once the authenticator works.
    expect(screen.queryByTestId("mfa-setup-key")).toBeNull();
  });

  it("removes the unfinished factor when the setup is cancelled", async () => {
    mfa.enroll.mockResolvedValue({
      data: {
        id: "f-3",
        totp: { qr_code: "data:image/svg+xml;utf-8,<svg/>", secret: "AAAA", uri: "" },
      },
      error: null,
    });
    renderWithQuery(<EnrollFlow idPrefix="t" onEnrolled={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Set up authenticator app" }));
    await screen.findByTestId("mfa-qr");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(mfa.unenroll).toHaveBeenCalledWith({ factorId: "f-3" }));
  });

  it("explains a server that has authenticator apps turned off", async () => {
    mfa.enroll.mockResolvedValue({
      data: null,
      error: { code: "mfa_totp_enroll_not_enabled", status: 422 },
    });
    renderWithQuery(<EnrollFlow idPrefix="t" onEnrolled={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Set up authenticator app" }));
    expect(await screen.findByText(/not enabled on this server/)).toBeVisible();
  });
});

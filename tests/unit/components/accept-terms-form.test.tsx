import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** The acceptance screen's form: unchecked by default; continues only after a recorded acceptance. */

const acceptTerms = vi.fn();
const replace = vi.fn();
const refresh = vi.fn();
vi.mock("@/server/terms-actions", () => ({ acceptTerms }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace, refresh }) }));

const { AcceptTermsForm } = await import("@/features/auth/accept-terms-form");

beforeEach(() => {
  acceptTerms.mockReset();
  replace.mockReset();
  refresh.mockReset();
});

describe("AcceptTermsForm", () => {
  it("starts unchecked and refuses to continue without the box", async () => {
    render(<AcceptTermsForm next="/onboarding" />);
    expect(screen.getByRole("checkbox")).not.toBeChecked();
    expect(screen.getByRole("link", { name: /Terms of Service/ })).toHaveAttribute(
      "href",
      "/terms",
    );
    expect(screen.getByRole("link", { name: /Privacy Policy/ })).toHaveAttribute(
      "href",
      "/privacy",
    );
    fireEvent.click(screen.getByRole("button", { name: "Accept and continue" }));
    expect(await screen.findByText(/Tick the box/)).toBeInTheDocument();
    expect(acceptTerms).not.toHaveBeenCalled();
  });

  it("continues to the destination once the acceptance is recorded", async () => {
    acceptTerms.mockResolvedValue({ ok: true });
    render(<AcceptTermsForm next="/onboarding" />);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Accept and continue" }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/onboarding"));
    expect(acceptTerms).toHaveBeenCalledExactlyOnceWith(true);
  });

  it("stays and explains when nothing was recorded", async () => {
    acceptTerms.mockResolvedValue({ ok: false, error: "Nothing was recorded. Try again." });
    render(<AcceptTermsForm next="/app" />);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Accept and continue" }));
    expect(await screen.findByText(/Nothing was recorded/)).toBeInTheDocument();
    expect(replace).not.toHaveBeenCalled();
  });
});

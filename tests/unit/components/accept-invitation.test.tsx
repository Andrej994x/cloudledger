import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The invitation page after sign-in: each outcome of `accept_invitation` gets its own
 * explanation and next step, and the action runs once per click.
 */
const acceptInvitation = vi.fn();
const switchInvitationAccount = vi.fn();
vi.mock("@/server/actions", () => ({ acceptInvitation, switchInvitationAccount }));

const { AcceptInvitation } = await import("@/app/invite/[token]/accept-invitation");

const accept = () => fireEvent.click(screen.getByRole("button", { name: "Accept invitation" }));

beforeEach(() => {
  acceptInvitation.mockReset();
  switchInvitationAccount.mockReset().mockReturnValue(new Promise(() => {}));
});

describe("accept invitation", () => {
  it("confirms the workspace and role after joining", async () => {
    acceptInvitation.mockResolvedValue({ status: "joined", organization: "Acme", role: "viewer" });
    render(<AcceptInvitation token="tok" />);
    const button = screen.getByRole("button", { name: "Accept invitation" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(await screen.findByRole("status")).toHaveTextContent("You've joined Acme");
    expect(screen.getByRole("status")).toHaveTextContent("Your role is Viewer.");
    expect(screen.getByRole("link", { name: /Continue to Acme/ })).toHaveAttribute("href", "/app");
    expect(acceptInvitation).toHaveBeenCalledExactlyOnceWith("tok");
  });

  it("lets someone who already accepted continue", async () => {
    acceptInvitation.mockResolvedValue({
      status: "already_accepted",
      organization: "Acme",
      role: "admin",
    });
    render(<AcceptInvitation token="tok" />);
    accept();
    expect(await screen.findByRole("status")).toHaveTextContent("You're already a member of Acme");
  });

  it.each([
    ["expired", "This invitation has expired"],
    ["revoked", "This invitation was withdrawn"],
    ["used", "This invitation was already used"],
    ["invalid", "This invitation link is not valid"],
  ])("explains a %s invitation", async (status, title) => {
    acceptInvitation.mockResolvedValue({ status });
    render(<AcceptInvitation token="tok" />);
    accept();
    expect(await screen.findByRole("alert")).toHaveTextContent(title);
    expect(screen.queryByRole("button", { name: /Try again/ })).not.toBeInTheDocument();
  });

  it("offers to switch accounts when the invitation is for another address", async () => {
    acceptInvitation.mockResolvedValue({ status: "wrong_account" });
    render(<AcceptInvitation token="tok" />);
    accept();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This invitation is for a different email address",
    );
    fireEvent.click(screen.getByRole("button", { name: "Sign in with a different account" }));
    expect(switchInvitationAccount).toHaveBeenCalledWith("tok");
  });

  it("lets the user retry after a rate limit or an unexpected failure", async () => {
    acceptInvitation.mockRejectedValueOnce(new Error("network"));
    render(<AcceptInvitation token="tok" />);
    accept();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The invitation could not be accepted",
    );
    acceptInvitation.mockResolvedValue({ status: "joined", organization: null, role: null });
    const retry = screen.getByRole("button", { name: /Try again/ });
    await waitFor(() => expect(retry).toBeEnabled());
    fireEvent.click(retry);
    expect(await screen.findByRole("status")).toHaveTextContent("You've joined the workspace");
  });
});

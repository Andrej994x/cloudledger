import { cleanup, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Connection, GraphConnection } from "@/lib/domain/types";

/** The end date of the stored secret is the entered one or unknown, never one chosen from Entra. */
let identity = true;
vi.mock("@/lib/data/workspace-context", () => ({
  useCan: () => (p: string) => p !== "identity.view" || identity,
  useHref: () => (h: string) => `/app${h}`,
}));
const { CredentialExpiry, credentialExpiryText } =
  await import("@/features/connections/credential-expiry");

const base = {
  clientId: "c",
  authMethod: "service_principal",
  externalTenantId: "t",
  applicationId: "app-1",
  status: "active",
  isSynthetic: false,
  credentialExpiresAt: null,
  capabilities: {},
};
const azure = (o: Partial<Connection> = {}) =>
  ({ ...base, id: "az", provider: "azure", ...o }) as Connection;
const read = { status: "available", checkedAt: "2026-12-25T10:00:00Z" };
const graph = (o: object = {}) =>
  ({
    ...base,
    id: "gr",
    provider: "microsoft_graph",
    capabilities: {
      directory_applications: { ...read, lastCompleteAt: "2026-12-25T10:00:00Z" },
    },
    ...o,
  }) as unknown as GraphConnection;
const shown = () => screen.getByTestId("credential-expiry").textContent!;
const link = () => screen.queryByRole("link", { name: "See all secrets of this application" });

beforeEach(() => {
  identity = true;
});

describe("credential expiry of a connection", () => {
  it("no entered date: not known, with the reason and the way to the dates, no date chosen", () => {
    for (const [c, partner] of [
      [graph(), azure()],
      [azure(), graph()],
    ] as const) {
      render(<CredentialExpiry connection={c} partner={partner} />);
      expect(shown()).toMatch(/^Not known/);
      expect(shown()).toContain("cannot tell which secret of the application it uses");
      expect(shown()).not.toMatch(/\d{4}|Not reported|expired/i);
      expect(link()).toHaveAttribute(
        "href",
        "/app/identity?tab=applications&connection=gr&q=app-1",
      );
      cleanup();
    }
  });

  it("the link needs a complete read of the applications and the Identity permission", () => {
    const partial = graph({ capabilities: { directory_applications: read } });
    for (const [c, partner, allowed] of [
      [graph(), null, false],
      [partial, null, true],
      [azure(), null, true],
      [azure(), undefined, true],
    ] as const) {
      identity = allowed;
      render(<CredentialExpiry connection={c} partner={partner} />);
      expect(shown()).toMatch(/^Not known/);
      expect(link()).toBeNull();
      cleanup();
    }
  });

  it("an entered date is shown as entered, not as Microsoft's", () => {
    render(
      <CredentialExpiry
        connection={graph({ credentialExpiresAt: "2027-03-01T00:00:00Z" })}
        partner={null}
      />,
    );
    expect(shown()).toBe(
      "01 Mar 2027Entered in CloudLedger with the secret, not confirmed by Microsoft.",
    );
    expect(link()).toBeNull();
  });

  it("no stored secret and no secret of the customer are different from not known", () => {
    expect(credentialExpiryText(azure({ status: "disabled" }))).toBe("No secret stored");
    expect(credentialExpiryText(azure({ authMethod: "multi_tenant_consent" }))).toBe(
      "Not applicable",
    );
    expect(credentialExpiryText(azure({ authMethod: "synthetic", isSynthetic: true }))).toBe(
      "Not applicable",
    );
    render(<CredentialExpiry connection={azure({ status: "disabled" })} partner={graph()} />);
    expect(shown()).toBe("No secret stored");
  });
});

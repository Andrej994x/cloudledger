import { cleanup, render as show, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Connection, GraphConnection } from "@/lib/domain/types";

/** The end date of the stored secret is the entered one or unknown, never one chosen from Entra. */
let identity = true;
vi.mock("@/lib/data/workspace-context", () => ({
  useCan: () => (p: string) => p !== "identity.view" || identity,
  useHref: () => (h: string) => `/app${h}`,
  useWorkspace: () => ({ organization: { id: "o", settings: {} } }),
}));
/** What the directory answers for the application; asked only where the reader may see it. */
const answer = vi.fn();
vi.mock("@/lib/data/hooks", () => ({
  useRepoQuery: (_key: unknown, read: (r: object) => unknown) => {
    let asked: unknown;
    read({ searchDirectory: (q: unknown) => (asked = q) });
    return { isSuccess: true, data: answer(asked) };
  },
}));
const { CredentialExpiry, CredentialNotice, credentialExpiryText } =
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
const render = (ui: React.ReactElement) => show(ui);
const shown = () => screen.getByTestId("credential-expiry").textContent!;
const secrets = () => screen.queryByTestId("own-secrets");
const secret = (keyId: string, endAt: string | null) => ({
  kind: "secret",
  keyId,
  displayName: keyId,
  endAt,
  notReturnedSince: null,
});
const application = (credentials: object[], properties: object = { secretsReturned: true }) => ({
  total: 1,
  rows: [{ objectId: "obj", appId: "APP-1", credentials, properties }],
});

beforeEach(() => {
  identity = true;
  answer.mockReset();
  answer.mockReturnValue(
    application([secret("new", "2027-09-01T00:00:00Z"), secret("old", "2027-01-05T00:00:00Z")]),
  );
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
      // All of them with their dates, the first to end first, and none of them chosen.
      expect(secrets()).toHaveTextContent(
        "Secrets Microsoft listed on 25 Dec 2026, one of them can be the stored one:oldends 05 Jan 2027newends 01 Sept 2027",
      );
      expect(
        screen.getByRole("link", { name: "Open the application in Identity" }),
      ).toHaveAttribute("href", "/app/identity?tab=applications&connection=gr&object=obj");
      expect(answer).toHaveBeenCalledWith(
        expect.objectContaining({ connectionId: "gr", type: "application", search: "app-1" }),
      );
      cleanup();
    }
  });

  it("a list that Microsoft left out, or an application that is missing, is said as that", () => {
    answer.mockReturnValue(application([], { secretsReturned: false }));
    render(<CredentialExpiry connection={graph()} partner={null} />);
    expect(secrets()).toHaveTextContent("Microsoft left out the secrets of this application");
    cleanup();
    answer.mockReturnValue({ total: 1, rows: [{ appId: "app-1x", credentials: [] }] });
    render(<CredentialExpiry connection={graph()} partner={null} />);
    expect(secrets()).toHaveTextContent("was not among those Microsoft returned on 25 Dec 2026");
  });

  it("the secrets need a complete read of the applications and the Identity permission", () => {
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
      expect(secrets()).toBeNull();
      expect(answer).not.toHaveBeenCalled();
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
    expect(shown()).toMatch(
      /^01 Mar 2027Entered in CloudLedger with the secret, not confirmed by Microsoft\./,
    );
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

describe("the notice in the row of a connection", () => {
  const soon = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
  const notice = () => screen.queryByTestId("credential-notice")?.textContent ?? null;

  it("an entered date that is near, and nothing while it is far", () => {
    render(<CredentialNotice connection={azure({ credentialExpiresAt: soon(9) })} />);
    expect(notice()).toMatch(/^Secret expires /);
    cleanup();
    render(<CredentialNotice connection={azure({ credentialExpiresAt: soon(400) })} />);
    expect(notice()).toBeNull();
  });

  it("one secret for both services is said once, at Azure (L-08)", () => {
    const at = soon(9);
    const [a, g] = [azure({ credentialExpiresAt: at }), graph({ credentialExpiresAt: at })];
    render(<CredentialNotice connection={a} partner={g} />);
    expect(notice()).toMatch(/^Secret for Azure and Microsoft Graph expires /);
    cleanup();
    render(<CredentialNotice connection={g} partner={a} />);
    expect(notice()).toBeNull();
    cleanup();
    // Azure is disconnected: its row says nothing, so the other one does.
    render(<CredentialNotice connection={g} partner={azure({ status: "disabled" })} />);
    expect(notice()).toMatch(/^Secret expires /);
  });

  it("without an entered date only the end of the last secret is said (F-03)", () => {
    render(<CredentialNotice connection={azure()} lastSecretEnd={soon(9)} />);
    expect(notice()).toMatch(/^Every secret of its application ends by /);
    cleanup();
    render(<CredentialNotice connection={azure()} lastSecretEnd={soon(-2)} />);
    expect(notice()).toBe("Every secret of its application in Microsoft Entra ID has expired");
    cleanup();
    render(<CredentialNotice connection={azure()} lastSecretEnd={null} />);
    expect(notice()).toBeNull();
  });
});

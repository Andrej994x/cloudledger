import { describe, expect, it, vi } from "vitest";
import { parseCredentials, parseDirectoryRow } from "@/lib/cloud/providers/graph/parse";
import { GraphReadClient } from "@/lib/cloud/providers/graph/reader";
import { GraphTransport } from "@/lib/cloud/providers/graph/transport";
import { classifyGraphAuthError, GraphAuthError } from "@/lib/cloud/providers/graph/auth";

/** Plan 7.1 "reading", "secrets" and "credentials": from Microsoft's rows to stored rows. */

const START = "2026-01-01T00:00:00Z";
const END = "2027-01-01T00:00:00Z";
const iso = (d: string) => new Date(d).toISOString();

function reader(pages: Record<string, unknown[]>) {
  const fetchMock = vi.fn(async (input: URL | RequestInfo) => {
    const path = new URL(String(input)).pathname.split("/").pop()!;
    return new Response(JSON.stringify({ value: pages[path] ?? [] }), { status: 200 });
  });
  return new GraphReadClient(
    new GraphTransport(async () => "TEST_ONLY", { fetch: fetchMock as unknown as typeof fetch }),
  );
}

const credentialsOf = (r: Parameters<typeof parseCredentials>[0]) => {
  const parsed = parseCredentials(r);
  if (!parsed) throw new Error("unreadable credential entry");
  return parsed;
};

describe("rows", () => {
  it("keeps Microsoft's values and the difference between null and left out", () => {
    const row = parseDirectoryRow("user", {
      id: "AAAA-1",
      displayName: "Synthetic Person",
      userPrincipalName: "person@synthetic.example.com",
      mail: null,
      givenName: "Synthetic",
      mobilePhone: "+000",
    })!;
    expect(row).toMatchObject({
      object_id: "aaaa-1",
      display_name: "Synthetic Person",
      mail: null,
      properties: { givenName: "Synthetic", surname: null, notReturned: ["surname"] },
    });
    expect(JSON.stringify(row)).not.toContain("+000");
  });

  it("stores an unknown object type as Microsoft names it", () => {
    const row = parseDirectoryRow("service_principal", {
      "@odata.type": "#microsoft.graph.agentIdentity",
      id: "sp-1",
      servicePrincipalType: "SomethingNew",
    })!;
    expect(row.sub_type).toBe("SomethingNew");
    expect(row.properties.odataType).toBe("#microsoft.graph.agentIdentity");
  });

  it("a row without an id makes the read incomplete; nothing is skipped silently", async () => {
    await expect(
      reader({ groups: [{ id: "1" }, { displayName: "x" }] }).read("group"),
    ).rejects.toThrow(/a row had no object ID/);
  });

  it.each([
    ["passwordCredentials", [null]],
    ["passwordCredentials", [{ keyId: "k1", endDateTime: "2027-01-01T00:00:00Z" }, "text"]],
    ["keyCredentials", [[]]],
  ])("an unreadable entry in %s makes the read incomplete, not shorter", async (list, entries) => {
    const other = list === "keyCredentials" ? "passwordCredentials" : "keyCredentials";
    const row = { id: "1", appId: "a", [other]: [], [list]: entries };
    await expect(reader({ applications: [row] }).read("application")).rejects.toThrow(
      /an unreadable credential/,
    );
  });

  it("an empty user list is not a complete read; other lists may be empty", async () => {
    await expect(reader({ users: [] }).read("user")).rejects.toThrow(/no user at all/);
    expect(await reader({ groups: [] }).read("group")).toEqual([]);
  });

  it("an object returned on two pages is one object", async () => {
    const rows = await reader({ groups: [{ id: "A" }, { id: "a", displayName: "later" }] }).read(
      "group",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.display_name).toBe("later");
  });
});

describe("credentials", () => {
  it("drops hint, secret text, key and thumbprint before anything is stored", () => {
    const canary = "TEST_ONLY_CANARY";
    const row = parseDirectoryRow("application", {
      id: "app-1",
      appId: "APP-1",
      passwordCredentials: [
        {
          keyId: "S1",
          hint: canary,
          secretText: canary,
          customKeyIdentifier: canary,
          endDateTime: END,
        },
      ],
      keyCredentials: [
        {
          keyId: "K1",
          key: canary,
          customKeyIdentifier: canary,
          usage: "Verify",
          endDateTime: END,
        },
      ],
    })!;
    expect(JSON.stringify(row)).not.toContain(canary);
    expect(row.credentials).toHaveLength(2);
    expect(Object.keys(row.credentials[0]!).sort()).toEqual([
      "credential_key",
      "display_name",
      "end_at",
      "key_id",
      "kind",
      "start_at",
      "usage",
    ]);
  });

  it("a SAML signing certificate is one certificate and no client secret", () => {
    const cert = { customKeyIdentifier: "HASH", startDateTime: START, endDateTime: END };
    const { credentials } = credentialsOf({
      keyCredentials: [
        { ...cert, keyId: "SIGN", type: "X509CertAndPassword", usage: "Sign" },
        { ...cert, keyId: "VERIFY", type: "AsymmetricX509Cert", usage: "Verify" },
      ],
      passwordCredentials: [
        { ...cert, keyId: "SIGN" },
        { keyId: "REAL", startDateTime: START, endDateTime: END, displayName: "api" },
      ],
    });
    expect(credentials).toEqual([
      {
        kind: "certificate",
        credential_key: "sign+verify",
        key_id: "sign",
        usage: "Sign, Verify",
        display_name: null,
        start_at: iso(START),
        end_at: iso(END),
      },
      expect.objectContaining({ kind: "secret", key_id: "real", display_name: "api" }),
    ]);
  });

  it("two certificates are not joined when their dates or purpose do not form one pair", () => {
    const pair = (a: object, b: object) =>
      credentialsOf({ keyCredentials: [a, b], passwordCredentials: [] }).credentials;
    const c = { customKeyIdentifier: "HASH", startDateTime: START, endDateTime: END };
    expect(
      pair(
        { ...c, keyId: "1", usage: "Sign" },
        { ...c, keyId: "2", usage: "Verify", endDateTime: "2028-01-01T00:00:00Z" },
      ),
    ).toHaveLength(2);
    expect(
      pair({ ...c, keyId: "1", usage: "Verify" }, { ...c, keyId: "2", usage: "Verify" }),
    ).toHaveLength(2);
    expect(
      pair(
        { keyId: "1", usage: "Sign", endDateTime: END },
        { keyId: "2", usage: "Verify", endDateTime: END },
      ),
    ).toHaveLength(2);
  });

  it("a list left out is not returned, an empty one is empty", () => {
    expect(credentialsOf({ passwordCredentials: [] })).toMatchObject({
      credentials: [],
      secretsReturned: true,
      certificatesReturned: false,
    });
    expect(credentialsOf({ passwordCredentials: null, keyCredentials: [] })).toMatchObject({
      secretsReturned: false,
      certificatesReturned: true,
    });
  });

  it("a missing or unusable end date stays unknown", () => {
    const { credentials } = credentialsOf({
      passwordCredentials: [{ keyId: "a" }, { keyId: "b", endDateTime: "soon" }],
    });
    expect(credentials.map((c) => c.end_at)).toEqual([null, null]);
  });

  it("an entry without an id gets a stable key", () => {
    const read = () =>
      credentialsOf({ passwordCredentials: [{ endDateTime: END }] }).credentials[0]!;
    expect(read().key_id).toBeNull();
    expect(read().credential_key).toMatch(/^derived:[0-9a-f]{64}$/);
    expect(read().credential_key).toBe(read().credential_key);
  });
});

describe("sign-in failures", () => {
  it("a rejection without a code does not blame the secret (CX-Y-05)", () => {
    const e = classifyGraphAuthError(new Error("invalid_client: rejected"));
    expect(e).toMatchObject({ reason: "credential_rejected", permanent: true });
    expect(e.message).toMatch(/application ID or/i);
  });

  it.each([
    [7000222, "secret_expired", true, false],
    [7000215, "secret_rejected", true, false],
    [700016, "application_not_found", true, true],
    [7000112, "application_disabled", true, true],
    [90002, "tenant_not_found", true, false],
  ])("AADSTS%s is %s", (code, reason, permanent, removed) => {
    const e = classifyGraphAuthError(
      new Error(`AADSTS${code}: TEST_ONLY_CANARY secret for person@example.com`),
    );
    expect(e).toMatchObject({ reason, permanent, accessRemoved: removed });
    expect(e.message).not.toMatch(/CANARY|example\.com/);
    expect(e.cause).toBeUndefined();
  });

  it("an unreachable or unknown failure may be repeated", () => {
    expect(classifyGraphAuthError(new Error("getaddrinfo ENOTFOUND")).permanent).toBe(false);
    expect(classifyGraphAuthError(new Error("something else")).permanent).toBe(false);
    expect(new GraphAuthError("unreachable").reason).toBe("unreachable");
  });
});

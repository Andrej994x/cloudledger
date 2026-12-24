import { describe, expect, it } from "vitest";
import { parseChangeRow } from "@/lib/cloud/providers/azure/sources";
import { compareSnapshots, isSecretKey, sanitizeConfig } from "@/lib/domain/config-diff";

/**
 * C7.3: the redaction behind the Configuration tab and the change views. All values are
 * synthetic. Every secret below contains MARK, so one check shows whether any part of it is
 * left; the neighbouring, harmless text must stay readable.
 */
const MARK = "SYNTHETICxS3CRETx0001";
const leaks = (v: unknown) => JSON.stringify(v).includes(MARK);

/** [what it is, configuration, harmless text that must stay] */
const CASES: [string, unknown, string?][] = [
  // Already covered before C7.3.
  ["a nested object", { a: { b: { adminPassword: MARK, size: "S1" } } }, "S1"],
  ["objects in an array", { list: [{ clientSecret: MARK, id: "one" }] }, "one"],
  ["arrays in arrays", { list: [[{ sasToken: MARK, id: "one" }]] }, "one"],
  // Names and values in separate fields.
  ["a name/value pair", { appSettings: [{ name: "DB_PASSWORD", value: MARK }] }, "DB_PASSWORD"],
  ["a key/value header", { headers: [{ key: "Authorization", value: MARK }] }, "Authorization"],
  ["a name/value pair with an object", { env: [{ name: "apiKey", value: { v: MARK } }] }, "apiKey"],
  // Unusual spellings.
  ["snake case", { connection_string: MARK, tier: "P1" }, "P1"],
  ["kebab case", { "api-key": MARK, tier: "P1" }, "P1"],
  ["a name with spaces", { "Access Key": MARK, tier: "P1" }, "P1"],
  ["accountKey", { accountKey: MARK, tier: "P1" }, "P1"],
  ["authorizationKey", { authorizationKey: MARK, tier: "P1" }, "P1"],
  ["masterKey", { masterKey: MARK, tier: "P1" }, "P1"],
  ["passphrase", { passphrase: MARK, tier: "P1" }, "P1"],
  ["customData", { osProfile: { customData: MARK, computerName: "vm1" } }, "vm1"],
  // URLs.
  [
    "a SAS signature",
    { uri: `https://acc.blob.core.windows.net/c/f.zip?sv=2024-01-01&sr=b&sig=${MARK}%3D&se=2027` },
    "acc.blob.core.windows.net/c/f.zip?sv=2024-01-01",
  ],
  [
    "a function key",
    { url: `https://app.example.net/api/run?code=${MARK}==` },
    "app.example.net/api/run",
  ],
  ["a token parameter", { url: `https://x.example.net/?access_token=${MARK}&v=1` }, "v=1"],
  [
    "a password in a URL",
    { repo: `https://user:${MARK}@git.example.net/r.git` },
    "git.example.net/r.git",
  ],
  [
    "a URL inside a URL",
    { url: `https://x.example.net/?next=https%3A%2F%2Fy.example.net%2F%3Fsig%3D${MARK}%26v%3D1` },
    "y.example.net",
  ],
  // Secrets inside other text.
  [
    "a storage connection string",
    {
      setting: `DefaultEndpointsProtocol=https;AccountName=acc;AccountKey=${MARK}==;EndpointSuffix=x`,
    },
    "AccountName=acc",
  ],
  [
    "a database connection string",
    { target: `Server=tcp:db.example.net;User ID=app;Password=p ${MARK} q;Encrypt=True` },
    "Server=tcp:db.example.net",
  ],
  [
    "a service bus connection string",
    { v: `Endpoint=sb://n/;SharedAccessKeyName=r;SharedAccessKey=${MARK}=` },
    "Endpoint=sb://n/",
  ],
  ["JSON in a string", { body: JSON.stringify({ user: "app", password: MARK }) }, "app"],
  [
    "JSON in a string in JSON",
    { body: JSON.stringify({ a: JSON.stringify({ apiKey: MARK, b: "ok" }) }) },
    "ok",
  ],
  ["XML attributes", { WebTest: `<WebTest Name="ping" CredentialPassword="${MARK}" />` }, "ping"],
  ["an XML element", { doc: `<c><user>app</user><Password>${MARK}</Password></c>` }, "app"],
  [
    "a command line",
    { commandToExecute: `setup.ps1 -Mode Full -Password ${MARK} -Verbose` },
    "-Mode Full",
  ],
  ["separate arguments", { args: ["--user", "app", "--password", MARK] }, "app"],
  ["an environment entry", { env: [`DB_PASSWORD=${MARK}`, "MODE=prod"] }, "MODE=prod"],
  ["a bearer token", { note: `Authorization: Bearer ${MARK}.abc` }, "Bearer"],
  [
    "a private key",
    { cert: `-----BEGIN PRIVATE KEY-----\n${MARK}\n-----END PRIVATE KEY-----`, tier: "P1" },
    "P1",
  ],
];

describe("sanitizeConfig keeps secrets out (Configuration tab)", () => {
  it.each(CASES)("%s", (_name, config, kept) => {
    const out = sanitizeConfig(config);
    expect(leaks(out)).toBe(false);
    if (kept) expect(JSON.stringify(out)).toContain(kept);
  });
});

describe("Microsoft change records keep secrets out", () => {
  const change = (path: string, previousValue: unknown, newValue: unknown) =>
    parseChangeRow({
      id: "c1",
      targetResourceId: "/subscriptions/s/resourceGroups/g/providers/Microsoft.Web/sites/a",
      targetResourceType: "microsoft.web/sites",
      changeType: "Update",
      changeTime: "2026-12-20T10:00:00Z",
      subscriptionId: "s",
      changes: { [path]: { propertyChangeType: "Update", previousValue, newValue } },
    });
  it.each([
    ["a secret property", "properties.adminPassword", MARK],
    ["a setting named like a secret", "properties.appSettings['DB_PASSWORD'].value", MARK],
    ["a SAS URL", "properties.packageUri", `https://a.example.net/f?sig=${MARK}`],
    ["a JSON value", "properties.body", JSON.stringify({ password: MARK })],
    // Cut to 500 characters at ingest: the cut may not leave the start of a secret behind.
    ["a secret across the cut", "properties.x", `${"a".repeat(470)} AccountKey=${MARK};b=1`],
  ])("%s", (_name, path, value) => {
    const row = change(path, value, value);
    expect(row).not.toBeNull();
    expect(leaks(row)).toBe(false);
  });
});

describe("what the redaction leaves alone", () => {
  it("keeps leaving out every name it left out before, so no unchanged resource looks changed", () => {
    // The rule before C7.3, as a reference.
    const before =
      /(secret|password|passwd|pwd|connectionstring|accesskey|primarykey|secondarykey|sharedkey|sastoken|token|credential|privatekey|apikey|instrumentationkey)/i;
    for (const name of [
      "primaryKeyCreationTime",
      "sharedAccessKeyName",
      "accessKeyUri",
      "apiKeyVersion",
      "disablePasswordAuthentication",
      "tokenStoreEnabled",
      "keyVaultSecretId",
    ]) {
      expect(before.test(name), name).toBe(true);
      expect(isSecretKey(name), name).toBe(true);
    }
  });

  it("ordinary configuration is unchanged", () => {
    const plain = {
      httpsOnly: true,
      hostNames: ["a.example.net"],
      id: "/subscriptions/s/resourceGroups/g/providers/Microsoft.KeyVault/vaults/kv/keys/k1",
      keyUri: "https://kv.vault.azure.net/keys/k1/0123456789",
      keyCreationTime: { key1: "2026-01-01T00:00:00Z" },
      link: "https://go.example.net/fwlink/?linkid=1&code=404",
      note: "Basic authentication is off; see the key vault",
      expression: "a == b && c != d",
      errorCode: "Conflict: 409",
    };
    expect(sanitizeConfig(plain)).toEqual(plain);
  });

  it("is stable when applied twice, so a stored copy never looks changed", () => {
    for (const [, config] of CASES) {
      const once = sanitizeConfig(config);
      expect(sanitizeConfig(once)).toEqual(once);
      const side = (properties: unknown) => ({ tags: {}, status: null, properties });
      expect(compareSnapshots(side(config), side(once)).changed).toBe(false);
    }
  });
});

import { describe, expect, it } from "vitest";
import { directoryTitle, directoryTitles } from "@/lib/domain/connection-name";

type Named = Parameters<typeof directoryTitle>[0];
const c = (over: Partial<Named>): Named => ({
  id: "1",
  clientId: "a",
  displayName: "Contoso (Microsoft Graph)",
  externalTenantId: "11111111-0000-4000-8000-000000000000",
  externalTenantName: null,
  status: "active",
  ...over,
});

describe("what a directory is called (H-10)", () => {
  it("has the connection's name, without the service", () => {
    expect(directoryTitle(c({}), [c({})])).toBe("Contoso");
  });

  it("two directories of a client with one name are told apart by domain or tenant ID", () => {
    const two = c({
      id: "2",
      externalTenantId: "22222222-0000-4000-8000-000000000000",
      externalTenantName: "shop.example",
    });
    expect([...directoryTitles([c({}), two]).values()]).toEqual([
      "Contoso (11111111)",
      "Contoso (shop.example)",
    ]);
  });

  it("a directory connected again: only the disconnected one says so", () => {
    const old = c({ id: "0", status: "disabled" });
    expect([...directoryTitles([old, c({})]).values()]).toEqual([
      "Contoso (disconnected)",
      "Contoso",
    ]);
  });

  it("the same name at another client needs nothing more", () => {
    expect(directoryTitle(c({}), [c({}), c({ id: "2", clientId: "b" })])).toBe("Contoso");
  });
});

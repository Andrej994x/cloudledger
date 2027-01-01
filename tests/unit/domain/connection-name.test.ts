import { describe, expect, it } from "vitest";
import {
  connectionLabel,
  nameForService,
  nameWithoutService,
  readableConnectionName,
} from "@/lib/domain/connection-name";

describe("connection names", () => {
  it("adds the service once, whatever name it is made from", () => {
    expect(nameForService("Contoso", "Microsoft Graph")).toBe("Contoso (Microsoft Graph)");
    expect(nameForService("Contoso (Microsoft Graph)", "Microsoft Graph")).toBe(
      "Contoso (Microsoft Graph)",
    );
    expect(nameForService("Contoso (Azure)", "Microsoft Graph")).toBe("Contoso (Microsoft Graph)");
    // The database takes 100 characters.
    expect(nameForService("x".repeat(100), "Microsoft Graph").length).toBeLessThanOrEqual(100);
  });

  it("shows a stored double suffix once and leaves other names alone", () => {
    expect(readableConnectionName("Contoso (Microsoft Graph) (Microsoft Graph)")).toBe(
      "Contoso (Microsoft Graph)",
    );
    expect(readableConnectionName("Contoso (Azure) (Microsoft Graph)")).toBe(
      "Contoso (Azure) (Microsoft Graph)",
    );
    expect(readableConnectionName("Contoso (test) (test)")).toBe("Contoso (test) (test)");
  });

  it("says the service of a connection once, whatever its name already says (D2)", () => {
    const label = (displayName: string, provider: "azure" | "microsoft_graph") =>
      connectionLabel({ displayName, provider });
    expect(label("Contoso Production", "azure")).toBe("Contoso Production (Azure)");
    expect(label("Contoso Production", "microsoft_graph")).toBe(
      "Contoso Production (Microsoft Graph)",
    );
    expect(label("Contoso (Microsoft Graph)", "microsoft_graph")).toBe("Contoso (Microsoft Graph)");
    expect(label("Contoso (Microsoft Graph)", "azure")).toBe("Contoso (Azure)");
    expect(label("(Azure)", "azure")).toBe("(Azure) (Azure)");
  });

  it("drops the service where the row already names it, never the whole name", () => {
    expect(nameWithoutService("Contoso (Microsoft Graph) (Microsoft Graph)")).toBe("Contoso");
    expect(nameWithoutService("(Azure)")).toBe("(Azure)");
  });
});

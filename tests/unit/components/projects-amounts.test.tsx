import { describe, expect, it } from "vitest";
import { amounts } from "@/features/projects/projects-page";
import type { CostRow } from "@/lib/domain/types";

const row = (key: string, amount: number, currency: string) =>
  ({ key, label: key, amount, currency }) as CostRow;

describe("Projects & Environments spend (CX-31-01)", () => {
  it("a failed cost query never shows the cost read's empty label", () => {
    const text = amounts({ error: new Error("boom"), isLoading: false }, "p1", "None returned");
    expect(text).toBe("Spend could not be loaded");
  });

  it("a loading query shows no empty label", () => {
    expect(amounts({ error: null, isLoading: true }, "p1", "None returned")).toBe("…");
  });

  it("an empty successful query shows the cost read label", () => {
    expect(amounts({ data: [], error: null, isLoading: false }, "p1", "None returned")).toBe(
      "None returned",
    );
  });

  it("amounts stay per currency, never summed", () => {
    const text = amounts(
      {
        data: [row("p1", 5, "EUR"), row("p1", 7, "USD"), row("p2", 1, "EUR")],
        error: null,
        isLoading: false,
      },
      "p1",
      "None returned",
    );
    expect(text).toContain(" + ");
    expect(text).toMatch(/7/);
    expect(text).toMatch(/5/);
  });
});

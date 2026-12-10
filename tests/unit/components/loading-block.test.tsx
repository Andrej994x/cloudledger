import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { LoadingBlock } from "@/components/shared/states";

/** A labelled loading region needs a role (axe `aria-prohibited-attr` on a plain div). */
describe("LoadingBlock", () => {
  it("is a busy status region named Loading", () => {
    render(<LoadingBlock />);
    const region = screen.getByRole("status", { name: "Loading" });
    expect(region).toHaveAttribute("aria-busy", "true");
  });
});

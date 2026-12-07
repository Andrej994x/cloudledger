import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { RuleBasis } from "@/features/security/rule-basis";
import { ruleById } from "@/lib/domain/security-rules";

describe("RuleBasis (F-08)", () => {
  it("links the Microsoft sources, the verification date and the exceptions", () => {
    render(<RuleBasis ruleId="storage.public_blob_access" />);
    const rule = ruleById("storage.public_blob_access")!;
    expect(screen.getByRole("heading", { name: "Basis for this check" })).toBeInTheDocument();
    const links = screen.getAllByRole("link");
    expect(links.map((a) => a.getAttribute("href"))).toEqual(rule.sources.map((s) => s.url));
    for (const a of links) expect(a).toHaveAttribute("target", "_blank");
    expect(screen.getByText(/not a Microsoft Defender for Cloud recommendation/)).toBeVisible();
    expect(screen.getByText(/07 Dec 2026/)).toBeInTheDocument();
    expect(screen.getByText(rule.exceptions)).toBeInTheDocument();
  });

  it("renders nothing for an unknown or provider rule", () => {
    const { container } = render(<RuleBasis ruleId="defender:abc" />);
    expect(container).toBeEmptyDOMElement();
  });
});

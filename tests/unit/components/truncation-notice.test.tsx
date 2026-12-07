import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { TruncationNotice } from "@/features/shared/truncation-notice";

describe("TruncationNotice (F-402)", () => {
  it("renders nothing for a complete result", () => {
    const { container } = render(<TruncationNotice notice={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("announces a partial result as a status message", () => {
    render(<TruncationNotice notice="Only the first 700 of 1,101 resources are included." />);
    expect(screen.getByRole("status")).toHaveTextContent(
      "Only the first 700 of 1,101 resources are included.",
    );
  });
});

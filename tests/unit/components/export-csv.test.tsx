import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

const error = vi.fn();
vi.mock("sonner", () => ({ toast: { error, warning: vi.fn() } }));
const file = vi.fn(() => "blob:x");
URL.createObjectURL = file;
const { ExportCsvButton } = await import("@/components/shared/filters");

describe("ExportCsvButton", () => {
  it("says that no file was saved when a page could not be read, and can be used again", async () => {
    render(
      <ExportCsvButton
        name="audit"
        columns={[]}
        load={() => Promise.reject(new Error("Network error"))}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Export CSV" }));
    await waitFor(() =>
      expect(error).toHaveBeenCalledWith("Export failed, no file was saved", {
        description: "Network error",
      }),
    );
    expect(file).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Export CSV" })).toBeEnabled();
  });
});

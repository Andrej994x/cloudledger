import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EstateRepository, Workspace } from "@/lib/data/repository";
import { WorkspaceProvider } from "@/lib/data/workspace-context";

/**
 * Profile picture upload, replace and remove in Account settings. Image processing and
 * storage are scripted (prepare-avatar needs a real canvas; avatar-store is unit-tested).
 */
const prepareAvatar = vi.fn();
const saveAvatar = vi.fn();
const removeAvatar = vi.fn();
vi.mock("@/features/account/prepare-avatar", () => ({ prepareAvatar }));
vi.mock("@/features/account/avatar-store", () => ({
  saveAvatar,
  removeAvatar,
  AvatarError: class extends Error {},
}));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    storage: {
      from: () => ({
        createSignedUrl: async () => ({ data: { signedUrl: "blob:avatar" }, error: null }),
      }),
    },
  }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const { ProfileSection } = await import("@/features/account/profile-section");

const USER = "00000000-0000-4000-8000-0000000000a1";
const PATH = `${USER}/avatar-0123456789abcdef.webp`;

function setup(avatarPath: string | null) {
  const workspace = {
    mode: "live",
    basePath: "/app",
    organization: { id: "org1" },
    user: { id: USER, email: "me@example.com", fullName: "Ana Jovanovic", avatarPath },
    role: "owner",
    permissions: [],
    memberships: [],
  } as unknown as Workspace;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <WorkspaceProvider workspace={workspace} repository={{} as EstateRepository}>
        <ProfileSection />
      </WorkspaceProvider>
    </QueryClientProvider>,
  );
}

const choose = (file: File) =>
  fireEvent.change(document.getElementById("avatar-file")!, { target: { files: [file] } });

beforeEach(() => {
  for (const fn of [prepareAvatar, saveAvatar, removeAvatar]) fn.mockReset();
});

describe("profile picture", () => {
  it("prepares and uploads a chosen picture", async () => {
    const blob = new Blob(["x"], { type: "image/webp" });
    prepareAvatar.mockResolvedValue(blob);
    saveAvatar.mockResolvedValue(PATH);
    setup(null);
    const button = screen.getByRole("button", { name: "Upload picture" });
    expect(button).toHaveAccessibleDescription(/PNG, JPEG or WebP, up to 5 MB/);
    const file = new File(["x"], "me.png", { type: "image/png" });
    choose(file);
    await waitFor(() => expect(saveAvatar).toHaveBeenCalledOnce());
    expect(prepareAvatar).toHaveBeenCalledWith(file);
    expect(saveAvatar.mock.calls[0]!.slice(1)).toEqual([USER, blob, null]);
  });

  it("replaces an existing picture and shows why a file was refused", async () => {
    prepareAvatar.mockRejectedValue(new Error("Choose a PNG, JPEG or WebP image."));
    setup(PATH);
    expect(screen.getByRole("button", { name: "Replace picture" })).toBeInTheDocument();
    choose(new File(["<svg/>"], "x.png", { type: "image/png" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Choose a PNG, JPEG or WebP image.");
    expect(saveAvatar).not.toHaveBeenCalled();
  });

  it("removes the picture after confirmation", async () => {
    removeAvatar.mockResolvedValue(undefined);
    setup(PATH);
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove picture" }));
    await waitFor(() => expect(removeAvatar).toHaveBeenCalledOnce());
    expect(removeAvatar.mock.calls[0]!.slice(1)).toEqual([USER, PATH]);
  });

  it("shows the stored picture through a signed URL", async () => {
    const { container } = setup(PATH);
    await waitFor(() =>
      expect(container.querySelector("img")).toHaveAttribute("src", "blob:avatar"),
    );
  });
});

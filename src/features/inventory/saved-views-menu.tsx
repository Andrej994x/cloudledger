"use client";

import { Bookmark, Check } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { useRepoMutation, useRepoQuery } from "@/lib/data/hooks";
import type { SavedView } from "@/lib/domain/types";
import { parseInventoryView, type InventoryView } from "./inventory-view";

const NAME_MAX = 60;

/**
 * Saved inventory views (F-17): the user's own named filters, sorting and columns, stored per
 * organization. Create, apply, update in place, rename and delete; a view whose stored state
 * is not valid any more is listed but cannot be applied.
 */
export function SavedViewsMenu({
  current,
  activeId,
  onApply,
  onActiveChange,
}: {
  current: InventoryView;
  activeId: string | null;
  onApply: (view: InventoryView, id: string) => void;
  onActiveChange: (id: string | null) => void;
}) {
  const views = useRepoQuery(["saved-views", "inventory"], (r) => r.listSavedViews("inventory"));
  const [naming, setNaming] = useState<{ mode: "create" | "rename"; name: string } | null>(null);
  const [deleting, setDeleting] = useState<SavedView | null>(null);
  const active = views.data?.find((v) => v.id === activeId) ?? null;

  const create = useRepoMutation(
    (r, name: string) => r.createSavedView({ page: "inventory", name, state: current }),
    {
      success: "View saved",
      invalidate: ["saved-views"],
      onSuccess: (view) => {
        onActiveChange(view.id);
        setNaming(null);
      },
    },
  );
  const update = useRepoMutation(
    (r, input: { id: string; name?: string; state?: InventoryView }) =>
      r.updateSavedView(input.id, { name: input.name, state: input.state }),
    { success: "View updated", invalidate: ["saved-views"], onSuccess: () => setNaming(null) },
  );
  const remove = useRepoMutation((r, id: string) => r.deleteSavedView(id), {
    success: "View deleted",
    invalidate: ["saved-views"],
    onSuccess: (_, id) => {
      if (id === activeId) onActiveChange(null);
      setDeleting(null);
    },
  });

  const name = naming?.name.trim() ?? "";
  const duplicate = !!views.data?.some(
    (v) =>
      v.name.toLowerCase() === name.toLowerCase() &&
      v.id !== (naming?.mode === "rename" ? activeId : null),
  );
  const nameError =
    name.length === 0
      ? "Enter a name"
      : name.length > NAME_MAX
        ? `At most ${NAME_MAX} characters`
        : duplicate
          ? "You already have a view with this name"
          : null;
  const submit = () => {
    if (!naming || nameError) return;
    if (naming.mode === "create") create.mutate(name);
    else if (active) update.mutate({ id: active.id, name });
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="outline"
            size="sm"
            aria-label={active ? `Saved views, current view ${active.name}` : "Saved views"}
            data-testid="saved-views"
          >
            <Bookmark aria-hidden />
            <span className="max-w-40 truncate">{active ? active.name : "Views"}</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuLabel>Your saved views</DropdownMenuLabel>
          {views.isLoading ? (
            <DropdownMenuItem disabled>Loading…</DropdownMenuItem>
          ) : views.error ? (
            <DropdownMenuItem disabled>Views could not be loaded</DropdownMenuItem>
          ) : !views.data?.length ? (
            <DropdownMenuItem disabled>No saved views yet</DropdownMenuItem>
          ) : (
            views.data.map((v) => {
              const state = parseInventoryView(v.state);
              return (
                <DropdownMenuItem
                  key={v.id}
                  disabled={!state}
                  onSelect={() => state && onApply(state, v.id)}
                >
                  <Check aria-hidden className={v.id === activeId ? "opacity-100" : "opacity-0"} />
                  <span className="min-w-0 wrap-anywhere">{v.name}</span>
                  {!state && (
                    <span className="ml-auto text-xs text-muted-foreground">cannot be applied</span>
                  )}
                </DropdownMenuItem>
              );
            })
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setNaming({ mode: "create", name: "" })}>
            Save current view as…
          </DropdownMenuItem>
          {active && (
            <>
              <DropdownMenuItem onSelect={() => update.mutate({ id: active.id, state: current })}>
                Save changes to “{active.name}”
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setNaming({ mode: "rename", name: active.name })}>
                Rename “{active.name}”…
              </DropdownMenuItem>
              <DropdownMenuItem destructive onSelect={() => setDeleting(active)}>
                Delete “{active.name}”…
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onActiveChange(null)}>
                Stop using this view
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={!!naming} onOpenChange={(o) => !o && setNaming(null)}>
        <DialogContent>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <DialogHeader>
              <DialogTitle>{naming?.mode === "rename" ? "Rename view" : "Save view"}</DialogTitle>
              <DialogDescription>
                Saves the current filters, sorting and columns. Only you can see your views.
              </DialogDescription>
            </DialogHeader>
            <div className="my-4 grid gap-1.5">
              <label htmlFor="saved-view-name" className="text-sm font-medium">
                Name
              </label>
              <Input
                id="saved-view-name"
                value={naming?.name ?? ""}
                maxLength={NAME_MAX + 20}
                autoFocus
                aria-invalid={!!naming?.name && !!nameError}
                aria-describedby="saved-view-name-error"
                onChange={(e) => setNaming((n) => (n ? { ...n, name: e.target.value } : n))}
              />
              <p id="saved-view-name-error" className="min-h-5 text-xs text-danger" role="alert">
                {naming?.name ? nameError : ""}
              </p>
            </div>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setNaming(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={!!nameError || create.isPending || update.isPending}>
                Save
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{deleting?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              The saved view is removed for you. Resources and filters are not affected.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                if (deleting) remove.mutate(deleting.id);
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

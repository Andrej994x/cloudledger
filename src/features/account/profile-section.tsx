"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import { ImageUp, Loader2, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { FormField } from "@/components/shared/form-field";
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
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { FormError } from "@/features/auth/form-kit";
import { AVATAR_TYPES } from "@/lib/account/avatar";
import { useRepoMutation, useWorkspaceKey } from "@/lib/data/hooks";
import { useWorkspace } from "@/lib/data/workspace-context";
import { createClient } from "@/lib/supabase/client";
import {
  profileFormSchema,
  type ProfileFormInput,
  type ProfileFormValues,
} from "@/lib/validation/settings";
import { AvatarError, removeAvatar, saveAvatar } from "./avatar-store";
import { prepareAvatar } from "./prepare-avatar";
import { UserAvatar } from "./user-avatar";

const ACCEPT = Object.keys(AVATAR_TYPES).join(",");

/** Profile picture and display name (visible to members of the user's organizations). */
export function ProfileSection() {
  const { user } = useWorkspace();
  const form = useForm<ProfileFormInput, unknown, ProfileFormValues>({
    resolver: zodResolver(profileFormSchema),
    defaultValues: { fullName: user.fullName ?? "" },
  });
  const save = useRepoMutation((r, v: ProfileFormValues) => r.updateProfile(v), {
    success: "Profile updated",
    invalidate: ["workspace", "members"],
    onSuccess: (_, v) => form.reset({ fullName: v.fullName ?? "" }),
  });
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Profile</CardTitle>
          <CardDescription>Visible to members of your organizations.</CardDescription>
        </div>
      </CardHeader>
      <CardContent className="grid gap-6">
        <AvatarEditor />
        <form noValidate className="grid gap-4" onSubmit={form.handleSubmit((v) => save.mutate(v))}>
          <FormField
            label="Full name"
            htmlFor="p-name"
            error={form.formState.errors.fullName?.message}
          >
            <Input
              id="p-name"
              autoComplete="name"
              maxLength={120}
              className="sm:max-w-sm"
              {...form.register("fullName")}
            />
          </FormField>
          <div>
            <Button
              type="submit"
              disabled={save.isPending || !form.formState.isDirty}
              aria-busy={save.isPending || undefined}
            >
              {save.isPending && <Loader2 aria-hidden className="animate-spin" />}
              {save.isPending ? "Saving…" : "Save name"}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

function AvatarEditor() {
  const { user } = useWorkspace();
  const qc = useQueryClient();
  const ns = useWorkspaceKey();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<"upload" | "remove" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const path = user.avatarPath ?? null;
  const name = user.fullName ?? user.email;

  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: [...ns, "workspace"] }),
      qc.invalidateQueries({ queryKey: [...ns, "members"] }),
    ]);

  const upload = async (file: File) => {
    setError(null);
    setBusy("upload");
    try {
      const image = await prepareAvatar(file);
      await saveAvatar(createClient(), user.id, image, path);
      await refresh();
      toast.success(path ? "Profile picture replaced" : "Profile picture added");
    } catch (e) {
      setError(
        e instanceof AvatarError || e instanceof Error
          ? e.message
          : "The picture could not be saved. Try again.",
      );
    } finally {
      setBusy(null);
      if (input.current) input.current.value = "";
    }
  };

  const remove = async () => {
    setError(null);
    setBusy("remove");
    try {
      await removeAvatar(createClient(), user.id, path);
      await refresh();
      toast.success("Profile picture removed");
    } catch (e) {
      setError(e instanceof Error ? e.message : "The picture could not be removed. Try again.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
      <UserAvatar name={name} path={path} className="size-20 text-2xl" />
      <div className="grid gap-2">
        <div className="flex flex-wrap gap-2">
          <input
            ref={input}
            id="avatar-file"
            type="file"
            accept={ACCEPT}
            className="sr-only"
            tabIndex={-1}
            aria-hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void upload(file);
            }}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy !== null}
            aria-busy={busy === "upload" || undefined}
            aria-describedby="avatar-hint"
            onClick={() => input.current?.click()}
          >
            {busy === "upload" ? (
              <Loader2 aria-hidden className="animate-spin" />
            ) : (
              <ImageUp aria-hidden />
            )}
            {busy === "upload" ? "Uploading…" : path ? "Replace picture" : "Upload picture"}
          </Button>
          {path && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy !== null}
              aria-busy={busy === "remove" || undefined}
              onClick={() => setConfirmRemove(true)}
            >
              {busy === "remove" ? (
                <Loader2 aria-hidden className="animate-spin" />
              ) : (
                <Trash2 aria-hidden />
              )}
              {busy === "remove" ? "Removing…" : "Remove"}
            </Button>
          )}
        </div>
        <p id="avatar-hint" className="text-xs text-muted-foreground">
          PNG, JPEG or WebP, up to 5 MB, cropped to a square. Only you can see your picture.
        </p>
        <FormError message={error} />
      </div>
      <AlertDialog open={confirmRemove} onOpenChange={setConfirmRemove}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove your profile picture?</AlertDialogTitle>
            <AlertDialogDescription>
              Your initials are shown instead. You can upload a new picture at any time.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => void remove()}>Remove picture</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

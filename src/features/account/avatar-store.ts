import type { SupabaseClient } from "@supabase/supabase-js";
import {
  AVATAR_BUCKET,
  AVATAR_MAX_BYTES,
  isAvatarType,
  isOwnAvatarPath,
  newAvatarPath,
} from "@/lib/account/avatar";
import type { Database } from "@/types/database";

type Db = SupabaseClient<Database>;

export class AvatarError extends Error {}

/**
 * Stores a prepared picture and points the profile at it. Every picture is a new object
 * (the bucket has no update policy, so nothing is overwritten); the previous one is removed
 * afterwards. When the profile cannot be updated, the new upload is removed again.
 */
export async function saveAvatar(
  db: Db,
  userId: string,
  image: Blob,
  previousPath: string | null,
): Promise<string> {
  if (!isAvatarType(image.type)) throw new AvatarError("Choose a PNG, JPEG or WebP image.");
  if (image.size > AVATAR_MAX_BYTES) throw new AvatarError("That image is too large.");
  const path = newAvatarPath(userId, image.type);
  const bucket = db.storage.from(AVATAR_BUCKET);

  const { error: uploadError } = await bucket.upload(path, image, {
    contentType: image.type,
    cacheControl: "3600",
    upsert: false,
  });
  if (uploadError) throw new AvatarError("The picture could not be uploaded. Try again.");

  const { error: profileError } = await db
    .from("profiles")
    .update({ avatar_path: path })
    .eq("id", userId);
  if (profileError) {
    await bucket.remove([path]);
    throw new AvatarError("The picture could not be saved. Try again.");
  }

  if (previousPath && isOwnAvatarPath(userId, previousPath)) await bucket.remove([previousPath]);
  return path;
}

/** Clears the profile picture, then deletes the file. */
export async function removeAvatar(db: Db, userId: string, path: string | null): Promise<void> {
  const { error } = await db.from("profiles").update({ avatar_path: null }).eq("id", userId);
  if (error) throw new AvatarError("The picture could not be removed. Try again.");
  if (path && isOwnAvatarPath(userId, path)) await db.storage.from(AVATAR_BUCKET).remove([path]);
}

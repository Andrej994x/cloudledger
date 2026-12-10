import { removeAvatar as removeAvatarAction, uploadAvatar } from "@/server/avatar-actions";

export class AvatarError extends Error {}

/**
 * Sends a prepared picture to the server, which validates, re-encodes and stores it (R4: users
 * cannot write to Storage themselves). Returns the stored path.
 */
export async function saveAvatar(image: Blob): Promise<string> {
  const form = new FormData();
  form.set("picture", image);
  const res = await uploadAvatar(form);
  if (!res.ok) throw new AvatarError(res.error);
  return res.path;
}

/** Clears the profile picture on the server. */
export async function removeAvatar(): Promise<void> {
  const res = await removeAvatarAction();
  if (!res.ok) throw new AvatarError(res.error);
}

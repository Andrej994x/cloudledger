"use server";

import {
  AVATAR_BUCKET,
  AVATAR_UPLOAD_MAX_BYTES,
  isOwnAvatarPath,
  newAvatarPath,
} from "@/lib/account/avatar";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient, getAuthenticatedUser } from "@/lib/supabase/server";
import { AvatarImageError, reencodeAvatar } from "@/server/avatar-image";
import { getLiveSession } from "@/server/live-session";

export type AvatarResult = { ok: true; path: string } | { ok: false; error: string };
export type RemoveAvatarResult = { ok: true } | { ok: false; error: string };

const SIGNED_OUT = "Your session has ended. Sign in again.";
const UNREADABLE = "That image could not be read. Choose another PNG, JPEG or WebP file.";
const NOT_SAVED = "The picture could not be saved. Try again.";

/**
 * The signed-in user with a session the database still considers live, or null. Pictures are
 * stored with the secret key (users have no insert permission, so they cannot mint signed
 * upload URLs: A04-001); this check is what ties each write to a live session.
 */
async function liveUser() {
  const supabase = await createClient();
  const user = await getAuthenticatedUser(supabase);
  if (!user || !(await getLiveSession(supabase))) return null;
  return { supabase, user };
}

/**
 * Stores a new profile picture (R4, OD-10/OD-11). The image is validated and re-encoded on the
 * server, stored as a new object in the user's own folder, and the profile is pointed at it
 * with the user's own session. If the profile cannot be updated (the session or the account
 * ended meanwhile) the object is removed again; anything a failed removal leaves behind is an
 * orphan that the worker's sweep removes.
 */
export async function uploadAvatar(form: FormData): Promise<AvatarResult> {
  const session = await liveUser();
  if (!session) return { ok: false, error: SIGNED_OUT };
  const { supabase, user } = session;

  const file = form.get("picture");
  if (!(file instanceof Blob) || file.size === 0) return { ok: false, error: UNREADABLE };
  if (file.size > AVATAR_UPLOAD_MAX_BYTES) return { ok: false, error: "That image is too large." };

  const { data: allowed } = await supabase.rpc("check_rate_limit", {
    p_action: "account.avatar",
    p_limit: 30,
    p_window_seconds: 3600,
  });
  if (allowed !== true)
    return { ok: false, error: "Too many picture changes. Try again in an hour." };

  let image: Buffer;
  try {
    image = await reencodeAvatar(new Uint8Array(await file.arrayBuffer()));
  } catch (e) {
    if (e instanceof AvatarImageError) return { ok: false, error: UNREADABLE };
    throw e;
  }

  const { data: profile, error: readError } = await supabase
    .from("profiles")
    .select("avatar_path")
    .eq("id", user.id)
    .maybeSingle();
  if (readError || !profile) return { ok: false, error: NOT_SAVED };
  const previous = profile.avatar_path;

  const path = newAvatarPath(user.id, "image/webp");
  const bucket = createAdminClient().storage.from(AVATAR_BUCKET);
  const { error: uploadError } = await bucket.upload(path, image, {
    contentType: "image/webp",
    cacheControl: "3600",
    upsert: false,
  });
  if (uploadError) return { ok: false, error: "The picture could not be uploaded. Try again." };

  const { data: updated, error: profileError } = await supabase
    .from("profiles")
    .update({ avatar_path: path })
    .eq("id", user.id)
    .select("id");
  if (profileError || !updated?.length) {
    await bucket.remove([path]);
    return { ok: false, error: NOT_SAVED };
  }

  if (previous && previous !== path && isOwnAvatarPath(user.id, previous))
    await bucket.remove([previous]);
  return { ok: true, path };
}

/** Clears the profile picture, then deletes the file (left to the sweep if that fails). */
export async function removeAvatar(): Promise<RemoveAvatarResult> {
  const session = await liveUser();
  if (!session) return { ok: false, error: SIGNED_OUT };
  const { supabase, user } = session;

  const { data: profile, error: readError } = await supabase
    .from("profiles")
    .select("avatar_path")
    .eq("id", user.id)
    .maybeSingle();
  if (readError || !profile)
    return { ok: false, error: "The picture could not be removed. Try again." };

  const { data: updated, error } = await supabase
    .from("profiles")
    .update({ avatar_path: null })
    .eq("id", user.id)
    .select("id");
  if (error || !updated?.length)
    return { ok: false, error: "The picture could not be removed. Try again." };

  const previous = profile.avatar_path;
  if (previous && isOwnAvatarPath(user.id, previous))
    await supabase.storage.from(AVATAR_BUCKET).remove([previous]);
  return { ok: true };
}

/**
 * Profile pictures. Files live in the private `avatars` Storage bucket under the owner's
 * folder (`<user id>/avatar-<random>.<ext>`); Storage RLS lets each user read and remove only
 * their own folder, and `profiles.avatar_path` may only point into it (see migration
 * 20261211000100_account_settings.sql). Only the server stores pictures, after validating and
 * re-encoding them (R4, migration 20261217000100_avatar_server_uploads.sql). Pictures are shown
 * through short-lived signed URLs.
 */

export const AVATAR_BUCKET = "avatars";

/** Accepted picture types and the file extension each is stored with. */
export const AVATAR_TYPES = {
  "image/png": "png",
  "image/jpeg": "jpeg",
  "image/webp": "webp",
} as const;
export type AvatarType = keyof typeof AVATAR_TYPES;

/** Largest file a user may choose; it is resized before upload. */
export const AVATAR_INPUT_MAX_BYTES = 5 * 1024 * 1024;
/** Largest stored file; equals the bucket's `file_size_limit`. */
export const AVATAR_MAX_BYTES = 2 * 1024 * 1024;
/**
 * Largest prepared picture the server accepts. The browser sends a 256-pixel image, far below
 * this; the limit keeps the request under the Server Action body limit (1 MB).
 */
export const AVATAR_UPLOAD_MAX_BYTES = 768 * 1024;
/** Stored pictures are square, this many pixels per side. */
export const AVATAR_SIZE = 256;
/** Lifetime of a signed URL for showing a picture. */
export const AVATAR_URL_TTL_SECONDS = 60 * 60;

/** Same pattern as the `profiles_avatar_path_own` constraint and the insert policy. */
export const AVATAR_PATH_RE = /^[0-9a-f-]{36}\/avatar-[A-Za-z0-9_-]{8,64}\.(png|jpeg|webp)$/;

export function isAvatarType(type: string): type is AvatarType {
  return Object.hasOwn(AVATAR_TYPES, type);
}

/**
 * The image type from the file's first bytes (PNG, JPEG or WebP signatures), or null. The
 * browser-reported type comes from the file name and is not trusted on its own.
 */
export function sniffImageType(head: Uint8Array): AvatarType | null {
  const at = (i: number, ...bytes: number[]) => bytes.every((b, k) => head[i + k] === b);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  return null;
}

/** Why a chosen file cannot be used, or null when it can. */
export function avatarFileProblem(file: { size: number }, head: Uint8Array): string | null {
  if (file.size === 0) return "That file is empty. Choose a PNG, JPEG or WebP image.";
  if (file.size > AVATAR_INPUT_MAX_BYTES) return "Choose an image smaller than 5 MB.";
  if (!sniffImageType(head)) return "Choose a PNG, JPEG or WebP image.";
  return null;
}

/** A new, unguessable object path in the user's own folder. */
export function newAvatarPath(userId: string, type: AvatarType): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const token = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${userId}/avatar-${token}.${AVATAR_TYPES[type]}`;
}

/** True when `path` is a well-formed picture path inside `userId`'s folder. */
export function isOwnAvatarPath(userId: string, path: string): boolean {
  return AVATAR_PATH_RE.test(path) && path.split("/")[0] === userId;
}

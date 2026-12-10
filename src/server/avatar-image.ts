import "server-only";
import sharp from "sharp";
import { AVATAR_SIZE, AVATAR_UPLOAD_MAX_BYTES, sniffImageType } from "@/lib/account/avatar";

export class AvatarImageError extends Error {}

/** Decoders the server accepts; must agree with the sniffed signature. */
const FORMATS = { "image/png": "png", "image/jpeg": "jpeg", "image/webp": "webp" } as const;

/**
 * Validates a picture by its contents and re-encodes it on the server (OD-11): the signature
 * and the decoder must both say PNG, JPEG or WebP, the image is decoded with a pixel limit,
 * turned upright, center-cropped to AVATAR_SIZE pixels and written as a fresh WebP. Nothing of
 * the original file survives except decoded pixels: no metadata, no trailing bytes, no
 * other content type. Throws AvatarImageError for anything else.
 */
export async function reencodeAvatar(input: Uint8Array): Promise<Buffer> {
  if (input.byteLength === 0 || input.byteLength > AVATAR_UPLOAD_MAX_BYTES)
    throw new AvatarImageError("size");
  const sniffed = sniffImageType(input.subarray(0, 16));
  if (!sniffed) throw new AvatarImageError("type");
  try {
    const image = sharp(input, { limitInputPixels: 25_000_000, failOn: "error", animated: false });
    const meta = await image.metadata();
    if (meta.format !== FORMATS[sniffed]) throw new AvatarImageError("type");
    return await image
      .rotate()
      .resize(AVATAR_SIZE, AVATAR_SIZE, { fit: "cover", position: "centre" })
      .webp({ quality: 90 })
      .toBuffer();
  } catch {
    throw new AvatarImageError("decode");
  }
}

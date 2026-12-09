import { AVATAR_SIZE, avatarFileProblem, type AvatarType } from "@/lib/account/avatar";

/**
 * Validates a chosen file by its contents, then re-encodes it in the browser as a square
 * picture (center crop, AVATAR_SIZE pixels). Re-encoding drops metadata such as camera
 * location and anything that is not image data. WebP when the browser can encode it,
 * otherwise PNG.
 */
export async function prepareAvatar(file: File): Promise<Blob> {
  const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  const problem = avatarFileProblem(file, head);
  if (problem) throw new Error(problem);

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("That image could not be read. Choose another PNG, JPEG or WebP file.");
  }
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = AVATAR_SIZE;
  canvas.height = AVATAR_SIZE;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Your browser could not process the image.");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(
    bitmap,
    (bitmap.width - side) / 2,
    (bitmap.height - side) / 2,
    side,
    side,
    0,
    0,
    AVATAR_SIZE,
    AVATAR_SIZE,
  );
  bitmap.close();

  const encode = (type: AvatarType, quality?: number) =>
    new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
  const webp = await encode("image/webp", 0.9);
  const blob = webp?.type === "image/webp" ? webp : await encode("image/png");
  if (!blob) throw new Error("Your browser could not process the image.");
  return blob;
}

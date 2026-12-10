import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { AVATAR_SIZE, AVATAR_UPLOAD_MAX_BYTES } from "@/lib/account/avatar";
import { AvatarImageError, reencodeAvatar } from "@/server/avatar-image";

/** R4 / OD-11 (A04-005, A04-M1): the server decides what is stored, not the browser. */

const png = (w = 600, h = 400) =>
  sharp({ create: { width: w, height: h, channels: 3, background: "#3366cc" } })
    .png()
    .toBuffer();

const text = (s: string) => new Uint8Array(Buffer.from(s));

describe("reencodeAvatar", () => {
  it("re-encodes a real picture as a square WebP of the stored size", async () => {
    const out = await reencodeAvatar(new Uint8Array(await png()));
    const meta = await sharp(out).metadata();
    expect(meta.format).toBe("webp");
    expect([meta.width, meta.height]).toEqual([AVATAR_SIZE, AVATAR_SIZE]);
  });

  it("drops metadata such as camera location", async () => {
    const withExif = await sharp(await png())
      .jpeg()
      .withExif({ IFD0: { Copyright: "TEST_ONLY_secret_location" } })
      .toBuffer();
    expect((await sharp(withExif).metadata()).exif).toBeDefined();
    const out = await reencodeAvatar(new Uint8Array(withExif));
    const meta = await sharp(out).metadata();
    expect(meta.exif).toBeUndefined();
    expect(Buffer.from(out).includes("TEST_ONLY_secret_location")).toBe(false);
  });

  it("keeps nothing of a polyglot: image bytes followed by HTML", async () => {
    const polyglot = Buffer.concat([await png(64, 64), Buffer.from("<script>alert(1)</script>")]);
    const out = await reencodeAvatar(new Uint8Array(polyglot));
    expect((await sharp(out).metadata()).format).toBe("webp");
    expect(Buffer.from(out).includes("<script")).toBe(false);
  });

  it.each([
    ["SVG", text('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')],
    ["HTML", text("<!doctype html><script>alert(1)</script>")],
    ["empty", new Uint8Array()],
  ])("refuses %s content whatever type the browser declared", async (_, bytes) => {
    await expect(reencodeAvatar(bytes)).rejects.toBeInstanceOf(AvatarImageError);
  });

  it("refuses a PNG signature in front of something that is not a PNG", async () => {
    const fake = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from("<html><script>alert(1)</script></html>"),
    ]);
    await expect(reencodeAvatar(new Uint8Array(fake))).rejects.toBeInstanceOf(AvatarImageError);
  });

  it("refuses a file whose signature and decoded format disagree", async () => {
    // A real JPEG whose first bytes were replaced with the PNG signature.
    const jpeg = await sharp(await png())
      .jpeg()
      .toBuffer();
    const forged = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      jpeg,
    ]);
    await expect(reencodeAvatar(new Uint8Array(forged))).rejects.toBeInstanceOf(AvatarImageError);
  });

  it("refuses input larger than the upload limit before decoding it", async () => {
    const big = new Uint8Array(AVATAR_UPLOAD_MAX_BYTES + 1);
    big.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    await expect(reencodeAvatar(big)).rejects.toBeInstanceOf(AvatarImageError);
  });
});

import { createHash } from "node:crypto";
import { DomainError } from "@aaf/core";

/**
 * Product screenshots for the SaaS Demo style. The type is decided by the file's own bytes (never its name or the
 * browser's claim), and the dimensions come from the image header, so nothing has to decode an untrusted image here.
 * Stored privately and content-addressed: `<ws>/screens/<sha256>.<ext>`.
 */
export const MAX_SCREEN_BYTES = 4 * 1024 * 1024; // under the 4.5 MB request body limit of a hosted (Vercel) function

export interface ScreenInfo {
  ext: "png" | "jpg" | "webp";
  contentType: string;
  width: number;
  height: number;
  sha256: string;
  bytes: number;
}

export function screenInfo(b: Uint8Array): ScreenInfo {
  if (b.length > MAX_SCREEN_BYTES) throw new DomainError("invalid_input", `Screenshots must be at most ${MAX_SCREEN_BYTES / 1024 / 1024} MB`);
  const u = Buffer.from(b);
  let ext: ScreenInfo["ext"], width = 0, height = 0;
  if (u.length > 24 && u.readUInt32BE(0) === 0x89504e47 && u.toString("ascii", 12, 16) === "IHDR") {
    ext = "png";
    width = u.readUInt32BE(16);
    height = u.readUInt32BE(20);
  } else if (u.length > 4 && u[0] === 0xff && u[1] === 0xd8) {
    ext = "jpg";
    let i = 2;
    while (i + 9 < u.length) {
      if (u[i] !== 0xff) break;
      const marker = u[i + 1]!;
      const len = u.readUInt16BE(i + 2);
      // SOF0..SOF15 except DHT(C4), JPG(C8), DAC(CC)
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        height = u.readUInt16BE(i + 5);
        width = u.readUInt16BE(i + 7);
        break;
      }
      i += 2 + len;
    }
  } else if (u.length > 30 && u.toString("ascii", 0, 4) === "RIFF" && u.toString("ascii", 8, 12) === "WEBP") {
    ext = "webp";
    const kind = u.toString("ascii", 12, 16);
    if (kind === "VP8X") {
      width = 1 + u.readUIntLE(24, 3);
      height = 1 + u.readUIntLE(27, 3);
    } else if (kind === "VP8 ") {
      width = u.readUInt16LE(26) & 0x3fff;
      height = u.readUInt16LE(28) & 0x3fff;
    } else if (kind === "VP8L") {
      const v = u.readUInt32LE(21);
      width = 1 + (v & 0x3fff);
      height = 1 + ((v >> 14) & 0x3fff);
    }
  } else throw new DomainError("invalid_input", "Upload a PNG, JPEG or WebP screenshot");
  if (width < 200 || height < 200 || width > 8000 || height > 8000)
    throw new DomainError("invalid_input", `Screenshot size ${width}x${height} is outside 200..8000 px`);
  return {
    ext,
    contentType: ext === "jpg" ? "image/jpeg" : `image/${ext}`,
    width,
    height,
    sha256: createHash("sha256").update(u).digest("hex"),
    bytes: u.length,
  };
}

export const screenKey = (ws: string, i: ScreenInfo) => `${ws}/screens/${i.sha256}.${i.ext}`;

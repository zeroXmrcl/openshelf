import { randomBytes } from "crypto";

export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

export type SniffedImage = { mime: string; ext: string };

function ascii(buf: Buffer, start: number, n: number) {
  return buf.subarray(start, start + n).toString("ascii");
}

/** Magic-byte sniff. Ignores Content-Type / filename. SVG/HTML never match. */
export function sniffImage(buf: Buffer): SniffedImage | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mime: "image/jpeg", ext: ".jpg" };
  }
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) {
    return { mime: "image/png", ext: ".png" };
  }
  if (ascii(buf, 0, 6) === "GIF87a" || ascii(buf, 0, 6) === "GIF89a") {
    return { mime: "image/gif", ext: ".gif" };
  }
  if (ascii(buf, 0, 4) === "RIFF" && ascii(buf, 8, 4) === "WEBP") {
    return { mime: "image/webp", ext: ".webp" };
  }
  if (ascii(buf, 4, 4) === "ftyp") {
    const brands = ascii(buf, 8, Math.min(32, buf.length - 8));
    if (brands.includes("avif") || brands.includes("avis")) {
      return { mime: "image/avif", ext: ".avif" };
    }
  }
  return null;
}

export function randomImageName(ext: string): string {
  return randomBytes(16).toString("hex") + ext;
}

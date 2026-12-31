import { NextRequest, NextResponse } from "next/server";
import { promises as fs } from "fs";
import path from "path";
import { assertInside, ensureDataDir, uploadsDir } from "@/lib/paths";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NAME = /^[a-f0-9]{32}\.(jpg|png|webp|gif|avif)$/;
const MIME: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
};

export async function GET(_req: NextRequest, ctx: { params: Promise<{ file: string }> }) {
  const { file } = await ctx.params;
  if (!NAME.test(file)) return new NextResponse(null, { status: 404 });
  await ensureDataDir();
  let dest: string;
  try {
    dest = assertInside(uploadsDir(), path.join(uploadsDir(), file));
  } catch {
    return new NextResponse(null, { status: 404 });
  }
  try {
    const buf = await fs.readFile(dest);
    const ext = path.extname(file);
    return new NextResponse(new Uint8Array(buf), {
      headers: {
        "Content-Type": MIME[ext] ?? "application/octet-stream",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "public, max-age=31536000, immutable",
      },
    });
  } catch {
    return new NextResponse(null, { status: 404 });
  }
}

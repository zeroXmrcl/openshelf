import { NextRequest, NextResponse } from "next/server";
import { promises as fs } from "node:fs";
import path from "node:path";
import { readBooks } from "@/lib/books";
import { allowedLocalCoverPath, localizeCoverForPublic } from "@/lib/cover-store";
import { isPublicBookId, publicBooksOrigin } from "@/lib/public-books";
import { assertInside, uploadsDir } from "@/lib/paths";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MIME: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
};

function methodNotAllowed() {
  return NextResponse.json(
    { error: "Method not allowed" },
    { status: 405, headers: { Allow: "GET, HEAD", "Cache-Control": "no-store" } }
  );
}

function notFound() {
  return new NextResponse(null, { status: 404, headers: { "Cache-Control": "no-store" } });
}

async function readLocalCover(localPath: string): Promise<{ bytes: Buffer; mime: string } | null> {
  const pathname = localPath.split("?", 1)[0];
  const ext = path.extname(pathname).toLowerCase();
  const mime = MIME[ext];
  if (!mime) return null;

  if (pathname.startsWith("/covers/")) {
    const file = pathname.slice("/covers/".length);
    try {
      const dest = assertInside(path.join(process.cwd(), "public", "covers"), path.join(process.cwd(), "public", "covers", file));
      return { bytes: await fs.readFile(dest), mime };
    } catch {
      return null;
    }
  }

  if (pathname.startsWith("/uploads/")) {
    const file = pathname.slice("/uploads/".length);
    try {
      const dest = assertInside(uploadsDir(), path.join(uploadsDir(), file));
      return { bytes: await fs.readFile(dest), mime };
    } catch {
      return null;
    }
  }

  return null;
}

async function serveCover(id: string, method: "GET" | "HEAD") {
  if (!isPublicBookId(id)) return notFound();

  const book = (await readBooks()).find((b) => b.id === id);
  if (!book) return notFound();

  const local = await localizeCoverForPublic(book);
  if (!local || !allowedLocalCoverPath(local)) return notFound();

  // Existing /covers and /uploads files can redirect on this host only.
  if (book.coverUrl && allowedLocalCoverPath(book.coverUrl)) {
    return NextResponse.redirect(publicBooksOrigin() + local, 302);
  }

  const file = await readLocalCover(local);
  if (!file) return notFound();
  const headers = {
    Allow: "GET, HEAD",
    "Content-Type": file.mime,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "public, max-age=3600",
    "Content-Length": String(file.bytes.length),
  };
  if (method === "HEAD") return new NextResponse(null, { status: 200, headers });
  return new NextResponse(new Uint8Array(file.bytes), { status: 200, headers });
}

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return serveCover(id, "GET");
}

export async function HEAD(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return serveCover(id, "HEAD");
}

export const POST = methodNotAllowed;
export const PUT = methodNotAllowed;
export const PATCH = methodNotAllowed;
export const DELETE = methodNotAllowed;

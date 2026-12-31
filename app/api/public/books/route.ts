import { NextResponse } from "next/server";
import { readBooks } from "@/lib/books";
import { toPublicBooks } from "@/lib/public-books";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const READ_HEADERS = {
  Allow: "GET, HEAD",
  "Cache-Control": "public, max-age=60",
};

function methodNotAllowed() {
  return NextResponse.json(
    { error: "Method not allowed" },
    { status: 405, headers: { Allow: "GET, HEAD", "Cache-Control": "no-store" } }
  );
}

export async function GET() {
  const books = await readBooks();
  return NextResponse.json(await toPublicBooks(books), { headers: READ_HEADERS });
}

export async function HEAD() {
  const books = await readBooks();
  const body = JSON.stringify(await toPublicBooks(books));
  return new NextResponse(null, {
    status: 200,
    headers: {
      ...READ_HEADERS,
      "Content-Type": "application/json",
      "Content-Length": String(Buffer.byteLength(body)),
    },
  });
}

export const POST = methodNotAllowed;
export const PUT = methodNotAllowed;
export const PATCH = methodNotAllowed;
export const DELETE = methodNotAllowed;

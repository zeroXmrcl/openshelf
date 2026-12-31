import { NextRequest, NextResponse } from "next/server";
import { isPlainObject, readJsonCapped, readLimitedBody, requireAdmin } from "@/lib/auth";
import { Book, LIMITS, mutate, newId, readBooks, sanitizeBookPatch, slugify } from "@/lib/books";
import { persistBookCoverFields } from "@/lib/cover-store";
import { revalidatePath } from "next/cache";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const JSON_LIMIT = 256 * 1024;

async function readObject(req: NextRequest) {
  const parsed = await readJsonCapped(req, JSON_LIMIT);
  if (!parsed.ok) return parsed.response;
  if (!isPlainObject(parsed.value)) {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  return parsed.value;
}

export async function GET(req: NextRequest) {
  const denied = requireAdmin(req);
  if (denied) return denied;
  return NextResponse.json({ books: await readBooks() });
}

export async function POST(req: NextRequest) {
  const denied = requireAdmin(req);
  if (denied) return denied;
  const body = await readObject(req);
  if (body instanceof NextResponse) return body;

  let fields: ReturnType<typeof sanitizeBookPatch>;
  try {
    fields = await persistBookCoverFields(sanitizeBookPatch(body));
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Invalid book" }, { status: 400 });
  }
  if (!fields.title || !fields.author) {
    return NextResponse.json({ error: "Title and author are required" }, { status: 400 });
  }

  try {
    const created = await mutate((books) => {
      if (books.length >= LIMITS.maxBooks) throw new Error("library is full");
      let id = newId(typeof body.id === "string" && body.id.trim() ? body.id : fields.title!);
      while (books.some((b) => b.id === id)) id += "-2";
      const book: Book = {
        id,
        title: fields.title!,
        author: fields.author!,
        status: fields.status ?? "reading_list",
        finishedAt: fields.finishedAt ?? (fields.status === "read" ? new Date().toISOString().slice(0, 10) : null),
        pages: fields.pages ?? null,
        language: fields.language ?? null,
        themes: fields.themes ?? [],
        owned: fields.owned ?? false,
        isbn: fields.isbn ?? null,
        coverUrl: fields.coverUrl ?? null,
        backCoverUrl: fields.backCoverUrl ?? null,
        backText: fields.backText ?? "",
        spineColor: fields.spineColor ?? "#3a3f47",
        rating: fields.rating ?? null,
        thoughts: fields.thoughts ?? "",
        quotes: fields.quotes ?? [],
        addedAt: new Date().toISOString().slice(0, 10),
      };
      books.push(book);
      return book;
    });
    revalidatePath("/");
    return NextResponse.json({ book: created }, { status: 201 });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Failed to save book";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}

export async function PUT(req: NextRequest) {
  const denied = requireAdmin(req);
  if (denied) return denied;
  const body = await readObject(req);
  if (body instanceof NextResponse) return body;
  const id = typeof body.id === "string" ? slugify(body.id) : "";
  if (!id) return NextResponse.json({ error: "Book id required" }, { status: 400 });

  let fields: ReturnType<typeof sanitizeBookPatch>;
  try {
    fields = await persistBookCoverFields(sanitizeBookPatch(body));
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Invalid book" }, { status: 400 });
  }

  const updated = await mutate((books) => {
    const b = books.find((x) => x.id === id);
    if (!b) return null;
    Object.assign(b, fields);
    if (b.status === "read" && !b.finishedAt) b.finishedAt = new Date().toISOString().slice(0, 10);
    return b;
  });
  if (!updated) return NextResponse.json({ error: "Book not found" }, { status: 404 });
  revalidatePath("/");
  return NextResponse.json({ book: updated });
}

export async function DELETE(req: NextRequest) {
  const denied = requireAdmin(req);
  if (denied) return denied;

  let id = req.nextUrl.searchParams.get("id");
  if (!id) {
    const raw = await readLimitedBody(req, JSON_LIMIT);
    if (raw instanceof NextResponse) return raw;
    if (raw.length) {
      try {
        const body: unknown = JSON.parse(raw.toString("utf8"));
        if (isPlainObject(body) && typeof body.id === "string") id = body.id;
      } catch {
        return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
      }
    }
  }
  id = typeof id === "string" ? slugify(id) : "";
  if (!id) return NextResponse.json({ error: "Book id required" }, { status: 400 });

  const deleted = await mutate((books) => {
    const idx = books.findIndex((x) => x.id === id);
    if (idx < 0) return null;
    return books.splice(idx, 1)[0].id;
  });
  if (!deleted) return NextResponse.json({ error: "Book not found" }, { status: 404 });
  revalidatePath("/");
  return NextResponse.json({ deleted });
}

import { NextRequest, NextResponse } from "next/server";
import { readLimitedBody, verifyBearer } from "@/lib/auth";
import { Book, LIMITS, mutate, newId, readBooks, sanitizeBookPatch, slugify, STATUSES, Status } from "@/lib/books";
import { persistBookCoverFields } from "@/lib/cover-store";
import { AUTH_FAIL_LIMIT, authFailBucket, authFailWindowMs, rateLimit, rateLimitReached } from "@/lib/rate-limit";
import { revalidatePath } from "next/cache";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const PROTOCOL = "2025-06-18";
const SERVER = { name: "openshelf", version: "1.1.0" };
const JSON_LIMIT = 256 * 1024;
const MAX_BATCH = 8;
const ALLOWED_METHODS = new Set(["initialize", "ping", "tools/list", "tools/call"]);
const MUTATING = new Set(["add_book", "update_book", "add_quote", "delete_book"]);

const bookProps = {
  title: { type: "string" },
  author: { type: "string" },
  status: { type: "string", enum: STATUSES },
  finishedAt: { type: ["string", "null"], description: "YYYY-MM-DD" },
  pages: { type: ["integer", "null"] },
  language: { type: ["string", "null"] },
  themes: { type: "array", items: { type: "string" } },
  owned: { type: "boolean" },
  isbn: { type: ["string", "null"] },
  coverUrl: { type: ["string", "null"] },
  backCoverUrl: { type: ["string", "null"], description: "Optional back cover image URL" },
  backText: { type: "string", description: "Back cover blurb / Hintertext" },
  spineColor: { type: ["string", "null"], description: "CSS color for the spine" },
  rating: { type: ["integer", "null"], minimum: 1, maximum: 5 },
  thoughts: { type: "string", description: "Short thoughts (optional)" },
};

const TOOLS = [
  { name: "list_books", description: "List books, optionally filtered by status.", inputSchema: { type: "object", properties: { status: { type: "string", enum: STATUSES } } } },
  { name: "get_book", description: "Get one book by id.", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
  { name: "add_book", description: "Add a book.", inputSchema: { type: "object", properties: { id: { type: "string" }, ...bookProps }, required: ["title", "author"] } },
  { name: "update_book", description: "Update fields of a book. Pass only the fields to change.", inputSchema: { type: "object", properties: { id: { type: "string" }, ...bookProps, quotes: { type: "array", maxItems: 3, items: { type: "object", properties: { text: { type: "string" }, page: { type: ["integer", "null"] } }, required: ["text"] } } }, required: ["id"] } },
  { name: "add_quote", description: "Add a favourite quote to a book (max 3 per book).", inputSchema: { type: "object", properties: { id: { type: "string" }, text: { type: "string" }, page: { type: ["integer", "null"] } }, required: ["id", "text"] } },
  { name: "delete_book", description: "Delete a book by id.", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
  { name: "get_reading_stats", description: "Counts per status, pages read and books finished per year.", inputSchema: { type: "object", properties: {} } },
];

const TOOL_NAMES = new Set(TOOLS.map((t) => t.name));

type Args = Record<string, unknown>;
class ToolError extends Error {}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseId(v: unknown): string | number | null | undefined | false {
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (typeof v === "string" && v.length > 0 && v.length <= 128) return v;
  if (typeof v === "number" && Number.isInteger(v) && Number.isSafeInteger(v)) return v;
  return false;
}

type Rpc = { jsonrpc: "2.0"; id?: string | number | null; method: string; params?: Args };

function parseRpc(raw: unknown): Rpc | null {
  if (!isPlainObject(raw)) return null;
  if (raw.jsonrpc !== "2.0") return null;
  if (typeof raw.method !== "string" || raw.method.length === 0 || raw.method.length > 64) return null;
  if (raw.params !== undefined && !isPlainObject(raw.params)) return null;
  const id = parseId(raw.id);
  if (id === false) return null;
  return { jsonrpc: "2.0", id, method: raw.method, params: raw.params };
}

function requireId(a: Args): string {
  if (typeof a.id !== "string" || !a.id.trim()) throw new ToolError("id required");
  const id = slugify(a.id);
  if (!id) throw new ToolError("invalid id");
  return id;
}

async function callTool(name: string, a: Args): Promise<unknown> {
  if (!TOOL_NAMES.has(name)) throw new ToolError("unknown tool: " + name);
  switch (name) {
    case "list_books": {
      if (a.status !== undefined && !STATUSES.includes(a.status as Status)) throw new ToolError("invalid status");
      const b = await readBooks();
      return a.status ? b.filter((x) => x.status === a.status) : b;
    }
    case "get_book": {
      const id = requireId(a);
      const b = (await readBooks()).find((x) => x.id === id);
      if (!b) throw new ToolError("book not found");
      return b;
    }
    case "add_book": {
      let f: ReturnType<typeof sanitizeBookPatch>;
      try {
        f = await persistBookCoverFields(sanitizeBookPatch(a));
      } catch (e) {
        throw new ToolError(e instanceof Error ? e.message : "invalid book fields");
      }
      if (!f.title || !f.author) throw new ToolError("title and author required");
      return mutate((books) => {
        if (books.length >= LIMITS.maxBooks) throw new ToolError("library is full");
        let id = newId(typeof a.id === "string" && a.id.trim() ? a.id : f.title!);
        while (books.some((x) => x.id === id)) id += "-2";
        const book: Book = {
          id,
          title: f.title!,
          author: f.author!,
          status: f.status ?? "reading_list",
          finishedAt: f.finishedAt ?? null,
          pages: f.pages ?? null,
          language: f.language ?? null,
          themes: f.themes ?? [],
          owned: f.owned ?? false,
          isbn: f.isbn ?? null,
          coverUrl: f.coverUrl ?? null,
          backCoverUrl: f.backCoverUrl ?? null,
          backText: f.backText ?? "",
          spineColor: f.spineColor ?? null,
          rating: f.rating ?? null,
          thoughts: f.thoughts ?? "",
          quotes: f.quotes ?? [],
          addedAt: new Date().toISOString().slice(0, 10),
        };
        books.push(book);
        return book;
      });
    }
    case "update_book": {
      const id = requireId(a);
      let f: ReturnType<typeof sanitizeBookPatch>;
      try {
        f = await persistBookCoverFields(sanitizeBookPatch(a));
      } catch (e) {
        throw new ToolError(e instanceof Error ? e.message : "invalid book fields");
      }
      return mutate((books) => {
        const b = books.find((x) => x.id === id);
        if (!b) throw new ToolError("book not found");
        Object.assign(b, f);
        if (b.status === "read" && !b.finishedAt) b.finishedAt = new Date().toISOString().slice(0, 10);
        return b;
      });
    }
    case "add_quote": {
      const id = requireId(a);
      if (typeof a.text !== "string" || !a.text.trim()) throw new ToolError("text required");
      return mutate((books) => {
        const b = books.find((x) => x.id === id);
        if (!b) throw new ToolError("book not found");
        if (b.quotes.length >= LIMITS.maxQuotes) throw new ToolError("this book already has 3 quotes (max). Remove one with update_book first.");
        const patched = sanitizeBookPatch({ quotes: [...b.quotes, { text: a.text, page: a.page ?? null }] });
        b.quotes = patched.quotes ?? b.quotes;
        return b;
      });
    }
    case "delete_book": {
      const id = requireId(a);
      return mutate((books) => {
        const i = books.findIndex((x) => x.id === id);
        if (i < 0) throw new ToolError("book not found");
        return { deleted: books.splice(i, 1)[0].id };
      });
    }
    case "get_reading_stats": {
      const b = await readBooks();
      const read = b.filter((x) => x.status === "read");
      const perYear: Record<string, number> = {};
      for (const x of read) if (x.finishedAt) perYear[x.finishedAt.slice(0, 4)] = (perYear[x.finishedAt.slice(0, 4)] ?? 0) + 1;
      return {
        total: b.length,
        read: read.length,
        reading: b.filter((x) => x.status === "reading").length,
        readingList: b.filter((x) => x.status === "reading_list").length,
        pagesRead: read.reduce((s, x) => s + (x.pages ?? 0), 0),
        finishedPerYear: perYear,
      };
    }
  }
  throw new ToolError("unknown tool: " + name);
}

async function handle(msg: Rpc) {
  const id = msg.id ?? null;
  const ok = (result: unknown) => ({ jsonrpc: "2.0" as const, id, result });
  const err = (code: number, message: string) => ({ jsonrpc: "2.0" as const, id, error: { code, message } });
  if (msg.id === undefined) return null;
  if (!ALLOWED_METHODS.has(msg.method)) return err(-32601, "Method not found");
  switch (msg.method) {
    case "initialize": {
      const pv = msg.params?.protocolVersion;
      const protocolVersion = typeof pv === "string" && pv.length > 0 && pv.length <= 32 ? pv : PROTOCOL;
      return ok({ protocolVersion, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER, instructions: "Manage the openshelf reading library." });
    }
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: TOOLS });
    case "tools/call": {
      const name = msg.params?.name;
      const args = msg.params?.arguments;
      if (typeof name !== "string" || !TOOL_NAMES.has(name)) return err(-32602, "Unknown tool");
      if (args !== undefined && !isPlainObject(args)) return err(-32602, "arguments must be an object");
      try {
        const data = await callTool(name, args ?? {});
        if (MUTATING.has(name)) revalidatePath("/");
        return ok({ content: [{ type: "text", text: JSON.stringify(data, null, 2) }], structuredContent: Array.isArray(data) ? { items: data } : data, isError: false });
      } catch (e) {
        if (e instanceof ToolError) return ok({ content: [{ type: "text", text: e.message }], isError: true });
        return err(-32603, "Internal error");
      }
    }
  }
  return err(-32601, "Method not found");
}

const unauth = () => NextResponse.json({ error: "unauthorized" }, { status: 401, headers: { "WWW-Authenticate": "Bearer" } });

function presentedBearer(req: NextRequest): boolean {
  const header = req.headers.get("authorization");
  return Boolean(header?.startsWith("Bearer "));
}

function gate(req: NextRequest): NextResponse | null {
  if (!presentedBearer(req)) return unauth();
  const key = authFailBucket(req.headers);
  const blocked = rateLimitReached(key, AUTH_FAIL_LIMIT);
  if (!blocked.ok) {
    return NextResponse.json({ error: "unauthorized" }, { status: 429, headers: { "Retry-After": String(blocked.retryAfterSec), "WWW-Authenticate": "Bearer" } });
  }
  if (verifyBearer(req)) return null;
  rateLimit(key, AUTH_FAIL_LIMIT, authFailWindowMs());
  return unauth();
}

export async function GET(req: NextRequest) {
  const denied = gate(req);
  if (denied) return denied;
  return NextResponse.json({ ...SERVER, protocolVersion: PROTOCOL, transport: "streamable-http (POST JSON-RPC)", tools: TOOLS.map((t) => t.name) });
}

export async function POST(req: NextRequest) {
  const denied = gate(req);
  if (denied) return denied;
  const capped = await readLimitedBody(req, JSON_LIMIT);
  if (capped instanceof NextResponse) return capped;

  let raw: unknown;
  try {
    raw = JSON.parse(capped.toString("utf8"));
  } catch {
    return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400 });
  }

  try {
    if (Array.isArray(raw)) {
      if (raw.length === 0 || raw.length > MAX_BATCH) {
        return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } }, { status: 400 });
      }
      const parsed = raw.map(parseRpc);
      if (parsed.some((m) => m === null)) {
        return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } }, { status: 400 });
      }
      const out = (await Promise.all(parsed.map((m) => handle(m!)))).filter(Boolean);
      return out.length ? NextResponse.json(out) : new NextResponse(null, { status: 202 });
    }
    const msg = parseRpc(raw);
    if (!msg) {
      return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } }, { status: 400 });
    }
    const out = await handle(msg);
    return out ? NextResponse.json(out) : new NextResponse(null, { status: 202 });
  } catch {
    return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32603, message: "Internal error" } }, { status: 500 });
  }
}

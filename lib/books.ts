import { promises as fs } from "fs";
import { randomUUID } from "crypto";
import { clampStr, isoDateOrNull, sanitizeHexColor, sanitizeHttpUrl } from "@/lib/safe";
import { assertInside, dataDir, ensureDataDir, jsonPath } from "@/lib/paths";

export type Status = "read" | "reading" | "reading_list";
export interface Quote { text: string; page?: number | null }
export interface Book {
  id: string;
  title: string;
  author: string;
  status: Status;
  finishedAt: string | null;
  pages: number | null;
  language: string | null;
  themes: string[];
  owned: boolean;
  isbn: string | null;
  coverUrl: string | null;
  backCoverUrl: string | null;
  backText: string;
  spineColor: string | null;
  rating: number | null;
  thoughts: string;
  quotes: Quote[];
  addedAt: string;
}

export const STATUSES: Status[] = ["read", "reading", "reading_list"];
export const STATUS_LABEL: Record<Status, string> = { read: "Read", reading: "Reading", reading_list: "Reading List" };

export const LIMITS = {
  title: 200,
  author: 120,
  language: 40,
  isbn: 32,
  thoughts: 8000,
  backText: 4000,
  quote: 1000,
  theme: 40,
  maxThemes: 12,
  maxQuotes: 3,
  maxBooks: 500,
  maxJsonBytes: 1_500_000,
} as const;

let queue: Promise<unknown> = Promise.resolve();

function intOrNull(raw: unknown, min: number, max: number): number | null {
  if (raw === "" || raw == null) return null;
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n)) return null;
  const i = n | 0;
  if (i < min || i > max) return null;
  return i;
}

function sanitizeQuotes(raw: unknown): Quote[] {
  if (!Array.isArray(raw)) return [];
  const out: Quote[] = [];
  for (const q of raw) {
    if (!q || typeof q !== "object") continue;
    const rec = q as Record<string, unknown>;
    const text = clampStr(rec.text, LIMITS.quote);
    if (!text) continue;
    const page = intOrNull(rec.page, 1, 100_000);
    out.push({ text, page });
    if (out.length >= LIMITS.maxQuotes) break;
  }
  return out;
}

function sanitizeThemes(raw: unknown): string[] {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(",")
      : [];
  const out: string[] = [];
  for (const t of list) {
    const s = clampStr(t, LIMITS.theme);
    if (s && !out.includes(s)) out.push(s);
    if (out.length >= LIMITS.maxThemes) break;
  }
  return out;
}

export function normalize(raw: Partial<Book> | Record<string, unknown>): Book {
  const status = STATUSES.includes(raw.status as Status) ? (raw.status as Status) : "reading_list";
  const rating = intOrNull(raw.rating, 1, 5);
  return {
    id: typeof raw.id === "string" ? slugify(raw.id) : "",
    title: clampStr(raw.title, LIMITS.title),
    author: clampStr(raw.author, LIMITS.author),
    status,
    finishedAt: isoDateOrNull(raw.finishedAt),
    pages: intOrNull(raw.pages, 1, 50_000),
    language: clampStr(raw.language, LIMITS.language) || null,
    themes: sanitizeThemes(raw.themes),
    owned: Boolean(raw.owned),
    isbn: clampStr(raw.isbn, LIMITS.isbn) || null,
    coverUrl: sanitizeHttpUrl(raw.coverUrl),
    backCoverUrl: sanitizeHttpUrl(raw.backCoverUrl),
    backText: clampStr(raw.backText, LIMITS.backText),
    spineColor: sanitizeHexColor(raw.spineColor),
    rating,
    thoughts: clampStr(raw.thoughts, LIMITS.thoughts),
    quotes: sanitizeQuotes(raw.quotes),
    addedAt: isoDateOrNull(raw.addedAt) ?? new Date().toISOString().slice(0, 10),
  };
}

/** Partial update from admin/MCP — only copies keys that were actually sent. */
export function sanitizeBookPatch(raw: Record<string, unknown>): Partial<Book> {
  const out: Partial<Book> = {};
  if ("title" in raw) out.title = clampStr(raw.title, LIMITS.title);
  if ("author" in raw) out.author = clampStr(raw.author, LIMITS.author);
  if ("status" in raw) {
    if (STATUSES.includes(raw.status as Status)) out.status = raw.status as Status;
    else throw new Error("invalid status");
  }
  if ("finishedAt" in raw) out.finishedAt = isoDateOrNull(raw.finishedAt);
  if ("pages" in raw) out.pages = intOrNull(raw.pages, 1, 50_000);
  if ("language" in raw) out.language = clampStr(raw.language, LIMITS.language) || null;
  if ("themes" in raw) out.themes = sanitizeThemes(raw.themes);
  if ("owned" in raw) out.owned = Boolean(raw.owned);
  if ("isbn" in raw) out.isbn = clampStr(raw.isbn, LIMITS.isbn) || null;
  if ("coverUrl" in raw) out.coverUrl = sanitizeHttpUrl(raw.coverUrl);
  if ("backCoverUrl" in raw) out.backCoverUrl = sanitizeHttpUrl(raw.backCoverUrl);
  if ("backText" in raw) out.backText = clampStr(raw.backText, LIMITS.backText);
  if ("spineColor" in raw) out.spineColor = sanitizeHexColor(raw.spineColor);
  if ("rating" in raw) out.rating = intOrNull(raw.rating, 1, 5);
  if ("thoughts" in raw) out.thoughts = clampStr(raw.thoughts, LIMITS.thoughts);
  if ("quotes" in raw) out.quotes = sanitizeQuotes(raw.quotes);
  return out;
}

export async function readBooks(): Promise<Book[]> {
  await ensureDataDir();
  const data = JSON.parse(await fs.readFile(jsonPath("books.json"), "utf8")) as Partial<Book>[];
  if (!Array.isArray(data)) return [];
  return data.slice(0, LIMITS.maxBooks).map(normalize);
}

async function writeBooks(books: Book[]) {
  if (books.length > LIMITS.maxBooks) {
    throw new Error("too many books");
  }
  const payload = JSON.stringify(books, null, 2) + "\n";
  if (Buffer.byteLength(payload, "utf8") > LIMITS.maxJsonBytes) {
    throw new Error("library payload too large");
  }
  await ensureDataDir();
  const file = jsonPath("books.json");
  const tmp = assertInside(dataDir(), file + "." + process.pid + "." + Date.now() + ".tmp");
  await fs.writeFile(tmp, payload, "utf8");
  await fs.rename(tmp, file);
}

/** Serialized read-modify-write so concurrent API/MCP calls never clobber each other. */
export function mutate<T>(fn: (books: Book[]) => T | Promise<T>): Promise<T> {
  const run = queue.then(async () => {
    const books = await readBooks();
    const out = await fn(books);
    await writeBooks(books);
    return out;
  });
  queue = run.catch(() => undefined);
  return run;
}

export function slugify(s: string) {
  return s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/ß/g, "ss")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
}

export function newId(from: string) {
  return slugify(from) || randomUUID().slice(0, 8);
}

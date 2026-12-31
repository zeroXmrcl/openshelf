import type { Book, Status } from "@/lib/books";
import { STATUSES } from "@/lib/books";
import {
  absolutePublicCoverUrl,
  allowedLocalCoverPath,
  localizeCoverForPublic,
  publicBooksHost,
  publicBooksOrigin,
} from "@/lib/cover-store";
import { sanitizeHttpUrl } from "@/lib/safe";

/** Canonical public origin of this site (PUBLIC_ORIGIN, default http://localhost:3000). */
export { publicBooksOrigin, publicBooksHost };

/**
 * Explicit allowlist for GET /api/public/books.
 * Fields are copied by name; a full book record is never returned.
 */
export const PUBLIC_BOOK_FIELDS = [
  "id",
  "title",
  "author",
  "status",
  "finishedAt",
  "pages",
  "language",
  "themes",
  "coverUrl",
  "spineColor",
  "rating",
  "originalOrder",
] as const;

export type PublicBookField = (typeof PUBLIC_BOOK_FIELDS)[number];

export interface PublicBook {
  id: string;
  title: string;
  author: string;
  status: Status;
  finishedAt: string | null;
  pages: number | null;
  language: string | null;
  themes: string[];
  coverUrl: string | null;
  spineColor: string | null;
  rating: number | null;
  originalOrder: number;
}

export interface PublicBooksResponse {
  books: PublicBook[];
}

const BOOK_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function isPublicBookId(id: string): boolean {
  return id.length > 0 && id.length <= 60 && BOOK_ID.test(id);
}

function hostnameOf(url: URL): string {
  return url.hostname.replace(/\.$/, "").toLowerCase();
}

export function isCanonicalCoverHost(hostname: string): boolean {
  return hostname.replace(/\.$/, "").toLowerCase() === publicBooksHost();
}

/** Same-origin proxy path used when a stored cover is hosted off this site. */
export function publicCoverProxyPath(id: string): string {
  return "/api/public/covers/" + encodeURIComponent(id);
}

/**
 * Rewrite a stored cover URL so clients can download it from this site.
 * Only allowlisted local cover paths are emitted. Off-host covers are resolved
 * separately after they have been cached on disk.
 */
export function toPublicCoverUrl(book: Pick<Book, "id" | "coverUrl">): string | null {
  const raw = sanitizeHttpUrl(book.coverUrl);
  if (!raw) return null;

  const local = allowedLocalCoverPath(raw);
  if (local) return absolutePublicCoverUrl(local);

  if (raw.startsWith("/")) return null;

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  if (isCanonicalCoverHost(hostnameOf(parsed))) return null;

  if (!isPublicBookId(book.id)) return null;
  return publicBooksOrigin() + publicCoverProxyPath(book.id);
}

/** Copy allowlisted public fields only. originalOrder is the 0-based library index. */
export async function toPublicBook(book: Book, originalOrder: number): Promise<PublicBook> {
  const status = STATUSES.includes(book.status) ? book.status : "reading_list";
  const localCover = await localizeCoverForPublic(book);
  const picked: PublicBook = {
    id: book.id,
    title: book.title,
    author: book.author,
    status,
    finishedAt: book.finishedAt,
    pages: book.pages,
    language: book.language,
    themes: Array.isArray(book.themes) ? [...book.themes] : [],
    coverUrl: localCover ? absolutePublicCoverUrl(localCover) : null,
    spineColor: book.spineColor,
    rating: book.rating,
    originalOrder,
  };
  return {
    id: picked.id,
    title: picked.title,
    author: picked.author,
    status: picked.status,
    finishedAt: picked.finishedAt,
    pages: picked.pages,
    language: picked.language,
    themes: picked.themes,
    coverUrl: picked.coverUrl,
    spineColor: picked.spineColor,
    rating: picked.rating,
    originalOrder: picked.originalOrder,
  };
}

export async function toPublicBooks(books: Book[]): Promise<PublicBooksResponse> {
  const out: PublicBook[] = [];
  for (let i = 0; i < books.length; i++) {
    out.push(await toPublicBook(books[i], i));
  }
  return { books: out };
}

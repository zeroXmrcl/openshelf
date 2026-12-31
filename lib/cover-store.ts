import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { Book } from "@/lib/books";
import { fetchExternalCover } from "@/lib/cover-net";
import { randomImageName } from "@/lib/image";
import { assertInside, dataDir, ensureDataDir, uploadsDir } from "@/lib/paths";
import { sanitizeHttpUrl } from "@/lib/safe";

const DEFAULT_PUBLIC_ORIGIN = "http://localhost:3000";

/**
 * Canonical public origin of this site, from PUBLIC_ORIGIN.
 * Falls back to http://localhost:3000 when PUBLIC_ORIGIN is unset or invalid.
 */
export function publicBooksOrigin(): string {
  const raw = process.env.PUBLIC_ORIGIN?.trim();
  if (raw) {
    try {
      const u = new URL(raw);
      if ((u.protocol === "http:" || u.protocol === "https:") && !u.username && !u.password) {
        return u.origin;
      }
    } catch {
      /* fall back to the local default */
    }
  }
  return DEFAULT_PUBLIC_ORIGIN;
}

export function publicBooksHost(): string {
  return new URL(publicBooksOrigin()).hostname.replace(/\.$/, "").toLowerCase();
}

function isCanonicalCoverHost(hostname: string): boolean {
  return hostname.replace(/\.$/, "").toLowerCase() === publicBooksHost();
}

const COVER_FILE = /^\/covers\/[a-z0-9][a-z0-9._-]*\.(jpg|jpeg|png|webp|gif|avif)$/i;
const UPLOAD_FILE = /^\/uploads\/[a-f0-9]{32}\.(jpg|png|webp|gif|avif)$/;
const UPLOAD_QUERY = /^\?v=[0-9]{1,16}$/;
const FAIL_TTL_MS = 15 * 60 * 1000;

type CacheEntry = {
  source: string;
  local: string | null;
  failedAt: number | null;
};

type CacheFile = Record<string, CacheEntry>;

const inflight = new Map<string, Promise<string | null>>();
let cacheQueue: Promise<unknown> = Promise.resolve();

function cachePath(): string {
  return path.join(dataDir(), "cover-cache.json");
}

function cacheKey(bookId: string, source: string): string {
  return createHash("sha256").update(bookId + "\0" + source).digest("hex");
}

export function allowedLocalCoverPath(raw: string): string | null {
  const sanitized = sanitizeHttpUrl(raw);
  if (!sanitized) return null;

  let pathAndQuery = sanitized;
  if (!sanitized.startsWith("/")) {
    try {
      const parsed = new URL(sanitized);
      if (!isCanonicalCoverHost(parsed.hostname)) return null;
      pathAndQuery = parsed.pathname + parsed.search;
    } catch {
      return null;
    }
  }

  const qIndex = pathAndQuery.indexOf("?");
  const pathname = qIndex === -1 ? pathAndQuery : pathAndQuery.slice(0, qIndex);
  const search = qIndex === -1 ? "" : pathAndQuery.slice(qIndex);
  if (COVER_FILE.test(pathname) && !search) return pathname;
  if (UPLOAD_FILE.test(pathname) && (!search || UPLOAD_QUERY.test(search))) {
    return pathname + search;
  }
  return null;
}

export function isExternalCoverUrl(raw: string | null): boolean {
  const sanitized = sanitizeHttpUrl(raw);
  if (!sanitized || sanitized.startsWith("/")) return false;
  try {
    const parsed = new URL(sanitized);
    return !isCanonicalCoverHost(parsed.hostname);
  } catch {
    return false;
  }
}

async function readCache(): Promise<CacheFile> {
  await ensureDataDir();
  try {
    const raw = JSON.parse(await fs.readFile(cachePath(), "utf8")) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    return raw as CacheFile;
  } catch {
    return {};
  }
}

async function writeCache(cache: CacheFile): Promise<void> {
  await ensureDataDir();
  const file = cachePath();
  const tmp = assertInside(dataDir(), file + "." + process.pid + "." + Date.now() + ".tmp");
  await fs.writeFile(tmp, JSON.stringify(cache, null, 2) + "\n", "utf8");
  await fs.rename(tmp, file);
}

function withCacheLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = cacheQueue.then(fn, fn);
  cacheQueue = run.catch(() => undefined);
  return run;
}

async function localFileExists(localPath: string): Promise<boolean> {
  const pathname = localPath.split("?", 1)[0];
  if (pathname.startsWith("/covers/")) {
    const file = pathname.slice("/covers/".length);
    try {
      await fs.access(path.join(process.cwd(), "public", "covers", file));
      return true;
    } catch {
      return false;
    }
  }
  if (pathname.startsWith("/uploads/")) {
    const file = pathname.slice("/uploads/".length);
    try {
      const dest = assertInside(uploadsDir(), path.join(uploadsDir(), file));
      await fs.access(dest);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

export async function saveCoverBytes(bytes: Buffer, ext: string): Promise<string> {
  await ensureDataDir();
  const filename = randomImageName(ext);
  const dest = assertInside(uploadsDir(), path.join(uploadsDir(), filename));
  await fs.writeFile(dest, bytes);
  return "/uploads/" + filename;
}

/** Persist a cover locally when a book is saved. Throws if an external cover cannot be stored. */
export async function persistCoverUrl(raw: string | null | undefined): Promise<string | null> {
  if (raw == null || raw === "") return null;
  const sanitized = sanitizeHttpUrl(raw);
  if (!sanitized) throw new Error("invalid cover url");

  const local = allowedLocalCoverPath(sanitized);
  if (local) return local;

  if (sanitized.startsWith("/")) throw new Error("cover path is not allowed");
  try {
    if (isCanonicalCoverHost(new URL(sanitized).hostname)) {
      throw new Error("cover path is not allowed");
    }
  } catch (e) {
    if (e instanceof Error && e.message === "cover path is not allowed") throw e;
  }

  const fetched = await fetchExternalCover(sanitized);
  return saveCoverBytes(fetched.bytes, fetched.ext);
}

export async function persistBookCoverFields<T extends { coverUrl?: string | null; backCoverUrl?: string | null }>(
  fields: T
): Promise<T> {
  const next = { ...fields };
  if ("coverUrl" in fields) next.coverUrl = await persistCoverUrl(fields.coverUrl);
  if ("backCoverUrl" in fields) next.backCoverUrl = await persistCoverUrl(fields.backCoverUrl);
  return next;
}

async function readCachedLocal(bookId: string, source: string): Promise<string | null | undefined> {
  const cache = await readCache();
  const entry = cache[cacheKey(bookId, source)];
  if (!entry || entry.source !== source) return undefined;
  if (entry.local && allowedLocalCoverPath(entry.local) && (await localFileExists(entry.local))) {
    return entry.local;
  }
  if (entry.failedAt && Date.now() - entry.failedAt < FAIL_TTL_MS) return null;
  return undefined;
}

async function writeCacheEntry(bookId: string, source: string, local: string | null): Promise<void> {
  await withCacheLock(async () => {
    const cache = await readCache();
    cache[cacheKey(bookId, source)] = {
      source,
      local,
      failedAt: local ? null : Date.now(),
    };
    await writeCache(cache);
  });
}

/**
 * Return a same-origin local path for a stored cover.
 * External covers are fetched at most once per source URL and then served from disk.
 */
export async function localizeCoverForPublic(book: Pick<Book, "id" | "coverUrl">): Promise<string | null> {
  const sanitized = sanitizeHttpUrl(book.coverUrl);
  if (!sanitized) return null;

  const local = allowedLocalCoverPath(sanitized);
  if (local) return local;

  if (!isExternalCoverUrl(sanitized)) return null;

  const cached = await readCachedLocal(book.id, sanitized);
  if (cached !== undefined) return cached;

  const key = cacheKey(book.id, sanitized);
  const pending = inflight.get(key);
  if (pending) return pending;

  const run = (async () => {
    try {
      const fetched = await fetchExternalCover(sanitized);
      const stored = await saveCoverBytes(fetched.bytes, fetched.ext);
      await writeCacheEntry(book.id, sanitized, stored);
      return stored;
    } catch {
      await writeCacheEntry(book.id, sanitized, null);
      return null;
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, run);
  return run;
}

export function absolutePublicCoverUrl(localPath: string): string {
  return publicBooksOrigin() + localPath;
}


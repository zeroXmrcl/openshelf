type Bucket = { count: number; resetAt: number };

const buckets = new Map<string, Bucket>();
const MAX_BUCKETS = 2000;

function prune(now: number) {
  for (const [k, v] of buckets) {
    if (v.resetAt <= now) buckets.delete(k);
  }
  while (buckets.size > MAX_BUCKETS) {
    const oldest = buckets.keys().next().value;
    if (oldest === undefined) break;
    buckets.delete(oldest);
  }
}

export const AUTH_FAIL_LIMIT = 30;

/** Production window is 15 minutes. Tests may shorten it with BOOKS_AUTH_FAIL_WINDOW_MS. */
export function authFailWindowMs(): number {
  const raw = process.env.BOOKS_AUTH_FAIL_WINDOW_MS?.trim() ?? "";
  if (/^[0-9]+$/.test(raw)) {
    const n = Number(raw);
    if (Number.isSafeInteger(n) && n >= 500) return n;
  }
  return 15 * 60 * 1000;
}

export function authFailBucket(headers: Headers): string {
  return "auth-fail:" + clientKey(headers);
}

/** In-memory fixed window. Fine for a single Node process. */
export function rateLimit(key: string, limit: number, windowMs: number): { ok: true } | { ok: false; retryAfterSec: number } {
  const now = Date.now();
  prune(now);
  const hit = buckets.get(key);
  if (!hit || hit.resetAt <= now) {
    buckets.delete(key);
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { ok: true };
  }
  if (hit.count >= limit) {
    return { ok: false, retryAfterSec: Math.max(1, Math.ceil((hit.resetAt - now) / 1000)) };
  }
  hit.count += 1;
  return { ok: true };
}

/** Read-only: true when this key is already at `limit`. Does not count a hit. */
export function rateLimitReached(key: string, limit: number): { ok: true } | { ok: false; retryAfterSec: number } {
  const now = Date.now();
  prune(now);
  const hit = buckets.get(key);
  if (!hit || hit.resetAt <= now) return { ok: true };
  if (hit.count >= limit) {
    return { ok: false, retryAfterSec: Math.max(1, Math.ceil((hit.resetAt - now) / 1000)) };
  }
  return { ok: true };
}

function firstHeaderValue(value: string | null): string {
  if (!value) return "";
  return value.split(",")[0]?.trim() ?? "";
}

/**
 * Client IP behind a reverse proxy: CF-Connecting-IP is the visitor.
 * Do not use the first X-Forwarded-For hop (spoofable). Fall back to
 * X-Real-IP, then the rightmost X-Forwarded-For entry (last proxy hop).
 */
export function clientKey(headers: Headers): string {
  const cf = firstHeaderValue(headers.get("cf-connecting-ip"));
  if (cf) return cf.slice(0, 128);

  const real = firstHeaderValue(headers.get("x-real-ip"));
  if (real) return real.slice(0, 128);

  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const parts = forwarded.split(",").map((s) => s.trim()).filter(Boolean);
    const last = parts[parts.length - 1];
    if (last) return last.slice(0, 128);
  }
  return "local";
}

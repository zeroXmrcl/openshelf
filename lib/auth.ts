import { createHash, createHmac, randomBytes, timingSafeEqual } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { AUTH_FAIL_LIMIT, authFailBucket, authFailWindowMs, rateLimit, rateLimitReached } from "@/lib/rate-limit";

export const ADMIN_COOKIE = "books_admin_session";
export const SESSION_TTL_SEC = 60 * 60 * 24 * 7;
const SESSION_VERSION = "v2";

const MIN_TOKEN_LENGTH = 16;
const WEAK_TOKENS = new Set([
  "change-me",
  "changeme",
  "changemeplease",
  "secret",
  "password",
  "token",
  "mcp_api_token",
  "your-token-here",
]);

function safeEq(a: string, b: string) {
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}

function isWeakToken(token: string): boolean {
  if (token.length < MIN_TOKEN_LENGTH) return true;
  return WEAK_TOKENS.has(token.toLowerCase());
}

/** Fail-closed: unset, empty, whitespace-only, short, or placeholder tokens are rejected. */
export function getConfiguredToken(): string | null {
  const t = process.env.MCP_API_TOKEN?.trim() ?? "";
  if (!t || isWeakToken(t)) return null;
  return t;
}

/** Signed session: version.exp.nonce.mac — expires and is unique per login. */
export function signSession(token: string): string {
  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_SEC;
  const nonce = randomBytes(16).toString("hex");
  const payload = SESSION_VERSION + "." + exp + "." + nonce;
  const mac = createHmac("sha256", token).update(payload).digest("hex");
  return payload + "." + mac;
}

export function verifySession(cookie: string, token: string): boolean {
  const parts = cookie.split(".");
  if (parts.length !== 4) return false;
  const [ver, expStr, nonce, mac] = parts;
  if (ver !== SESSION_VERSION) return false;
  if (!/^[0-9]{1,12}$/.test(expStr)) return false;
  const exp = Number(expStr);
  if (!Number.isSafeInteger(exp) || exp * 1000 < Date.now()) return false;
  if (!/^[0-9a-f]{32}$/.test(nonce)) return false;
  if (!/^[0-9a-f]{64}$/.test(mac)) return false;
  const payload = ver + "." + expStr + "." + nonce;
  const expected = createHmac("sha256", token).update(payload).digest("hex");
  return safeEq(mac, expected);
}

export function verifyToken(candidate: string): boolean {
  const token = getConfiguredToken();
  if (!token || !candidate) return false;
  return safeEq(candidate.trim(), token);
}

export function verifyBearer(req: NextRequest): boolean {
  const token = getConfiguredToken();
  if (!token) return false;
  const header = req.headers.get("authorization");
  if (!header || !header.startsWith("Bearer ")) return false;
  return safeEq(header.slice(7), token);
}

export function isAdminAuthed(req: NextRequest): boolean {
  if (verifyBearer(req)) return true;
  const token = getConfiguredToken();
  if (!token) return false;
  const cookie = req.cookies.get(ADMIN_COOKIE)?.value;
  if (!cookie) return false;
  return verifySession(cookie, token);
}

export function sessionCookieOptions(req: NextRequest) {
  const proto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim()
    ?? req.nextUrl.protocol.replace(":", "");
  const secure = process.env.NODE_ENV === "production" || proto === "https";
  return {
    httpOnly: true as const,
    sameSite: "lax" as const,
    path: "/",
    maxAge: SESSION_TTL_SEC,
    secure,
  };
}

function configuredPublicOrigin(): string | null {
  const raw = process.env.PUBLIC_ORIGIN?.trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return u.origin;
  } catch {
    return null;
  }
}

/** Local-dev fallback only when PUBLIC_ORIGIN is unset. */
function localDevOrigin(req: NextRequest): string | null {
  const xfHost = req.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const host = xfHost || req.headers.get("host")?.trim();
  if (!host) return null;
  const proto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim()
    || req.nextUrl.protocol.replace(":", "")
    || "http";
  try {
    return new URL(proto + "://" + host).origin;
  } catch {
    return null;
  }
}

function expectedOrigin(req: NextRequest): string | null {
  return configuredPublicOrigin() ?? localDevOrigin(req);
}

/**
 * CSRF for cookie-authenticated mutations.
 * Allow only Sec-Fetch-Site: same-origin. Do not allow "none".
 * When the header is missing, Origin must exactly match PUBLIC_ORIGIN
 * (or Host / X-Forwarded-Host in local dev when PUBLIC_ORIGIN is unset).
 * Bearer requests skip this (Authorization is not sent cross-site by browsers).
 */
export function csrfReject(req: NextRequest): NextResponse | null {
  return csrfRejectInternal(req, true);
}

/** Same-origin CSRF check that ignores the Authorization header. */
export function csrfRejectSameOrigin(req: NextRequest): NextResponse | null {
  return csrfRejectInternal(req, false);
}

function csrfRejectInternal(req: NextRequest, allowBearer: boolean): NextResponse | null {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return null;
  if (allowBearer && verifyBearer(req)) return null;

  const forbidden = NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const site = req.headers.get("sec-fetch-site");
  if (site === "same-origin") return null;
  if (site) return forbidden;

  const origin = req.headers.get("origin");
  if (!origin || origin === "null") return forbidden;
  const expected = expectedOrigin(req);
  if (!expected) return forbidden;
  try {
    if (new URL(origin).origin !== expected) return forbidden;
  } catch {
    return forbidden;
  }
  return null;
}

/** True when the request presents a Bearer token or admin session cookie. */
export function presentedAdminCredentials(req: NextRequest): boolean {
  const header = req.headers.get("authorization");
  if (header?.startsWith("Bearer ")) return true;
  return Boolean(req.cookies.get(ADMIN_COOKIE)?.value);
}

function adminAuthLimitedResponse(retryAfterSec: number): NextResponse {
  return NextResponse.json(
    { error: "Too many attempts. Try again later." },
    { status: 429, headers: { "Retry-After": String(retryAfterSec), "Cache-Control": "no-store" } }
  );
}

/** 429 when credentials are present and the shared IP failure bucket is full. Does not verify credentials. */
export function rejectIfAdminAuthLimited(req: NextRequest): NextResponse | null {
  if (!presentedAdminCredentials(req)) return null;
  const blocked = rateLimitReached(authFailBucket(req.headers), AUTH_FAIL_LIMIT);
  if (blocked.ok) return null;
  return adminAuthLimitedResponse(blocked.retryAfterSec);
}

export function recordAdminAuthFailure(req: NextRequest): void {
  rateLimit(authFailBucket(req.headers), AUTH_FAIL_LIMIT, authFailWindowMs());
}

export function requireAdmin(req: NextRequest): NextResponse | null {
  if (!presentedAdminCredentials(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const limited = rejectIfAdminAuthLimited(req);
  if (limited) return limited;
  if (!isAdminAuthed(req)) {
    recordAdminAuthFailure(req);
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return csrfReject(req);
}

export async function readLimitedBody(req: NextRequest, maxBytes: number): Promise<Buffer | NextResponse> {
  const raw = req.headers.get("content-length");
  if (raw) {
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) {
      return NextResponse.json({ error: "Invalid request" }, { status: 400 });
    }
    if (n > maxBytes) {
      return NextResponse.json({ error: "Payload too large" }, { status: 413 });
    }
  }
  if (!req.body) return Buffer.alloc(0);
  const reader = req.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      try { await reader.cancel(); } catch { /* ignore */ }
      return NextResponse.json({ error: "Payload too large" }, { status: 413 });
    }
    chunks.push(Buffer.from(value));
  }
  return chunks.length ? Buffer.concat(chunks) : Buffer.alloc(0);
}

export async function readJsonCapped(req: NextRequest, maxBytes: number): Promise<{ ok: true; value: unknown } | { ok: false; response: NextResponse }> {
  const body = await readLimitedBody(req, maxBytes);
  if (body instanceof NextResponse) return { ok: false, response: body };
  if (!body.length) return { ok: false, response: NextResponse.json({ error: "Invalid JSON body" }, { status: 400 }) };
  try {
    return { ok: true, value: JSON.parse(body.toString("utf8")) };
  } catch {
    return { ok: false, response: NextResponse.json({ error: "Invalid JSON body" }, { status: 400 }) };
  }
}

export async function readFormCapped(req: NextRequest, maxBytes: number): Promise<{ ok: true; form: FormData } | { ok: false; response: NextResponse }> {
  const body = await readLimitedBody(req, maxBytes);
  if (body instanceof NextResponse) return { ok: false, response: body };
  try {
    const init: RequestInit & { duplex: "half" } = {
      method: req.method,
      headers: req.headers,
      duplex: "half",
    };
    if (body.length) init.body = new Uint8Array(body);
    const form = await new Request(req.url, init).formData();
    return { ok: true, form };
  } catch {
    return { ok: false, response: NextResponse.json({ error: "Invalid multipart body" }, { status: 400 }) };
  }
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

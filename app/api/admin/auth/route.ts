import { NextRequest, NextResponse } from "next/server";
import {
  ADMIN_COOKIE,
  csrfRejectSameOrigin,
  getConfiguredToken,
  isAdminAuthed,
  isPlainObject,
  presentedAdminCredentials,
  readJsonCapped,
  recordAdminAuthFailure,
  rejectIfAdminAuthLimited,
  sessionCookieOptions,
  signSession,
  verifyToken,
} from "@/lib/auth";
import { clientKey, rateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const tokenConfigured = Boolean(getConfiguredToken());
  const headers = { "Cache-Control": "no-store" };
  if (!presentedAdminCredentials(req)) {
    return NextResponse.json({ authenticated: false, tokenConfigured }, { headers });
  }
  const limited = rejectIfAdminAuthLimited(req);
  if (limited) return limited;
  const authenticated = isAdminAuthed(req);
  if (!authenticated) recordAdminAuthFailure(req);
  return NextResponse.json({ authenticated, tokenConfigured }, { headers });
}

export async function POST(req: NextRequest) {
  const csrf = csrfRejectSameOrigin(req);
  if (csrf) return csrf;

  const configured = getConfiguredToken();
  if (!configured) {
    return NextResponse.json(
      { error: "Admin is disabled until a strong MCP_API_TOKEN is configured." },
      { status: 503 }
    );
  }

  const limited = rateLimit("login:" + clientKey(req.headers), 8, 15 * 60 * 1000);
  if (!limited.ok) {
    return NextResponse.json(
      { error: "Too many attempts. Try again later." },
      { status: 429, headers: { "Retry-After": String(limited.retryAfterSec) } }
    );
  }

  const parsed = await readJsonCapped(req, 8_192);
  if (!parsed.ok) return parsed.response;
  if (!isPlainObject(parsed.value) || typeof parsed.value.token !== "string" || !verifyToken(parsed.value.token)) {
    return NextResponse.json({ error: "Invalid token" }, { status: 401 });
  }
  const res = NextResponse.json({ authenticated: true });
  res.cookies.set(ADMIN_COOKIE, signSession(configured), sessionCookieOptions(req));
  return res;
}

export async function DELETE(req: NextRequest) {
  const csrf = csrfRejectSameOrigin(req);
  if (csrf) return csrf;
  const res = NextResponse.json({ authenticated: false });
  res.cookies.set(ADMIN_COOKIE, "", { ...sessionCookieOptions(req), maxAge: 0 });
  return res;
}

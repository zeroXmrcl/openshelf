/** Client- and server-safe URL, color, and string sanitizers. */

const UNSAFE_SCHEME = /^(javascript|data|vbscript|file|blob|about|smb|ftp):/i;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;
const HEX_COLOR = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

export function clampStr(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.replace(CONTROL_CHARS, "").trim().slice(0, max);
}

export function isHexColor(value: string | null | undefined): value is string {
  return typeof value === "string" && HEX_COLOR.test(value);
}

export function sanitizeHexColor(value: unknown, fallback: string | null = null): string | null {
  if (typeof value !== "string") return fallback;
  const t = value.trim();
  return HEX_COLOR.test(t) ? t.toLowerCase() : fallback;
}

/**
 * Allow http(s) absolute URLs and same-origin relative paths (`/...`).
 * Rejects javascript:/data:/vbscript: and protocol-relative `//...`.
 */
export function sanitizeHttpUrl(raw: unknown, allowRelative = true): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  CONTROL_CHARS.lastIndex = 0;
  if (!s || s.length > 2048 || CONTROL_CHARS.test(s) || UNSAFE_SCHEME.test(s)) return null;

  if (allowRelative && s.startsWith("/") && !s.startsWith("//")) {
    if (s.includes("\\") || s.includes("..")) return null;
    const pathOnly = s.split(/[?#]/, 1)[0];
    if (/["'<>`]/.test(pathOnly)) return null;
    return s;
  }

  try {
    const u = new URL(s);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (u.username || u.password) return null;
    return u.toString();
  } catch {
    return null;
  }
}

/** href for <a> — http(s) or relative `/...` only. */
export function sanitizeHref(raw: unknown): string | null {
  return sanitizeHttpUrl(raw, true);
}

/** CSS `url(...)` value with JSON-quoted argument so quotes cannot break out. */
export function cssSafeUrl(raw: unknown): string | null {
  const u = sanitizeHttpUrl(raw, true);
  if (!u) return null;
  return "url(" + JSON.stringify(u) + ")";
}

export function isoDateOrNull(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const t = raw.trim();
  if (!t) return null;
  return /^\d{4}-\d{2}-\d{2}$/.test(t) ? t : null;
}

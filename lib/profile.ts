import { promises as fs } from "fs";
import { clampStr, sanitizeHttpUrl } from "@/lib/safe";
import { assertInside, dataDir, ensureDataDir, jsonPath } from "@/lib/paths";

export interface SocialLink {
  label: string;
  href: string;
}

export interface Profile {
  displayName: string;
  bio: string;
  avatarUrl: string;
  bannerUrl: string | null;
  socials: SocialLink[];
}

const DEFAULT_PROFILE: Profile = {
  displayName: "Example Library",
  bio: "Sample shelf with public-domain books. Replace this profile with your own.",
  avatarUrl: "/example-avatar.png",
  bannerUrl: null,
  socials: [],
};

const MAX_JSON_BYTES = 64_000;
let queue: Promise<unknown> = Promise.resolve();

function sanitizeSocials(raw: unknown, fallback: SocialLink[]): SocialLink[] {
  if (!Array.isArray(raw)) return fallback;
  const out: SocialLink[] = [];
  for (const s of raw) {
    if (!s || typeof s !== "object") continue;
    const rec = s as Record<string, unknown>;
    const label = clampStr(rec.label, 40);
    const href = sanitizeHttpUrl(rec.href);
    if (!label || !href) continue;
    out.push({ label, href });
    if (out.length >= 12) break;
  }
  return out;
}

export function sanitizeProfile(raw: Partial<Profile>, current: Profile): Profile {
  return {
    displayName: typeof raw.displayName === "string" && raw.displayName.trim()
      ? clampStr(raw.displayName, 80) || current.displayName
      : current.displayName,
    bio: typeof raw.bio === "string" ? clampStr(raw.bio, 500) : current.bio,
    avatarUrl: sanitizeHttpUrl(raw.avatarUrl) ?? current.avatarUrl,
    bannerUrl: "bannerUrl" in raw
      ? (raw.bannerUrl == null || raw.bannerUrl === "" ? null : sanitizeHttpUrl(raw.bannerUrl))
      : current.bannerUrl,
    socials: "socials" in raw ? sanitizeSocials(raw.socials, current.socials) : current.socials,
  };
}

export async function readProfile(): Promise<Profile> {
  try {
    await ensureDataDir();
    const raw = JSON.parse(await fs.readFile(jsonPath("profile.json"), "utf8")) as Partial<Profile>;
    return sanitizeProfile(raw, DEFAULT_PROFILE);
  } catch {
    return DEFAULT_PROFILE;
  }
}

export function writeProfile(next: Profile): Promise<Profile> {
  const run = queue.then(async () => {
    const payload = JSON.stringify(next, null, 2) + "\n";
    if (Buffer.byteLength(payload, "utf8") > MAX_JSON_BYTES) {
      throw new Error("profile payload too large");
    }
    await ensureDataDir();
    const file = jsonPath("profile.json");
    const tmp = assertInside(dataDir(), file + "." + process.pid + "." + Date.now() + ".tmp");
    await fs.writeFile(tmp, payload, "utf8");
    await fs.rename(tmp, file);
    return next;
  });
  queue = run.catch(() => undefined);
  return run;
}

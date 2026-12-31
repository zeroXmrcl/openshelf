import { NextRequest, NextResponse } from "next/server";
import { promises as fs } from "fs";
import path from "path";
import { readFormCapped, requireAdmin } from "@/lib/auth";
import { MAX_IMAGE_BYTES, randomImageName, sniffImage } from "@/lib/image";
import { assertInside, ensureDataDir, uploadsDir } from "@/lib/paths";
import { readProfile, writeProfile } from "@/lib/profile";
import { revalidatePath } from "next/cache";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const TARGETS = new Set(["cover", "back-cover", "avatar", "banner"]);

export async function POST(req: NextRequest) {
  const denied = requireAdmin(req);
  if (denied) return denied;
  const parsed = await readFormCapped(req, MAX_IMAGE_BYTES + 64 * 1024);
  if (!parsed.ok) return parsed.response;
  const form = parsed.form;
  const file = form.get("file");
  const target = String(form.get("target") ?? "cover");

  if (!(file instanceof File)) {
    return NextResponse.json({ error: "Missing file" }, { status: 400 });
  }
  if (!TARGETS.has(target)) {
    return NextResponse.json({ error: "Invalid upload target" }, { status: 400 });
  }
  if (file.size > MAX_IMAGE_BYTES) {
    return NextResponse.json({ error: "Image too large (max 8 MB)" }, { status: 400 });
  }

  const bytes = Buffer.from(await file.arrayBuffer());
  if (bytes.length > MAX_IMAGE_BYTES) {
    return NextResponse.json({ error: "Image too large (max 8 MB)" }, { status: 400 });
  }
  const sniffed = sniffImage(bytes);
  if (!sniffed) {
    return NextResponse.json(
      { error: "Unsupported image. Use JPEG, PNG, WebP, GIF, or AVIF." },
      { status: 400 }
    );
  }

  await ensureDataDir();
  const dir = uploadsDir();
  const filename = randomImageName(sniffed.ext);
  let dest: string;
  try {
    dest = assertInside(dir, path.join(dir, filename));
  } catch {
    return NextResponse.json({ error: "Invalid path" }, { status: 400 });
  }
  await fs.writeFile(dest, bytes);
  const url = "/uploads/" + filename + "?v=" + Date.now();

  if (target === "avatar" || target === "banner") {
    const profile = await readProfile();
    if (target === "avatar") profile.avatarUrl = url;
    else profile.bannerUrl = url;
    await writeProfile(profile);
  }

  revalidatePath("/");
  return NextResponse.json({ url });
}

import { NextRequest, NextResponse } from "next/server";
import { isPlainObject, readJsonCapped, requireAdmin } from "@/lib/auth";
import { Profile, readProfile, sanitizeProfile, writeProfile } from "@/lib/profile";
import { revalidatePath } from "next/cache";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const denied = requireAdmin(req);
  if (denied) return denied;
  return NextResponse.json({ profile: await readProfile() });
}

export async function PUT(req: NextRequest) {
  const denied = requireAdmin(req);
  if (denied) return denied;
  const parsed = await readJsonCapped(req, 64 * 1024);
  if (!parsed.ok) return parsed.response;
  if (!isPlainObject(parsed.value)) {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const body = parsed.value as Partial<Profile>;
  const current = await readProfile();
  const next = sanitizeProfile(body, current);
  await writeProfile(next);
  revalidatePath("/");
  return NextResponse.json({ profile: next });
}

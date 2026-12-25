import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { ADMIN_COOKIE, sessionCookieOptions } from "@/lib/adminAuth";

// POST → ends the admin passcode session (clears the cookie).
export const dynamic = "force-dynamic";

export async function POST() {
  (await cookies()).set(ADMIN_COOKIE, "", { ...sessionCookieOptions(), maxAge: 0 });
  return NextResponse.json({ ok: true });
}

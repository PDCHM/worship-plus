import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getAdminClient } from "@/lib/supabase/admin";
import {
  ADMIN_COOKIE, LOCKOUT_SECONDS, MAX_FAILURES, getAdminUser, makeSessionToken,
  passcodeConfigured, sessionCookieOptions, verifyPasscode,
} from "@/lib/adminAuth";

// POST { passcode } → sets the 8-hour admin session cookie.
// Non-admins get a plain 404 (the route doesn't exist for them). Wrong
// passcodes are logged server-side (service role); MAX_FAILURES within
// LOCKOUT_SECONDS locks the passcode for the rest of that window.
export const dynamic = "force-dynamic";

const notFound = () => NextResponse.json({ error: "Not found" }, { status: 404 });

export async function POST(request: Request) {
  const admin = await getAdminUser();
  if (!admin) return notFound();
  if (!(request.headers.get("content-type") || "").includes("application/json")) {
    return NextResponse.json({ error: "Bad request" }, { status: 400 });
  }
  if (!passcodeConfigured()) {
    return NextResponse.json({ error: "Admin passcode is not set up yet (ADMIN_PASSCODE_HASH)." }, { status: 503 });
  }
  const db = getAdminClient();
  if (!db) {
    return NextResponse.json({ error: "Admin unlock is not configured (missing SUPABASE_SERVICE_ROLE_KEY)." }, { status: 503 });
  }

  const userId = admin.user.id;
  const since = new Date(Date.now() - LOCKOUT_SECONDS * 1000).toISOString();
  const recent = await db.from("admin_passcode_failures")
    .select("created_at").eq("user_id", userId).gte("created_at", since)
    .order("created_at", { ascending: false }).limit(MAX_FAILURES);
  if (recent.error) {
    return NextResponse.json({ error: "Admin unlock is not available yet (database setup pending)." }, { status: 503 });
  }
  const lockedUntil = (rows: { created_at: string }[]) =>
    rows.length >= MAX_FAILURES ? new Date(rows[MAX_FAILURES - 1].created_at).getTime() + LOCKOUT_SECONDS * 1000 : 0;
  const until = lockedUntil(recent.data ?? []);
  if (until > Date.now()) {
    const retryAfter = Math.ceil((until - Date.now()) / 1000);
    return NextResponse.json({ error: "Too many wrong attempts. Try again later.", retryAfter },
      { status: 429, headers: { "Retry-After": String(retryAfter) } });
  }

  let passcode = "";
  try {
    const body = (await request.json()) as { passcode?: unknown };
    passcode = typeof body?.passcode === "string" ? body.passcode : "";
  } catch {}

  if (!(await verifyPasscode(passcode))) {
    await db.from("admin_passcode_failures").insert({ user_id: userId });
    const failures = (recent.data?.length ?? 0) + 1;
    const left = Math.max(0, MAX_FAILURES - failures);
    return NextResponse.json(
      left > 0
        ? { error: `Wrong passcode. ${left} ${left === 1 ? "try" : "tries"} left.`, left }
        : { error: "Too many wrong attempts. Try again later.", retryAfter: LOCKOUT_SECONDS, left: 0 },
      { status: left > 0 ? 401 : 429 });
  }

  await db.from("admin_passcode_failures").delete().eq("user_id", userId);
  const token = makeSessionToken(userId);
  if (!token) return NextResponse.json({ error: "Admin passcode is not set up yet." }, { status: 503 });
  (await cookies()).set(ADMIN_COOKIE, token, sessionCookieOptions());
  return NextResponse.json({ ok: true });
}

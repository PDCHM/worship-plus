import { NextResponse } from "next/server";
import { getUnlockedAdmin } from "@/lib/adminAuth";

// Admin-only PayNow tip log. Runs with the admin's own session, so the tips
// table's RLS (is_app_admin) applies as well. Anyone without the admin
// account AND a passcode session gets a 404.
export const dynamic = "force-dynamic";

const notFound = () => NextResponse.json({ error: "Not found" }, { status: 404 });
const bad = (error: string) => NextResponse.json({ error }, { status: 400 });

export async function POST(request: Request) {
  const admin = await getUnlockedAdmin();
  if (!admin) return notFound();
  if (!(request.headers.get("content-type") || "").includes("application/json")) return bad("Bad request");
  let body: Record<string, unknown> = {};
  try { body = (await request.json()) as Record<string, unknown>; } catch { return bad("Bad request"); }

  const name = typeof body.name === "string" ? body.name.trim().slice(0, 120) : "";
  const note = typeof body.note === "string" ? body.note.trim().slice(0, 500) : "";
  const currency = typeof body.currency === "string" && /^[A-Z]{3}$/.test(body.currency) ? body.currency : "SGD";
  const amount = Number(body.amount);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000) return bad("Enter an amount above 0.");
  const tipDate = typeof body.tip_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.tip_date) ? body.tip_date : null;
  if (!tipDate || Number.isNaN(Date.parse(tipDate + "T00:00:00Z"))) return bad("Pick a valid date.");

  const { data, error } = await admin.supabase.from("tips")
    .insert({ name: name || null, amount: Math.round(amount * 100) / 100, currency, tip_date: tipDate, note: note || null })
    .select("id, name, amount, currency, tip_date, note, created_at").single();
  if (error) return NextResponse.json({ error: "Could not save the tip." }, { status: 500 });
  return NextResponse.json({ tip: data });
}

export async function DELETE(request: Request) {
  const admin = await getUnlockedAdmin();
  if (!admin) return notFound();
  const id = new URL(request.url).searchParams.get("id") || "";
  if (!/^[0-9a-f-]{36}$/i.test(id)) return bad("Bad request");
  const { error } = await admin.supabase.from("tips").delete().eq("id", id);
  if (error) return NextResponse.json({ error: "Could not delete the tip." }, { status: 500 });
  return NextResponse.json({ ok: true });
}

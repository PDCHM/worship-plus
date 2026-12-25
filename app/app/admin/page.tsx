import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getAdminUser, getUnlockedAdmin, passcodeConfigured } from "@/lib/adminAuth";
import AdminPasscode from "./AdminPasscode";
import AdminDashboard, { type Subscriber, type Tip } from "./AdminDashboard";

// Admin-only dashboard. Not linked anywhere in the app.
//   1. Account gate (server): only an account in public.app_admins — everyone
//      else, signed in or not, gets the normal 404.
//   2. Passcode gate (server): no data is fetched or sent until the admin has
//      a valid passcode session cookie (see lib/adminAuth.ts).
export const metadata: Metadata = { title: "Admin", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

// Request time on the server (outside render, for react-hooks/purity).
function serverNow(): number {
  return Date.now();
}

export default async function AdminPage() {
  const admin = await getAdminUser();
  if (!admin) notFound();

  const unlocked = await getUnlockedAdmin();
  if (!unlocked) return <AdminPasscode configured={passcodeConfigured()} />;

  const loadedAt = serverNow();
  const [subs, tips] = await Promise.all([
    unlocked.supabase.rpc("admin_subscribers"),
    unlocked.supabase.from("tips").select("id, name, amount, currency, tip_date, note, created_at")
      .order("tip_date", { ascending: false }).order("created_at", { ascending: false }),
  ]);

  return (
    <AdminDashboard
      subscribers={(subs.data ?? []) as Subscriber[]}
      tips={((tips.data ?? []) as Tip[]).map((t) => ({ ...t, amount: Number(t.amount) }))}
      now={loadedAt} // server time, so server and client render the same "x ago"
      loadError={subs.error || tips.error ? "Some data couldn't be loaded. Has the admin migration been applied?" : null}
    />
  );
}

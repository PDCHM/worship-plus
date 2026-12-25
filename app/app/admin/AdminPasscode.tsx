"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export default function AdminPasscode({ configured }: { configured: boolean }) {
  const router = useRouter();
  const [passcode, setPasscode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !passcode) return;
    setBusy(true); setError(null);
    try {
      const res = await fetch("/api/admin/unlock", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ passcode }),
      });
      if (res.ok) { setPasscode(""); router.refresh(); return; }
      const data = (await res.json().catch(() => ({}))) as { error?: string; retryAfter?: number };
      const mins = data.retryAfter ? Math.ceil(data.retryAfter / 60) : 0;
      setError((data.error || "Couldn't unlock.") + (res.status === 429 && mins ? ` (about ${mins} min)` : ""));
    } catch {
      setError("Couldn't reach the server. Check your connection.");
    } finally {
      setPasscode("");
      setBusy(false);
    }
  };

  return (
    <main className="min-h-screen bg-[#f8f6ff] text-slate-900 flex items-center justify-center px-4 py-12">
      <form onSubmit={submit} className="w-full max-w-sm rounded-3xl bg-white border border-violet-100 shadow-xl shadow-violet-900/5 p-7">
        <div className="w-12 h-12 rounded-2xl bg-[#efe9fe] text-[#735fee] flex items-center justify-center mx-auto">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="3" y="11" width="18" height="11" rx="2" /><path d="M7 11V7a5 5 0 0 1 10 0v4" />
          </svg>
        </div>
        <h1 className="mt-4 text-center text-lg font-bold tracking-tight">Admin passcode</h1>
        <p className="mt-1 text-center text-sm text-slate-500">Enter the passcode to open the dashboard.</p>
        {configured ? (
          <>
            <input type="password" inputMode="text" autoComplete="current-password" autoFocus
              value={passcode} onChange={(e) => setPasscode(e.target.value)} aria-label="Admin passcode"
              className="mt-5 w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-base outline-none focus:border-[#735fee] focus:ring-2 focus:ring-[#735fee]/20" />
            {error && <p role="alert" className="mt-3 text-sm text-red-600">{error}</p>}
            <button type="submit" disabled={busy || !passcode}
              className="mt-5 w-full rounded-xl bg-[#735fee] px-4 py-3 text-sm font-semibold text-white shadow-sm hover:bg-[#6350ef] disabled:opacity-50">
              {busy ? "Checking…" : "Unlock"}
            </button>
          </>
        ) : (
          <p role="alert" className="mt-5 rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-800">
            The admin passcode isn&apos;t set up yet. Add ADMIN_PASSCODE_HASH to the server environment.
          </p>
        )}
      </form>
    </main>
  );
}

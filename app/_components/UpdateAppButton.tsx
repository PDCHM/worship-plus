"use client";

import { useEffect, useRef, useState } from "react";
import { applyAppUpdate, checkForAppUpdate, useAppUpdate } from "@/lib/appUpdate";

/**
 * Header "Update app" button — the reliable, user-initiated way onto the newest
 * deploy (the automatic service-worker update is the backup).
 *   • A red dot shows when the shared version check (lib/appUpdate, also run by
 *     ServiceWorkerRegister on resume) has seen a newer build live.
 *   • Tap with an update available → "Updating…", install the newest worker,
 *     reload.
 *   • Tap otherwise → check now; if a newer build turns up, update; if not, a
 *     brief "You're up to date" (or "Couldn't check" when offline/unreachable).
 */
const SHOW_UPDATING_MS = 800; // "Updating…" stays visible at least this long

export default function UpdateAppButton() {
  const { available, latest } = useAppUpdate();
  const [phase, setPhase] = useState<"idle" | "checking" | "updating">("idle");
  const [note, setNote] = useState<string | null>(null);
  const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (noteTimer.current) clearTimeout(noteTimer.current); }, []);

  const flash = (msg: string) => {
    setNote(msg);
    if (noteTimer.current) clearTimeout(noteTimer.current);
    noteTimer.current = setTimeout(() => setNote(null), 2500);
  };

  const onClick = async () => {
    if (phase !== "idle") return;
    if (available) {
      setPhase("updating"); setNote("Updating…");
      await applyAppUpdate(latest, SHOW_UPDATING_MS);
      return;
    }
    setPhase("checking");
    const result = await checkForAppUpdate();
    if (result.status === "available") {
      setPhase("updating"); setNote("Updating…");
      await applyAppUpdate(result.build, SHOW_UPDATING_MS);
      return;
    }
    setPhase("idle");
    flash(result.status === "current" ? "You're up to date" : "Couldn't check — try again");
  };

  const label = available ? "Update app — a new version is available" : "Update app";
  return (
    <div className="relative shrink-0">
      <button type="button" onClick={onClick} data-update-app
        data-update-available={available || undefined}
        aria-label="Update app" title={label} aria-busy={phase !== "idle" || undefined}
        className="relative w-9 h-9 flex items-center justify-center text-[#735fee] hover:text-[#5b3be0] dark:hover:text-violet-300 transition-colors">
        {/* Lucide "refresh-cw" (ISC) */}
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
          className={phase !== "idle" ? "animate-spin motion-reduce:animate-none" : undefined}>
          <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" /><path d="M21 3v5h-5" />
          <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" /><path d="M8 16H3v5" />
        </svg>
        {available && (
          <span data-update-dot aria-hidden="true"
            className="absolute top-1 right-1 w-2.5 h-2.5 rounded-full bg-red-500 ring-2 ring-white dark:ring-slate-950" />
        )}
      </button>
      {note && (
        <div role="status" data-update-note
          className="absolute right-0 top-full mt-1.5 z-40 whitespace-nowrap rounded-lg bg-slate-900 dark:bg-slate-700 text-white text-xs font-medium px-2.5 py-1.5 shadow-lg">
          {note}
        </div>
      )}
    </div>
  );
}

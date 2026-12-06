"use client";

import { useState } from "react";
import { backdropDismiss } from "@/lib/backdropDismiss";

// "Share Setlist" — the three ways to give someone a setlist, each badged with
// what the other person ends up with. File exports (PDF / Word / ChordPro …)
// stay in the separate Export sheet.
//
//   Send preview    VIEW ONLY      read-only web link
//   Send a copy     THEIR COPY     .worship file → imports as their own setlist
//   Share with team LIVE & SYNCED  the same setlist, live for every member

export type ShareTeamOption = {
  id: string;
  name: string;
  memberCount: number;
  // Leader / co-leader / editor of the team — RLS only lets those link a setlist.
  canShare: boolean;
};

type Props = {
  setlistName: string;
  songCount: number;
  previewUrl: string;
  // Only the setlist's owner can change which teams it's shared with.
  isOwner: boolean;
  // The viewer's teams (picker rows).
  teams: ShareTeamOption[];
  // Teams the setlist is shared with now.
  sharedTeamIds: string[];
  // Names for shared teams the viewer isn't in (non-owners can still see them).
  teamName: (id: string) => string | null;
  // setlist_teams exists → several teams; otherwise one team at a time.
  multiTeam: boolean;
  // .worship copy: same rules as the Export sheet rows — called first in the
  // tap; true = delivered, false = nothing happened, a promise = loading.
  onSendCopy: () => boolean | Promise<boolean>;
  copyReady?: boolean;
  copyLoadFailed?: boolean;
  onRetryCopy?: () => void;
  onSaveTeams: (teamIds: string[]) => Promise<boolean>;
  showToast: (msg: string) => void;
  onClose: () => void;
};

const BADGE: Record<"view" | "copy" | "live", { label: string; cls: string }> = {
  view: { label: "View only", cls: "bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300" },
  copy: { label: "Their copy", cls: "bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300" },
  live: { label: "Live & synced", cls: "bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300" },
};

function Badge({ kind }: { kind: keyof typeof BADGE }) {
  const b = BADGE[kind];
  return (
    <span className={`shrink-0 px-1.5 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wide ${b.cls}`}>{b.label}</span>
  );
}

const CloseIcon = (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
    <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
  </svg>
);
const Chevron = (
  <svg className="shrink-0 text-slate-300 dark:text-slate-600" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="9 18 15 12 9 6" />
  </svg>
);
const Spinner = <div className="w-4 h-4 rounded-full border-2 border-current border-t-transparent animate-spin" />;

function canUseShareSheet(): boolean {
  if (typeof navigator === "undefined" || typeof navigator.share !== "function") return false;
  // Phones / tablets: the system share sheet. Desktop: copy the link.
  return typeof window !== "undefined" && !!window.matchMedia?.("(pointer: coarse)").matches;
}

export default function SetlistShareSheet({
  setlistName, songCount, previewUrl, isOwner, teams, sharedTeamIds, teamName, multiTeam,
  onSendCopy, copyReady = true, copyLoadFailed = false, onRetryCopy, onSaveTeams, showToast, onClose,
}: Props) {
  const [picking, setPicking] = useState(false);
  const [copyLoading, setCopyLoading] = useState(false);

  const sendPreview = async () => {
    if (canUseShareSheet()) {
      try {
        await navigator.share({ title: setlistName, text: `${setlistName} — setlist`, url: previewUrl });
        onClose();
      } catch (e) {
        // Dismissed the share sheet: stay here. Anything else: fall back to copy.
        if ((e as { name?: string })?.name === "AbortError") return;
        void copyLink();
      }
      return;
    }
    void copyLink();
  };
  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(previewUrl);
      showToast("Preview link copied");
      onClose();
    } catch {
      showToast("Couldn't copy the link");
    }
  };

  const sendCopy = async () => {
    if (copyLoading) return;
    if (copyLoadFailed) { onRetryCopy?.(); return; }
    if (!copyReady) return;
    const result = onSendCopy();
    if (result === true) { onClose(); return; }
    if (result === false) return;
    setCopyLoading(true);
    try { if (await result) onClose(); } finally { setCopyLoading(false); }
  };

  const sharedNames = sharedTeamIds.map((id) => teams.find((t) => t.id === id)?.name ?? teamName(id) ?? "Team");

  return (
    <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4 print:hidden" {...backdropDismiss(onClose)}>
      <div
        role="dialog"
        aria-label={picking ? "Share with team" : "Share Setlist"}
        data-setlist-share-sheet
        className="w-full sm:max-w-sm bg-white dark:bg-slate-900 rounded-t-2xl sm:rounded-2xl border border-slate-200 dark:border-slate-700 shadow-2xl overflow-hidden max-h-[90vh] flex flex-col pb-[env(safe-area-inset-bottom)]"
      >
        {picking ? (
          <TeamPicker
            teams={teams}
            initial={sharedTeamIds}
            multiTeam={multiTeam}
            onBack={() => setPicking(false)}
            onClose={onClose}
            onSave={async (ids) => { const ok = await onSaveTeams(ids); if (ok) onClose(); }}
          />
        ) : (
          <>
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
              <div className="min-w-0">
                <h2 className="font-semibold text-sm">Share Setlist</h2>
                <p className="text-xs text-slate-500 mt-0.5 truncate">
                  {setlistName} · {songCount} {songCount === 1 ? "song" : "songs"}
                </p>
              </div>
              <button type="button" onClick={onClose} aria-label="Close"
                className="w-7 h-7 rounded-md flex items-center justify-center text-slate-500 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0">
                {CloseIcon}
              </button>
            </div>

            <div className="py-2 overflow-y-auto">
              {/* Send preview — VIEW ONLY */}
              <button type="button" onClick={() => void sendPreview()} data-share-row="preview"
                className="w-full flex items-center gap-3.5 px-5 py-3 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors text-left">
                <div className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0 bg-sky-50 dark:bg-sky-950/50 text-sky-600 dark:text-sky-400">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">Send preview</span>
                    <Badge kind="view" />
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5 leading-snug">Read-only — no account needed.</p>
                </div>
                {Chevron}
              </button>

              {/* Send a copy — .worship — THEIR COPY */}
              <button type="button" onClick={() => void sendCopy()} disabled={copyLoading || (!copyReady && !copyLoadFailed)} data-share-row="copy"
                className="w-full flex items-center gap-3.5 px-5 py-3 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors text-left disabled:opacity-60 disabled:cursor-not-allowed">
                <div className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0 bg-violet-50 dark:bg-violet-950/50 text-violet-600 dark:text-violet-400">
                  {copyLoading || (!copyReady && !copyLoadFailed) ? Spinner : (
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">Send a copy</span>
                    <span className="text-[10px] font-mono text-slate-500 bg-slate-100 dark:bg-slate-800 px-1 rounded">.worship</span>
                    <Badge kind="copy" />
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5 leading-snug">
                    {copyLoadFailed ? "Couldn't load songs — tap to retry" : !copyReady ? "Preparing…" : "Editable copy — imports into their Worship+"}
                  </p>
                </div>
                {Chevron}
              </button>

              {/* Share with team — LIVE & SYNCED */}
              <button type="button" onClick={() => { if (isOwner) setPicking(true); }} disabled={!isOwner} data-share-row="team"
                className="w-full flex items-center gap-3.5 px-5 py-3 enabled:hover:bg-slate-50 dark:enabled:hover:bg-slate-800/60 transition-colors text-left disabled:cursor-default">
                <div className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">Share with team</span>
                    <Badge kind="live" />
                  </div>
                  {sharedNames.length ? (
                    <div className="mt-1 flex flex-wrap gap-1" data-shared-teams>
                      {sharedNames.map((n, i) => (
                        <span key={sharedTeamIds[i]} className="max-w-full truncate px-2 py-0.5 rounded-full text-[11px] bg-violet-50 dark:bg-violet-950/60 text-violet-600 dark:text-violet-300">{n}</span>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-slate-500 mt-0.5 leading-snug">Not shared with a team yet</p>
                  )}
                  {!isOwner && <p className="text-[11px] text-slate-500 mt-1">Only the setlist&apos;s owner can change teams</p>}
                </div>
                {isOwner && Chevron}
              </button>
            </div>

            <p className="text-xs text-slate-500 leading-relaxed px-5 py-3 border-t border-slate-100 dark:border-slate-800">
              <span className="font-medium text-slate-600 dark:text-slate-300">A copy</span> is theirs to change — edits don&apos;t sync either way.{" "}
              <span className="font-medium text-slate-600 dark:text-slate-300">Sharing with a team</span> keeps one setlist: every change shows up live for everyone in it.
            </p>
          </>
        )}
      </div>
    </div>
  );
}

/* ─── Multi-team picker ──────────────────────────────────────────────────── */

// The same picker on its own — opened from the setlist's team chip / "Change"
// and the setlist row menu, so every entry point edits the same team list.
export function SetlistTeamPickerSheet({
  teams, sharedTeamIds, multiTeam, onSaveTeams, onClose,
}: {
  teams: ShareTeamOption[];
  sharedTeamIds: string[];
  multiTeam: boolean;
  onSaveTeams: (teamIds: string[]) => Promise<boolean>;
  onClose: () => void;
}) {
  return (
    <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4 print:hidden" {...backdropDismiss(onClose)}>
      <div
        role="dialog"
        aria-label="Share with team"
        data-team-picker-sheet
        className="w-full sm:max-w-sm bg-white dark:bg-slate-900 rounded-t-2xl sm:rounded-2xl border border-slate-200 dark:border-slate-700 shadow-2xl overflow-hidden max-h-[90vh] flex flex-col pb-[env(safe-area-inset-bottom)]"
      >
        <TeamPicker
          teams={teams}
          initial={sharedTeamIds}
          multiTeam={multiTeam}
          onClose={onClose}
          onSave={async (ids) => { const ok = await onSaveTeams(ids); if (ok) onClose(); }}
        />
      </div>
    </div>
  );
}

function TeamPicker({
  teams, initial, multiTeam, onBack, onClose, onSave,
}: {
  teams: ShareTeamOption[];
  initial: string[];
  multiTeam: boolean;
  // Omitted when the picker is its own sheet (no Share sheet to go back to).
  onBack?: () => void;
  onClose: () => void;
  onSave: (ids: string[]) => Promise<void>;
}) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set(initial));
  const [saving, setSaving] = useState(false);

  const toggle = (id: string) =>
    setSelected((prev) => {
      if (!multiTeam) return prev.has(id) ? new Set() : new Set([id]);
      const n = new Set(prev);
      if (n.has(id)) n.delete(id); else n.add(id);
      return n;
    });

  const n = selected.size;
  const changed = n !== initial.length || initial.some((id) => !selected.has(id));
  const label = saving ? "Saving…"
    : n > 0 ? `Share with ${n} team${n === 1 ? "" : "s"}`
    : initial.length ? "Personal only — stop sharing" : "Select a team";

  const save = async () => {
    if (saving) return;
    if (!changed) { (onBack ?? onClose)(); return; }
    setSaving(true);
    try { await onSave([...selected]); } finally { setSaving(false); }
  };

  return (
    <>
      <div className="flex items-center gap-2 px-3 py-3 border-b border-slate-200 dark:border-slate-800">
        {onBack ? (
          <button type="button" onClick={onBack} aria-label="Back"
            className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-500 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><polyline points="15 18 9 12 15 6"/></svg>
          </button>
        ) : <span className="w-2 shrink-0" />}
        <h3 className="font-semibold text-sm flex-1">Share with team</h3>
        <button type="button" onClick={onClose} aria-label="Close"
          className="w-7 h-7 rounded-md flex items-center justify-center text-slate-500 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0">
          {CloseIcon}
        </button>
      </div>
      <p className="px-4 py-2 text-xs text-slate-500 border-b border-slate-100 dark:border-slate-800">
        {multiTeam
          ? "Everyone in every ticked team sees this setlist, live."
          : "Everyone in the ticked team sees this setlist, live. One team at a time for now."}
      </p>
      <div className="overflow-y-auto flex-1" data-team-picker>
        {teams.length === 0 ? (
          <p className="text-center py-8 px-4 text-sm text-slate-500">You&apos;re not in a team yet. Create or join one in Teams.</p>
        ) : teams.map((t) => {
          const checked = selected.has(t.id);
          // A team you can't post to stays visible (and keeps a tick it
          // already has, so it's never silently removed) but can't be toggled.
          const locked = !t.canShare;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => { if (!locked) toggle(t.id); }}
              disabled={locked}
              aria-pressed={checked}
              data-team-row={t.id}
              className="w-full flex items-center gap-3 px-4 py-3 enabled:hover:bg-slate-50 dark:enabled:hover:bg-slate-800 transition-colors text-left border-b border-slate-50 dark:border-slate-800/50 last:border-b-0 disabled:opacity-60 disabled:cursor-default"
            >
              <span className={"w-5 h-5 rounded-md border-2 flex items-center justify-center shrink-0 transition-colors " + (checked ? "bg-[#efe9fe] border-[#b9abf7] text-[#6350ef] dark:bg-[#2a2440] dark:border-[#6a5bc4] dark:text-[#b3a3ff]" : "border-slate-300 dark:border-slate-600")}>
                {checked && (
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
                )}
              </span>
              <div className="flex-1 min-w-0">
                <div className="text-sm font-medium text-slate-900 dark:text-slate-100 break-words">{t.name}</div>
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  {t.memberCount} {t.memberCount === 1 ? "member" : "members"}
                  {locked && " · Leaders & editors can share"}
                </div>
              </div>
            </button>
          );
        })}
      </div>
      <div className="px-4 py-3 border-t border-slate-100 dark:border-slate-800">
        <button
          type="button"
          onClick={() => void save()}
          disabled={saving || (n === 0 && initial.length === 0)}
          data-team-save
          className="w-full h-9 rounded-lg text-sm font-semibold bg-[#735fee] text-white hover:bg-[#6650e6] disabled:opacity-40 disabled:cursor-not-allowed"
        >
          {label}
        </button>
      </div>
    </>
  );
}

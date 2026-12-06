"use client";

import { useState } from "react";
import type { ChordProExt } from "@/lib/chordPro";
import { isIOS } from "@/lib/deliverFile";

/* ─── format catalog ─────────────────────────────────────────────────────── */

type Action = "bundle" | "pdf" | "word" | "songlist";

type ActionDef = { id: Action; label: string; ext?: string; desc: string; color: string; icon: React.ReactNode };

// Clean document icon used as a base for the Word format.
const fileBase = (
  <>
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
    <polyline points="14 2 14 8 20 8" />
  </>
);

const ACTIONS: Record<Action, ActionDef> = {
  bundle: {
    id: "bundle", label: "Worship+ Setlist", ext: ".worship",
    desc: "Share with team — all songs + setlist in one tap",
    color: "bg-violet-50 dark:bg-violet-950/50 text-violet-600 dark:text-violet-400",
    icon: (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M9 17V5l12-2v12" />
        <circle cx="6" cy="18" r="3" /><circle cx="18" cy="15" r="3" />
      </svg>
    ),
  },
  // One row for printing AND saving a PDF: Android / desktop open the print
  // dialog (a printer, or "Save as PDF"); iPhone opens the share sheet with
  // the PDF (Print, or Save to Files). Replaces the former "PDF" and "Print
  // all charts" rows, which did the same thing.
  pdf: {
    id: "pdf", label: "Print / Save PDF",
    desc: "All chord charts — print or save as PDF",
    color: "bg-orange-50 dark:bg-orange-950/50 text-orange-600 dark:text-orange-400",
    icon: (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="6 9 6 2 18 2 18 9"/>
        <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/>
        <rect x="6" y="14" width="12" height="8"/>
      </svg>
    ),
  },
  word: {
    id: "word", label: "Word", ext: ".docx",
    desc: "Edit in Microsoft Word",
    color: "bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400",
    icon: (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        {fileBase}
        <path d="M8 13l1.2 4 1.3-3 1.3 3 1.2-4" />
      </svg>
    ),
  },
  songlist: {
    id: "songlist", label: "Song list", ext: ".txt",
    desc: "Titles, keys, artists only",
    color: "bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400",
    icon: (
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/>
        <line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/>
      </svg>
    ),
  },
};

const GROUPS: { label: string; ids: Action[] }[] = [
  { label: "Share with musicians", ids: ["bundle"] },
  { label: "Print & document", ids: ["pdf", "word"] },
  { label: "Setlist summary", ids: ["songlist"] },
];

// "Share with other apps" — same expandable row as the single-song sheet. All
// three export the setlist's songs as ChordPro; only the extension differs.
const OTHERS_COLOR = "bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400";
const OTHERS_ICON = (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="18" cy="5" r="3" /><circle cx="6" cy="12" r="3" /><circle cx="18" cy="19" r="3" />
    <line x1="8.6" y1="10.5" x2="15.4" y2="6.5" /><line x1="8.6" y1="13.5" x2="15.4" y2="17.5" />
  </svg>
);
const OTHER_LABEL: Record<ChordProExt, string> = { sbp: "SongBook Pro", chopro: "ChordPro", onsong: "OnSong" };

/* ─── Modal ──────────────────────────────────────────────────────────────── */

type Props = {
  setlistName: string;
  songCount: number;
  // Every handler is called FIRST in the tap and returns whether it delivered
  // (false = nothing happened, keep the sheet open). On iOS they finish
  // synchronously (true/false); on Android / desktop they may load the songs
  // first and return a promise (the original flow).
  onExportBundle: () => boolean | Promise<boolean>;
  onExportPdf: () => boolean | Promise<boolean>;
  onExportWord: () => boolean | Promise<boolean>;
  onExportSongList: () => boolean;
  /** Others: every song of the setlist as ChordPro (one combined file). */
  onExportOther: (ext: ChordProExt) => boolean | Promise<boolean>;
  /** The setlist's songs are loaded (staged when the sheet opened). */
  printReady?: boolean;
  /** The Word file can be delivered now (on iOS it's pre-built on open). */
  wordReady?: boolean;
  /** Loading the songs failed — the rows that need them offer a retry. */
  printLoadFailed?: boolean;
  onRetryLoad?: () => void;
  onClose: () => void;
};

export default function SetlistExportModal({
  setlistName, songCount, onExportBundle, onExportPdf, onExportWord, onExportSongList, onExportOther, printReady = true, wordReady = printReady, printLoadFailed = false, onRetryLoad, onClose,
}: Props) {
  const [loading, setLoading] = useState<Action | ChordProExt | null>(null);
  const [othersOpen, setOthersOpen] = useState(false);

  // Actions that need the songs' full content (staged when the sheet opened).
  const needsSongs = (id: Action) => id !== "songlist";
  const ready = (id: Action) => id === "songlist" || (id === "word" ? wordReady : printReady);

  // iOS Safari / WebKit only honours window.print() and the share sheet (how
  // files reach an iPhone) inside the tap's user gesture. So the handler is
  // called FIRST and synchronously — nothing awaited before it.
  const handle = async (id: Action) => {
    if (loading) return;
    if (needsSongs(id) && printLoadFailed) { onRetryLoad?.(); return; }
    if (!ready(id)) return;
    const run = { bundle: onExportBundle, pdf: onExportPdf, word: onExportWord, songlist: onExportSongList }[id];
    const result = run();
    if (result === true) { onClose(); return; }
    if (result === false) return;
    setLoading(id);
    // Android / desktop (async): close once it settles, as the original flow did.
    try { await result; onClose(); } finally { setLoading(null); }
  };

  // Others (ChordPro): same tap rules as the rows above.
  const handleOther = async (ext: ChordProExt) => {
    if (loading) return;
    if (printLoadFailed) { onRetryLoad?.(); return; }
    if (!printReady) return;
    const result = onExportOther(ext);
    if (result === true) { onClose(); return; }
    if (result === false) return;
    setLoading(ext);
    try { await result; onClose(); } finally { setLoading(null); }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="w-full sm:max-w-sm bg-white dark:bg-slate-900 rounded-t-2xl sm:rounded-2xl border border-slate-200 dark:border-slate-700 shadow-2xl overflow-hidden max-h-[90vh] overflow-y-auto pb-[env(safe-area-inset-bottom)]">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <div>
            <h2 className="font-semibold text-sm">Export Setlist</h2>
            <p className="text-xs text-slate-500 dark:text-slate-500 mt-0.5 truncate max-w-[220px]">
              {setlistName} · {songCount} {songCount === 1 ? "song" : "songs"}
            </p>
          </div>
          <button type="button" onClick={onClose}
            className="w-7 h-7 rounded-md flex items-center justify-center text-slate-500 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
              <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
            </svg>
          </button>
        </div>

        <div className="py-2">
          {GROUPS.map((group) => (
            <div key={group.label}>
              <div className="px-5 pt-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-500">
                {group.label}
              </div>
              {group.ids.map((id) => {
                const a = ACTIONS[id];
                const failed = needsSongs(a.id) && printLoadFailed;
                const preparing = !ready(a.id) && !failed;
                const isLoading = loading === a.id || preparing;
                return (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => handle(a.id)}
                    disabled={!!loading || preparing}
                    className="w-full flex items-center gap-3.5 px-5 py-2.5 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors text-left disabled:opacity-60 disabled:cursor-not-allowed"
                  >
                    <div className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${a.color}`}>
                      {isLoading ? <div className="w-4 h-4 rounded-full border-2 border-current border-t-transparent animate-spin" /> : a.icon}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">{a.label}</span>
                        {a.ext && <span className="text-[10px] font-mono text-slate-500 dark:text-slate-500 bg-slate-100 dark:bg-slate-800 px-1 rounded">{a.ext}</span>}
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-500 mt-0.5 leading-snug truncate">{failed ? "Couldn't load songs — tap to retry" : preparing ? "Preparing…" : a.desc}</p>
                    </div>
                    <svg className="shrink-0 text-slate-300 dark:text-slate-600" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                      <polyline points="7 10 12 15 17 10" />
                      <line x1="12" y1="15" x2="12" y2="3" />
                    </svg>
                  </button>
                );
              })}
            </div>
          ))}

          {/* Share with other apps — expandable; sub-formats are all ChordPro. */}
          <div>
            <div className="px-5 pt-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-500">
              Share with other apps
            </div>
            <button
              type="button"
              onClick={() => setOthersOpen((o) => !o)}
              disabled={!!loading}
              aria-expanded={othersOpen}
              className="w-full flex items-center gap-3.5 px-5 py-2.5 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors text-left disabled:opacity-60 disabled:cursor-not-allowed"
            >
              <div className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${OTHERS_COLOR}`}>
                {loading && loading in OTHER_LABEL ? <div className="w-4 h-4 rounded-full border-2 border-current border-t-transparent animate-spin" /> : OTHERS_ICON}
              </div>
              <div className="min-w-0 flex-1">
                <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">Others</span>
                <p className="text-xs text-slate-500 dark:text-slate-500 mt-0.5 leading-snug truncate">
                  {printLoadFailed ? "Couldn't load songs — tap to retry" : "ChordPro — opens in OnSong, SongBook Pro & more"}
                </p>
              </div>
              <svg className={`shrink-0 text-slate-500 dark:text-slate-500 transition-transform duration-200 ${othersOpen ? "rotate-180" : ""}`} width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="6 9 12 15 18 9" />
              </svg>
            </button>

            {othersOpen && (Object.keys(OTHER_LABEL) as ChordProExt[]).map((ext) => (
              <button
                key={ext}
                type="button"
                onClick={() => handleOther(ext)}
                disabled={!!loading || (!printReady && !printLoadFailed)}
                className="w-full flex items-center gap-3.5 pl-12 pr-5 py-2.5 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors text-left disabled:opacity-60 disabled:cursor-not-allowed"
              >
                <div className="min-w-0 flex-1 flex items-center gap-1.5">
                  <span className="text-sm font-medium text-slate-700 dark:text-slate-200">{OTHER_LABEL[ext]}</span>
                  <span className="text-[10px] font-mono text-slate-500 dark:text-slate-500 bg-slate-100 dark:bg-slate-800 px-1 rounded">.{ext}</span>
                </div>
                <svg className="shrink-0 text-slate-300 dark:text-slate-600" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="7 10 12 15 17 10" />
                  <line x1="12" y1="15" x2="12" y2="3" />
                </svg>
              </button>
            ))}
          </div>
        </div>

        <p className="text-xs text-slate-500 dark:text-slate-500 text-center px-5 py-3 border-t border-slate-100 dark:border-slate-800">
          {isIOS()
            ? <>Print / Save PDF opens a preview — its Print opens the share sheet: choose <span className="font-medium">Print</span> or <span className="font-medium">Save to Files</span></>
            : <>Print / Save PDF opens a preview — its Print opens the print dialog: choose <span className="font-medium">Save as PDF</span> to export</>}
        </p>
      </div>
    </div>
  );
}

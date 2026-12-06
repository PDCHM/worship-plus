"use client";

import type { ReactNode } from "react";

/* HelpModal — a scannable icon legend, not a tutorial: one line per control.
   Every glyph below is COPIED from the component that actually renders it
   (Library, SongEditor, AddSongSheet, PhotoImportModal, FoldersView,
   SetlistShareSheet), so the legend can't
   drift into describing buttons that don't exist. When a control's look or
   place changes in the app, update its row here too. Display only — this file has
   no logic and no callbacks beyond onClose. */

// Shared stroke settings, matching the icons as drawn in the app.
const S = {
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

const ICON = {
  camera: (
    <svg width="17" height="17" {...S}>
      <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
      <circle cx="12" cy="13" r="4" />
    </svg>
  ),
  file: (
    <svg width="17" height="17" {...S} strokeWidth={1.8}>
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="17 8 12 3 7 8" />
      <line x1="12" y1="3" x2="12" y2="15" />
    </svg>
  ),
  star: (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" className="text-amber-500">
      <polygon points="12 2 15 9 22 9.5 17 14.5 18.5 22 12 18 5.5 22 7 14.5 2 9.5 9 9 12 2" />
    </svg>
  ),
  sort: (
    <svg width="16" height="16" {...S}>
      <path d="M11 5h9M11 9h6M11 13h3" />
      <path d="M4 17l3 3 3-3M7 4v16" />
    </svg>
  ),
  filter: (
    <svg width="16" height="16" {...S}>
      <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
    </svg>
  ),
  markup: (
    <svg width="16" height="16" {...S}>
      <path d="m9 11-6 6v3h9l3-3" />
      <path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4" />
    </svg>
  ),
  tempo: (
    <svg width="16" height="16" {...S} strokeWidth={2.2}>
      <circle cx="12" cy="12" r="9" />
      <polyline points="12 7 12 12 15.5 13.8" />
    </svg>
  ),
  columns: (
    <svg width="15" height="14" {...S}>
      <rect x="3" y="3" width="8" height="18" rx="1.5" />
      <rect x="13" y="3" width="8" height="18" rx="1.5" />
    </svg>
  ),
  link: (
    <svg width="16" height="16" {...S}>
      <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
      <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
    </svg>
  ),
  // The toolbar's Present button: an outlined frame with a filled play triangle.
  present: (
    <span className="w-[26px] h-[20px] rounded-[6px] shadow-[inset_0_0_0_1.5px_#8574f0] dark:shadow-[inset_0_0_0_1.5px_#b3a3ff] text-[#8574f0] dark:text-[#b3a3ff] flex items-center justify-center" aria-hidden>
      <svg width="12" height="12" viewBox="0 0 24 24"><path d="M7.5 4.8v14.4a1.1 1.1 0 0 0 1.68.94l11.2-7.2a1.1 1.1 0 0 0 0-1.88l-11.2-7.2A1.1 1.1 0 0 0 7.5 4.8z" fill="currentColor" /></svg>
    </span>
  ),
  more: (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor">
      <circle cx="5" cy="12" r="1.6" />
      <circle cx="12" cy="12" r="1.6" />
      <circle cx="19" cy="12" r="1.6" />
    </svg>
  ),
  gear: (
    <svg width="16" height="16" {...S} strokeWidth={2.2}>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h0a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h0a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v0a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>
  ),
  autoScroll: (
    <svg width="16" height="16" {...S} strokeWidth={2.2}>
      <polyline points="7 5 12 10 17 5" />
      <polyline points="7 13 12 18 17 13" />
    </svg>
  ),
  // The two real chevrons from the present-mode Prev/Next buttons, side by side.
  prevNext: (
    <span className="flex items-center gap-0.5" aria-hidden>
      <svg width="12" height="12" {...S} strokeWidth={2.5}>
        <polyline points="15 18 9 12 15 6" />
      </svg>
      <svg width="12" height="12" {...S} strokeWidth={2.5}>
        <polyline points="9 18 15 12 9 6" />
      </svg>
    </span>
  ),
  play: (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor">
      <polygon points="6 4 20 12 6 20 6 4" />
    </svg>
  ),
  sound: (
    <svg width="16" height="16" {...S}>
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
      <path d="M15.5 8.5a5 5 0 0 1 0 7" />
      <path d="M18.5 5.5a9 9 0 0 1 0 13" />
    </svg>
  ),
  silent: (
    <svg width="16" height="16" {...S}>
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
      <line x1="22" y1="9" x2="16" y2="15" />
      <line x1="16" y1="9" x2="22" y2="15" />
    </svg>
  ),
  pencil: (
    <svg width="16" height="16" {...S} strokeWidth={2.2}>
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
      <path d="m15 5 3 3" />
    </svg>
  ),
  sparkle: (
    <svg width="16" height="16" {...S}>
      <path d="M5 3v4M3 5h4M6 17v4M4 19h4M13 3l2.5 6.5L22 12l-6.5 2.5L13 21l-2.5-6.5L4 12l6.5-2.5L13 3z" />
    </svg>
  ),
  save: (
    <span className="flex items-center gap-0.5 text-[#735fee] dark:text-[#b3a3ff]" aria-hidden>
      <svg width="13" height="13" {...S} strokeWidth={2.2}>
        <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" />
        <polyline points="17 21 17 13 7 13 7 21" />
        <polyline points="7 3 7 8 15 8" />
      </svg>
      <svg width="9" height="9" {...S} strokeWidth={2.6}><polyline points="6 9 12 15 18 9" /></svg>
    </span>
  ),
  diagrams: (
    <svg width="15" height="15" {...S}>
      <line x1="4" y1="5" x2="20" y2="5" /><line x1="4" y1="12" x2="20" y2="12" /><line x1="4" y1="19" x2="20" y2="19" />
      <line x1="9" y1="3" x2="9" y2="21" /><line x1="15" y1="3" x2="15" y2="21" />
    </svg>
  ),
  lock: (
    <svg width="15" height="15" {...S} strokeWidth={2.2}>
      <rect x="3" y="11" width="18" height="11" rx="2" />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </svg>
  ),
  // Read view: the floating play/pause circle. Fullscreen bar: the chevrons.
  autoScrollBoth: (
    <span className="flex items-center gap-0.5" aria-hidden>
      <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3" /></svg>
      <svg width="13" height="13" {...S} strokeWidth={2.2}><polyline points="7 5 12 10 17 5" /><polyline points="7 13 12 18 17 13" /></svg>
    </span>
  ),
  // Read view: magnifier + (and −). Fullscreen bar: A− / A+.
  zoom: (
    <svg width="15" height="15" {...S} strokeWidth={2.2}>
      <circle cx="11" cy="11" r="7" /><line x1="11" y1="8" x2="11" y2="14" /><line x1="8" y1="11" x2="14" y2="11" /><line x1="21" y1="21" x2="16.65" y2="16.65" />
    </svg>
  ),
  // Fullscreen bar Prev / Next: up and down chevrons.
  sectionPrevNext: (
    <span className="flex flex-col items-center -space-y-0.5" aria-hidden>
      <svg width="11" height="11" {...S} strokeWidth={2.6}><polyline points="18 15 12 9 6 15" /></svg>
      <svg width="11" height="11" {...S} strokeWidth={2.6}><polyline points="6 9 12 15 18 9" /></svg>
    </span>
  ),
  // Setlist header Share button (FoldersView).
  share: (
    <svg width="16" height="16" {...S} strokeWidth={2.2}>
      <path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7" /><polyline points="16 6 12 2 8 6" /><line x1="12" y1="2" x2="12" y2="15" />
    </svg>
  ),
  // Share sheet rows (SetlistShareSheet): Send preview / Send a copy / Share with team.
  sharePreview: (
    <svg width="17" height="17" {...S} strokeWidth={1.8}>
      <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" /><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
    </svg>
  ),
  shareCopy: (
    <svg width="17" height="17" {...S} strokeWidth={1.8}>
      <rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  ),
  shareTeam: (
    <svg width="17" height="17" {...S} strokeWidth={1.8}>
      <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M23 21v-2a4 4 0 0 0-3-3.87" /><path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </svg>
  ),
  // Static snapshot of the beat bar, drawn mid-downbeat.
  beatBar: (
    <span className="flex items-center gap-[3px]" aria-hidden>
      <span className="w-1.5 h-2.5 rounded-full bg-amber-400" />
      <span className="w-1.5 h-2.5 rounded-full bg-slate-300/70 dark:bg-slate-600" />
      <span className="w-1.5 h-2.5 rounded-full bg-slate-300/70 dark:bg-slate-600" />
      <span className="w-1.5 h-2.5 rounded-full bg-slate-300/70 dark:bg-slate-600" />
    </span>
  ),
};

// Text-labelled controls, shown as the chip the app actually draws.
const chip = (label: string) => (
  <span className="text-[10px] font-semibold tracking-tight text-slate-600 dark:text-slate-300">{label}</span>
);

type Row = { icon: ReactNode; text: string };
// intro: optional line under the heading. tip: optional callout under the rows.
type Group = { title: string; intro?: ReactNode; rows: Row[]; tip?: string };

const GROUPS: Group[] = [
  {
    title: "Song library",
    rows: [
      { icon: ICON.camera, text: "Import from a photo of a chord chart — Worship+ reads it in." },
      { icon: ICON.file, text: "Import from a file, including SongBook Pro .sbp backups." },
      { icon: ICON.star, text: "Favourite a song, so it shows under Favourites." },
      { icon: ICON.sort, text: "Sort the list A–Z, by artist, by key or by recently used. In list view, the Song / Artist / Key headers sort too." },
      { icon: ICON.filter, text: "Filter the list by key (or favourites)." },
    ],
  },
  {
    title: "In a song",
    rows: [
      { icon: ICON.pencil, text: "Edit / read — switch between editing the chart and the read view." },
      { icon: ICON.markup, text: "Markup — draw freehand on the chart; tap again to leave. Beside ✏️ in the toolbar (edit and read view) and in the fullscreen header. From edit mode or an unlocked stage it switches to the read view first." },
      { icon: ICON.columns, text: "Column layout — Auto, 1 or 2 columns (plus 3 on wide screens)." },
      { icon: ICON.present, text: "Present — open fullscreen performance mode." },
      { icon: ICON.save, text: "Save — tap to save; the ▾ menu has more save options." },
      { icon: ICON.sparkle, text: "Generate Chords — add chords with AI (when available)." },
      { icon: ICON.tempo, text: "Tempo — the BPM chip on the Key line: BPM, time signature and the metronome. In fullscreen: ⚙ Quick Actions → MUSIC → Tempo & metronome." },
      { icon: chip("Capo"), text: "Capo — on the Key line; shifts the shapes you play, the sounding key stays put. In fullscreen: tap the Capo chip, or ⚙ Quick Actions → MUSIC → Capo." },
      { icon: ICON.link, text: "References — links to recordings and resources. ⚙ Quick Actions → REFERENCE → Link / ref song." },
      { icon: ICON.gear, text: "The ⚙ gear (Quick Actions) — section styles, export / share, print and delete song: ⚙ Quick Actions → ACTIONS." },
      { icon: ICON.diagrams, text: "Chord diagrams — show the shapes for the chords in this song." },
    ],
  },
  {
    title: "Performance mode",
    rows: [
      { icon: ICON.autoScrollBoth, text: "Auto-scroll — read view: the ▶ / ❚❚ button (phones: ⚙ Quick Actions → PLAYBACK → Auto-scroll). Fullscreen: the chevrons button in the bottom bar." },
      { icon: ICON.zoom, text: "Text size — read view: the + / − magnifier buttons (phones: ⚙ Quick Actions → TEXT & LAYOUT → Font (or A−/A+ in the bottom bar)). Fullscreen: A− / A+ in the bottom bar — one size for every song, synced to your account." },
      { icon: chip("V1"), text: "Section chips — jump straight to a verse, chorus or bridge." },
      { icon: ICON.prevNext, text: "Previous / next song in the setlist (read view)." },
      { icon: ICON.sectionPrevNext, text: "Fullscreen Prev / Next — step through sections; at either end they move to the previous / next song." },
      { icon: ICON.lock, text: "Stage Lock — fullscreen opens locked; unlock to edit on stage." },
      { icon: chip("Fit"), text: "Layout (fullscreen) — Scroll, or Fit: whole pages you swipe through." },
      { icon: ICON.play, text: "Metronome pill (edit and read view) — start and stop; it shows the current BPM." },
      { icon: ICON.beatBar, text: "Beat bar (fullscreen) — one block per beat, the downbeat in amber. No separate pill there." },
      { icon: ICON.sound, text: "Sound — the metronome clicks, accenting the downbeat." },
      { icon: ICON.silent, text: "Silent — the beat bar blinks and nothing is heard." },
    ],
  },
  {
    title: "Chords",
    rows: [
      { icon: chip("Tap"), text: "Tap a chord to edit it." },
      { icon: chip("＋"), text: "Tap a word — or the space above it — to add a chord there." },
      { icon: chip("↔"), text: "Drag a chord to move it onto another word." },
      { icon: chip("Hold"), text: "Long-press a chord for more: Edit, Duplicate, Delete. Deleted a chord by mistake? Tap Undo." },
    ],
  },
  {
    title: "Sharing a setlist",
    intro: (
      <>
        Tap{" "}
        <span className="inline-flex items-center gap-1 align-middle px-1.5 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-xs font-semibold">
          <span aria-hidden className="[&>svg]:w-3 [&>svg]:h-3">{ICON.share}</span>Share
        </span>{" "}
        on a setlist — three ways to share:
      </>
    ),
    rows: [
      { icon: ICON.sharePreview, text: "Send preview — a read-only link anyone can open (song list + keys, no account needed). For \"here's what we're playing.\"" },
      { icon: ICON.shareCopy, text: "Send a copy (.worship) — gives someone their own editable copy in Worship+. It won't stay in sync with yours." },
      { icon: ICON.shareTeam, text: "Share with team — the setlist shows up for everyone on the team, live; your changes appear for all of them. Tick several teams to share with more than one." },
    ],
    tip: "Copy = their own version to change. Team = one setlist everyone works on together.",
  },
];

export default function HelpModal({ onClose }: { onClose: () => void }) {
  return (
    <div
      className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-sm p-0 sm:p-4 print:hidden"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Help and icon guide"
    >
      <div
        className="w-full sm:max-w-lg bg-white dark:bg-slate-900 rounded-t-2xl sm:rounded-2xl border border-slate-200 dark:border-slate-700 shadow-2xl max-h-[88vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sticky top-0 z-10 px-5 py-4 bg-white/95 dark:bg-slate-900/95 backdrop-blur border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
          <div>
            <div className="font-semibold text-sm">Help &amp; icon guide</div>
            <div className="text-xs text-slate-500 dark:text-slate-400">What each button does.</div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="w-7 h-7 rounded-md flex items-center justify-center text-slate-500 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        <div className="px-5 py-4 space-y-5">
          {GROUPS.map((group) => (
            <section key={group.title} data-help-group={group.title}>
              <h2 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">
                {group.title}
              </h2>
              {group.intro && (
                <p data-help-intro className="text-sm text-slate-700 dark:text-slate-200 leading-snug mb-2">{group.intro}</p>
              )}
              <ul className="space-y-1">
                {group.rows.map((row, i) => (
                  <li key={i} className="flex items-center gap-3">
                    <span
                      aria-hidden
                      className="w-8 h-8 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 flex items-center justify-center shrink-0"
                    >
                      {row.icon}
                    </span>
                    <span className="text-sm text-slate-700 dark:text-slate-200 leading-snug">{row.text}</span>
                  </li>
                ))}
              </ul>
              {group.tip && (
                <p data-help-tip className="mt-2 flex items-start gap-2 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200/70 dark:border-amber-900/60 px-3 py-2 text-xs text-amber-800 dark:text-amber-200 leading-snug">
                  <span aria-hidden className="font-bold shrink-0">Tip</span>
                  <span>{group.tip}</span>
                </p>
              )}
            </section>
          ))}
        </div>
        <div className="h-safe-area-bottom" />
      </div>
    </div>
  );
}

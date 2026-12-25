"use client";

import { mixHex, readableColor } from "@/lib/contrast";
import { SELECTED } from "@/lib/selectedStyle";
import { FEATURE_AI_CHORDS } from "@/lib/flags";
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal, flushSync } from "react-dom";
import { useOnlineStatus } from "@/lib/offline/useOnlineStatus";
import Coachmark from "@/app/_components/Coachmark";
import ConfirmDialog from "@/app/_components/ConfirmDialog";
import PrintPreviewModal from "@/app/_components/PrintPreviewModal";
import QuickActionsPanel from "@/app/_components/QuickActionsPanel";
import MarkupOverlay from "@/app/_components/MarkupOverlay";
import { LineBubbles, useSongBubbles } from "@/app/_components/SongBubbles";
import SongReferences, { type SongLink } from "@/app/_components/SongReferences";
import ChordDiagramStrip, { type DiagramInstrument } from "@/app/_components/ChordDiagrams";
import { uniqueChordSymbols } from "@/lib/chords/diagrams";
import {
  CHORD_FONT_CLAMP,
  FONT_ZOOM_STEP,
  FONT_MIN_PX,
  FONT_MAX_PX,
  KEYS,
  capoChord,
  playKey,
  LYRIC_FONT_CLAMP,
  LINE_SPACING,
  LYRIC_FONT_SIZE_PX,
  PREFER_FLAT_KEYS,
  SECTION_PRESETS,
  chunkSectionsForColumns,
  type ColumnBlock,
  collectStyleKeys,
  cloneSection,
  defaultStyleForKey,
  effectiveWordIndex,
  accentLevel,
  beatDurationSeconds,
  beatsPerBar,
  detectProgression,
  findNearestWordIndex,
  getEffectiveStyle,
  getSectionColorKey,
  getSectionStyleKey,
  mapLine,
  noteToIndex,
  parseBareSectionLabel,
  resolveChartFontFamily,
  styleLabelFor,
  suggestedCapoForKey,
  tokenizeWords,
  transposeChord,
  uid,
  DEFAULT_TIME_SIGNATURE,
  TIME_SIGNATURES,
  vocalKeySuggestion,
  wordStartOffset,
  type ChartFont,
  type Chord,
  type EditorPrefs,
  type ColumnPref,
  isColumnPref,
  type Line,
  type Section,
  type SectionStyle,
  type SectionStyles,
  type Settings,
  type Song,
} from "@/lib/song";
import { keepChordVisible } from "@/lib/keepChordVisible";
import type { PoliceReport } from "@/lib/import/chordPolice";
import SwipeDebug, { swipeDbg } from "./SwipeDebug"; // TEMPORARY (?swipedebug=1)

type ViewMode = "standard" | "split-2" | "split-3";

// Paged Fit mode. A page block is a ColumnBlock (a section, or a line-boundary
// slice of one) plus: `cont` = a continuation of a section begun on an earlier
// column/page (gets a "LABEL (cont.)" header); `breakBefore` = starts a new
// column within the page (forced column break, so the browser's flow matches
// the measured packing exactly).
type FitPageBlock = ColumnBlock & { cont: boolean; breakBefore: boolean };
type FitLayout = {
  key: string;            // inputs this layout was measured for (see fitKey)
  pages: FitPageBlock[][];
  font: number;           // lyric font px used for every page
  cols: number;           // columns per page
  height: number;         // card (viewport) height
  pageH: number;          // usable column height
  startPage: number;      // page to show first (keeps the reader's place on re-pagination)
  docTop: number;         // card top in SCROLL-INDEPENDENT coordinates at measure time
  bottomLimit: number;    // page bottom limit (viewport px) at measure time
  // Regular view only: "natural" = page sized below the card's place with the
  // window at the top; "screen" = page sized to the whole screen area (phones),
  // card scrolled up under the app header. Presenter: "natural".
  mode: "natural" | "screen";
  screenTop: number;      // app-header bottom (viewport px) used for "screen" mode
};
// Fit's DEFAULT minimum (A−/A+ at 0 steps): auto-fit never shrinks below this
// on its own; past it, Fit adds pages instead. A reader can lower it with A−,
// down to the hard floor FONT_MIN_PX (10px).
const MIN_PAGE_FONT = 14;
// Room reserved at the bottom of the card for the "Page x / n" indicator.
const FIT_INDICATOR_H = 26;
// Auto-fit ceiling (px). Auto-fit MINIMISES PAGES: it never inflates text to
// fill a page — at the fewest-pages count it uses at most this compact size
// (empty space at a page's bottom is fine). A+ is how a reader goes bigger.
// FIT_MIN_COL_W: the narrowest column the Columns: Auto search will use.
const FIT_AUTO_MAX_FONT = 16;
// "Fit whole song to one page" may use narrower columns than Auto's
// FIT_MIN_COL_W to get the song onto one page.
const ONE_PAGE_MIN_COL_W = 160;
const FIT_MIN_COL_W = 240;
// Bottom edge of the Fit page: the viewport bottom, or — presenting — just
// above the always-visible presenter bottom bar.
function fitBottomLimit(root: HTMLElement | null, presenting: boolean): number {
  const bar = presenting ? root?.querySelector<HTMLElement>("[data-present-bar]") : null;
  return bar ? bar.getBoundingClientRect().top - 8 : window.innerHeight - 16;
}
// Regular (non-presenter) view: the screen area a Fit page may use, in VIEWPORT
// px and independent of scrolling — below the sticky app header, above the
// phone bottom nav (or the window bottom), with the same 8–16px margins.
function fitScreenArea(): { top: number; bottom: number } {
  const header = document.querySelector<HTMLElement>("[data-app-header]");
  const nav = document.querySelector<HTMLElement>("[data-bottom-nav]");
  const top = header && getComputedStyle(header).position !== "static" ? Math.max(0, header.getBoundingClientRect().bottom) : 0;
  const navTop = nav && nav.getBoundingClientRect().height > 0 ? nav.getBoundingClientRect().top - 8 : Infinity;
  return { top, bottom: Math.min(window.innerHeight - 16, navTop) };
}
// Phones (shortest screen side under this) get "screen" pages: the whole screen
// area, with the card scrolled up to sit just under the app header — the
// song's own header/toolbars take most of a phone screen. Tablets keep the
// "natural" page below the song header, exactly as before.
const FIT_PHONE_MAX_SIDE = 600;
// Edit/read landing mode. Touch devices (same test the old default used) are
// presenter-first: songs always open read-only and the edit toggle is per-song
// only, so it is never saved. Desktop saves the choice in "wp-edit-mode-v1".
const isTouchDevice = () => typeof navigator !== "undefined" && (navigator.maxTouchPoints ?? 0) > 0;
const persistEditMode = (on: boolean) => {
  if (isTouchDevice()) return;
  try { localStorage.setItem("wp-edit-mode-v1", String(on)); } catch {}
};
// v2: A−/A+ used to switch Auto-fit OFF device-wide (and it stayed off for
// every song). They now move the Fit minimum instead, so the stale v1 "false"
// left by that trap is ignored — Auto-fit is on again unless turned off in ⚙.
// Chord long-press menu row: ≥ 44px tall on touch screens so no touch area has
// to grow past (and overlap) its row.
const CHORD_MENU_ROW = "w-full text-left px-3 py-1.5 [@media(pointer:coarse)]:min-h-[44px] text-sm flex items-center gap-2";
const FIT_AUTO_KEY = "wp-fit-auto-v2";
// How far the song view is scrolled: the window in the regular view, the
// presenter's own scroller while presenting.
function fitScrollOffset(root: HTMLElement | null, presenting: boolean): number {
  return presenting ? (root?.scrollTop ?? 0) : window.scrollY;
}
// Presenter Prev / Next: active (lavender) vs dimmed (muted grey — nothing
// before / after: first page with no previous song, last page with no next).
const NAV_ACTIVE = "bg-[#efe9fe] dark:bg-[#2a2440] text-[#8574f0] dark:text-[#b3a3ff] hover:bg-[#e6defd] dark:hover:bg-[#332b4f]";
const NAV_DIM = "bg-slate-100 dark:bg-slate-800/60 text-slate-400 dark:text-slate-500 cursor-default";
type Complexity = "simple" | "standard" | "complex";

// Show-once new-user coachmarks. Each tip id is tracked in localStorage so it
// fires at most once, ever, in context — never all at once.
const TIPS_KEY = "wp-tips-seen-v1";
type TipId = "chord" | "line-toolbar" | "performance";
function getSeenTips(): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(TIPS_KEY) || "{}") as Record<string, boolean>;
  } catch {
    return {};
  }
}
function markTipSeen(id: TipId) {
  try {
    localStorage.setItem(TIPS_KEY, JSON.stringify({ ...getSeenTips(), [id]: true }));
  } catch {
    /* localStorage unavailable — tip just won't persist as seen */
  }
}

// Retired: per-song font zoom (wp-song-view-v1). Text size is now ONE per-user
// preference (prefs.fontOffset); the old per-song map is removed on first open.
const SONG_VIEW_KEY = "wp-song-view-v1";
// Chart column count is a DISPLAY preference, not song content: kept per USER
// (prefs.columns, synced across devices), separately for portrait and
// landscape, so rotating applies the right layout on its own. "auto" picks the
// count that fits the screen per song; 1 / 2 / 3 is a pinned override that
// sticks until the reader goes back to Auto. Same value drives edit mode and
// present mode. wp-columns-v1 is the older per-DEVICE copy, read only as the
// fallback until the account has a value.
type Orientation = "portrait" | "landscape";
const COLUMNS_KEY = "wp-columns-v1";
function readColumnPrefs(): Record<Orientation, ColumnPref> {
  try {
    const raw = JSON.parse(localStorage.getItem(COLUMNS_KEY) || "{}") as Partial<Record<Orientation, unknown>>;
    return {
      portrait: isColumnPref(raw.portrait) ? raw.portrait : "auto",
      landscape: isColumnPref(raw.landscape) ? raw.landscape : "auto",
    };
  } catch {
    return { portrait: "auto", landscape: "auto" };
  }
}
const viewModeFor = (cols: number): ViewMode => (cols >= 3 ? "split-3" : cols === 2 ? "split-2" : "standard");

// Edit / Markup toggle icons — exact path data lifted from Lucide's `square-pen`
// and `highlighter` glyphs (ISC-licensed), inlined to match this codebase's
// inline-SVG convention rather than pull in the lucide-react dependency.
// Toolbar buttons. At REST they all match (light-grey rounded square, slate
// icon — same as highlighter / link / more), so the row looks uniform.
//   • Edit: a toggle — the round lavender circle (#efe9fe / #e0d6fb border /
//     #6350ef icon; dark #2a2440 / #3a3358 / #b3a3ff) shows while edit mode
//     is ON.
//   • Play (perform): a plain momentary button that LAUNCHES fullscreen
//     perform mode — no active/selected state, no circle.
// Same size in every state (32px / 36px on sm+), so toggling never shifts the
// layout or wraps the toolbar.
// Save (primary action): the app-wide primary purple #735fee — lighter than
// the old indigo so it no longer dominates, white text still 4.56:1 (AA).
const SAVE_BTN =
  "bg-[#735fee] hover:bg-[#6650e6] active:bg-[#5a46dc] text-white shadow-sm shadow-violet-500/20 transition-colors";

const TOOLBAR_BTN =
  "h-8 w-8 sm:h-9 sm:w-9 shrink-0 border flex items-center justify-center transition-colors";
const TOOLBAR_BTN_REST =
  "rounded-lg border-transparent bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300";
const TOOLBAR_BTN_ACTIVE =
  "rounded-full bg-[#efe9fe] border-[#e0d6fb] text-[#6350ef] dark:bg-[#2a2440] dark:border-[#3a3358] dark:text-[#b3a3ff]";

// Edit — "pencil + line".
function PencilLineIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
      <path d="m15 5 3 3" />
    </svg>
  );
}

function HighlighterIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="m9 11-6 6v3h9l3-3" />
      <path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4" />
    </svg>
  );
}

// Coachmark anchors (stable refs so the bubble's position effect doesn't re-run
// every render). The chord tip prefers a real word, falling back to the line.
const CHORD_TIP_ANCHORS = ["[data-word-text]", "[data-fit-line]"];

export type SetlistContext = {
  setlistId: string;
  setlistName: string;
  total: number;
  currentIndex: number;
  onPrev: (() => void) | null;
  onNext: (() => void) | null;
  // Private per-musician version of THIS setlist slot (absent until the
  // feature's migration exists). `isMine` = the open song is my private
  // version; otherwise `onMake` creates one from the editor's live song.
  privateVersion?: {
    isMine: boolean;
    inLibrary: boolean;
    canShare: boolean;
  };
};

export type PrivateVersionAction = "make" | "share" | "library" | "discard";

type Props = {
  song: Song;
  // Brand-new song (not yet saved by the user) — on touch it opens editable;
  // every other song opens in the read/presenter view.
  isNewSong?: boolean;
  onChange: (song: Song) => void;
  settings: Settings;
  onSettingsChange: (s: Settings) => void;
  isDark: boolean;
  onPrint: () => void;
  onExport: () => void;
  onPasteSong: () => void;
  onSave: () => void;
  onSaveAsCopy: (title: string, song: Song) => void;
  onDelete: () => void;
  // Permission lock for team content: false when a plain team member opens a
  // shared song they can't edit. Forces read-only, hides the edit toggle / Save
  // / Delete, and leaves "Save as copy" (duplicate to my library) available.
  // RLS is the real gate; this is UI convenience. Defaults to true.
  canEdit?: boolean;
  // True while a bottom-left offline indicator (Offline / Saving for offline… /
  // Offline ready) is showing, so the metronome pill lifts above it — they share
  // the bottom-left corner otherwise.
  offlineIndicatorActive?: boolean;
  // When true (set by the "AI Chords" flow after a lyrics paste), the editor
  // auto-opens the Generate Chords sheet once, then calls onAutoGenerateConsumed.
  autoGenerateChords?: boolean;
  onAutoGenerateConsumed?: () => void;
  // Plan gating: AI chord generation is a paid feature. When false, tapping
  // Generate Chords (or the auto-open flow) calls onRequireUpgrade instead.
  canUseAiChords: boolean;
  onRequireUpgrade: () => void;
  isDirty: boolean;
  currentUserId: string;
  setlistContext: SetlistContext | null;
  // Private setlist version actions (see SetlistContext.privateVersion).
  // "make" builds from the editor's live song.
  onPrivateVersion?: (action: PrivateVersionAction, live: Song) => void;
  sectionStyles: SectionStyles;
  onSectionStylesChange: (s: SectionStyles) => void;
  onSectionStylesSave: (s: SectionStyles) => void | Promise<void>;
  // Song-view display prefs (layout / text size / columns) — ONE per user for
  // every song; the page applies them at once and saves them (batched).
  onViewPrefsChange?: (patch: Partial<EditorPrefs>) => void;
  showToast: (msg: string) => void;
  // Shows "<message> — Undo"; calling `restore` puts the content back. Used so
  // a stray tap can never silently wipe a section.
  onUndoableDelete?: (message: string, restore: () => void) => void;
  bubbleAuthors: Record<string, string>;
  // Reference links (YouTube etc.) for this song + their CRUD, owned by the page
  // so they mirror to the offline cache. Edit gating reuses `canEdit`.
  songLinks: SongLink[];
  onAddLink: (songId: string, url: string, title: string) => Promise<void>;
  onUpdateLink: (id: string, patch: { url?: string; title?: string }) => Promise<void>;
  onDeleteLink: (id: string) => void;
  onReorderLinks: (songId: string, orderedIds: string[]) => Promise<void>;
  onBack: () => void;
  // Reports the editor's read-only (performance/view) state to the shell so it
  // can auto-collapse the left nav for full-width playing. Fires on mount and
  // whenever the edit/read toggle flips.
  onReadOnlyChange?: (readOnly: boolean) => void;
  // Markup mode is a focused drawing mode; the shell hides the bottom nav while on.
  onMarkupModeChange?: (markupOn: boolean) => void;
  // Fullscreen present-mode lifted state. SongEditor is keyed by song id, so it
  // REMOUNTS when present mode crosses to the next setlist song — this pair keeps
  // "presenting" alive across that remount: the parent stores it and re-seeds the
  // fresh mount so the reader stays fullscreen. Null/absent for standalone use.
  initialPresenting?: boolean;
  onPresentChange?: (presenting: boolean) => void;
  // Photo import: what the chord-policing pass did to this unsaved draft
  // (lib/import/chordPolice.ts). Drives the amber review banner; flagged chords
  // carry `review` on the chord itself.
  importReport?: PoliceReport | null;
  onDismissImportReport?: () => void;
};

// Small chord-name input used both when adding a chord to a word and when
// editing an existing one. A `done` ref makes Enter/Escape authoritative so the
// follow-on blur (fired when the input unmounts) can't double-commit or
// resurrect a cancelled edit.
function ChordInput({
  defaultValue = "",
  fontSize,
  onCommit,
  onCancel,
  hint,
}: {
  defaultValue?: string;
  fontSize: string;
  onCommit: (value: string) => void;
  onCancel: () => void;
  // Photo-import review: "Read as CHm7" under the field while a flagged chord is open.
  hint?: string;
}) {
  const done = useRef(false);
  // Caret at the END, nothing selected: selected text made Android show its
  // Cut / Copy / Select-all toolbar over the chart every time a chord opened.
  // On touch the browser's follow-up mouse events from the opening tap land on
  // the new field and move the caret to the tap point — so for a moment after
  // opening, put it back at the end.
  const openedAt = useRef(0);
  const caretToEnd = (el: HTMLInputElement) => { const n = el.value.length; try { el.setSelectionRange(n, n); } catch { /* not a text input */ } };
  const afterOpeningTap = (el: HTMLInputElement) => { if (performance.now() - openedAt.current < 800) caretToEnd(el); };
  // Keep the field above the on-screen keyboard while it's open (all platforms).
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => keepChordVisible(inputRef.current), []);
  const field = (
    <input
      ref={inputRef}
      data-kb-managed
      autoFocus
      defaultValue={defaultValue}
      size={Math.max(3, defaultValue.length + 1)}
      onFocus={(e) => { openedAt.current = performance.now(); caretToEnd(e.target); }}
      onMouseUp={(e) => afterOpeningTap(e.currentTarget)}
      onClick={(e) => afterOpeningTap(e.currentTarget)}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          done.current = true;
          onCommit((e.target as HTMLInputElement).value);
        } else if (e.key === "Escape") {
          done.current = true;
          onCancel();
        }
      }}
      onBlur={(e) => {
        if (done.current) return;
        done.current = true;
        onCommit(e.target.value);
      }}
      className="font-bold bg-[#f3f0ff] dark:bg-[#2a2440] text-[#6350ef] dark:text-[#d9d0ff] outline-none rounded px-1 py-0.5 ring-2 ring-[#735fee]"
      style={{ fontSize }}
    />
  );
  if (!hint) return field;
  return (
    <span className="relative inline-block">
      {field}
      <span data-chord-review-hint className="absolute left-0 top-full mt-1 z-20 whitespace-nowrap rounded-md bg-amber-50 dark:bg-amber-950 border border-amber-300 dark:border-amber-800 text-amber-800 dark:text-amber-200 text-[11px] font-medium leading-none px-1.5 py-1 shadow-sm pointer-events-none">
        {hint}
      </span>
    </span>
  );
}

/* Photo-import review banner (unsaved draft only). Counts are live: the flagged
   number drops as chords are checked. Silent high-confidence fixes aren't listed. */
function ImportReviewBanner({ report, flagged, canEdit, onNext, onAcceptAll, onDismiss }: {
  report: PoliceReport; flagged: number; canEdit: boolean;
  onNext: () => void; onAcceptAll: () => void; onDismiss: () => void;
}) {
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  const quote = (xs: string[]) => xs.slice(0, 4).map((x) => `“${x}”`).join(", ") + (xs.length > 4 ? ` +${xs.length - 4}` : "");
  const parts: string[] = [];
  if (report.removed.length) parts.push(`${plural(report.removed.length, "non-chord mark")} removed`);
  if (report.unreadable.length) parts.push(`couldn’t read ${quote(report.unreadable)}`);
  if (report.droppedLines.length) parts.push(`removed ${quote(report.droppedLines)}`);
  if (report.keyFromHeader) parts.push(`key set to ${report.keyFromHeader} from the chart header`);
  if (!flagged && !parts.length) return null;
  return (
    <div data-import-review role="status" className="mb-3 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-100 px-3 py-2.5 flex items-start gap-2">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0 mt-0.5 text-amber-600 dark:text-amber-400"><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
      <div className="flex-1 min-w-0 text-sm leading-snug">
        {flagged > 0 && <div data-import-review-count className="font-semibold">{plural(flagged, "chord")} {flagged === 1 ? "needs" : "need"} a quick check</div>}
        {parts.length > 0 && <div className="text-xs text-amber-800 dark:text-amber-200 mt-0.5 break-words">{parts.join(" · ")}</div>}
        {flagged > 0 && canEdit && (
          <div className="flex flex-wrap gap-2 mt-2">
            <button type="button" onClick={onNext} className="h-7 px-2.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-white text-xs font-semibold">Check next</button>
            <button type="button" onClick={onAcceptAll} className="h-7 px-2.5 rounded-lg border border-amber-400 dark:border-amber-700 text-amber-900 dark:text-amber-100 text-xs font-medium hover:bg-amber-100 dark:hover:bg-amber-900/40">Accept all</button>
          </div>
        )}
      </div>
      <button type="button" onClick={onDismiss} aria-label="Dismiss import review" className="shrink-0 w-6 h-6 rounded-md flex items-center justify-center text-amber-700 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/40">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
      </button>
    </div>
  );
}

function ToolBtn({
  onClick,
  disabled,
  title,
  children,
  tone = "neutral",
}: {
  onClick: () => void;
  disabled?: boolean;
  title: string;
  children: React.ReactNode;
  tone?: "neutral" | "accent" | "danger";
}) {
  const toneClasses =
    tone === "accent"
      ? "text-[#6350ef] dark:text-[#b3a3ff] hover:bg-[#f3f0ff] dark:hover:bg-[#2a2440]/60"
      : tone === "danger"
        ? "text-slate-500 dark:text-slate-400 hover:text-[#d06a86] dark:hover:text-rose-300 hover:bg-[#fbeef2] dark:hover:bg-rose-950/40"
        : "text-slate-500 dark:text-slate-400 hover:text-[#6350ef] dark:hover:text-[#b3a3ff] hover:bg-slate-100 dark:hover:bg-slate-800";
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={title}
      className={`w-8 h-8 rounded-md flex items-center justify-center disabled:opacity-30 disabled:cursor-not-allowed transition-colors ${toneClasses}`}
    >
      {children}
    </button>
  );
}

function PasteHint({
  label,
  onClick,
}: {
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full py-2.5 rounded-lg border-2 border-dashed border-[#c9bdfb] dark:border-[#5a46dc] text-[#6350ef] dark:text-[#b3a3ff] text-sm font-medium hover:bg-[#f3f0ff] dark:hover:bg-[#2a2440]/40 hover:border-[#9d8bff] dark:hover:border-[#735fee] transition-colors flex items-center justify-center gap-2 print:hidden"
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="9" y="9" width="13" height="13" rx="2" />
        <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
      </svg>
      <span>
        Paste Section <span className="font-semibold">&ldquo;{label}&rdquo;</span> here
      </span>
    </button>
  );
}

// ── Responsive helpers ──────────────────────────────────────────────────────
// Below this width 3 chart columns are too narrow to read (see storedViewMode).
const NARROW_SCREEN_QUERY = "(max-width: 699px)";
function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (cb) => {
      const mq = window.matchMedia(query);
      mq.addEventListener("change", cb);
      return () => mq.removeEventListener("change", cb);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

function ViewToggle({
  pref,
  effective,
  onChange,
  allowThree = true,
}: {
  pref: ColumnPref;            // the reader's choice for this orientation
  effective: ViewMode;         // what's on screen (Auto's resolved count)
  onChange: (m: ViewMode | "auto") => void;
  // false on narrow screens: 3 columns don't fit, so the option is hidden.
  allowThree?: boolean;
}) {
  const btn = (mode: ViewMode | "auto", label: string, icon: React.ReactNode) => {
    const active = mode === "auto" ? pref === "auto" : pref !== "auto" && viewModeFor(pref) === mode;
    return (
      <button
        key={mode}
        type="button"
        onClick={() => onChange(mode)}
        title={label}
        aria-label={label}
        aria-pressed={active}
        className={`${mode === "auto" ? "text-[12px] font-semibold" : ""} px-[7px] max-[341px]:px-[5px] h-8 sm:h-9 flex items-center justify-center transition-colors ${
          active
            ? SELECTED
            : "bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
        }`}
      >
        {icon}
      </button>
    );
  };
  const autoCount = effective === "split-3" ? 3 : effective === "split-2" ? 2 : 1;
  return (
    <div
      className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 seg-group"
      role="group"
      aria-label="View mode"
    >
      {btn("auto", `Auto columns (fits the screen — now ${autoCount})`, "Auto")}
      {btn(
        "standard",
        "Standard view (1 column)",
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <rect x="5" y="3" width="14" height="18" rx="1.5" />
        </svg>,
      )}
      {btn(
        "split-2",
        "Split 2 columns",
        <svg width="16" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3" y="3" width="8" height="18" rx="1.5" />
          <rect x="13" y="3" width="8" height="18" rx="1.5" />
        </svg>,
      )}
      {allowThree && btn(
        "split-3",
        "Split 3 columns",
        <svg width="18" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <rect x="2" y="3" width="5.5" height="18" rx="1.5" />
          <rect x="9.25" y="3" width="5.5" height="18" rx="1.5" />
          <rect x="16.5" y="3" width="5.5" height="18" rx="1.5" />
        </svg>,
      )}
    </div>
  );
}

function flowPrefix(label: string): string {
  const t = label.trim().toLowerCase();
  if (/^pre[\s-]?chorus\b/.test(t)) return "PC";
  if (/^intro\b/.test(t)) return "Intro";
  if (/^outro\b/.test(t)) return "Outro";
  if (/^tag\b/.test(t)) return "Tag";
  if (/^interlude\b/.test(t)) return "Int";
  if (/^instrumental\b/.test(t)) return "Inst";
  if (/^chorus\b/.test(t)) return "C";
  if (/^verse\b/.test(t)) return "V";
  if (/^bridge\b/.test(t)) return "B";
  const word = label.trim().split(/\s+/)[0] ?? "?";
  return word.slice(0, 4);
}

function flowLabels(sections: Section[]): string[] {
  const prefixes = sections.map((s) => flowPrefix(s.label));
  const counts: Record<string, number> = {};
  prefixes.forEach((p) => { counts[p] = (counts[p] || 0) + 1; });
  const seen: Record<string, number> = {};
  return prefixes.map((p) => {
    seen[p] = (seen[p] || 0) + 1;
    return counts[p] > 1 ? `${p}${seen[p]}` : p;
  });
}

// Label for a duplicated section: keep the original's stem (its label minus any
// trailing number) and assign the next index among sections sharing that stem,
// so duplicating "Verse 1" → "Verse 2", "Chorus" → "Chorus 2". The flow bar's
// own prefix numbering (flowLabels) then renders it as the next chip (V2, C2…).
function nextDuplicateLabel(sections: Section[], label: string): string {
  const stem = label.replace(/\s*\d+\s*$/, "").trim() || label.trim();
  if (!stem) return label;
  const esc = stem.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`^${esc}\\b`, "i");
  const count = sections.filter((s) => re.test(s.label.trim())).length;
  return `${stem} ${count + 1}`;
}

// Surfaces chord / chip colours are checked against (see readableColor).
const CARD_BG_LIGHT = "#ffffff";
const CARD_BG_DARK = "#0f172a";
const PAGE_BG_LIGHT = "#f8fafc";
const PAGE_BG_DARK = "#020617";


function SongFlowBar({
  sections, sectionStyles, activeId, readOnly, onScrollTo, onReorder, onRename, onDuplicate, onDelete, compact = false, isDark = false,
}: {
  isDark?: boolean;
  sections: Section[];
  sectionStyles: SectionStyles;
  activeId: string | null;
  readOnly: boolean;
  onScrollTo: (id: string) => void;
  onReorder: (fromId: string, toIndex: number) => void;
  onRename: (id: string, label: string) => void;
  onDuplicate: (id: string) => void;
  onDelete: (id: string) => void;
  // Drops the outer bottom margin — used when embedded in the present-mode
  // revealed-controls top bar (which supplies its own spacing).
  compact?: boolean;
}) {
  const [dragId, setDragId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  // Long-press (touch) / right-click (desktop) context menu, anchored as a fixed
  // popover at x/y (the flow bar is a scroll container, so an absolute child
  // would be clipped). confirmDeleteId drives the delete confirmation.
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const suppressClickRef = useRef(false);
  const clickTimerRef = useRef<number | null>(null);
  const longPressRef = useRef<number | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const sectionsRef = useRef(sections);
  useEffect(() => { sectionsRef.current = sections; }, [sections]);
  const labels = flowLabels(sections);

  // Dismiss the chip menu on Escape or window blur. Outside-click dismissal is
  // handled by a backdrop element rendered with the menu (see the portal below) —
  // a document-level pointer listener races the very gesture that opens the menu
  // (right-click / long-press), which closed it before it could show.
  useEffect(() => {
    if (!menu) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setMenu(null); };
    const onBlur = () => setMenu(null);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onBlur);
    };
  }, [menu]);

  if (sections.length === 0) return null;

  // Open the chip menu near the chip, clamped to the viewport. Marks the next
  // click as suppressed so a long-press doesn't also scroll-to the section.
  const openMenu = (chipId: string, x: number, y: number) => {
    suppressClickRef.current = true;
    window.setTimeout(() => { suppressClickRef.current = false; }, 400);
    setMenu({ id: chipId, x: Math.min(x, window.innerWidth - 170), y: Math.min(y, window.innerHeight - 110) });
  };

  const startDrag = (e: React.PointerEvent<HTMLDivElement>, chipId: string) => {
    if (readOnly || editingId === chipId) return;
    // Right-click / Ctrl-click (macOS) are context-menu gestures, not drags or
    // long-presses — let onContextMenu handle them; don't arm the drag/long-press.
    if ((e.button !== undefined && e.button !== 0) || e.ctrlKey) return;
    const startX = e.clientX;
    const startY = e.clientY;
    const pointerId = e.pointerId;
    const chipEl = e.currentTarget as HTMLElement;
    let didDrag = false;
    let menuOpened = false;

    const clearLongPress = () => {
      if (longPressRef.current !== null) {
        window.clearTimeout(longPressRef.current);
        longPressRef.current = null;
      }
    };

    // Long-press (held still ~450ms) opens the chip menu. Movement past the drag
    // threshold cancels it (that gesture is a reorder); pointer-up cancels it too.
    longPressRef.current = window.setTimeout(() => {
      longPressRef.current = null;
      if (didDrag) return;
      menuOpened = true;
      const r = chipEl.getBoundingClientRect();
      openMenu(chipId, r.left, r.bottom + 4);
    }, 450);

    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      if (menuOpened) return; // menu already open — don't also start a reorder
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!didDrag && Math.hypot(dx, dy) > 6) {
        didDrag = true;
        clearLongPress();
        setDragId(chipId);
      }
      if (!didDrag) return;
      ev.preventDefault();

      const container = containerRef.current;
      if (!container) return;
      const current = sectionsRef.current;
      const curIdx = current.findIndex((s) => s.id === chipId);
      if (curIdx === -1) return;

      const others: HTMLElement[] = [];
      container.querySelectorAll<HTMLElement>("[data-chip-id]").forEach((el) => {
        if (el.dataset.chipId && el.dataset.chipId !== chipId) others.push(el);
      });

      let targetIdx = others.length;
      for (let k = 0; k < others.length; k++) {
        const r = others[k].getBoundingClientRect();
        if (ev.clientX < r.left + r.width / 2) { targetIdx = k; break; }
      }

      if (targetIdx !== curIdx) onReorder(chipId, targetIdx);
    };

    const finish = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      clearLongPress();
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      // Suppress the trailing click (scroll-to) after a drag or a long-press menu.
      if (didDrag || menuOpened) {
        suppressClickRef.current = true;
        window.setTimeout(() => { suppressClickRef.current = false; }, 100);
      }
      setDragId(null);
    };

    window.addEventListener("pointermove", move, { passive: false });
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
  };

  const handleClick = (chipId: string) => {
    if (suppressClickRef.current) return;
    if (editingId === chipId) return;
    if (clickTimerRef.current !== null) {
      window.clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
    }
    clickTimerRef.current = window.setTimeout(() => {
      onScrollTo(chipId);
      clickTimerRef.current = null;
    }, 220);
  };

  const handleDoubleClick = (chipId: string) => {
    if (clickTimerRef.current !== null) {
      window.clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
    }
    if (!readOnly) setEditingId(chipId);
  };

  return (
    <div className={(compact ? "" : "mb-2 sm:mb-4") + " print:hidden"}>
      <div ref={containerRef} className="flex items-center gap-1.5 overflow-x-auto pt-2 pb-3.5 -mt-2 -mb-2 -mx-1 px-1">
        {sections.map((s, i) => {
          const isActive = s.id === activeId;
          const isEditing = editingId === s.id;
          const isDragging = dragId === s.id;
          const chipColor = getEffectiveStyle(getSectionStyleKey(s.label), sectionStyles.styles).chordColor;
          const chipStyle: React.CSSProperties = { touchAction: readOnly || isEditing ? "auto" : "none" };
          // Selected chip = shared lavender SELECTED style (via className); the
          // others keep their per-section colour tint.
          if (!isActive) {
            // Tint = section colour at 15% over the page; text forced to AA on that tint.
            const tint = mixHex(chipColor, isDark ? PAGE_BG_DARK : PAGE_BG_LIGHT, 0.15);
            chipStyle.backgroundColor = tint;
            chipStyle.color = readableColor(chipColor, tint);
          }
          return (
            <div
              key={s.id}
              data-chip-id={s.id}
              onPointerDown={(e) => startDrag(e, s.id)}
              onClick={() => handleClick(s.id)}
              onDoubleClick={(e) => { e.preventDefault(); handleDoubleClick(s.id); }}
              onContextMenu={readOnly ? undefined : (e) => { e.preventDefault(); openMenu(s.id, e.clientX, e.clientY); }}
              title={readOnly ? s.label : `${s.label} — double-click to rename, drag to reorder, long-press for more`}
              style={chipStyle}
              className={
                "shrink-0 h-7 px-3 rounded-full text-xs font-semibold transition-all select-none flex items-center justify-center text-center " +
                (readOnly ? "cursor-pointer " : "cursor-grab active:cursor-grabbing ") +
                (isActive ? SELECTED : "hover:opacity-80") +
                (isDragging ? " opacity-60 scale-105" : "")
              }
            >
              {isEditing ? (
                <input
                  autoFocus
                  defaultValue={s.label}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => e.stopPropagation()}
                  onFocus={(e) => e.target.select()}
                  onBlur={(e) => {
                    const v = e.target.value.trim();
                    if (v && v !== s.label) onRename(s.id, v);
                    setEditingId(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      const v = (e.target as HTMLInputElement).value.trim();
                      if (v && v !== s.label) onRename(s.id, v);
                      setEditingId(null);
                    } else if (e.key === "Escape") {
                      setEditingId(null);
                    }
                  }}
                  className="bg-transparent outline-none text-xs font-semibold w-24 text-center placeholder:text-current"
                />
              ) : (
                labels[i]
              )}
            </div>
          );
        })}
      </div>

      {menu && typeof document !== "undefined" && createPortal(
        <>
          {/* Transparent backdrop: outside-click/right-click closes the menu.
              It exists only after the menu opens, so the opening gesture can't
              trigger it (unlike a document-level pointer listener). */}
          <div
            className="fixed inset-0 z-[60]"
            onClick={() => setMenu(null)}
            onContextMenu={(e) => { e.preventDefault(); setMenu(null); }}
          />
          <div
            role="menu"
            style={{ left: menu.x, top: menu.y }}
            onContextMenu={(e) => e.preventDefault()}
            className="fixed z-[61] min-w-[160px] py-1 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 shadow-xl shadow-slate-900/20"
          >
            <button
              type="button"
              onClick={() => { onDuplicate(menu.id); setMenu(null); }}
              className="w-full text-left px-3 py-1.5 text-sm hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 flex items-center gap-2"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="9" y="9" width="13" height="13" rx="2" />
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
              </svg>
              Duplicate section
            </button>
            {sections.length > 1 && (
              <button
                type="button"
                onClick={() => { setConfirmDeleteId(menu.id); setMenu(null); }}
                className="w-full text-left px-3 py-1.5 text-sm text-[#d06a86] dark:text-rose-300 hover:bg-[#fbeef2] dark:hover:bg-rose-950/40 flex items-center gap-2"
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="3 6 5 6 21 6" />
                  <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                  <path d="M10 11v6M14 11v6" />
                  <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
                </svg>
                Delete section
              </button>
            )}
          </div>
        </>,
        document.body,
      )}

      {confirmDeleteId && (
        <ConfirmDialog
          title="Delete section?"
          message={`Delete ${sections.find((s) => s.id === confirmDeleteId)?.label ?? "this section"}? This removes the section and its lines.`}
          confirmLabel="Delete"
          onCancel={() => setConfirmDeleteId(null)}
          onConfirm={() => { onDelete(confirmDeleteId); setConfirmDeleteId(null); }}
        />
      )}
    </div>
  );
}

function SegBtn({ active, onClick, children, disabled }: { active: boolean; onClick: () => void; children: React.ReactNode; disabled?: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled}
      className={
        "h-7 px-2.5 text-xs font-medium transition-colors flex-1 " +
        (disabled ? "opacity-40 cursor-not-allowed " : "") +
        (active
          ? SELECTED
          : "bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800")
      }>
      {children}
    </button>
  );
}

function SectionStylesPanel({
  song, settings, onChange, onSave, onClose,
}: {
  song: Song;
  settings: SectionStyles;
  onChange: (s: SectionStyles) => void;
  onSave: (s: SectionStyles) => void | Promise<void>;
  onClose: () => void;
}) {
  const allKeys = collectStyleKeys(song.sections, settings.styles);

  const updateStyle = (key: string, patch: Partial<SectionStyle>) => {
    const existing = settings.styles[key] ?? defaultStyleForKey(key);
    onChange({ ...settings, styles: { ...settings.styles, [key]: { ...existing, ...patch } } });
  };
  const updatePrefs = (patch: Partial<EditorPrefs>) => {
    onChange({ ...settings, prefs: { ...settings.prefs, ...patch } });
  };

  return (
    <div className="fixed inset-0 z-50 print:hidden">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <aside className="absolute right-0 top-0 bottom-0 w-full sm:w-[26rem] bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col">
        <header className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <h2 className="font-semibold text-base">Editor styles</h2>
          <button type="button" onClick={onClose} aria-label="Close"
            className="w-8 h-8 rounded-md flex items-center justify-center text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </header>

        <div className="flex-1 overflow-y-auto p-5 space-y-6">
          <section>
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-500 mb-2.5">Preferences</h3>
            <div className="space-y-3">
              <div>
                <label className="text-xs text-slate-500 dark:text-slate-400 mb-1.5 block">Lyric font size</label>
                <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 seg-group w-full">
                  {(["small","medium","large"] as const).map(v => (
                    <SegBtn key={v} active={settings.prefs.lyricFontSize === v} onClick={() => updatePrefs({ lyricFontSize: v })}>
                      {v === "small" ? "S" : v === "medium" ? "M" : "L"}
                    </SegBtn>
                  ))}
                </div>
              </div>
              <div>
                <label className="text-xs text-slate-500 dark:text-slate-400 mb-1.5 block">Chord font size</label>
                <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 seg-group w-full">
                  {(["small","medium","large"] as const).map(v => (
                    <SegBtn key={v} active={settings.prefs.chordFontSize === v} onClick={() => updatePrefs({ chordFontSize: v })}>
                      {v === "small" ? "S" : v === "medium" ? "M" : "L"}
                    </SegBtn>
                  ))}
                </div>
              </div>
              <div>
                <label className="text-xs text-slate-500 dark:text-slate-400 mb-1.5 block">Line spacing</label>
                <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 seg-group w-full">
                  {(["compact","normal","relaxed"] as const).map(v => (
                    <SegBtn key={v} active={settings.prefs.lineSpacing === v} onClick={() => updatePrefs({ lineSpacing: v })}>
                      {v === "compact" ? "Compact" : v === "normal" ? "Normal" : "Relaxed"}
                    </SegBtn>
                  ))}
                </div>
              </div>
              <div className="flex items-center justify-between rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2">
                <div>
                  <div className="text-sm text-slate-600 dark:text-slate-300">Chord diagrams</div>
                  <div className="text-[11px] text-slate-500">Guitar &amp; piano shapes above the chart</div>
                </div>
                <input type="checkbox" checked={settings.prefs.showChordDiagrams}
                  onChange={(e) => updatePrefs({ showChordDiagrams: e.target.checked })}
                  className="w-4 h-4 accent-[#6350ef] cursor-pointer" />
              </div>
            </div>
          </section>

          <section>
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-500 mb-2.5">Section colors</h3>
            <div className="space-y-2.5">
              {allKeys.map((key) => {
                const v = getEffectiveStyle(key, settings.styles);
                const label = styleLabelFor(key);
                return (
                  <div key={key} className="flex items-center gap-3 rounded-xl border border-slate-200 dark:border-slate-700 px-3 py-2.5">
                    <input
                      type="color"
                      value={v.chordColor}
                      onChange={(e) => updateStyle(key, { chordColor: e.target.value })}
                      className="w-10 h-10 rounded-md cursor-pointer bg-transparent border border-slate-200 dark:border-slate-700"
                      title="Chord color"
                      aria-label={`${label} chord color`}
                    />
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-medium truncate" style={{ color: v.chordColor }}>{label}</div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-500 mt-0.5">{v.chordColor.toUpperCase()}</div>
                    </div>
                    <label className="flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 cursor-pointer select-none shrink-0">
                      <input type="checkbox" checked={v.bold} onChange={(e) => updateStyle(key, { bold: e.target.checked })} className="w-4 h-4 accent-[#6350ef]" />
                      Bold
                    </label>
                  </div>
                );
              })}
            </div>
          </section>
        </div>

        <footer className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-2">
          <button type="button" onClick={onClose}
            className="h-9 px-3 rounded-lg text-sm font-medium bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 transition-colors">
            Close
          </button>
          <button type="button" onClick={() => { void onSave(settings); onClose(); }}
            className="h-9 px-4 rounded-lg text-sm font-semibold bg-[#735fee] hover:bg-[#6650e6] text-white transition-colors shadow-sm shadow-violet-500/20">
            Save
          </button>
        </footer>
      </aside>
    </div>
  );
}

// Section types offered by the per-line "Add section" picker (no auto-numbering
// — the user picks the type and can rename after). The three common types show
// prominently; the rest live under an expandable "Others".
const COMMON_SECTION_TYPES = ["Verse", "Chorus", "Bridge"];
const OTHER_SECTION_TYPES = [
  "Pre-Chorus",
  "Tag",
  "Interlude",
  "Instrumental",
  "Intro",
  "Outro",
  "Ending",
];

// One icon button in the per-line toolbar. Shows its label as a tooltip on
// desktop hover AND on touch long-press, so the icon is never ambiguous. A
// long-press that surfaces the tooltip suppresses the tap action on release.
function LineToolButton({
  label,
  onClick,
  onMouseDown,
  active = false,
  destructive = false,
  children,
}: {
  label: string;
  onClick: (e: React.MouseEvent) => void;
  onMouseDown?: (e: React.MouseEvent) => void;
  active?: boolean;
  destructive?: boolean;
  children: React.ReactNode;
}) {
  const [tip, setTip] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressed = useRef(false);
  const clearTimer = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };
  return (
    <span className="relative inline-flex">
      <button
        type="button"
        aria-label={label}
        title={label}
        onMouseDown={onMouseDown}
        onClick={(e) => {
          if (longPressed.current) {
            longPressed.current = false;
            return;
          }
          onClick(e);
        }}
        onMouseEnter={() => {
          longPressed.current = false;
          setTip(true);
        }}
        onMouseLeave={() => setTip(false)}
        onTouchStart={() => {
          longPressed.current = false;
          clearTimer();
          timerRef.current = setTimeout(() => {
            longPressed.current = true;
            setTip(true);
          }, 450);
        }}
        onTouchEnd={() => {
          clearTimer();
          setTip(false);
        }}
        onTouchMove={() => {
          clearTimer();
          setTip(false);
        }}
        onTouchCancel={() => {
          clearTimer();
          setTip(false);
        }}
        className={
          // ~44px touch target on mobile (icon still renders small, centered);
          // tightens to 28px on desktop where pointer precision is fine.
          "w-11 h-11 sm:w-7 sm:h-7 rounded-md flex items-center justify-center transition-colors " +
          (active
            ? "text-[#735fee] bg-[#efe9fe] dark:bg-[#2a2440]"
            : destructive
              ? "text-rose-600 dark:text-rose-400 hover:text-rose-700 hover:bg-rose-50 dark:hover:bg-rose-950/40"
              : "text-slate-500 dark:text-slate-500 hover:text-[#735fee] hover:bg-[#f3f0ff] dark:hover:bg-[#2a2440]/60")
        }
      >
        {children}
      </button>
      {tip && (
        <span
          role="tooltip"
          className="pointer-events-none absolute bottom-full left-1/2 -translate-x-1/2 mb-1 px-1.5 py-0.5 rounded bg-slate-900 dark:bg-slate-700 text-white text-[10px] font-medium leading-none whitespace-nowrap shadow-md z-50"
        >
          {label}
        </span>
      )}
    </span>
  );
}

// Lay out the chords sitting above a single word so their labels never overlap.
// Each chord wants its own sub-word column — an explicit `offset`, or (for
// imported chords that have none) its character `pos` relative to the word.
// Walking left→right, any chord that would start before the previous label ends
// is pushed right past it, with a one-character breathing gap. Returns the
// chosen column (in characters) per chord, in the given order. Used only for
// multi-chord words; single-chord words keep their exact offset untouched.
// `labelLen` returns the rendered width (in chars) of a chord's label — passed
// in so capo'd play-shapes (which can differ in length, e.g. C → Bb) space
// correctly. Defaults to the raw chord length.
function chordColumnsForUnit(chords: Chord[], wordStart: number, labelLen: (ch: Chord) => number = (ch) => ch.chord.length): number[] {
  let prevEnd = -Infinity;
  return chords.map((ch) => {
    const want = ch.offset != null ? ch.offset : Math.max(0, ch.pos - wordStart);
    const col = Math.max(want, prevEnd);
    prevEnd = col + labelLen(ch) + 1; // label width + 1-char gap
    return col;
  });
}

// The lead-in that places a chord over its syllable: an invisible, zero-height
// copy of the word up to the chord's character column (past the word's end,
// padded with no-break spaces — same as the chord "room" spans). The chord
// follows it inline, so its x is the MEASURED width of that text in whatever
// face is showing — exact in proportional fonts as well as monospace (where
// it equals the old column ÷ word-length × word-width). Zero height and
// baseline-aligned, so the chord's vertical position is unchanged.
// Several chords on one word (labels = the earlier chords' names): the lead is
// the WIDER of "the word up to this column" and "the previous chord's lead +
// its label + a space" — both stacked in one grid cell, so the browser takes
// the max. Monospace: the column (chordColumnsForUnit already spaces by label
// length) is never narrower, so positions are unchanged; proportional faces,
// where a bold label can be wider than the letters under it, can't overlap.
const leadText = (text: string, col: number) =>
  col <= text.length ? text.slice(0, col) : text + "\u00a0".repeat(col - text.length);
function leadChain(text: string, cols: number[], i: number, labels: string[], labelStyle: React.CSSProperties): React.ReactNode {
  const own = leadText(text, cols[i]);
  if (i === 0) return own;
  return (
    <span className="inline-grid">
      <span style={{ gridArea: "1 / 1" }}>{own}</span>
      <span style={{ gridArea: "1 / 1" }}>
        {leadChain(text, cols, i - 1, labels, labelStyle)}
        <span className="font-bold" style={labelStyle}>{labels[i - 1]}</span>
        {"\u00a0"}
      </span>
    </span>
  );
}
function ChordLead({ text, cols, idx, labels = [], labelStyle = {}, trailing }: {
  text: string; cols: number[]; idx: number; labels?: string[]; labelStyle?: React.CSSProperties; trailing?: React.ReactNode;
}) {
  if (idx === 0 && !cols[0] && !trailing) return null;
  return (
    <span aria-hidden="true" data-chord-lead className="inline-block h-0 overflow-hidden invisible whitespace-pre align-baseline select-none">
      {leadChain(text, cols, idx, labels, labelStyle)}{trailing}
    </span>
  );
}

// ── Fit page swipe (module helpers; see onFitPointerDown) ─────────────────────
const SWIPE_EDGE_PX = 24;      // OS back/forward edge gestures
const SWIPE_MIN_PX = 50;       // sideways travel that turns the page during the move
const FLICK_MIN_PX = 30;       // a quick flick may be shorter…
const FLICK_MIN_PX_PER_MS = 0.35; // …if it's at least this fast at release
const SWIPE_H_BIAS = 1.5;      // must be clearly more horizontal than vertical
// Controls, the presenter bar and sideways-scrollable strips (section chips)
// keep their own gestures.
function isSwipeExcluded(target: EventTarget | null, root: HTMLElement): boolean {
  const start = target instanceof Element ? target : null;
  if (!start) return false;
  if (start.closest("button, a[href], input, textarea, select, [contenteditable='true'], [data-present-bar], [data-no-swipe]")) return true;
  let el: Element | null = start;
  while (el && el !== root) {
    const ox = getComputedStyle(el).overflowX;
    if ((ox === "auto" || ox === "scroll") && el.scrollWidth > el.clientWidth + 1) return true;
    el = el.parentElement;
  }
  return false;
}
// Follow one pointer at the WINDOW (capture phase, so a parent that stops
// propagation can't hide the end of the gesture) and call onTurn once: as soon
// as the move is a clear horizontal swipe, or on release for a fast flick.
// Single finger only: the moment a second finger lands the swipe is dropped and
// the gesture belongs to the browser (native pinch-zoom).
// Claiming: where touch-action lets the browser pan sideways (WebKit, see
// .wp-swipe-zone), a SINGLE-finger move that is clearly horizontal has its
// touchmoves preventDefault()-ed — decided on the first ~8px, before the browser
// commits to a pan — so it can't be taken over mid-swipe. Vertical moves and
// any multi-touch move are never prevented. The touchmove handler is RETURNED
// (not added here): the caller registers one non-passive listener on the swipe
// area at mount, so iOS treats the moves as cancellable from the first touch.
// If the browser takes the gesture anyway (pointercancel — iPhone Safari in the
// presenter), tracking continues on the touch's own events and the turn is
// decided on touchmove / touchend, as the old touch-event swipe did. A move
// already judged vertical, or any pinch, is never turned into a page turn.
// Returns { cleanup, onTouchMove }.
const SWIPE_CLAIM_PX = 8;
type PageSwipe = { cleanup: () => void; onTouchMove: (ev: TouchEvent) => void };
function trackPageSwipe(down: PointerEvent, onTurn: (forward: boolean) => void, activePointers: Set<number>): PageSwipe {
  const id = down.pointerId, x0 = down.clientX, y0 = down.clientY, t0 = performance.now();
  let done = false;
  let aborted = false;            // second finger → pinch; stop tracking, never prevent
  let cancelled = false;          // the browser took the pointer — follow the touch instead
  let claim: boolean | null = null; // null = undecided; true = horizontal swipe (prevent); false = vertical (leave)
  const horizontal = (dx: number, dy: number) => Math.abs(dx) > Math.abs(dy) * SWIPE_H_BIAS;
  const turn = (forward: boolean) => { if (done) return; done = true; onTurn(forward); };
  const flick = (dx: number, dy: number) => {
    const speed = Math.abs(dx) / Math.max(1, performance.now() - t0);
    if (Math.abs(dx) >= FLICK_MIN_PX && speed >= FLICK_MIN_PX_PER_MS && horizontal(dx, dy)) turn(dx < 0);
    if (!done) swipeDbg.noFlick(dx, dy, performance.now() - t0, { min: SWIPE_MIN_PX, flickMin: FLICK_MIN_PX, flickSpeed: FLICK_MIN_PX_PER_MS, bias: SWIPE_H_BIAS });
  };
  const onMove = (ev: PointerEvent) => {
    if (ev.pointerId !== id || done || aborted) return;
    if (activePointers.size > 1) { aborted = true; swipeDbg.skip("second finger during the move → pinch"); return; }
    const dx = ev.clientX - x0, dy = ev.clientY - y0;
    if (Math.abs(dx) >= SWIPE_MIN_PX && horizontal(dx, dy)) turn(dx < 0);
  };
  const onTouchMove = (ev: TouchEvent) => {
    if (ev.touches.length > 1) { aborted = true; claim = false; swipeDbg.skip("second finger during the move → pinch"); return; } // pinch: browser's
    if (aborted || claim === false || done) return;
    const t = ev.touches[0];
    if (!t) return;
    const dx = t.clientX - x0, dy = t.clientY - y0;
    if (claim === null && Math.max(Math.abs(dx), Math.abs(dy)) >= SWIPE_CLAIM_PX) { claim = horizontal(dx, dy); swipeDbg.note(claim ? `claimed horizontal (touchmove ${ev.cancelable ? "cancelable" : "NOT cancelable"})` : "judged vertical at 8px → left to scrolling"); }
    if (claim && ev.cancelable) ev.preventDefault();
    if (cancelled && claim && Math.abs(dx) >= SWIPE_MIN_PX && horizontal(dx, dy)) turn(dx < 0);
  };
  const onEnd = (ev: PointerEvent) => {
    if (ev.pointerId !== id) return;
    if (ev.type === "pointercancel") {
      // Keep following the touch unless it was already a vertical scroll or a pinch.
      if (done || aborted || claim === false || ev.pointerType !== "touch") {
        if (!done) swipeDbg.skip(claim === false ? "pointercancel after the move was judged vertical" : `pointercancel fired (${ev.pointerType}) — browser took the gesture`);
        cleanup(); return;
      }
      swipeDbg.note("pointercancel fired → following touch events instead");
      cancelled = true;
      return;
    }
    const over = done || aborted; // read BEFORE cleanup(), which marks the gesture finished
    cleanup();
    if (over) return;
    flick(ev.clientX - x0, ev.clientY - y0);
  };
  const onTouchEnd = (ev: TouchEvent) => {
    if (!cancelled) return;          // pointerup handles the normal case
    if (ev.touches.length > 0) return;
    const over = done || aborted || claim === false; // read BEFORE cleanup()
    if (!done && claim === false) swipeDbg.skip("judged vertical (not horizontal enough at 8px)");
    cleanup();
    const t = ev.changedTouches[0];
    if (!t || over) return;
    flick(t.clientX - x0, t.clientY - y0);
  };
  const onTouchCancel = () => { if (!done) swipeDbg.skip("touchcancel — the system ended the touch"); cleanup(); }; // the touch is over, however it ended
  function cleanup() {
    window.removeEventListener("pointermove", onMove, true);
    window.removeEventListener("pointerup", onEnd, true);
    window.removeEventListener("pointercancel", onEnd, true);
    window.removeEventListener("touchend", onTouchEnd, true);
    window.removeEventListener("touchcancel", onTouchCancel, true);
    aborted = true; // a late touchmove from the persistent listener is ignored
  }
  window.addEventListener("pointermove", onMove, true);
  window.addEventListener("pointerup", onEnd, true);
  window.addEventListener("pointercancel", onEnd, true);
  window.addEventListener("touchend", onTouchEnd, true);
  window.addEventListener("touchcancel", onTouchCancel, true);
  return { cleanup, onTouchMove };
}

// ── Personal view transpose ─────────────────────────────────────────────────
// In Performance mode (everyone) and in the read view of a song the user can't
// edit, Key ± / Capo ± are a PERSONAL display layer: the chart shows the chords
// in the viewer's key / capo, but the song itself is never touched — no unsaved
// flag, no "Unsaved changes" prompt, nothing to save into someone else's shared
// song. Remembered per user, per song, on this device (localStorage). Only edit
// mode changes the song's real key / capo. Print / export use the real song.
type ViewTx = { key?: string; capo?: number | null };
const viewTxStorageKey = (userId: string, songId: string) => `wp-view-tx-v1:${userId}:${songId}`;
function readViewTx(storageKey: string): ViewTx {
  if (typeof window === "undefined") return {};
  try {
    const v = JSON.parse(localStorage.getItem(storageKey) || "null") as { key?: unknown; capo?: unknown } | null;
    const out: ViewTx = {};
    if (v && typeof v === "object") {
      if (typeof v.key === "string" && (KEYS as readonly string[]).includes(v.key)) out.key = v.key;
      if (v.capo === null || (typeof v.capo === "number" && Number.isInteger(v.capo) && v.capo >= 0 && v.capo <= 11)) out.capo = v.capo as number | null;
    }
    return out;
  } catch { return {}; }
}
// A stored (sounding, song-key) chord as the viewer sees it: transposed from the
// song's key to the view key, then shifted down by the view capo. With no view
// transpose this is exactly capoChord(raw, songKey, capo) as before.
function viewChordOf(raw: string, songKey: string, viewKey: string, capo: number | null): string {
  const a = noteToIndex(songKey), b = noteToIndex(viewKey);
  const delta = a === -1 || b === -1 ? 0 : b - a;
  const t = delta ? transposeChord(raw, delta, PREFER_FLAT_KEYS.has(viewKey)) : raw;
  return capoChord(t, viewKey, capo);
}

export default function SongEditor({
  song,
  isNewSong,
  onChange,
  settings,
  onSettingsChange,
  isDark,
  onPrint,
  onExport,
  onPasteSong,
  onSave,
  onSaveAsCopy,
  onDelete,
  canEdit = true,
  offlineIndicatorActive = false,
  autoGenerateChords,
  onAutoGenerateConsumed,
  canUseAiChords,
  onRequireUpgrade,
  isDirty,
  currentUserId,
  setlistContext,
  onPrivateVersion,
  sectionStyles,
  onSectionStylesChange,
  onSectionStylesSave,
  onViewPrefsChange,
  showToast,
  onUndoableDelete,
  bubbleAuthors,
  songLinks,
  onAddLink,
  onUpdateLink,
  onDeleteLink,
  onReorderLinks,
  onBack,
  onReadOnlyChange,
  onMarkupModeChange,
  initialPresenting = false,
  onPresentChange,
  importReport = null,
  onDismissImportReport,
}: Props) {
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  // Split Save button dropdown + the "Save as copy" title modal.
  const [saveMenuOpen, setSaveMenuOpen] = useState(false);
  const [saveAsCopyOpen, setSaveAsCopyOpen] = useState(false);
  const [copyTitle, setCopyTitle] = useState("");
  const saveMenuRef = useRef<HTMLDivElement>(null);
  const bubbles = useSongBubbles(song.id, currentUserId, bubbleAuthors, showToast);
  const [editingChord, setEditingChord] = useState<string | null>(null);
  // The word a not-yet-created chord is being typed onto (tap a word → input).
  const [addingChord, setAddingChord] = useState<{ lineId: string; wordIndex: number; offset: number } | null>(null);
  const [editingLine, setEditingLine] = useState<string | null>(null);
  // The line the user last tapped — reveals its icon toolbar on touch devices
  // (desktop reveals on hover). Tapping a word to add a chord also activates it.
  const [activeLine, setActiveLine] = useState<string | null>(null);
  // The line whose "Add section" type-picker is open (null = none open).
  const [sectionPickerLine, setSectionPickerLine] = useState<string | null>(null);
  // Whether the picker's "Others" group is expanded (reset each time it opens).
  const [sectionOthersOpen, setSectionOthersOpen] = useState(false);
  const [editingSection, setEditingSection] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState(false);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  // Set true while a chord is actually dragged so the trailing click doesn't
  // open the chord editor.
  const chordDraggedRef = useRef(false);
  // Tap-to-edit (touch): when the chord's pointerdown→pointerup ends as a TAP,
  // we open the chord directly from the pointer handler. We can't rely on
  // click / dblclick / contextmenu for chords on touch: the drag captures the
  // pointer on the sections container, so WebKit may deliver the follow-up
  // click to the container (never to the chord), and iOS Safari doesn't fire
  // contextmenu on long-press. tapHandledAtRef lets the chord's onClick ignore
  // a click that DOES arrive for the same tap; menuOpenedAtRef keeps the
  // compatibility mousedown that follows a touch from closing the menu at once.
  // Times are event.timeStamp values (one shared clock for all events).
  const tapHandledAtRef = useRef(-Infinity);
  const menuOpenedAtRef = useRef(-Infinity);
  // Direct-manipulation chord drag: a ghost follows the pointer and a caret marks
  // the word it'll snap to; the actual re-anchor happens once, on release.
  // Chord-drag overlay. React state is set only when a drag STARTS (text +
  // first position) and ENDS; every move in between positions the ghost/caret
  // by writing their style directly (once per animation frame). Updating state
  // per pointermove re-rendered this whole editor on every move, which made the
  // drag laggy on Android tablets.
  const [dragGhost, setDragGhost] = useState<{ x: number; y: number; text: string } | null>(null);
  // Pre-fix (WebKit/iOS) path keeps its original per-move caret state.
  const [dragCaret, setDragCaret] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  // WebKit (iOS Safari, every iOS browser, macOS Safari) applies touch-action to
  // inline elements, so the chord drag ALWAYS worked there — and the Android
  // fix (inline-block chords + ref-driven overlay) broke editing on real iOS.
  // So WebKit keeps the exact pre-fix code path; Blink (Chrome, Samsung
  // Internet, Edge) and others get the fix. Engine check, not UA parsing:
  // GestureEvent exists only in WebKit. Read once; the editor is client-only.
  const [webkitTouch] = useState(() => typeof window !== "undefined" && "GestureEvent" in window);
  const ghostRef = useRef<HTMLDivElement | null>(null);
  const caretRef = useRef<HTMLDivElement | null>(null);
  const dragLastRef = useRef<{ wordIndex: number; offset: number } | null>(null);
  const [clipboard, setClipboard] = useState<Section | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    chordId: string;
    x: number;
    y: number;
    // Long-press / right-click menu also offers Duplicate; the single-tap menu
    // stays Edit · Delete.
    full?: boolean;
  } | null>(null);
  // The reader's column choice (per user, per orientation). On narrow screens a
  // stored 3-column choice DISPLAYS as 2 columns (see `viewMode` below) — ~100px
  // columns break lyrics to 1–2 words per line on a phone — but the stored value
  // is kept, so the same song still opens in 3 columns on an iPad.
  const narrowScreen = useMediaQuery(NARROW_SCREEN_QUERY);
  // Column count — per-orientation display preference (see COLUMNS_KEY).
  const portraitScreen = useMediaQuery("(orientation: portrait)");
  const orientation: Orientation = portraitScreen ? "portrait" : "landscape";
  // Account value (synced) wins; the device's older copy is only the fallback.
  const [deviceColumnPrefs] = useState<Record<Orientation, ColumnPref>>(readColumnPrefs);
  const columnPrefs = sectionStyles.prefs.columns ?? deviceColumnPrefs;
  const columnPref = columnPrefs[orientation];
  const setColumnPref = (p: ColumnPref) => onViewPrefsChange?.({ columns: { ...columnPrefs, [orientation]: p } });
  // Auto's measured count for the scroll layout (fit-to-screen measures its own).
  const [autoCols, setAutoCols] = useState<1 | 2 | 3>(1);
  const maxColsForScreen = narrowScreen ? 2 : 3;
  const viewMode: ViewMode = viewModeFor(columnPref === "auto" ? autoCols : Math.min(columnPref, maxColsForScreen));
  // Has the reader made an explicit column choice with the 1/2/3 switcher (this
  // session, or a stored one from a previous visit to this song)? Fit-to-screen
  // auto-picks a column count, and it used to do so UNCONDITIONALLY — so in fit
  // layout the switcher set state, persisted it, and changed nothing on screen.
  // A pinned choice now wins: fit auto-sizes the font for the count the reader
  // asked for instead of overruling it.
  // A manual 1/2/3 choice is "pinned": fit-to-screen sizes the text for that
  // count instead of auto-picking one. Auto = not pinned.
  const columnsPinned = columnPref !== "auto";
  const sectionsRef = useRef<HTMLDivElement>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [keyPickerOpen, setKeyPickerOpen] = useState(false);
  const [capoPickerOpen, setCapoPickerOpen] = useState(false);
  const [tempoPanelOpen, setTempoPanelOpen] = useState(false);
  // Fullscreen performance mode (Stage 1: scroll + on-screen nav). `presenting`
  // toggles a full-bleed, chrome-free view over the SAME chart; `presentControls`
  // is the tap-revealed slim overlay (auto-hides). presentSection is the corner
  // "Verse 1" indicator. rootRef is the fullscreen target + scroll container.
  // Seed from the lifted prop so a cross-song remount stays in present mode.
  const [presenting, setPresenting] = useState(initialPresenting);
  // Stage Lock: false = locked (read-only). Reset to locked on every entry /
  // exit (and on a cross-song remount, via this initial value).
  const [presentUnlocked, setPresentUnlocked] = useState(false);
  // Personal view transpose (see viewChordOf). viewOn: Performance mode for
  // everyone, or any view of a song this user can't edit.
  const viewOn = presenting || !canEdit;
  const viewTxKey = viewTxStorageKey(currentUserId, song.id);
  const [viewTxState, setViewTxState] = useState<{ k: string; tx: ViewTx }>(() => ({ k: viewTxKey, tx: readViewTx(viewTxKey) }));
  const viewTx = viewTxState.k === viewTxKey ? viewTxState.tx : readViewTx(viewTxKey);
  const songCapo = song.capo ?? null;
  const effKey = viewOn && viewTx.key ? viewTx.key : song.key;
  const effCapo = viewOn && viewTx.capo !== undefined ? viewTx.capo : songCapo;
  const viewTxChanged = viewOn && (effKey !== song.key || effCapo !== songCapo);
  const writeViewTx = (tx: ViewTx) => {
    try {
      if (tx.key === undefined && tx.capo === undefined) localStorage.removeItem(viewTxKey);
      else localStorage.setItem(viewTxKey, JSON.stringify(tx));
    } catch {}
    setViewTxState({ k: viewTxKey, tx });
  };
  const setViewTx = (patch: ViewTx) => {
    const next: ViewTx = { ...viewTx, ...patch };
    // Matching the song's own value = no personal override (so it follows the
    // song if its real key / capo is changed later).
    if (next.key === song.key) delete next.key;
    if (next.capo !== undefined && next.capo === songCapo) delete next.capo;
    writeViewTx(next);
  };
  const resetViewTx = () => writeViewTx({});
  // Live mirror of `presenting`, read inside the auto-scroll rAF so the tick can
  // never act on a stale value — the loop must always target the container
  // that's active RIGHT NOW, not the one active when the effect closure was made.
  const presentingRef = useRef(presenting);
  useEffect(() => { presentingRef.current = presenting; }, [presenting]);
  const [presentControls, setPresentControls] = useState(false);
  const [presentSection, setPresentSection] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const controlsTimerRef = useRef<number | null>(null);
  const tapStartRef = useRef<{ x: number; y: number; t: number } | null>(null);
  // Tracks the currently-mounted song id so we can detect an IN-PLACE song swap
  // (present-mode setlist crossing keeps this instance mounted; the parent pins
  // the React key). On a real remount this re-inits at mount, so the swap effect
  // no-ops. See the effect below.
  const lastSongIdRef = useRef(song.id);
  // Metronome tempo + engine live HERE (song-view level), above the tempo popover,
  // so playback survives the panel opening/closing. The panel's play button and
  // the floating corner pill both drive this one metronome. Seeded from the song's
  // saved bpm (SongEditor is keyed by song id, so this re-seeds per song).
  const [bpm, setBpm] = useState<number>(song.bpm ?? BPM_DEFAULT);
  // Sound/Silent is a persisted user setting, so the choice survives song
  // switches, present-mode entry/exit, and reloads.
  const metronomeSilent = settings.metronomeSilent;
  const setMetronomeSilent = (v: boolean) => onSettingsChange({ ...settings, metronomeSilent: v });
  // Time signature mirrors the bpm pattern: live local state so a member
  // practising can change it without saving, persisted to the song when the
  // user can actually edit. Re-seeded per song alongside bpm.
  const [timeSig, setTimeSig] = useState<string>(song.timeSignature ?? DEFAULT_TIME_SIGNATURE);
  const beatsPerBarCount = beatsPerBar(timeSig);
  const metronome = useMetronome(bpm, metronomeSilent, beatsPerBarCount, timeSig);
  const [quickActionsOpen, setQuickActionsOpen] = useState(false);
  const [markupMode, setMarkupMode] = useState(false);
  // Markup CREATION needs a connection (view-only offline). Entry is disabled
  // offline so the user can't draw a whole annotation only to lose it on save;
  // existing markup still displays (the overlay's display layer is always on).
  const online = useOnlineStatus();
  const [autoScrolling, setAutoScrolling] = useState(false);
  const [scrollSpeed, setScrollSpeed] = useState(3);
  // Opt-in performance layout: "scroll" (default — continuous scroll + autoscroll,
  // unchanged) vs "fit" (fit-to-screen multi-column). Only relevant in read-only
  // performance mode. ONE per-user preference (prefs.layout, synced); the
  // device's older local value is only the fallback until the account has one.
  const [deviceLayout, setDeviceLayout] = useState<"scroll" | "fit">("scroll");
  // "Fit whole song to one page" (⋯ menu): a ONE-OFF for this song view — it
  // shows Fit, sized so the whole song is one page, without touching the saved
  // per-user size or layout. Ends on any size / layout / column change, or on
  // leaving the song.
  const [onePage, setOnePage] = useState(false);
  const playLayout: "scroll" | "fit" = onePage ? "fit" : (sectionStyles.prefs.layout ?? deviceLayout);
  // Paged Fit mode: the measured page layout (one object, set once per
  // measurement), the page being shown ({layout key, page} so a re-pagination
  // falls back to the layout's anchored startPage), and the Auto-fit toggle
  // (default ON; persisted per device).
  const [fitLayout, setFitLayout] = useState<FitLayout | null>(null);
  const [fitPageState, setFitPageState] = useState<{ key: string; page: number } | null>(null);
  // Opening a song lands at the TOP (title, Key/Capo/Tempo, play controls,
  // section tabs) so the editor controls are seen first. While this is set the
  // paged view's "scroll the page up under the app header" is held back; the
  // first page turn clears it and that behaviour resumes as before.
  const landTopRef = useRef(true);
  const [fitAuto, setFitAutoState] = useState<boolean>(() => {
    try { return localStorage.getItem(FIT_AUTO_KEY) !== "false"; } catch { return true; }
  });
  const setFitAuto = (on: boolean) => {
    setFitAutoState(on);
    try { localStorage.setItem(FIT_AUTO_KEY, String(on)); } catch { /* not persisted */ }
  };
  // Extra packing safety margin, bumped if a rendered page ever overflows —
  // scoped to the layout inputs it was bumped for (rotate / font / columns /
  // edits start again from 0).
  const [fitShrinkState, setFitShrinkState] = useState<{ base: string; n: number }>({ base: "", n: 0 });
  // Where the reader is (section index + line), so re-pagination (rotate, font,
  // columns, edits) reopens on the page holding that line.
  const fitAnchorRef = useRef<{ s: number; line: number } | null>(null);
  // Bumped on resize / orientationchange to re-run the fit measurement.
  const [resizeTick, setResizeTick] = useState(0);
  const fitWrapRef = useRef<HTMLDivElement>(null);
  const fitSpacerRef = useRef<HTMLDivElement>(null);
  const scrollRafRef = useRef<number | null>(null);
  const sectionRefs = useRef<Map<string, HTMLElement>>(new Map());
  const [activeFlowId, setActiveFlowId] = useState<string | null>(null);
  const [stylesPanelOpen, setStylesPanelOpen] = useState(false);
  const [editMode, setEditMode] = useState(true);
  // Show-once coachmarks: which tip (if any) is currently visible. `tipsReady`
  // gates selection until the edit/read mode is resolved, and `tipShownRef`
  // stops the same tip re-popping on mode toggles within a session.
  const [activeTip, setActiveTip] = useState<TipId | null>(null);
  const [tipsReady, setTipsReady] = useState(false);
  const tipShownRef = useRef<Set<TipId>>(new Set());
  // AI chord generation sheet.
  const [generateOpen, setGenerateOpen] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [genKey, setGenKey] = useState(song.key);
  const [genStyle, setGenStyle] = useState<"Worship" | "Gospel" | "Contemporary" | "Traditional">("Worship");
  const [genComplexity, setGenComplexity] = useState<Complexity>("standard");
  // Set once a generation succeeds in the open sheet: reveals the transpose
  // suggestion and the "Try another style" complexity variations.
  const [generatedOnce, setGeneratedOnce] = useState(false);
  // Capo suggestion (feature 1) — shown in the sheet after generation.
  const [suggestedCapo, setSuggestedCapo] = useState<{ capo: number; shape: string } | null>(null);
  // Chord progression info card (feature 3) — shown below the song after generation.
  const [progressionInfo, setProgressionInfo] = useState<
    { key: string; progression: string; name: string | null; style: string; complexity: Complexity } | null
  >(null);
  // Per-section regenerate (feature 2) — id of the section currently regenerating.
  const [regeneratingSectionId, setRegeneratingSectionId] = useState<string | null>(null);

  useEffect(() => {
    // Touch (presenter-first): every song opens in the read/presenter view,
    // whatever was chosen before — except a brand-new song (isNewSong: Build
    // New, photo import, duplicate, paste, AI-create), which opens editable.
    // Decided from that explicit signal, not from the song looking empty: an
    // existing song's content can arrive after mount. The editor is keyed by
    // song id, so this runs again for each song opened; edit never becomes
    // the default.
    if (isTouchDevice()) {
      setEditMode(!!isNewSong);
    } else {
      // Desktop: honor the saved edit/read preference; default to edit.
      try {
        const saved = localStorage.getItem("wp-edit-mode-v1");
        setEditMode(saved === "true" || saved === "false" ? saved === "true" : true);
      } catch {
        setEditMode(true);
      }
    }
    // Mode is now resolved — let the show-once tips pick the right one for it.
    setTipsReady(true);
    // Mount-only: the landing mode is decided once per opened song.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Persist on toggle (not via an effect) so the initial editMode value can't
  // clobber the saved preference before the mount effect loads it.
  const toggleEditMode = () => {
    setEditMode((m) => {
      const next = !m;
      persistEditMode(next);
      return next;
    });
  };

  // The device's older layout choice — fallback only (see playLayout). Also
  // clears the retired per-song text-size map.
  useEffect(() => {
    try {
      const v = localStorage.getItem("wp-play-layout-v1");
      if (v === "fit" || v === "scroll") setDeviceLayout(v);
      localStorage.removeItem(SONG_VIEW_KEY);
    } catch {}
  }, []);

  const changePlayLayout = (next: "scroll" | "fit") => {
    setOnePage(false);
    onViewPrefsChange?.({ layout: next });
  };

  const colors = isDark ? settings.sectionColorsDark : settings.sectionColorsLight;
  // A permission lock (member on a shared song) pins read-only regardless of the
  // user's edit/performance preference. In present mode the stage Lock decides
  // instead: present always opens LOCKED (read-only) and only someone who can
  // edit (canEdit: owner / leader / co-leader / editor) can unlock it. Every
  // chord / line / section edit path already gates on `readOnly`, so the lock
  // is purely an extra gate — unlocked editing is the exact existing code.
  const readOnly = !canEdit || (presenting ? !presentUnlocked : !editMode);

  // ── Show-once coachmarks ──────────────────────────────────────────────────
  const dismissTip = (id: TipId) => {
    markTipSeen(id);
    setActiveTip((t) => (t === id ? null : t));
  };
  // Pick the right unseen tip for the current mode, in context: editor mode
  // surfaces the chord tip then the line-toolbar tip; performance mode surfaces
  // the performance-controls tip. One at a time; each only once per session
  // (tipShownRef) and once ever (localStorage).
  useEffect(() => {
    if (!tipsReady) return;
    const seen = getSeenTips();
    // The performance controls it points at are sm+ only, so don't even offer
    // (or burn) that tip on phones.
    const wideScreen =
      typeof window !== "undefined" && window.matchMedia("(min-width: 640px)").matches;
    const want: TipId | null = readOnly
      ? (!seen.performance && wideScreen ? "performance" : null)
      : (!seen.chord ? "chord" : !seen["line-toolbar"] ? "line-toolbar" : null);
    if (want && !tipShownRef.current.has(want)) {
      tipShownRef.current.add(want);
      // Mark seen as soon as it's shown so it can never re-fire (even across
      // remounts); auto-dismiss/"Got it" just clears the card early.
      markTipSeen(want);
      setActiveTip(want);
    } else if (!want) {
      // Switched into a mode whose tips are all seen — clear any stale tip.
      setActiveTip((t) =>
        readOnly ? (t === "performance" ? null : t) : (t === "chord" || t === "line-toolbar" ? null : t),
      );
    }
  }, [readOnly, tipsReady]);
  // Auto-dismiss once the user actually performs the action the tip describes.
  useEffect(() => {
    if (activeTip === "chord" && addingChord) dismissTip("chord");
  }, [activeTip, addingChord]);
  useEffect(() => {
    if (activeTip === "line-toolbar" && activeLine) dismissTip("line-toolbar");
  }, [activeTip, activeLine]);
  // Tap elsewhere → the focused line lets go (its delete × and tool row hide).
  // Taps inside that line, or in a menu / picker / dialog it opened, keep it.
  useEffect(() => {
    if (!activeLine) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (!t?.closest) return;
      if (t.closest(`[data-line-id="${CSS.escape(activeLine)}"]`)) return;
      if (t.closest('[role="menu"], [role="dialog"], [data-picker-popover]')) return;
      if (contextMenuRef.current?.contains(t)) return;
      setActiveLine(null);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [activeLine]);
  useEffect(() => {
    if (activeTip === "performance" && (quickActionsOpen || autoScrolling)) dismissTip("performance");
  }, [activeTip, quickActionsOpen, autoScrolling]);

  // Fit (paged) play view: opt-in, read-only only (so it works while the
  // presenter is Locked). See "Paged Fit mode" below.
  const fitMode = readOnly && playLayout === "fit";
  const columnView = viewMode !== "standard";
  // Whichever path drives a multi-column flow: the editor's split view OR the
  // performance fit-to-screen mode. Section break-inside/spacing keys off this.
  const effColumnView = columnView || fitMode;
  const numCols = viewMode === "split-2" ? 2 : viewMode === "split-3" ? 3 : 1;
  // Grid gutter between columns. Word-block lines wrap on their own, so this is
  // purely visual spacing now — no chord-position math depends on it.
  const colGapPx = numCols === 3 ? 16 : 20;
  const prefs = sectionStyles.prefs;
  const lyricFontFamily = resolveChartFontFamily(prefs);
  // Quick Actions chart-font picker. Persists per-user via section_styles, the
  // same store as the rest of the editor prefs (zoom/font-size live here too).
  const handleChartFontChange = (chartFont: ChartFont) => {
    void onSectionStylesSave({ ...sectionStyles, prefs: { ...sectionStyles.prefs, chartFont } });
  };
  const showChords = settings.showChords ?? true;

  // Chord-diagram strip. The symbols come from displayChord(), the SAME
  // function the chart renders each chord through — so the diagrams are
  // transpose- and capo-aware by construction: transposing rewrites the stored
  // chords, capo shifts them down for display, and both land here automatically.
  const diagramSymbols = useMemo(
    () => uniqueChordSymbols(
      song.sections.flatMap((sec) =>
        sec.lines.flatMap((ln) => ln.chords.map((ch) => viewChordOf(ch.chord, song.key, effKey, effCapo))),
      ),
    ),
    [song.sections, song.key, effKey, effCapo],
  );
  const diagramInstrument: DiagramInstrument = prefs.chordDiagramInstrument ?? "guitar";
  const setDiagramInstrument = (i: DiagramInstrument) => {
    void onSectionStylesSave({ ...sectionStyles, prefs: { ...sectionStyles.prefs, chordDiagramInstrument: i } });
  };
  // Normal view remembers the user's choice; present mode always starts hidden
  // so the stage surface stays calm, and is revealed per session by the toggle.
  const setShowDiagrams = (v: boolean) => {
    void onSectionStylesSave({ ...sectionStyles, prefs: { ...sectionStyles.prefs, showChordDiagrams: v } });
  };
  const [presentDiagrams, setPresentDiagrams] = useState(false);
  // The present header is FIXED, so the chart below it has to be padded by
  // exactly its height. That was two magic numbers (5rem / 7rem) covering the
  // beat-bar row — which silently under-padded once the chord strip could also
  // live in there, letting the strip cover the top lyrics. Measure it instead,
  // so any future row in the header is accounted for automatically.
  const presentHeaderRef = useRef<HTMLDivElement>(null);
  const [presentHeaderH, setPresentHeaderH] = useState<number | null>(null);
  useEffect(() => {
    const el = presentHeaderRef.current;
    if (!presenting || !el) { setPresentHeaderH(null); return; }
    // ResizeObserver fires once on observe, so the initial measurement comes
    // from the callback rather than a synchronous setState here.
    const ro = new ResizeObserver(() => setPresentHeaderH(el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, [presenting]);
  // The presenter top bar must sit BELOW the phone's status bar. The header
  // already pads by env(safe-area-inset-top), but some Android phones (Xiaomi)
  // run the installed app edge-to-edge — drawing under the status bar — while
  // reporting a 0 inset, so the title ended up behind the clock/icons. When the
  // installed app fills the whole screen height in portrait and the inset is 0,
  // reserve a status bar's height (28px) instead. A browser tab, or a phone that
  // reports its inset, is unchanged. Android only: iPhone/iPad are excluded.
  const [statusBarFloor, setStatusBarFloor] = useState(0);
  useEffect(() => {
    if (!presenting) return;
    const check = () => {
      const probe = document.createElement("div");
      probe.style.cssText = "position:fixed;top:0;left:0;visibility:hidden;pointer-events:none;padding-top:env(safe-area-inset-top,0px)";
      document.body.appendChild(probe);
      const inset = parseFloat(getComputedStyle(probe).paddingTop) || 0;
      probe.remove();
      const installed = window.matchMedia?.("(display-mode: standalone)").matches || window.matchMedia?.("(display-mode: fullscreen)").matches;
      const touch = window.matchMedia?.("(pointer: coarse)").matches;
      const portrait = window.innerHeight > window.innerWidth;
      const fillsScreen = window.innerHeight >= (window.screen?.height ?? Infinity) - 56;
      // Android only. iPhone/iPad installed apps use the solid "default"
      // status bar (layout.tsx), so the page already starts below it with a 0
      // inset and nearly fills the screen — this floor would add a spurious
      // 28px gap there.
      const android = /Android/i.test(navigator.userAgent);
      setStatusBarFloor(android && installed && touch && portrait && fillsScreen && inset < 1 ? 28 : 0);
    };
    check();
    window.addEventListener("resize", check);
    return () => window.removeEventListener("resize", check);
  }, [presenting]);
  // Fullscreen top bar — width cascade. The bar measures its OWN width (never
  // the device) and, as room runs out, steps down in this order:
  //   0  everything full, one line
  //   (1  retired: ✎ Markup / draw used to fold into ⚙ — it is now always shown)
  //   2  Columns + Scroll/Fit become compact chips (each opens its full picker)
  //   3  Key · Capo (+ the chips + ✎ Markup / draw) wrap to a second line;
  //      if ✎ doesn't fit there, it stays on line 1 before ⚙ (presentMarkupUp)
  // Back, title, Key/Capo, #, ✎, ⚙ and Lock are always shown. Presentation only:
  // every control keeps its exact behaviour. Widths of pieces that are folded
  // away are remembered from when they were last on screen, so the decision
  // never depends on the current fold (no flip-flopping).
  const presentControlsRef = useRef<HTMLDivElement>(null);
  const [presentFold, setPresentFold] = useState<0 | 1 | 2 | 3>(0);
  const [presentPick, setPresentPick] = useState<null | "columns" | "layout">(null);
  // Fold 3 on the narrowest phones (≈360px): line 2 (Key · Capo + chips) has
  // no room left for ✎ Markup / draw, so it moves up to line 1, just before ⚙.
  const [presentMarkupUp, setPresentMarkupUp] = useState(false);
  const presentWidths = useRef<{ markup: number; compact: number; full: Record<string, number> }>({ markup: 34, compact: 0, full: {} });
  const measurePresentBar = useCallback(() => {
    const row = presentControlsRef.current;
    if (!row) return;
    const w = (sel: string) => row.querySelector(sel)?.getBoundingClientRect().width ?? 0;
    const c = presentWidths.current;
    const key = row.dataset.cols ?? "4";
    const mk = row.querySelector('[data-pw="markup"]');
    if (mk) c.markup = mk.getBoundingClientRect().width + 6;
    const tg = row.querySelector<HTMLElement>("[data-present-toggles]");
    if (tg) { const tw = tg.getBoundingClientRect().width; if (tg.dataset.compact) c.compact = tw; else c.full[key] = tw; }
    const full = c.full[key] ?? (key === "3" ? (c.full["4"] ?? 300) - 26 : (c.full["3"] ?? 274) + 26);
    const compact = c.compact || 118;
    const t = row.querySelector<HTMLElement>("[data-present-title] > span");
    const title = Math.max(88, Math.min(160, (t?.scrollWidth ?? 0) + 2));
    const items = row.querySelectorAll(":scope > :not([data-pw-break])").length;
    // ✎ Markup / draw is always on the bar now, so it counts as fixed.
    const fixed = w('[data-pw="back"]') + title + w("[data-present-keycapo]") + w('[aria-label="Toggle chord diagrams"]') + c.markup + w("[data-qa-gear]") + w("[data-present-lock]") + Math.max(0, items - 1) * 8 + 2;
    const avail = row.clientWidth;
    const next = fixed + full <= avail ? 0 : fixed + compact <= avail ? 2 : 3;
    setPresentFold((f) => (f === next ? f : next));
    if (next < 2) setPresentPick(null);
    // Line 2 at fold 3 = Key · Capo, the chips and ✎ (8px gaps). Too wide →
    // ✎ stays on line 1 instead (two lines either way).
    const up = next >= 3 && w("[data-present-keycapo]") + compact + (c.markup - 6) + 16 > avail;
    setPresentMarkupUp((u) => (u === up ? u : up));
  }, []);
  useLayoutEffect(() => {
    const row = presentControlsRef.current;
    if (!presenting || !row) return;
    measurePresentBar();
    // Re-measure on any size change (rotate, split-screen, window resize) and
    // whenever the bar's content changes (title, key, capo, Lock label, #).
    const ro = new ResizeObserver(() => measurePresentBar());
    const observe = () => {
      ro.disconnect();
      ro.observe(row);
      for (const k of Array.from(row.children)) ro.observe(k);
    };
    observe();
    const mo = new MutationObserver(() => { observe(); measurePresentBar(); });
    mo.observe(row, { childList: true, subtree: true, characterData: true });
    document.fonts?.ready.then(() => measurePresentBar()).catch(() => {});
    return () => { ro.disconnect(); mo.disconnect(); };
  }, [presenting, measurePresentBar]);
  // A compact chip's picker closes on any tap outside it.
  useEffect(() => {
    if (!presentPick) return;
    const onDown = (e: PointerEvent) => {
      if (!(e.target as Element | null)?.closest?.("[data-present-pick-wrap]")) setPresentPick(null);
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, [presentPick]);
  // Font stepper works in absolute px: base (from the small/medium/large pref)
  // plus the user's zoom offset, clamped to [FONT_MIN_PX, FONT_MAX_PX]. The zoom
  // offset is bounded so the resulting px exactly spans that range for whichever
  // base is active — no dead presses at the ends. One press = FONT_ZOOM_STEP px.
  const lyricBase = LYRIC_FONT_SIZE_PX[prefs.lyricFontSize];
  const zoomMin = FONT_MIN_PX - lyricBase;
  const zoomMax = FONT_MAX_PX - lyricBase;
  // Text size: ONE per-user offset (prefs.fontOffset — the A−/A+ steps), the
  // same for every song. Scroll: lyric size + offset. Fit: the MINIMUM auto-fit
  // may use = MIN_PAGE_FONT + offset (never below MIN_PAGE_FONT), so offset 0
  // keeps today's auto-fit exactly.
  const zoomOffset = Math.min(zoomMax, Math.max(zoomMin, prefs.fontOffset ?? 0));
  const setZoomOffset = (z: number) => onViewPrefsChange?.({ fontOffset: Math.min(zoomMax, Math.max(zoomMin, z)) });
  // Fit steps relative to MIN_PAGE_FONT (0 = the default 14px minimum); A− may
  // take it down to the hard 10px floor (FONT_MIN_PX).
  const fitStep = Math.max(FONT_MIN_PX - MIN_PAGE_FONT, zoomOffset);
  const fitFloor = Math.max(FONT_MIN_PX, Math.min(FONT_MAX_PX, MIN_PAGE_FONT + fitStep));
  // A−/A+ availability: Fit stops at the 10px floor; Scroll spans the px range.
  const canSmaller = fitMode ? fitFloor > FONT_MIN_PX : zoomOffset > zoomMin;
  const canLarger = fitMode ? fitFloor < FONT_MAX_PX : zoomOffset < zoomMax;
  // ⚙ Quick Actions — the ONE menu (everything the old ⋯ More menu and the
  // 🔗 references button held now lives in it). This gear sits at the right end
  // of the Key · Capo · Tempo line (edit / read view) and in the presenter
  // header just left of the Lock; same toggle as the floating gear.
  const renderQuickActionsGear = (btnSize: string) => (
          <button type="button" onClick={() => setQuickActionsOpen((o) => !o)} title="Quick Actions" aria-label="Quick Actions"
            aria-expanded={quickActionsOpen} data-qa-gear
            className={"shrink-0 " + btnSize + " rounded-lg flex items-center justify-center transition-colors " + (quickActionsOpen
              ? "bg-[#efe9fe] text-[#6350ef] dark:bg-[#2a2440] dark:text-[#b3a3ff]"
              : "bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300")}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h0a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h0a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v0a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
          </button>
  );

  const hasCapo = (effCapo ?? 0) > 0;
  // The song's owner (or a brand-new, not-yet-owned song).
  const isSongOwner = !song.userId || song.userId === currentUserId;
  // Artist editing: armed by a first tap, opened by a second (see the Key line).
  const [editingArtist, setEditingArtist] = useState(false);
  const [artistArmed, setArtistArmed] = useState(false);
  useEffect(() => {
    if (!artistArmed) return;
    const t = setTimeout(() => setArtistArmed(false), 2500);
    return () => clearTimeout(t);
  }, [artistArmed]);
  // Read view → edit, straight into the title / artist field. Only for someone
  // who can already edit (canEdit) and not while presenting (the header is
  // hidden there). Turns edit mode on exactly like the ✎ toolbar toggle (same
  // saved preference), then opens the same title / artist input as edit mode.
  const canTapToEdit = canEdit && !presenting && !editMode;
  const editHeaderField = (field: "title" | "artist") => {
    setEditMode(true);
    persistEditMode(true);
    if (field === "title") setEditingTitle(true);
    else { setArtistArmed(false); setEditingArtist(true); }
  };
  // Tempo panel + Capo wheel: one definition each, shown from the Key line
  // (edit / read view) or, while presenting (that line is hidden), from the
  // stage — under the presenter header. Same components and handlers.
  const renderTempoPanel = (anchored = true) => (
                  <TempoPanel
                    anchored={anchored}
                    bpm={bpm}
                    playing={metronome.playing}
                    onBpmChange={changeBpm}
                    onToggle={metronome.toggle}
                    metronome={metronome}
                    silent={metronomeSilent}
                    onSilentChange={setMetronomeSilent}
                    timeSignature={timeSig}
                    onTimeSignatureChange={changeTimeSignature}
                  />
  );
  const renderCapoPicker = () => (
              <RollerPopover title={<>Capo{hasCapo ? ` · Play ${playKey(effKey, effCapo)}` : ""}</>}>
                {/* Rolling wheel → capoChange: the personal view capo (Performance
                    mode / a song the user can't edit) or, in edit mode, the song's
                    own capo (handleCapoChange). Read back by the pill (playKey) and
                    the chart (displayChord). */}
                <WheelPicker
                  values={CAPO_VALUES}
                  value={effCapo ?? 0}
                  onChange={(f) => capoChange(f === 0 ? null : f)}
                  ariaLabel="Capo fret"
                  size="sm"
                  width={64}
                />
                <div className="mt-1 text-[10px] text-slate-500 dark:text-slate-500 text-center">0 = no capo</div>
              </RollerPopover>
  );
  const renderKeyPicker = () => (
              <RollerPopover title="Key">
                {/* Any of the 12 keys — the same transpose as the − / + steppers. */}
                <WheelPicker values={KEYS} value={effKey} onChange={(k) => keyChange(k)} ariaLabel="Key" size="sm" width={64} />
                {viewTxChanged && (
                  <button type="button" onClick={resetViewTx} data-view-tx-reset
                    className="mt-1.5 w-full h-7 rounded-md text-[11px] font-semibold bg-slate-100 dark:bg-slate-800 text-[#6350ef] dark:text-[#b3a3ff] hover:bg-[#f3f0ff] dark:hover:bg-[#2a2440]/60">
                    Reset to song key ({song.key})
                  </button>
                )}
              </RollerPopover>
  );
  // − / + : one semitone (transpose live) and one fret (0–11). The capo stays
  // put when the key moves; the chart shows Key − Capo shapes as before.
  // In the personal view (Performance mode / a song the user can't edit) these
  // only change what THIS viewer sees; in edit mode they rewrite the song.
  const keyChange = (k: string) => { if (viewOn) setViewTx({ key: k }); else handleTranspose(k); };
  const capoChange = (v: number | null) => { if (viewOn) setViewTx({ capo: v }); else handleCapoChange(v); };
  const stepKey = (d: 1 | -1) => keyChange(KEYS[(KEYS.indexOf(effKey) + d + KEYS.length) % KEYS.length]);
  const stepCapo = (d: 1 | -1) => {
    const n = Math.max(0, Math.min(CAPO_VALUES[CAPO_VALUES.length - 1], (effCapo ?? 0) + d));
    capoChange(n === 0 ? null : n);
  };
  const openPicker = (which: "key" | "capo" | "tempo") => {
    setKeyPickerOpen((o) => which === "key" ? !o : false);
    setCapoPickerOpen((o) => which === "capo" ? !o : false);
    setTempoPanelOpen((o) => which === "tempo" ? !o : false);
  };

  // Markup toggle. Drawing happens on the read view (in edit mode / an unlocked
  // stage a touch edits chords), so turning it ON from there first returns to
  // the read view — leaves edit mode, or re-locks the stage — then draws.
  const toggleMarkup = () => {
    if (!online && !markupMode) { showToast("Markup needs a connection"); return; }
    if (!markupMode && !readOnly) {
      if (presenting) {
        setPresentUnlocked(false);
        setEditingChord(null); setAddingChord(null); setEditingLine(null); setActiveLine(null);
        setContextMenu(null); setSectionPickerLine(null); setEditingSection(null);
      } else {
        setEditMode(false);
        try { localStorage.setItem("wp-edit-mode-v1", "false"); } catch {}
      }
      setMarkupMode(true);
      return;
    }
    setMarkupMode((m) => !m);
  };

  // A−/A+ change the user's ONE text-size offset (every song). In Fit they move
  // the auto-fit MINIMUM — Auto-fit stays on. A+ steps up from the size ON
  // SCREEN (auto-fit may already sit above the minimum), so it always grows;
  // A− lowers the minimum, down to the 10px floor (then disabled).
  // Any size change ends a one-off "Fit whole song to one page".
  const adjustZoom = (dir: 1 | -1) => {
    setOnePage(false);
    if (fitMode) {
      const onScreen = fitLayout ? Math.round(fitLayout.font) : fitFloor;
      const next = dir > 0 ? Math.max(fitStep, onScreen - MIN_PAGE_FONT) + FONT_ZOOM_STEP : fitStep - FONT_ZOOM_STEP;
      setZoomOffset(Math.max(FONT_MIN_PX - MIN_PAGE_FONT, next));
      return;
    }
    setZoomOffset(zoomOffset + dir * FONT_ZOOM_STEP);
  };

  const baseFontSize = Math.min(FONT_MAX_PX, Math.max(FONT_MIN_PX, lyricBase + zoomOffset));
  // Ceiling for the fluid clamp() (the --lyric-font-size CSS var). The split-3
  // column view keeps its tighter size by lowering the ceiling; clamp then
  // scales fluidly from a 13px floor up to it based on viewport width.
  const lyricCeiling = viewMode === "split-3" ? Math.max(13, Math.round(baseFontSize * 0.78)) : baseFontSize;
  // In fit mode the font is an exact measured px value (driven through the
  // --fit-font CSS var set on the sections container), overriding the fluid
  // clamp so the whole song can be scaled to fit the available viewport.
  const lyricFontSize = fitMode ? "var(--fit-font, 16px)" : LYRIC_FONT_CLAMP;
  const chordFontSize = fitMode ? "calc(var(--fit-font, 16px) - 2px)" : CHORD_FONT_CLAMP;
  const lineHeight = LINE_SPACING[prefs.lineSpacing];
  // Height reserved for the chord slot above every word so word baselines stay
  // aligned across a line whether or not a given word carries a chord.
  const chordSlotHeight = fitMode
    ? "calc(var(--fit-font, 16px) - 2px + 1px)"
    : `calc(${CHORD_FONT_CLAMP} + 1px)`;

  const contextMenuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!contextMenu) return;
    const close = (e: Event) => {
      const target = e.target as Node | null;
      if (target && contextMenuRef.current?.contains(target)) return;
      // Ignore the emulated mousedown that browsers fire right after the touch
      // that opened this menu (otherwise a tap would open and close it at once).
      if (e.timeStamp - menuOpenedAtRef.current < 700) return;
      setContextMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setContextMenu(null);
    };
    const onBlur = () => setContextMenu(null);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", onKey);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onBlur);
    };
  }, [contextMenu]);

  const sectionPickerRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!sectionPickerLine) return;
    const close = (e: Event) => {
      const target = e.target as Node | null;
      if (target && sectionPickerRef.current?.contains(target)) return;
      setSectionPickerLine(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSectionPickerLine(null);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", onKey);
    };
  }, [sectionPickerLine]);

  useEffect(() => {
    if (!keyPickerOpen && !capoPickerOpen && !tempoPanelOpen) return;
    // Target-based outside-close: ignore any interaction that originates INSIDE
    // an open picker (marked data-picker-popover). This must not rely on the
    // popover's stopPropagation — the tempo wheel uses setPointerCapture, which
    // can retarget the compatibility mousedown so stopPropagation never runs, and
    // the wheel would otherwise be treated as "outside" and dismiss the panel
    // (killing the Play button). Closing the tempo panel unmounts it, stopping
    // the metronome via cleanup, so an outside click also stops any ticking.
    const close = (e: MouseEvent) => {
      const t = e.target as Element | null;
      if (t && t.closest("[data-picker-popover]")) return;
      setKeyPickerOpen(false); setCapoPickerOpen(false); setTempoPanelOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [keyPickerOpen, capoPickerOpen, tempoPanelOpen]);

  // Markup is a play-view-only mode; leaving read-only exits it.
  useEffect(() => {
    if (!readOnly) setMarkupMode(false);
  }, [readOnly]);

  // Report markup mode up so the app shell can hide the bottom nav while drawing.
  useEffect(() => {
    onMarkupModeChange?.(markupMode);
  }, [markupMode, onMarkupModeChange]);

  // Report read-only (performance/view) state up to the app shell so it can
  // auto-collapse the left nav for full-width playing.
  useEffect(() => {
    onReadOnlyChange?.(readOnly);
  }, [readOnly, onReadOnlyChange]);

  // Screen Wake Lock — keep a tablet awake while in read-only performance mode
  // so it can't auto-lock mid-song. The browser drops the lock whenever the tab
  // backgrounds, so we re-acquire on visibilitychange. Typed locally + feature-
  // detected so it's a clean no-op on browsers without the Wake Lock API.
  useEffect(() => {
    // Also held while presenting UNLOCKED — the stage screen must never sleep.
    if (!readOnly && !presenting) return;
    type WakeLockSentinelLike = { release: () => Promise<void> };
    type WakeLockLike = { request: (type: "screen") => Promise<WakeLockSentinelLike> };
    const wakeLock =
      typeof navigator !== "undefined"
        ? (navigator as unknown as { wakeLock?: WakeLockLike }).wakeLock
        : undefined;
    if (!wakeLock) return;

    let sentinel: WakeLockSentinelLike | null = null;
    let cancelled = false;
    const acquire = async () => {
      try {
        const s = await wakeLock.request("screen");
        if (cancelled) { void s.release().catch(() => {}); return; }
        sentinel = s;
      } catch {
        // Permission denied / battery saver / no user gesture — ignore.
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible" && !cancelled) void acquire();
    };
    void acquire();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisibility);
      void sentinel?.release().catch(() => {});
      sentinel = null;
    };
  }, [readOnly, presenting]);

  useEffect(() => {
    if (!saveMenuOpen) return;
    // Close only on a click outside the split-button container, so clicking the
    // ▾ toggle or a menu item (which opens the modal) isn't pre-closed.
    const onDown = (e: MouseEvent) => {
      if (saveMenuRef.current && !saveMenuRef.current.contains(e.target as Node)) {
        setSaveMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [saveMenuOpen]);

  useEffect(() => {
    if (!autoScrolling) {
      if (scrollRafRef.current) cancelAnimationFrame(scrollRafRef.current);
      return;
    }
    const pxPerSec = scrollSpeed * 12;
    let last = 0;
    // Carry the sub-pixel remainder between frames. scrollBy / scrollTop ROUND
    // to a whole pixel per call, so a small per-frame delta (~0.2px at the
    // slowest speed, ~0.6px at the default) rounds to zero every frame and the
    // chart never moves — which is the "nothing scrolls" half of the iPhone
    // bug. Accumulating the fraction and applying only whole pixels makes every
    // speed advance smoothly. Verified: 0.3px/frame moves 0px via scrollBy but
    // ~18px via this accumulator.
    let carry = 0;
    const tick = (t: number) => {
      if (last) {
        carry += pxPerSec * (t - last) / 1000;
        const step = Math.trunc(carry);
        if (step) {
          carry -= step;
          // Resolve the target FROM THE DOM at tick time, via the live ref —
          // in present mode that's rootRef (the fixed overlay), the same
          // element goNext/goPrev scroll. In present mode we NEVER fall back to
          // window: if rootRef somehow isn't scrollable we simply don't move,
          // rather than scrolling the page behind the overlay (the "wrong
          // container" half of the bug).
          const el = presentingRef.current ? rootRef.current : null;
          if (presentingRef.current) {
            if (el) {
              el.scrollTop += step;
              if (el.scrollTop + el.clientHeight >= el.scrollHeight - 10) { setAutoScrolling(false); return; }
            }
          } else {
            window.scrollBy(0, step);
            if (window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 10) { setAutoScrolling(false); return; }
          }
        }
      }
      last = t;
      scrollRafRef.current = requestAnimationFrame(tick);
    };
    scrollRafRef.current = requestAnimationFrame(tick);
    return () => { if (scrollRafRef.current) cancelAnimationFrame(scrollRafRef.current); };
  }, [autoScrolling, scrollSpeed]);

  // Fit mode has nothing to continuously scroll, so any running autoscroll is
  // stopped when entering it. (The control itself is also hidden — see below.)
  useEffect(() => {
    if (fitMode && autoScrolling) setAutoScrolling(false);
  }, [fitMode, autoScrolling]);

  // Re-run the fit measurement on viewport resize and orientation change. rAF-
  // coalesced so a burst of resize events triggers a single recompute.
  useEffect(() => {
    if (!fitMode) return;
    let raf = 0;
    const onResize = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => setResizeTick((t) => t + 1));
    };
    // Window resize: ignore the small height-only changes mobile browsers make
    // when their toolbar collapses / reappears during a scroll or swipe (iOS
    // Safari, Chrome). Re-paginating then re-cut the pages mid-swipe — the
    // page number jumped as if two pages had turned. Width changes, rotation
    // and big height changes still re-measure.
    let lastWinW = window.innerWidth, lastWinH = window.innerHeight;
    const onWindowResize = () => {
      const w = window.innerWidth, h = window.innerHeight;
      const toolbarOnly = w === lastWinW && Math.abs(h - lastWinH) < 120;
      lastWinW = w; lastWinH = h;
      if (!toolbarOnly) onResize();
    };
    window.addEventListener("resize", onWindowResize);
    window.addEventListener("orientationchange", onResize);
    // …and whenever the chart card's own WIDTH changes without a window resize.
    // Opening a song on a landscape tablet measured while the app's side menu
    // was still taking ~240px, then the menu slid away and nothing re-measured —
    // auto-fit stayed on 1 column for a 910px chart (11 pages instead of ~4).
    // Width only (height is set by the fit pass itself), ignoring sub-2px jitter.
    const wrap = fitWrapRef.current;
    let lastW = wrap ? wrap.getBoundingClientRect().width : 0;
    const ro = wrap && typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(() => {
          const w = wrap.getBoundingClientRect().width;
          if (Math.abs(w - lastW) < 2) return;
          lastW = w;
          onResize();
        })
      : null;
    if (wrap) ro?.observe(wrap);
    // …and when a web font finishes loading. Chart faces use display: swap, so
    // a face that arrives after the first measure (not preloaded — e.g. Lora,
    // Atkinson) changes line widths; re-measure as on rotation (the reader's
    // place is kept by the same anchor).
    const fonts = typeof document !== "undefined" ? document.fonts : undefined;
    fonts?.addEventListener?.("loadingdone", onResize);
    return () => {
      cancelAnimationFrame(raf);
      ro?.disconnect();
      window.removeEventListener("resize", onWindowResize);
      window.removeEventListener("orientationchange", onResize);
      fonts?.removeEventListener?.("loadingdone", onResize);
    };
  }, [fitMode]);

  // ── Paged Fit mode ──────────────────────────────────────────────────────────
  // Fit splits the song into screen-sized PAGES (swipe / Prev·Next / chips).
  // Two-phase, all before paint (no flicker):
  //   1. MEASURE — when any input changes (see fitKey) the chart renders once,
  //      invisibly, as whole sections in ONE column at the real column width.
  //      The layout effect reads each section's header height and each line's
  //      height at a candidate font.
  //   2. PACK — greedily fill columns of the page height, N columns per page.
  //      A section that doesn't fit breaks only at a LINE boundary; its
  //      continuation carries a "LABEL (cont.)" header. A section starts in a
  //      new column if its header + first line don't fit.
  // The floor is the user's minimum, fitFloor = MIN_PAGE_FONT + their A−/A+
  // steps (one value for every song; 0 steps = MIN_PAGE_FONT).
  // Auto-fit ON: FEWEST PAGES first — the page count at the floor (with
  // Columns: Auto, the column count that gives the fewest) — then the largest
  // font up to max(floor, FIT_AUTO_MAX_FONT) that keeps that count. Text is
  // never grown to fill a page and never shrinks below the floor.
  // Auto-fit OFF (⚙ switch): exactly the floor size, paginated as-is.
  // Columns follow the column setting (Auto = the width-based count).
  const fitCols = Math.max(1, columnPref === "auto" ? autoCols : Math.min(columnPref, maxColsForScreen));
  const fitContentKey = useMemo(() => JSON.stringify(song.sections), [song.sections]);
  const fitBaseKey = fitMode
    ? [fitCols, onePage ? "one" : fitAuto ? `auto${fitFloor}` : `px${fitFloor}`, lineHeight, lyricFontFamily, showChords ? 1 : 0, resizeTick, presenting ? 1 : 0, fitContentKey].join("|")
    : "";
  const fitShrink = fitShrinkState.base === fitBaseKey ? fitShrinkState.n : 0;
  const fitKey = fitMode ? `${fitShrink}|${fitBaseKey}` : "";
  const fitMeasuring = fitMode && fitLayout?.key !== fitKey;
  const fitPaged = fitMode && !fitMeasuring && !!fitLayout;
  const fitPageCount = fitPaged ? fitLayout!.pages.length : 1;
  const fitPage = fitPaged
    ? Math.min(fitPageCount - 1, Math.max(0, fitPageState?.key === fitLayout!.key ? fitPageState.page : fitLayout!.startPage))
    : 0;
  const fitFont = fitLayout?.font ?? LYRIC_FONT_SIZE_PX.large;
  const fitColumns = fitLayout?.cols ?? 1;
  const fitHeight = fitMode ? (fitLayout?.height ?? null) : null;

  useLayoutEffect(() => {
    if (!fitMeasuring) return;
    const wrap = fitWrapRef.current;
    const inner = sectionsRef.current;
    if (!wrap || !inner) return;

    const top = wrap.getBoundingClientRect().top;
    const bottomLimit = fitBottomLimit(rootRef.current, presenting);
    // Page height, independent of how far the window happens to be scrolled
    // (opening a song keeps the previous screen's scroll, so measuring from the
    // card's CURRENT viewport position gave pages taller than the screen on
    // phones, and a different page count after a reload).
    let avail: number;
    let mode: "natural" | "screen" = "natural";
    const area = fitScreenArea();
    if (presenting) {
      // Never taller than the real space above the Prev/Next bar (tiny
      // landscape phones: a 140px floor pushed the page under the bar).
      avail = Math.max(60, Math.round(bottomLimit - top));
    } else {
      const phone = Math.min(window.innerWidth, window.innerHeight) < FIT_PHONE_MAX_SIDE;
      if (phone) { avail = Math.max(140, Math.round(area.bottom - area.top - 8)); mode = "screen"; }
      // where the card sits with the window at the top
      else avail = Math.max(140, Math.round(area.bottom - (top + window.scrollY)));
    }
    wrap.style.height = `${avail}px`;
    const ws = getComputedStyle(wrap);
    const padY = parseFloat(ws.paddingTop) + parseFloat(ws.paddingBottom);
    // A small safety margin (grown by fitShrink if a page ever overflows).
    const pageH = Math.max(120, Math.floor((avail - padY - (presenting ? 0 : FIT_INDICATOR_H)) * (0.985 - 0.03 * fitShrink)));
    const fullW = inner.clientWidth;
    const colWidthFor = (cols: number) => Math.max(120, Math.floor((fullW - (cols === 3 ? 16 : 24) * (cols - 1)) / cols));
    let n = fitCols;
    const setCols = (cols: number) => { n = cols; inner.style.width = `${colWidthFor(cols)}px`; };
    setCols(n);

    type Unit = { s: number; header: number; lines: number[]; gap: number };
    const idIndex = new Map(song.sections.map((sec, i) => [sec.id, i]));
    const measure = (px: number): Unit[] => {
      inner.style.setProperty("--fit-font", `${px}px`);
      const units: Unit[] = [];
      for (const secEl of Array.from(inner.querySelectorAll<HTMLElement>("section[data-section-id]"))) {
        const si = idIndex.get(secEl.dataset.sectionId ?? "");
        if (si == null) continue;
        const sr = secEl.getBoundingClientRect();
        const lineEls = Array.from(secEl.querySelectorAll<HTMLElement>("[data-line-id]"));
        const tops = lineEls.map((el) => el.getBoundingClientRect().top);
        const header = lineEls.length ? tops[0] - sr.top : sr.height;
        const lines = tops.map((t, i) => (i < tops.length - 1 ? tops[i + 1] : sr.bottom) - t);
        units.push({ s: si, header, lines, gap: parseFloat(getComputedStyle(secEl).marginBottom) || 0 });
      }
      return units;
    };
    const pack = (units: Unit[]): FitPageBlock[][] => {
      const columns: FitPageBlock[][] = [[]];
      let used = 0;
      const newCol = () => { columns.push([]); used = 0; };
      for (const u of units) {
        const sec = song.sections[u.s];
        if (used > 0 && used + u.header + (u.lines[0] ?? 0) > pageH) newCol();
        let start = 0;
        let cont = false;
        used += u.header;
        const flush = (end: number, last: boolean) => {
          columns[columns.length - 1].push({
            key: `${sec.id}@${start}`, section: sec, sectionIndex: u.s,
            lines: sec.lines.slice(start, end), lineStart: start,
            first: start === 0, last, cont, breakBefore: false,
          });
        };
        for (let i = 0; i < u.lines.length; i++) {
          // Break only BETWEEN lines (never mid-line); a lone over-tall line stays put.
          if (i > start && used + u.lines[i] > pageH) {
            flush(i, false);
            newCol();
            start = i;
            cont = true;
            used += u.header;
          }
          used += u.lines[i];
        }
        flush(u.lines.length, true);
        used += u.gap;
      }
      return columns.filter((c) => c.length > 0);
    };
    const pagesOf = (columns: FitPageBlock[][]) => {
      const pages: FitPageBlock[][] = [];
      for (let c = 0; c < columns.length; c += n) {
        pages.push(columns.slice(c, c + n).flatMap((col, ci) => col.map((blk, bi) => ({ ...blk, breakBefore: ci > 0 && bi === 0 }))));
      }
      return pages.length ? pages : [[]];
    };

    // The user's minimum (MIN_PAGE_FONT + their A−/A+ steps). Auto-fit OFF:
    // exactly that size. ON: fewest pages at that size or larger.
    let font = fitFloor;
    const pageCount = (px: number) => Math.ceil(pack(measure(px)).length / n);
    if (onePage) {
      // One-off "Fit whole song to one page": try 1…3 columns (2 on phones) and
      // keep the LARGEST size (≤ the normal Fit cap, ≥ the 10px hard floor) at
      // which the whole song is one page. If even 10px can't, the column count
      // with the fewest pages at 10px — never below 10px.
      const maxC = Math.min(3, maxColsForScreen);
      const cap = Math.max(FIT_AUTO_MAX_FONT, fitFloor);
      let best = { cols: n, font: FONT_MIN_PX, pages: Infinity, fits: false };
      for (let c = 1; c <= maxC; c++) {
        if (c > 1 && colWidthFor(c) < ONE_PAGE_MIN_COL_W) break;
        setCols(c);
        const atFloor = pageCount(FONT_MIN_PX);
        if (atFloor > 1) {
          if (!best.fits && atFloor < best.pages) best = { cols: c, font: FONT_MIN_PX, pages: atFloor, fits: false };
          continue;
        }
        let lo = FONT_MIN_PX, hi = cap;
        if (pageCount(hi) <= 1) lo = hi;
        else for (let i = 0; i < 9; i++) {
          const mid = (lo + hi) / 2;
          if (pageCount(mid) <= 1) lo = mid; else hi = mid;
        }
        const f = Math.max(FONT_MIN_PX, Math.floor(lo * 2) / 2);
        if (!best.fits || f > best.font) best = { cols: c, font: f, pages: 1, fits: true };
      }
      setCols(best.cols);
      font = best.font;
    } else if (fitAuto) {
      // Columns on Auto: use the column space to pack the song down — try every
      // count that keeps columns readable (≥ FIT_MIN_COL_W), keep the one with
      // the fewest pages at the floor font (tie → the one that allows the
      // larger font, i.e. fewer columns).
      if (columnPref === "auto") {
        let best = { cols: n, pages: Infinity };
        for (let c = 1; c <= Math.min(3, maxColsForScreen); c++) {
          if (c > 1 && colWidthFor(c) < FIT_MIN_COL_W) break;
          setCols(c);
          const pc = pageCount(fitFloor);
          if (pc < best.pages) best = { cols: c, pages: pc };
        }
        setCols(best.cols);
      }
      const target = pageCount(fitFloor);
      let lo = fitFloor;
      let hi = Math.max(fitFloor, FIT_AUTO_MAX_FONT);
      if (pageCount(hi) <= target) lo = hi;
      else for (let i = 0; i < 9; i++) {
        const mid = (lo + hi) / 2;
        if (pageCount(mid) <= target) lo = mid; else hi = mid;
      }
      font = Math.max(fitFloor, Math.floor(lo * 2) / 2);
    }
    const pages = pagesOf(pack(measure(font)));
    inner.style.width = "";
    inner.style.removeProperty("--fit-font");

    // Reopen on the page holding the reader's current line.
    const anchor = fitAnchorRef.current;
    let startPage = 0;
    if (anchor) {
      const hit = pages.findIndex((pg) => pg.some((blk) => blk.sectionIndex === anchor.s && anchor.line >= blk.lineStart && anchor.line < blk.lineStart + Math.max(1, blk.lines.length)));
      if (hit >= 0) startPage = hit;
    }
    setFitLayout({ key: fitKey, pages, font, cols: n, height: avail, pageH, startPage, docTop: top + fitScrollOffset(rootRef.current, presenting), bottomLimit, mode, screenTop: area.top });
    // fitKey captures every input that changes the layout.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitMeasuring, fitKey]);

  // Open at the top of the editor, whatever the previous screen's scroll was.
  useLayoutEffect(() => {
    if (!presenting) window.scrollTo(0, 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Regular view: after a (re)measure or a page turn, scroll so the whole page
  // is on screen — "screen" pages (phones) sit just under the app header;
  // "natural" pages (tablets) need at most a small scroll. Only when the page
  // isn't already fully visible, so reading isn't jolted.
  useLayoutEffect(() => {
    if (!fitPaged || presenting) return;
    const wrap = fitWrapRef.current;
    if (!wrap || !fitLayout) return;
    const spacer = fitSpacerRef.current;
    if (spacer) spacer.style.height = "0px";
    if (landTopRef.current) return;   // just opened: stay at the top
    const r = wrap.getBoundingClientRect();
    const area = fitScreenArea();
    if (r.top >= area.top - 1 && r.bottom <= area.bottom + 17) return;
    const docTop = r.top + window.scrollY;
    const target = Math.max(0, Math.round(fitLayout.mode === "screen"
      ? docTop - area.top - 4
      : docTop + r.height - area.bottom));
    // Short documents (tiny landscape phones): add just enough room below
    // the song so the page can actually scroll up under the header.
    const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
    if (spacer && fitLayout.mode === "screen" && target > maxScroll) spacer.style.height = `${Math.ceil(target - maxScroll)}px`;
    window.scrollTo({ top: target, behavior: "auto" });
  }, [fitPaged, fitLayout, fitPage, presenting]);

  // Guard: if a rendered page ever overflows its columns (a measurement edge
  // case), re-pack with a slightly larger safety margin (max 3 steps).
  useLayoutEffect(() => {
    if (!fitPaged) return;
    const inner = sectionsRef.current;
    const wrap = fitWrapRef.current;
    if (!inner || !wrap) return;
    // Things above the card can settle AFTER the measure (the present header
    // sizes itself a frame later; toolbars wrap), moving the card down the
    // document, or the bottom limit can change (presenter bar) — then
    // re-paginate. Compared in SCROLL-INDEPENDENT coordinates: merely scrolling
    // the window used to look like a moved card, so the next page turn
    // re-paginated around the reader's place and the page number jumped.
    const docTop = wrap.getBoundingClientRect().top + fitScrollOffset(rootRef.current, presenting);
    const moved = Math.abs(docTop - fitLayout!.docTop) > 4;
    // (Regular view: the bottom limit is just the window height — real height
    // changes come through the resize listener, which ignores mobile toolbar
    // show/hide; so only the presenter's bottom bar is checked here.)
    const bottomChanged = presenting && Math.abs(fitBottomLimit(rootRef.current, presenting) - fitLayout!.bottomLimit) > 4;
    if (moved || bottomChanged) {
      const raf = requestAnimationFrame(() => setResizeTick((t) => t + 1));
      return () => cancelAnimationFrame(raf);
    }
    if (fitShrink >= 3) return;
    if (inner.scrollWidth > inner.clientWidth + 2 || inner.scrollHeight > inner.clientHeight + 2) {
      const raf = requestAnimationFrame(() => setFitShrinkState({ base: fitBaseKey, n: Math.min(3, fitShrink + 1) }));
      return () => cancelAnimationFrame(raf);
    }
  }, [fitPaged, fitPage, fitLayout, fitShrink, fitBaseKey, presentHeaderH, presenting]);

  // Page navigation (Fit mode only). Remembers the reader's place for re-pagination.
  const showFitPage = (page: number) => {
    if (!fitPaged) return;
    const p = Math.min(fitPageCount - 1, Math.max(0, page));
    const first = fitLayout!.pages[p]?.[0];
    if (first) fitAnchorRef.current = { s: first.sectionIndex, line: first.lineStart };
    landTopRef.current = false;   // the reader is paging now — keep pages in view
    setFitPageState({ key: fitLayout!.key, page: p });
  };
  // Column control (edit toolbar, present header, Quick Actions): Auto or a
  // manual 1/2/3, saved for the CURRENT orientation only. Display-only — it
  // never touches the song. A manual count outranks fit-to-screen's auto-pick.
  const switchView = (mode: ViewMode | "auto") => {
    setEditingChord(null);
    setEditingLine(null);
    setEditingSection(null);
    setEditingTitle(false);
    setContextMenu(null);
    setOnePage(false);
    setColumnPref(mode === "auto" ? "auto" : mode === "split-3" ? 3 : mode === "split-2" ? 2 : 1);
  };

  // Auto columns (scroll layout): the most columns whose width still fits the
  // chart's longest line at the font that column count uses, so lines don't
  // wrap awkwardly — portrait gets fewer, landscape more. Measured with a hidden
  // span in the real chart font; re-run on rotate / resize, zoom, font, content.
  // (Fit-to-screen does its own auto-pick when not pinned.)
  const [autoColsTick, setAutoColsTick] = useState(0);
  useEffect(() => {
    if (columnPref !== "auto") return;
    let raf = 0;
    const onResize = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => setAutoColsTick((t) => t + 1)); };
    window.addEventListener("resize", onResize);
    window.addEventListener("orientationchange", onResize);
    return () => { cancelAnimationFrame(raf); window.removeEventListener("resize", onResize); window.removeEventListener("orientationchange", onResize); };
  }, [columnPref]);
  useEffect(() => {
    if (columnPref !== "auto") return;
    const host = sectionsRef.current;
    if (!host) return;
    const width = host.clientWidth;
    if (!width) return;
    // Longest lines by character extent (lyric, or the last chord's end).
    const extents = song.sections.flatMap((sec) => sec.lines).map((l) => {
      const chordEnd = showChords ? Math.max(0, ...l.chords.map((c) => (c.pos ?? 0) + (c.chord?.length ?? 0) + 1)) : 0;
      return l.lyric.length >= chordEnd ? l.lyric : l.lyric.padEnd(chordEnd, "m");
    }).sort((a, b) => b.length - a.length).slice(0, 4);
    let best: 1 | 2 | 3 = 1;
    const commit = () => { const raf = requestAnimationFrame(() => setAutoCols(best)); return () => cancelAnimationFrame(raf); };
    if (!extents.length) return commit();
    const probe = document.createElement("span");
    probe.style.cssText = `position:absolute;visibility:hidden;white-space:pre;left:-9999px;top:0;font-family:${lyricFontFamily};`;
    host.appendChild(probe);
    const longestAt = (px: number) => {
      probe.style.fontSize = `${px}px`;
      let w = 0;
      for (const t of extents) { probe.textContent = t; w = Math.max(w, probe.getBoundingClientRect().width); }
      return w;
    };
    for (const n of [2, 3] as const) {
      if (n > maxColsForScreen) break;
      const px = n === 3 ? Math.max(13, Math.round(baseFontSize * 0.78)) : baseFontSize;
      const gap = n === 3 ? 16 : 20;
      const colW = (width - (n - 1) * gap) / n;
      // 2 columns: each must hold the longest line up to ~20em (≈35 chars) —
      // longer lines then wrap once, which reads fine; anything narrower breaks
      // lines into fragments. 3 columns also shrinks the font (split-3 ceiling),
      // so it's only chosen when the longest line fits WITHOUT wrapping.
      // +24 leaves room for the section's left rule / padding.
      const longest = longestAt(px);
      const need = (n === 2 ? Math.min(longest, px * 20) : longest) + 24;
      if (colW >= need) best = n; else break;
    }
    probe.remove();
    return commit();
  }, [columnPref, orientation, autoColsTick, maxColsForScreen, baseFontSize, lyricFontFamily, showChords, song.sections, presenting]);

  // ── Fullscreen performance mode ─────────────────────────────────────────────
  const enterPresent = () => {
    setPresentUnlocked(false);
    setPresentControls(false);
    setPresenting(true);
    onPresentChange?.(true);
    // In-app immersive only: the presenter is a fixed full-screen layer over
    // the app's own chrome. The browser Fullscreen API is deliberately NOT used —
    // it made Chrome show its "drag from the top to exit" banner (over Prev/Next)
    // on every entry, and behaved differently on iOS / iPadOS / Android. Exit is
    // the app's own top-left button (or Esc / a pedal's Esc), the same everywhere.
    // Move focus INTO the present root (the ▶ button that triggered this is
    // about to be hidden) so arrow / space / page keys and pedals reach it.
    rootRef.current?.focus?.();
  };
  const exitPresent = () => {
    setPresentUnlocked(false);
    setPresentControls(false);
    setPresenting(false);
    onPresentChange?.(false);
  };

  // Stage Lock toggle. Re-locking also closes any open chord / line editor or
  // menu (an unsaved in-progress edit is dropped, not saved).
  const togglePresentLock = () => {
    if (!canEdit) return;
    if (presentUnlocked) {
      setPresentUnlocked(false);
      setEditingChord(null); setAddingChord(null); setEditingLine(null); setActiveLine(null);
      setContextMenu(null); setSectionPickerLine(null); setEditingSection(null);
    } else {
      setPresentUnlocked(true);
    }
  };

  // Clean, named nav entry points — BOTH the on-screen Prev/Next and the eventual
  // foot pedal (Stage 2) route through these, so setlist crossing works for both.
  // Within a song: move ~one screen. At the song's END/START, if this song was
  // opened FROM A SETLIST (setlistContext present), cross to the adjacent song —
  // which remounts SongEditor still in present mode (see initialPresenting) at the
  // top. Standalone songs (no setlistContext) just clamp — Stage 1 behavior.
  // `allowCross` = false keeps a HELD pedal (key auto-repeat) scrolling within
  // the song without tumbling through the setlist at the end.
  const goNext = (allowCross = true) => {
    // Fit (paged): Prev/Next turn PAGES; past the last page, cross songs as before.
    if (fitPaged) {
      if (fitPage < fitPageCount - 1) showFitPage(fitPage + 1);
      else if (allowCross && setlistContext?.onNext) setlistContext.onNext();
      return;
    }
    const el = rootRef.current;
    if (!el) return;
    const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 4;
    if (atBottom && allowCross && setlistContext?.onNext) { setlistContext.onNext(); return; }
    el.scrollBy({ top: Math.round(el.clientHeight * 0.85), behavior: "smooth" });
  };
  const goPrev = (allowCross = true) => {
    if (fitPaged) {
      if (fitPage > 0) showFitPage(fitPage - 1);
      else if (allowCross && setlistContext?.onPrev) setlistContext.onPrev();
      return;
    }
    const el = rootRef.current;
    if (!el) return;
    const atTop = el.scrollTop <= 4;
    if (atTop && allowCross && setlistContext?.onPrev) { setlistContext.onPrev(); return; }
    el.scrollBy({ top: -Math.round(el.clientHeight * 0.85), behavior: "smooth" });
  };
  // Fit: does Prev / Next lead anywhere? Mirrors goPrev/goNext exactly — another
  // page, else (opened from a setlist) the adjacent song; setlistContext only
  // carries onPrev/onNext when that song exists. Drives the dimmed look of the
  // presenter Prev/Next at the very ends. (Scroll mode: always active.)
  const navHasNext = !fitPaged || fitPage < fitPageCount - 1 || !!setlistContext?.onNext;
  const navHasPrev = !fitPaged || fitPage > 0 || !!setlistContext?.onPrev;
  // Direct song change (pedal Left/Right). Inside a setlist: jump to the
  // adjacent song wherever we are in this one. A standalone song has no
  // neighbours, so the same pedal pages through it instead of doing nothing.
  const goNextSong = () => {
    if (setlistContext) { setlistContext.onNext?.(); return; }
    goNext();
  };
  const goPrevSong = () => {
    if (setlistContext) { setlistContext.onPrev?.(); return; }
    goPrev();
  };
  // The present-mode keydown listener is subscribed once per session (deps:
  // [presenting]); route it through these refs so it always invokes the CURRENT
  // goNext/goPrev — otherwise, after an in-place setlist crossing swapped in a new
  // setlistContext, the listener would keep calling a stale closure.
  const goNextRef = useRef(goNext);
  const goPrevRef = useRef(goPrev);
  const goNextSongRef = useRef(goNextSong);
  const goPrevSongRef = useRef(goPrevSong);
  goNextRef.current = goNext;
  goPrevRef.current = goPrev;
  goNextSongRef.current = goNextSong;
  goPrevSongRef.current = goPrevSong;

  // Swipe (Fit mode) — same on every touch engine (iOS WebKit, Android Blink):
  // standard Pointer Events only.
  //  • Zone: the WHOLE song view (pointerdown on the root), so a swipe over the
  //    empty part of a sparse page — or the margin around the card — counts.
  //    Not from controls (buttons, inputs, the presenter bar), not from a
  //    sideways-scrollable strip (the section chips), not within 24px of the
  //    screen edges (OS back gesture), never with 2+ fingers (pinch-zoom).
  //  • The move is followed at the WINDOW in the capture phase, so the swipe is
  //    still seen if the finger ends over the presenter bar (which stops
  //    propagation) or outside the page.
  //  • Decided DURING the move: the page turns as soon as the finger has gone
  //    ≥ 50px sideways and clearly more sideways than vertical (1.5×) — so a
  //    later pointercancel (browser claiming the gesture) can't swallow it. A
  //    quick flick that ends earlier still counts on release: ≥ 30px at
  //    ≥ 0.35 px/ms, same 1.5× horizontal bias.
  // touch-action (see .wp-swipe-zone in globals.css) keeps vertical scrolling
  // native and stops the browser claiming horizontal drags.
  const fitPointersRef = useRef<Set<number>>(new Set());
  const fitSwipeCleanupRef = useRef<(() => void) | null>(null);
  // The active swipe's touchmove handler, called by the ONE non-passive
  // touchmove listener registered on the song root at mount (see below).
  const fitSwipeTouchMoveRef = useRef<((ev: TouchEvent) => void) | null>(null);
  const turnFitPage = (forward: boolean) => {
    if (presenting) {
      // Pages first; past the first/last page, cross setlist songs (as before).
      if (forward) goNext(); else goPrev();
    } else if (forward) {
      if (fitPage < fitPageCount - 1) showFitPage(fitPage + 1); else setlistContext?.onNext?.();
    } else if (fitPage > 0) showFitPage(fitPage - 1); else setlistContext?.onPrev?.();
  };
  const turnFitPageRef = useRef(turnFitPage);
  useEffect(() => { turnFitPageRef.current = turnFitPage; });
  useEffect(() => () => fitSwipeCleanupRef.current?.(), []);
  // Registered once, up front, so iOS knows the swipe area has a non-passive
  // touchmove listener before any touch starts (moves stay cancellable).
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const onTouchMove = (ev: TouchEvent) => fitSwipeTouchMoveRef.current?.(ev);
    root.addEventListener("touchmove", onTouchMove, { capture: true, passive: false });
    return () => root.removeEventListener("touchmove", onTouchMove, { capture: true });
  }, []);
  const onFitPointerDown = (e: React.PointerEvent) => {
    if (!fitPaged || e.pointerType === "mouse") { swipeDbg.skip(!fitPaged ? "not in paged Fit (Scroll, or Fit still measuring)" : "mouse pointer"); return; }
    // The first finger of a new touch means no other finger is down: forget any
    // pointer whose end event never arrived (iOS can drop it when it takes a
    // gesture). A stale id here made every later touch look like a second
    // finger — "pinch, not a swipe" — so swiping stopped until a reload.
    if (e.isPrimary) fitPointersRef.current.clear();
    fitPointersRef.current.add(e.pointerId);
    fitSwipeCleanupRef.current?.();
    fitSwipeCleanupRef.current = null;
    fitSwipeTouchMoveRef.current = null;
    // Markup (highlighter) on: a pen/finger stroke draws — it must never turn
    // the page. Prev/Next still do; swipe is back as soon as markup closes.
    if (markupMode) { swipeDbg.skip("markup is on"); return; }
    if (fitPointersRef.current.size > 1) { swipeDbg.skip(`${fitPointersRef.current.size} fingers down → pinch`); return; } // second finger → pinch, not a swipe
    if (e.clientX < SWIPE_EDGE_PX || e.clientX > window.innerWidth - SWIPE_EDGE_PX) { swipeDbg.skip(`edge guard (x ${Math.round(e.clientX)} within ${SWIPE_EDGE_PX}px of the side)`); return; }
    // Pinch-zoomed in (e.g. magnifying for a TV/projector): a one-finger drag
    // moves around the magnified page — the browser's, not a page turn. Use
    // Prev/Next or a pedal while zoomed.
    if ((window.visualViewport?.scale ?? 1) > 1.01) { swipeDbg.skip(`zoomed in (${(window.visualViewport?.scale ?? 1).toFixed(2)}× > 1.01)`); return; }
    if (isSwipeExcluded(e.target, e.currentTarget as HTMLElement)) { swipeDbg.skip("started on a control / presenter bar / sideways-scrolling strip"); return; }
    const swipe = trackPageSwipe(e.nativeEvent, (forward) => { swipeDbg.turned(forward, fitPage, fitPageCount, presenting, !!setlistContext); turnFitPageRef.current(forward); }, fitPointersRef.current);
    swipeDbg.armed();
    fitSwipeCleanupRef.current = swipe.cleanup;
    fitSwipeTouchMoveRef.current = swipe.onTouchMove;
  };
  // Lifting any finger that wasn't the tracked one (e.g. after a pinch).
  // Every way a touch can end clears its pointer — and once NO finger is on
  // the screen (touchend / touchcancel with no touches left), or the page is
  // hidden / loses focus, everything is reset unconditionally, so the next
  // swipe always re-arms even if an end event went missing.
  useEffect(() => {
    const drop = (ev: PointerEvent) => { fitPointersRef.current.delete(ev.pointerId); };
    const leave = (ev: PointerEvent) => { if (ev.pointerType === "touch") fitPointersRef.current.delete(ev.pointerId); };
    const resetAll = () => {
      fitPointersRef.current.clear();
      fitSwipeCleanupRef.current?.();
      fitSwipeCleanupRef.current = null;
      fitSwipeTouchMoveRef.current = null;
    };
    const touchDone = (ev: TouchEvent) => { if (ev.touches.length === 0) fitPointersRef.current.clear(); };
    const hidden = () => { if (document.visibilityState === "hidden") resetAll(); };
    window.addEventListener("pointerup", drop, true);
    window.addEventListener("pointercancel", drop, true);
    window.addEventListener("pointerleave", leave, true);
    window.addEventListener("touchend", touchDone, true);
    window.addEventListener("touchcancel", touchDone, true);
    window.addEventListener("blur", resetAll);
    window.addEventListener("pagehide", resetAll);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("pointerup", drop, true);
      window.removeEventListener("pointercancel", drop, true);
      window.removeEventListener("pointerleave", leave, true);
      window.removeEventListener("touchend", touchDone, true);
      window.removeEventListener("touchcancel", touchDone, true);
      window.removeEventListener("blur", resetAll);
      window.removeEventListener("pagehide", resetAll);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, []);


  // Slim controls: reveal + auto-hide after 3s; tapping the chart toggles them.
  const revealControls = () => {
    setPresentControls(true);
    if (controlsTimerRef.current != null) clearTimeout(controlsTimerRef.current);
    controlsTimerRef.current = window.setTimeout(() => setPresentControls(false), 3000);
  };
  const toggleControls = () => {
    if (presentControls) {
      setPresentControls(false);
      if (controlsTimerRef.current != null) clearTimeout(controlsTimerRef.current);
    } else {
      revealControls();
    }
  };
  // Distinguish a clean TAP (toggles controls) from a scroll/drag (scrolls the
  // song): a scroll fires pointercancel (cleared), a tap fires pointerup with
  // little movement over a short time.
  const onPresentPointerDown = (e: React.PointerEvent) => {
    if (!presenting) return;
    tapStartRef.current = { x: e.clientX, y: e.clientY, t: Date.now() };
  };
  const onPresentPointerUp = (e: React.PointerEvent) => {
    const s = tapStartRef.current;
    tapStartRef.current = null;
    if (!presenting || !s) return;
    if (Math.abs(e.clientX - s.x) < 10 && Math.abs(e.clientY - s.y) < 10 && Date.now() - s.t < 350) {
      toggleControls();
    }
  };
  const onPresentPointerCancel = () => { tapStartRef.current = null; };

  // Keyboard / page-turner bindings while presenting. Esc exits.
  useEffect(() => {
    if (!presenting) return;
    // Keyboard + Bluetooth foot pedals. Pedals (AirTurn, PageFlip, Donner…)
    // present as a keyboard, so the keys below ARE pedal support:
    //   SCROLL ~one screen (85%)  ↓ ArrowDown · PageDown · Space   ↑ ArrowUp · PageUp
    //     — at the very end/start of a setlist song this continues to the
    //       next/previous song, so a single scroll pedal can run a whole set;
    //   CHANGE SONG               → ArrowRight = next   ← ArrowLeft = previous
    //   Esc exits performance mode.
    // preventDefault stops the browser also scrolling the page / activating a
    // focused button on Space and arrows.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { exitPresent(); return; }
      // Never hijack typing (an input/select in the header or a dialog over the
      // chart) or browser/OS shortcuts (Cmd/Ctrl/Alt + arrow).
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      switch (e.key) {
        case "ArrowDown": case "PageDown": case " ": case "Spacebar":
          e.preventDefault(); goNextRef.current(!e.repeat); return;
        case "ArrowUp": case "PageUp":
          e.preventDefault(); goPrevRef.current(!e.repeat); return;
        // Song change ignores auto-repeat: a pedal held a beat too long must
        // not skip several songs.
        case "ArrowRight":
          e.preventDefault(); if (!e.repeat) goNextSongRef.current(); return;
        case "ArrowLeft":
          e.preventDefault(); if (!e.repeat) goPrevSongRef.current(); return;
      }
    };
    // ONE keydown listener, on document: with the present root focused (below),
    // keydown BUBBLES to document. Also listening on the root would double-fire
    // (root listener + bubbled document listener → goNext twice).
    document.addEventListener("keydown", onKey);
    // Focus the present root (the ▶ button is gone). Covers re-entry and a
    // cross-song remount where enterPresent's own focus() call didn't run.
    rootRef.current?.focus?.();
    return () => {
      document.removeEventListener("keydown", onKey);
      if (controlsTimerRef.current != null) clearTimeout(controlsTimerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [presenting]);

  // Corner section indicator: the last section whose top has passed a reference
  // line near the top of the present viewport.
  useEffect(() => {
    if (!presenting || fitMode) return; // Fit (paged): the page drives the label
    const el = rootRef.current;
    if (!el) return;
    const compute = () => {
      const refLine = el.getBoundingClientRect().top + 96;
      let bestTop = -Infinity, label = "";
      for (const [id, secEl] of sectionRefs.current) {
        const top = secEl.getBoundingClientRect().top;
        if (top <= refLine && top > bestTop) { bestTop = top; label = song.sections.find((s) => s.id === id)?.label ?? ""; }
      }
      setPresentSection(label);
    };
    compute();
    el.addEventListener("scroll", compute, { passive: true });
    return () => el.removeEventListener("scroll", compute);
  }, [presenting, fitMode, song.sections]);

  // In-place song swap: when present mode crosses to another setlist song, the
  // parent keeps THIS instance mounted (pinned key) and just hands us a new `song`.
  // Re-seed the per-song engine state and jump to the top, but PRESERVE the
  // reader's font size + column layout (viewMode/zoomOffset) so the slideshow
  // doesn't reflow song-to-song. A genuine remount hits neither branch (the ref
  // initialises to the mounted song, so the guard returns early).
  useEffect(() => {
    if (lastSongIdRef.current === song.id) return;
    lastSongIdRef.current = song.id;
    setBpm(song.bpm ?? BPM_DEFAULT);
    setTimeSig(song.timeSignature ?? DEFAULT_TIME_SIGNATURE);
    setGenKey(song.key);
    setPresentSection("");
    setActiveFlowId(null);
    setAutoScrolling(false);
    const el = rootRef.current;
    if (el) el.scrollTop = 0;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [song.id]);


  const update = (updater: (s: Song) => Song) =>
    onChange({ ...updater(song), updatedAt: Date.now() });

  // "Generate Chords" is offered when the song has lyrics but few or no chords
  // (fewer chords than lyric lines, i.e. less than ~one per line on average).
  const lyricLines = song.sections.flatMap((s) => s.lines).filter((l) => l.lyric.trim() !== "");
  const totalChords = song.sections.reduce(
    (n, s) => n + s.lines.reduce((m, l) => m + l.chords.length, 0),
    0,
  );
  // Hidden for V1 behind FEATURE_AI_CHORDS (lib/flags.ts).
  const canGenerateChords = FEATURE_AI_CHORDS && !readOnly && lyricLines.length > 0 && totalChords < lyricLines.length;

  const openGenerate = () => {
    setGenKey(song.key);
    setGeneratedOnce(false);
    setSuggestedCapo(null);
    setProgressionInfo(null);
    setGenerateOpen(true);
  };

  // AI Chords flow: when the parent flags this freshly-pasted song, open the
  // Generate Chords sheet once automatically, then clear the flag.
  useEffect(() => {
    if (!autoGenerateChords) return;
    // Feature hidden: never auto-open the generator; just clear the flag.
    if (!FEATURE_AI_CHORDS) { onAutoGenerateConsumed?.(); return; }
    // Free plan: the AI Chords add-flow lands here — prompt to upgrade instead
    // of opening the generator. Consume the flag either way so it fires once.
    if (!canUseAiChords) {
      onRequireUpgrade();
      onAutoGenerateConsumed?.();
      return;
    }
    setGenKey(song.key);
    setGeneratedOnce(false);
    setSuggestedCapo(null);
    setProgressionInfo(null);
    setGenerateOpen(true);
    onAutoGenerateConsumed?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoGenerateChords]);

  // Serialize the song's lyrics for the model, and capture the lyric-bearing
  // lines in document order so the response can be mapped back by line index.
  const buildLyricsPayload = (): { lyrics: string; lines: Line[]; lineSectionIds: string[] } => {
    const lines: Line[] = [];
    const lineSectionIds: string[] = [];
    const parts: string[] = [];
    for (const sec of song.sections) {
      const secLines = sec.lines.filter((l) => l.lyric.trim() !== "");
      if (secLines.length === 0) continue;
      parts.push(sec.label);
      for (const l of secLines) {
        parts.push(l.lyric);
        lines.push(l);
        lineSectionIds.push(sec.id);
      }
      parts.push("");
    }
    return { lyrics: parts.join("\n").trim(), lines, lineSectionIds };
  };

  // Convert one AI line's raw chord list into validated Chord objects anchored
  // to the line's words. Shared by full-song generation and per-section regen.
  const aiChordsForLine = (rawChords: unknown[], line: Line): Chord[] => {
    const tokens = tokenizeWords(line.lyric);
    const wordCount = tokens.length;
    const made: Chord[] = [];
    for (const raw of rawChords) {
      const c = raw as { wordIndex?: unknown; offset?: unknown; chord?: unknown };
      const wi = Number(c?.wordIndex);
      const name = typeof c?.chord === "string" ? c.chord.trim() : "";
      if (!name || !Number.isInteger(wi) || wi < 0 || wi >= wordCount) continue;
      // Optional sub-word offset; default 0, clamped to the word's length.
      const rawOff = Number(c?.offset);
      const wordLen = tokens[wi]?.text.length ?? 0;
      const offset = Number.isFinite(rawOff) ? Math.max(0, Math.min(wordLen, Math.round(rawOff))) : 0;
      made.push({ id: uid(), chord: name, wordIndex: wi, offset, pos: wordStartOffset(line.lyric, wi) + offset });
    }
    return made;
  };

  // Regenerate chords for a SINGLE section: send only that section's lyrics to
  // the API and replace only that section's chords, leaving everything else
  // untouched. Uses the same key/style/complexity as the last full generation.
  const regenerateSection = async (sectionId: string) => {
    const section = song.sections.find((s) => s.id === sectionId);
    if (!section) return;
    const secLines = section.lines.filter((l) => l.lyric.trim() !== "");
    if (!secLines.length) {
      showToast("This section has no lyrics.");
      return;
    }
    setRegeneratingSectionId(sectionId);
    try {
      const lyrics = [section.label, ...secLines.map((l) => l.lyric)].join("\n");
      const res = await fetch("/api/generate-chords", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: song.title, key: song.key, style: genStyle, lyrics, complexity: genComplexity }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        // Server-side AI gate: 401 = sign in, 403 = upgrade prompt (rare — the
        // client already gates, so this only fires on a stale/forged session).
        if (res.status === 401) { showToast("Please sign in to use AI features."); return; }
        if (res.status === 403) { onRequireUpgrade(); return; }
        showToast(typeof data?.error === "string" ? data.error : "Regeneration failed.");
        return;
      }
      const aiLines: Array<{ words?: unknown; chords?: unknown }> = [];
      for (const sec of Array.isArray(data?.sections) ? data.sections : []) {
        for (const ln of Array.isArray(sec?.lines) ? sec.lines : []) aiLines.push(ln);
      }
      const normalize = (s: string) =>
        // Unicode-safe: keep letters/digits in ANY script. The old
        // /[^a-z0-9 ]+/ stripped Chinese lyrics to an empty string, so the
        // text match never hit and every Chinese line fell through to the
        // positional pass — which misses repeated sections, because the
        // model returns a repeated chorus once, not per occurrence.
        s.toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, " ").replace(/\s+/g, "");
      // Whitespace is dropped entirely, not collapsed: the model returns
      // Chinese pre-segmented into `words` ("耶穌 是 主") while the lyric is
      // stored unsegmented ("耶穌是主"), so keeping spaces would guarantee a
      // miss on every CJK line. Comparing the bare character sequence makes
      // the key segmentation-agnostic, and is equivalent for Latin (both
      // sides lose the same spaces).
      const aiByText = new Map<string, unknown[]>();
      for (const ln of aiLines) {
        const words = Array.isArray(ln?.words) ? (ln.words as unknown[]).map(String) : [];
        const chords = Array.isArray(ln?.chords) ? (ln.chords as unknown[]) : [];
        const k = normalize(words.join(" "));
        if (k && chords.length && !aiByText.has(k)) aiByText.set(k, chords);
      }
      const chordsByLineId = new Map<string, Chord[]>();
      secLines.forEach((line, i) => {
        let made = i < aiLines.length
          ? aiChordsForLine(Array.isArray(aiLines[i]?.chords) ? (aiLines[i].chords as unknown[]) : [], line)
          : [];
        if (!made.length) made = aiChordsForLine(aiByText.get(normalize(line.lyric)) ?? [], line);
        if (made.length) chordsByLineId.set(line.id, made);
      });
      if (chordsByLineId.size === 0) {
        showToast("No chords generated for this section. Try again.");
        return;
      }
      update((s) => ({
        ...s,
        sections: s.sections.map((sec) =>
          sec.id !== sectionId
            ? sec
            : {
                ...sec,
                lines: sec.lines.map((l) =>
                  chordsByLineId.has(l.id) ? { ...l, chords: chordsByLineId.get(l.id)! } : l,
                ),
              },
        ),
      }));
      showToast("Section chords regenerated");
    } catch {
      showToast("Regeneration failed. Check your connection.");
    } finally {
      setRegeneratingSectionId(null);
    }
  };

  const generateChords = async (complexityOverride?: Complexity) => {
    const { lyrics, lines, lineSectionIds } = buildLyricsPayload();
    if (!lyrics) {
      showToast("Add some lyrics first.");
      return;
    }
    const complexity = complexityOverride ?? genComplexity;
    if (complexityOverride) setGenComplexity(complexityOverride);
    setGenerating(true);
    try {
      const res = await fetch("/api/generate-chords", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: song.title, key: genKey, style: genStyle, lyrics, complexity }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        // Server-side AI gate: 401 = sign in, 403 = upgrade prompt.
        if (res.status === 401) { showToast("Please sign in to use AI features."); return; }
        if (res.status === 403) { onRequireUpgrade(); return; }
        showToast(typeof data?.error === "string" ? data.error : "Chord generation failed.");
        return;
      }
      // Flatten the model's lines across its sections, capturing each line's
      // detected section label (parallel to aiLines) so we can relabel the
      // song's sections — Verse / Chorus / Bridge / etc. — from the AI's
      // structure analysis, not just attach chords.
      const aiLines: Array<{ words?: unknown; chords?: unknown }> = [];
      const aiLineLabels: string[] = [];
      for (const sec of Array.isArray(data?.sections) ? data.sections : []) {
        const label = typeof sec?.label === "string" ? sec.label.trim() : "";
        for (const ln of Array.isArray(sec?.lines) ? sec.lines : []) {
          aiLines.push(ln);
          aiLineLabels.push(label);
        }
      }

      // Map AI lines back to the song's lyric lines by TEXT, not by index. The
      // model labels repeated blocks as one section, so it returns fewer lines
      // than the song has (a chorus once, not per occurrence). A positional zip
      // therefore only covers the first few lines and misses everything after.
      // Matching on the line's words lets every occurrence of a repeated line
      // get chords; an index-based pass is the fallback for any unmatched line.
      const normalize = (s: string) =>
        // Unicode-safe: keep letters/digits in ANY script. The old
        // /[^a-z0-9 ]+/ stripped Chinese lyrics to an empty string, so the
        // text match never hit and every Chinese line fell through to the
        // positional pass — which misses repeated sections, because the
        // model returns a repeated chorus once, not per occurrence.
        s.toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, " ").replace(/\s+/g, "");
      // Whitespace is dropped entirely, not collapsed: the model returns
      // Chinese pre-segmented into `words` ("耶穌 是 主") while the lyric is
      // stored unsegmented ("耶穌是主"), so keeping spaces would guarantee a
      // miss on every CJK line. Comparing the bare character sequence makes
      // the key segmentation-agnostic, and is equivalent for Latin (both
      // sides lose the same spaces).
      const aiByText = new Map<string, unknown[]>();
      const aiLabelByText = new Map<string, string>();
      aiLines.forEach((ln, idx) => {
        const words = Array.isArray(ln?.words) ? (ln.words as unknown[]).map(String) : [];
        const chords = Array.isArray(ln?.chords) ? (ln.chords as unknown[]) : [];
        const key = normalize(words.join(" "));
        if (key && chords.length && !aiByText.has(key)) aiByText.set(key, chords);
        if (key && aiLineLabels[idx] && !aiLabelByText.has(key)) aiLabelByText.set(key, aiLineLabels[idx]);
      });

      const toChords = aiChordsForLine;

      const chordsByLineId = new Map<string, Chord[]>();
      // Per song section: tally the AI's detected labels across that section's
      // lines, so we can rename the section to the AI's dominant label.
      const labelVotes = new Map<string, Map<string, number>>();
      let byIndex = 0;
      let byText = 0;
      // Positional zip in document order: AI line i ↔ song lyric line i. The
      // model is asked to echo EVERY line in order (no collapsing of repeated
      // sections), so this covers every section, not just the first. For any
      // line past the AI's returned count — e.g. the model still collapsed a
      // repeated block — fall back to reusing chords from an identical line
      // matched by text so every lyric line still gets chords.
      lines.forEach((line, i) => {
        let made: Chord[] = [];
        let label = "";
        if (i < aiLines.length) {
          made = toChords(Array.isArray(aiLines[i]?.chords) ? (aiLines[i].chords as unknown[]) : [], line);
          if (made.length) byIndex++;
          label = aiLineLabels[i] || "";
        }
        if (!made.length) {
          made = toChords(aiByText.get(normalize(line.lyric)) ?? [], line);
          if (made.length) byText++;
        }
        if (!label) label = aiLabelByText.get(normalize(line.lyric)) || "";
        if (made.length) chordsByLineId.set(line.id, made);
        if (label) {
          const secId = lineSectionIds[i];
          const votes = labelVotes.get(secId) ?? new Map<string, number>();
          votes.set(label, (votes.get(label) ?? 0) + 1);
          labelVotes.set(secId, votes);
        }
      });

      // Resolve each section's new label = the most-voted AI label for it.
      const labelBySectionId = new Map<string, string>();
      for (const [secId, votes] of labelVotes) {
        let best = "";
        let bestN = 0;
        for (const [lbl, n] of votes) if (n > bestN) { best = lbl; bestN = n; }
        if (best) labelBySectionId.set(secId, best);
      }

      if (chordsByLineId.size === 0) {
        console.log(`[generate-chords] AI lines=${aiLines.length} · song lyric lines=${lines.length} · chorded=0`);
        showToast("No chords were generated. Try again.");
        return;
      }

      // Decide whether to RESTRUCTURE the song from the AI's section structure.
      // A pasted song with no explicit labels lands in a single "Verse 1"
      // section, so renaming alone can't surface Verse/Chorus/Bridge — there's
      // only one section to rename. When the song has no real structure (≤1
      // lyric-bearing section) and the AI detected multiple distinctly-labelled
      // sections, rebuild the sections from the AI response: the AI is the
      // source of truth for structure here.
      const aiSecCounts = (Array.isArray(data?.sections) ? data.sections : [])
        .map((sec: { label?: unknown; lines?: unknown }) => ({
          label: typeof sec?.label === "string" ? sec.label.trim() : "",
          count: Array.isArray(sec?.lines) ? sec.lines.length : 0,
        }))
        .filter((s: { count: number }) => s.count > 0);
      const distinctLabels = new Set(aiSecCounts.map((s: { label: string }) => s.label).filter(Boolean));
      const songLyricSections = song.sections.filter((sec) => sec.lines.some((l) => l.lyric.trim() !== ""));
      const shouldRestructure = songLyricSections.length <= 1 && aiSecCounts.length >= 2 && distinctLabels.size >= 2;

      const withChords = (l: Line): Line => ({ ...l, chords: chordsByLineId.get(l.id) ?? l.chords });

      let nextSections: Section[] | null = null;
      if (shouldRestructure) {
        const built: Section[] = [];
        let cursor = 0;
        aiSecCounts.forEach((aiSec: { label: string; count: number }, idx: number) => {
          const remaining = lines.length - cursor;
          if (remaining <= 0) return;
          const isLast = idx === aiSecCounts.length - 1;
          const take = isLast ? remaining : Math.min(aiSec.count, remaining);
          const slice = lines.slice(cursor, cursor + take);
          cursor += take;
          if (slice.length) {
            built.push({ id: uid(), label: aiSec.label || `Section ${idx + 1}`, lines: slice.map(withChords) });
          }
        });
        // Any lyric lines the AI undercounted: append to the final section.
        if (cursor < lines.length && built.length) {
          built[built.length - 1].lines.push(...lines.slice(cursor).map(withChords));
        }
        if (built.length >= 2) nextSections = built;
      }

      // Fallback / no-restructure: keep existing sections, rename them to the
      // AI's dominant label, and attach the generated chords in place.
      if (!nextSections) {
        nextSections = song.sections.map((sec) => ({
          ...sec,
          label: labelBySectionId.get(sec.id) ?? sec.label,
          lines: sec.lines.map((l) => (chordsByLineId.has(l.id) ? withChords(l) : l)),
        }));
      }

      console.log(
        `[generate-chords] AI lines=${aiLines.length} · song lyric lines=${lines.length} · chorded=${chordsByLineId.size} (byText=${byText}, byIndex=${byIndex}) · relabeled=${labelBySectionId.size} · restructured=${shouldRestructure && nextSections.length >= 2 ? nextSections.length : 0}`,
      );

      const restructured = shouldRestructure && nextSections.length !== song.sections.length;
      update((s) => ({ ...s, key: genKey, sections: nextSections! }));

      // Feature 1 — capo suggestion for hard keys (shown in the sheet).
      setSuggestedCapo(suggestedCapoForKey(genKey));
      // Feature 3 — progression info card below the song. Detect from the
      // chords we just generated, in document order.
      const generatedChordNames = nextSections.flatMap((sec) =>
        sec.lines.flatMap((l) => l.chords.map((c) => c.chord)),
      );
      const prog = detectProgression(generatedChordNames, genKey);
      setProgressionInfo(
        prog ? { key: genKey, progression: prog.progression, name: prog.name, style: genStyle, complexity } : null,
      );

      // Keep the sheet open so the user can try other style variations and
      // compare before saving; this state reveals the transpose suggestion too.
      setGeneratedOnce(true);
      showToast(restructured ? "Chords generated — structure detected" : "Chords generated");
    } catch {
      showToast("Chord generation failed. Check your connection.");
    } finally {
      setGenerating(false);
    }
  };

  const handleTranspose = (target: string) => {
    const delta = noteToIndex(target) - noteToIndex(song.key);
    if (delta === 0) return;
    setEditingChord(null);
    setEditingLine(null);
    const preferFlat = PREFER_FLAT_KEYS.has(target);
    update((s) => ({
      ...s,
      key: target,
      sections: s.sections.map((sec) => ({
        ...sec,
        lines: sec.lines.map((line) => ({
          ...line,
          chords: line.chords.map((c) => ({
            ...c,
            chord: transposeChord(c.chord, delta, preferFlat),
          })),
        })),
      })),
    }));
  };

  const handleCapoChange = (value: number | null) => {
    update((s) => ({ ...s, capo: value }));
  };

  // Persist bpm to the song (editors only; RLS blocks members anyway).
  const handleBpmChange = (value: number) => {
    update((s) => ({ ...s, bpm: value }));
  };

  // The wheel/pill call this: always update the live tempo (drives the metronome
  // + pill for everyone, including members practicing), and persist to the song
  // when the user can edit it.
  const changeBpm = (value: number) => {
    const c = clampBpm(value);
    setBpm(c);
    if (canEdit) handleBpmChange(c);
  };

  // Same contract as changeBpm: always update live (drives the beat bar for
  // everyone), persist only when the user can edit.
  const changeTimeSignature = (value: string) => {
    setTimeSig(value);
    if (canEdit) update((s) => ({ ...s, timeSignature: value }));
  };

  // Capo display: stored chords are the SOUNDING chords; the chart shows the
  // PLAY shapes (shifted DOWN by capo). displayChord renders a sounding chord as
  // its play shape; soundingChord is the inverse — it turns a chord the user
  // typed in play (capo) spelling back into the stored sounding chord, so edits
  // never change the actual key. Both are no-ops when there's no capo.
  // Both also honour the personal view transpose (viewChordOf), so a chord
  // edited on an unlocked stage while viewing another key is stored correctly.
  const displayChord = (raw: string) => viewChordOf(raw, song.key, effKey, effCapo);
  const soundingChord = (played: string) => {
    let s = effCapo ? transposeChord(played, effCapo, PREFER_FLAT_KEYS.has(effKey)) : played;
    const a = noteToIndex(song.key), b = noteToIndex(effKey);
    if (a !== -1 && b !== -1 && a !== b) s = transposeChord(s, a - b, PREFER_FLAT_KEYS.has(song.key));
    return s;
  };

  // Canonical chord order on a line: by word, then sub-word offset, then pos.
  const sortChords = (chords: Chord[]): Chord[] =>
    [...chords].sort(
      (a, b) =>
        (a.wordIndex ?? 0) - (b.wordIndex ?? 0) ||
        (a.offset ?? 0) - (b.offset ?? 0) ||
        a.pos - b.pos,
    );

  // Character offset of a pointer within a word element. Uses the word's own
  // measured width / char count (works for any lyric font, not just monospace).
  // Clamped to >= 0 only — offset may exceed wordLen so a chord can spread into
  // the trailing space past the word's end (the renderer mirrors this exactly).
  const offsetWithinWord = (clientX: number, el: HTMLElement, wordLen: number): number => {
    const r = el.getBoundingClientRect();
    if (!r.width || wordLen <= 0) return 0;
    // Clamp to [0, wordLen]: keeps sub-word precision (a chord can sit on any
    // syllable) but never lets it render past the word's right edge — that drift
    // pushed the grab target rightward and made dragging a chord back left hard.
    // Measured: the nearest real character boundary under the pointer, so a
    // chord lands on the syllable under the finger in proportional faces too
    // (the inverse of ChordLead). Monospace boundaries are evenly spaced, so
    // this picks the same column the old width ÷ length step did.
    const node = el.firstChild;
    if (node && node.nodeType === Node.TEXT_NODE && (node as Text).length === wordLen) {
      const range = document.createRange();
      let best = 0;
      let bestD = Infinity;
      for (let i = 0; i <= wordLen; i++) {
        if (i < wordLen) { range.setStart(node, i); range.setEnd(node, i + 1); }
        else { range.setStart(node, i - 1); range.setEnd(node, i); }
        const cr = range.getBoundingClientRect();
        const bx = i < wordLen ? cr.left : cr.right;
        const d = Math.abs(clientX - bx);
        if (d < bestD) { bestD = d; best = i; }
      }
      return best;
    }
    return Math.max(0, Math.min(wordLen, Math.round((clientX - r.left) / (r.width / wordLen))));
  };

  // Attach a chord to a specific word + sub-word offset, keeping the legacy char
  // position in sync so print/export/serialize (which still read `pos`) stay
  // correct in-memory. Re-sorts the line by (wordIndex, offset).
  const setChordWord = (lineId: string, chordId: string, wordIndex: number, offset = 0) => {
    update((s) =>
      mapLine(s, lineId, (line) => ({
        ...line,
        chords: sortChords(
          line.chords.map((c) =>
            c.id !== chordId
              ? c
              : { ...c, wordIndex, offset, pos: wordStartOffset(line.lyric, wordIndex) + offset },
          ),
        ),
      })),
    );
  };

  // Chord-only lines have no words to anchor to, so each chord is its own
  // pseudo-word slot ordered by pos. Dragging reorders the chords and renumbers
  // pos/wordIndex as a left-to-right ordinal.
  const reorderChordToSlot = (lineId: string, chordId: string, slot: number) => {
    update((s) =>
      mapLine(s, lineId, (line) => {
        const sorted = [...line.chords].sort((a, b) => a.pos - b.pos);
        const from = sorted.findIndex((c) => c.id === chordId);
        if (from === -1) return line;
        const [moved] = sorted.splice(from, 1);
        const to = Math.max(0, Math.min(sorted.length, slot));
        sorted.splice(to, 0, moved);
        return { ...line, chords: sorted.map((c, i) => ({ ...c, pos: i, wordIndex: i })) };
      }),
    );
  };

  // Drag a chord with DIRECT MANIPULATION: a ghost rides under the pointer 1:1
  // (no mid-drag snapping) and a caret highlights the word it WILL land on. The
  // actual re-anchor happens once — on release (or a mid-drag pointercancel) — to
  // the nearest word + the sub-word offset under the drop point. The user drives
  // the landing instead of the chord jumping between words. Works in 1/2/3 cols.
  const handleChordDragStartBlink =
    (lineId: string, chordId: string, chordOnly: boolean, chordText: string) =>
    (e: React.PointerEvent) => {
      if (readOnly) return;
      if (editingChord === chordId) return;
      if (e.button !== 0) return;
      const startX = e.clientX;
      const startY = e.clientY;
      chordDraggedRef.current = false;
      let moved = false;
      const pointerId = e.pointerId;
      // A finger jitters a few px on a tap — don't treat that as a drag.
      const pointerType = e.pointerType;
      const dragThreshold = pointerType === "mouse" ? 4 : 10;
      // Touch feedback: the chord lights up the moment it's pressed (attribute
      // on the element itself — no React re-render).
      const chordEl = e.currentTarget as HTMLElement;
      chordEl.setAttribute("data-pressed", "");
      // Long-press (touch/pen, held still) → full chord menu; the press then
      // neither drags nor counts as a tap.
      let longPressed = false;
      const pressAt = e.timeStamp;
      const longPressTimer = pointerType === "mouse" ? 0 : window.setTimeout(() => {
        if (moved) return;
        longPressed = true;
        chordEl.removeAttribute("data-pressed");
        openChordMenu(chordId, true, pressAt + LONG_PRESS_MS);
        try { navigator.vibrate?.(12); } catch { /* not supported (iOS) */ }
      }, LONG_PRESS_MS);
      // Capture IMMEDIATELY on the STABLE sections container (not the glyph, whose
      // DOM node remounts on re-anchor) so finger/S-Pen catch + hold the gesture
      // every time; hold touch-action so a leftward drag isn't claimed by scroll
      // or the Android edge back-swipe.
      const captureEl = sectionsRef.current;
      try { captureEl?.setPointerCapture(pointerId); } catch {}
      if (captureEl) captureEl.style.touchAction = "none";
      dragLastRef.current = null;

      // Latest pointer position + one pending animation frame: the ghost,
      // caret and landing preview are recomputed at most once per frame.
      let lastX = startX, lastY = startY;
      let frame = 0;
      const update = () => {
        frame = 0;
        const x = lastX, y = lastY;
        const ghost = ghostRef.current;
        if (ghost) { ghost.style.left = `${x}px`; ghost.style.top = `${y}px`; }
        // Preview the landing: nearest word-unit on this line to the pointer.
        const units = Array.from(
          document.querySelectorAll<HTMLElement>(`[data-wu-line="${lineId}"]`),
        );
        let bestIdx: number | null = null;
        let bestEl: HTMLElement | null = null;
        let bestDist = Infinity;
        for (const el of units) {
          // Measure the word itself (not the unit box, which may be widened to
          // make room for its chords) so landing is unchanged.
          const r = (el.querySelector<HTMLElement>("[data-word-text]") ?? el).getBoundingClientRect();
          const cx = r.left + r.width / 2;
          const cy = r.top + r.height / 2;
          // Weight vertical distance so it prefers words on the same row.
          const d = Math.abs(x - cx) + Math.abs(y - cy) * 3;
          if (d < bestDist) {
            bestDist = d;
            const wi = Number(el.getAttribute("data-wu-index"));
            if (!Number.isNaN(wi)) { bestIdx = wi; bestEl = el; }
          }
        }
        if (bestIdx != null && bestEl) {
          const wordEl = bestEl.querySelector<HTMLElement>("[data-word-text]");
          const caretEl = wordEl ?? bestEl;
          const cr = caretEl.getBoundingClientRect();
          const caret = caretRef.current;
          if (caret) {
            caret.style.left = `${cr.left}px`; caret.style.top = `${cr.top}px`;
            caret.style.width = `${cr.width}px`; caret.style.height = `${cr.height}px`;
            caret.style.display = "block";
          }
          // Sub-word offset under the pointer, clamped within offsetWithinWord.
          const offset = !chordOnly && wordEl
            ? offsetWithinWord(x, wordEl, (wordEl.textContent ?? "").length)
            : 0;
          dragLastRef.current = { wordIndex: bestIdx, offset };
        }
      };

      const onMove = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        lastX = ev.clientX; lastY = ev.clientY;
        if (longPressed) return;
        if (!moved && Math.hypot(lastX - startX, lastY - startY) > dragThreshold) {
          moved = true;
          clearTimeout(longPressTimer);
          chordEl.removeAttribute("data-pressed");
          chordDraggedRef.current = true;
          setDraggingId(chordId);
          // Mount the ghost once, already at the pointer — moves are by ref.
          setDragGhost({ x: lastX, y: lastY, text: chordText });
        }
        if (!moved) return;
        ev.preventDefault();
        if (!frame) frame = requestAnimationFrame(update);
      };

      // Shared by pointerup AND pointercancel — commit the LAST previewed landing
      // (so a back-swipe slipping through still lands the chord, never discards).
      const finishDrag = (ev?: PointerEvent) => {
        if (ev && ev.pointerId !== pointerId) return;
        // Land on where the finger actually is now, not the last painted frame.
        if (frame) { cancelAnimationFrame(frame); frame = 0; }
        if (moved) update();
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", finishDrag);
        document.removeEventListener("pointercancel", finishDrag);
        try { captureEl?.releasePointerCapture(pointerId); } catch {}
        if (captureEl) captureEl.style.touchAction = "";
        const landing = dragLastRef.current;
        if (moved && landing) {
          if (chordOnly) reorderChordToSlot(lineId, chordId, landing.wordIndex);
          else setChordWord(lineId, chordId, landing.wordIndex, landing.offset);
        }
        dragLastRef.current = null;
        setDraggingId(null);
        setDragGhost(null);
        // pointerup without a drag = a TAP → edit (a pointercancel never is).
        clearTimeout(longPressTimer);
        chordEl.removeAttribute("data-pressed");
        if (!moved && !longPressed && ev?.type === "pointerup") openChordFromTap(chordId, pointerType, ev.timeStamp);
      };
      document.addEventListener("pointermove", onMove, { passive: false });
      document.addEventListener("pointerup", finishDrag);
      document.addEventListener("pointercancel", finishDrag);
    };

  // A chord press that ended as a TAP (no drag) → the inline chord EDITOR, on
  // every pointer type. (Touch used to get a small Edit / Delete menu here; its
  // "Delete" sat right under "Edit" and its enlarged touch area covered Edit's
  // bottom edge, so a slightly low tap deleted the chord.) Delete now lives only
  // in the long-press / right-click menu, and every chord delete can be undone.
  const openChordMenu = (chordId: string, full: boolean, at: number) => {
    const el = document.querySelector<HTMLElement>(`[data-chord-id="${chordId}"]`);
    const r = el?.getBoundingClientRect();
    menuOpenedAtRef.current = at;
    setContextMenu({
      chordId,
      full,
      // Whole pixels, so row edges never straddle a half pixel.
      x: Math.round(Math.max(8, Math.min((r?.left ?? 0) - 4, window.innerWidth - 160))),
      y: Math.round(Math.max(8, Math.min((r?.bottom ?? 0) + 6, window.innerHeight - (full ? 164 : 120)))), // 44px rows + divider
    });
  };
  const openChordFromTap = (chordId: string, _pointerType: string, at: number) => {
    tapHandledAtRef.current = at;
    // flushSync: mount the editor (and its autoFocus) synchronously inside the
    // tap's own event, so touch browsers raise the on-screen keyboard.
    flushSync(() => {
      setContextMenu(null);
      setAddingChord(null);
      setEditingChord(chordId);
    });
  };
  // Long-press (touch/pen) on a chord → the full menu (Edit · Delete · Duplicate).
  const LONG_PRESS_MS = 450;
  // Copy a chord: onto the NEXT word (offset 0) when there is one, otherwise
  // just after it on the same word; on chord-only lines, right after it.
  const duplicateChord = (lineId: string, chordId: string) => {
    update((s) =>
      mapLine(s, lineId, (line) => {
        const src = line.chords.find((c) => c.id === chordId);
        if (!src) return line;
        const words = tokenizeWords(line.lyric).length;
        if (words === 0) {
          const sorted = [...line.chords].sort((a, b) => a.pos - b.pos);
          const at = sorted.findIndex((c) => c.id === chordId);
          sorted.splice(at + 1, 0, { ...src, id: uid() });
          return { ...line, chords: sorted.map((c, i) => ({ ...c, pos: i, wordIndex: i })) };
        }
        const wi = src.wordIndex ?? 0;
        const nextWord = wi + 1 < words;
        const wordIndex = nextWord ? wi + 1 : wi;
        const offset = nextWord ? 0 : (src.offset ?? 0) + 1;
        const copy = { ...src, id: uid(), wordIndex, offset, pos: wordStartOffset(line.lyric, wordIndex) + offset };
        return { ...line, chords: sortChords([...line.chords, copy]) };
      }),
    );
  };

  // ── WebKit / iOS: the PRE-FIX chord drag (from 68b8712) + tap-to-edit. ──
  const handleChordDragStartWebKit =
    (lineId: string, chordId: string, chordOnly: boolean, chordText: string) =>
    (e: React.PointerEvent) => {
      if (readOnly) return;
      if (editingChord === chordId) return;
      if (e.button !== 0) return;
      const startX = e.clientX;
      const startY = e.clientY;
      chordDraggedRef.current = false;
      let moved = false;
      const pointerId = e.pointerId;
      // A finger jitters a few px on a tap — don't treat that as a drag.
      const pointerType = e.pointerType;
      const dragThreshold = pointerType === "mouse" ? 4 : 10;
      // Touch feedback: the chord lights up the moment it's pressed (attribute
      // on the element itself — no React re-render).
      const chordEl = e.currentTarget as HTMLElement;
      chordEl.setAttribute("data-pressed", "");
      // Long-press (touch/pen, held still) → full chord menu; the press then
      // neither drags nor counts as a tap.
      let longPressed = false;
      const pressAt = e.timeStamp;
      const longPressTimer = pointerType === "mouse" ? 0 : window.setTimeout(() => {
        if (moved) return;
        longPressed = true;
        chordEl.removeAttribute("data-pressed");
        openChordMenu(chordId, true, pressAt + LONG_PRESS_MS);
        try { navigator.vibrate?.(12); } catch { /* not supported (iOS) */ }
      }, LONG_PRESS_MS);
      // Capture IMMEDIATELY on the STABLE sections container (not the glyph, whose
      // DOM node remounts on re-anchor) so finger/S-Pen catch + hold the gesture
      // every time; hold touch-action so a leftward drag isn't claimed by scroll
      // or the Android edge back-swipe.
      const captureEl = sectionsRef.current;
      try { captureEl?.setPointerCapture(pointerId); } catch {}
      if (captureEl) captureEl.style.touchAction = "none";
      dragLastRef.current = null;

      const onMove = (ev: PointerEvent) => {
        if (longPressed) return;
        if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) > dragThreshold) {
          moved = true;
          clearTimeout(longPressTimer);
          chordEl.removeAttribute("data-pressed");
          chordDraggedRef.current = true;
          setDraggingId(chordId);
        }
        if (!moved) return;
        ev.preventDefault();
        // Ghost rides with the pointer — no data change yet.
        setDragGhost({ x: ev.clientX, y: ev.clientY, text: chordText });
        // Preview the landing: nearest word-unit on this line to the pointer.
        const units = Array.from(
          document.querySelectorAll<HTMLElement>(`[data-wu-line="${lineId}"]`),
        );
        let bestIdx: number | null = null;
        let bestEl: HTMLElement | null = null;
        let bestDist = Infinity;
        for (const el of units) {
          // Measure the word itself (not the unit box, which may be widened to
          // make room for its chords) so landing is unchanged.
          const r = (el.querySelector<HTMLElement>("[data-word-text]") ?? el).getBoundingClientRect();
          const cx = r.left + r.width / 2;
          const cy = r.top + r.height / 2;
          // Weight vertical distance so it prefers words on the same row.
          const d = Math.abs(ev.clientX - cx) + Math.abs(ev.clientY - cy) * 3;
          if (d < bestDist) {
            bestDist = d;
            const wi = Number(el.getAttribute("data-wu-index"));
            if (!Number.isNaN(wi)) { bestIdx = wi; bestEl = el; }
          }
        }
        if (bestIdx != null && bestEl) {
          const wordEl = bestEl.querySelector<HTMLElement>("[data-word-text]");
          const caretEl = wordEl ?? bestEl;
          const cr = caretEl.getBoundingClientRect();
          setDragCaret({ x: cr.left, y: cr.top, w: cr.width, h: cr.height });
          // Sub-word offset under the pointer, clamped within offsetWithinWord.
          const offset = !chordOnly && wordEl
            ? offsetWithinWord(ev.clientX, wordEl, (wordEl.textContent ?? "").length)
            : 0;
          dragLastRef.current = { wordIndex: bestIdx, offset };
        }
      };

      // Shared by pointerup AND pointercancel — commit the LAST previewed landing
      // (so a back-swipe slipping through still lands the chord, never discards).
      const finishDrag = (ev?: PointerEvent) => {
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", finishDrag);
        document.removeEventListener("pointercancel", finishDrag);
        try { captureEl?.releasePointerCapture(pointerId); } catch {}
        if (captureEl) captureEl.style.touchAction = "";
        const landing = dragLastRef.current;
        if (moved && landing) {
          if (chordOnly) reorderChordToSlot(lineId, chordId, landing.wordIndex);
          else setChordWord(lineId, chordId, landing.wordIndex, landing.offset);
        }
        dragLastRef.current = null;
        setDraggingId(null);
        setDragGhost(null);
        setDragCaret(null);
        // pointerup without a drag = a TAP → edit (a pointercancel never is).
        clearTimeout(longPressTimer);
        chordEl.removeAttribute("data-pressed");
        if (!moved && !longPressed && ev?.type === "pointerup") openChordFromTap(chordId, pointerType, ev.timeStamp);
      };
      document.addEventListener("pointermove", onMove, { passive: false });
      document.addEventListener("pointerup", finishDrag);
      document.addEventListener("pointercancel", finishDrag);
    };

  const handleChordDragStart = webkitTouch ? handleChordDragStartWebKit : handleChordDragStartBlink;

  // Every chord delete (long-press menu, or clearing the name in the editor) can
  // be undone from the toast.
  const deleteChord = (chordId: string) => {
    let removed: { lineId: string; chord: Chord } | null = null;
    for (const sec of song.sections) for (const l of sec.lines) {
      const c = l.chords.find((x) => x.id === chordId);
      if (c) removed = { lineId: l.id, chord: c };
    }
    update((s) => ({
      ...s,
      sections: s.sections.map((sec) => ({
        ...sec,
        lines: sec.lines.map((l) => ({
          ...l,
          chords: l.chords.filter((c) => c.id !== chordId),
        })),
      })),
    }));
    setEditingChord((cur) => (cur === chordId ? null : cur));
    if (!removed) return;
    const { lineId, chord } = removed;
    const restore = () =>
      update((s) => mapLine(s, lineId, (line) =>
        line.chords.some((c) => c.id === chord.id) ? line : { ...line, chords: sortChords([...line.chords, chord]) }));
    const label = `Chord ${displayChord(chord.chord) || chord.chord} deleted`;
    if (onUndoableDelete) onUndoableDelete(label, restore);
    else showToast(label);
  };

  const commitChord = (lineId: string, chordId: string, value: string) => {
    const trimmed = value.trim();
    if (!trimmed) {
      deleteChord(chordId);
      return;
    }
    update((s) =>
      mapLine(s, lineId, (line) => ({
        ...line,
        chords: line.chords.map((c) => {
          if (c.id !== chordId) return c;
          // A photo-import "needs review" chord is confirmed once it's committed.
          if (c.review) { const { review: _confirmed, ...rest } = c; void _confirmed; return { ...rest, chord: trimmed }; }
          return { ...c, chord: trimmed };
        }),
      })),
    );
    setEditingChord(null);
  };

  // ── Photo-import review ──────────────────────────────────────────────────
  // Flagged chords (low-confidence autocorrects) in song order.
  const flaggedChordIds = useMemo(
    () => song.sections.flatMap((sec) => sec.lines.flatMap((ln) => ln.chords.filter((c) => c.review).map((c) => c.id))),
    [song.sections],
  );
  // Open a flagged chord in the EXISTING chord editor. From the read view this
  // turns edit mode on first, exactly like the ✎ toggle.
  const openFlaggedChord = (chordId: string) => {
    if (!canEdit) return;
    if (!editMode && !presenting) {
      setEditMode(true);
      persistEditMode(true);
    }
    setContextMenu(null);
    setAddingChord(null);
    setEditingChord(chordId);
    requestAnimationFrame(() => document.querySelector(`[data-chord-id="${chordId}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" }));
  };
  const checkNextFlagged = () => {
    if (!flaggedChordIds.length) return;
    const i = editingChord ? flaggedChordIds.indexOf(editingChord) : -1;
    openFlaggedChord(flaggedChordIds[(i + 1) % flaggedChordIds.length]);
  };
  const acceptAllFlagged = () => {
    update((s) => ({
      ...s,
      sections: s.sections.map((sec) => ({
        ...sec,
        lines: sec.lines.map((ln) => ln.chords.some((c) => c.review)
          ? { ...ln, chords: ln.chords.map((c) => { if (!c.review) return c; const { review: _ok, ...rest } = c; void _ok; return rest; }) }
          : ln),
      })),
    }));
  };

  // Full-line lyric edit. On commit, reattach every chord to the nearest still-
  // existing word: keep its word index, clamped into the new word count, and
  // resync the char position from that word.
  const commitLine = (lineId: string, value: string) => {
    // Typing a bare section label ("Chorus", "Verse 2:", "Pre-Chorus") turns
    // the line into a new section rather than a lyric line.
    const label = parseBareSectionLabel(value);
    if (label) {
      convertLineToSection(lineId, label);
      return;
    }
    update((s) =>
      mapLine(s, lineId, (line) => {
        const newTokens = tokenizeWords(value);
        const newCount = newTokens.length;
        return {
          ...line,
          lyric: value,
          chords: sortChords(
            line.chords.map((c) => {
              const oldWi = c.wordIndex ?? findNearestWordIndex(c.pos, line.lyric);
              const wi = newCount > 0 ? Math.max(0, Math.min(newCount - 1, oldWi)) : 0;
              // Clamp the sub-word offset to the (possibly shorter) word length so
              // it stays valid; offset === wordLen sits at the trailing edge.
              const wordLen = newTokens[wi]?.text.length ?? 0;
              const offset = Math.max(0, Math.min(wordLen, c.offset ?? 0));
              return { ...c, wordIndex: wi, offset, pos: wordStartOffset(value, wi) + offset };
            }),
          ),
        };
      }),
    );
    setEditingLine(null);
  };

  // Remove a single line from its section.
  const deleteLine = (sectionId: string, lineId: string) => {
    update((s) => ({
      ...s,
      sections: s.sections.map((sec) =>
        sec.id !== sectionId ? sec : { ...sec, lines: sec.lines.filter((l) => l.id !== lineId) },
      ),
    }));
    setEditingLine((cur) => (cur === lineId ? null : cur));
  };

  // Turn a typed label line into a section: split the section at that line —
  // lines before stay, the label line is dropped, lines after (or one empty
  // line) move into a new section with the detected label.
  const convertLineToSection = (lineId: string, label: string) => {
    const secIdx = song.sections.findIndex((sec) => sec.lines.some((l) => l.id === lineId));
    if (secIdx === -1) { setEditingLine(null); return; }
    const sec = song.sections[secIdx];
    const idx = sec.lines.findIndex((l) => l.id === lineId);
    const before = sec.lines.slice(0, idx);
    const after = sec.lines.slice(idx + 1);
    const emptyId = uid();
    const newLines = after.length ? after : [{ id: emptyId, lyric: "", chords: [] }];
    const focusId = after.length ? after[0].id : emptyId;
    if (before.length === 0) {
      // Label was the first line — relabel this section instead of leaving an
      // empty one in front of the new section.
      update((s) => ({
        ...s,
        sections: s.sections.map((x, i) => (i === secIdx ? { ...x, label, lines: newLines } : x)),
      }));
    } else {
      update((s) => {
        const next = [...s.sections];
        next.splice(secIdx, 1, { ...sec, lines: before }, { id: uid(), label, lines: newLines });
        return { ...s, sections: next };
      });
    }
    setEditingLine(focusId);
  };

  // Create a chord on a word from the tap-a-word input. Empty input is a no-op.
  const commitAddChord = (lineId: string, wordIndex: number, offset: number, value: string) => {
    setAddingChord(null);
    const trimmed = value.trim();
    if (!trimmed) return;
    const newId = uid();
    update((s) =>
      mapLine(s, lineId, (line) => {
        // On chord-only lines a new chord is appended as its own slot; pos and
        // wordIndex are a left-to-right ordinal (offset unused). On lyric lines
        // it anchors to the tapped word at the tapped sub-word offset.
        const hasWords = tokenizeWords(line.lyric).length > 0;
        const wi = hasWords ? wordIndex : line.chords.length;
        const off = hasWords ? offset : 0;
        const pos = hasWords ? wordStartOffset(line.lyric, wordIndex) + off : line.chords.length;
        return {
          ...line,
          chords: sortChords([...line.chords, { id: newId, chord: trimmed, wordIndex: wi, offset: off, pos }]),
        };
      }),
    );
  };

  // Tap a word to start adding a chord above it (no chord exists yet until the
  // input is committed with a non-empty value). `offset` is the sub-word
  // character position derived from where in the word the user tapped.
  const startAddChord = (lineId: string, wordIndex: number, offset = 0) => {
    if (readOnly) return;
    setEditingChord(null);
    setEditingLine(null);
    setAddingChord({ lineId, wordIndex, offset });
  };

  const addLineToSection = (sectionId: string) => {
    const newLineId = uid();
    update((s) => ({
      ...s,
      sections: s.sections.map((sec) =>
        sec.id !== sectionId
          ? sec
          : {
              ...sec,
              lines: [
                ...sec.lines,
                { id: newLineId, lyric: "", chords: [] },
              ],
            },
      ),
    }));
    setEditingLine(newLineId);
  };

  // Splice a fresh empty line into the section directly AFTER the given line
  // (not appended at the end), then focus it for typing.
  const insertLineBelow = (sectionId: string, lineId: string) => {
    const newLineId = uid();
    update((s) => ({
      ...s,
      sections: s.sections.map((sec) => {
        if (sec.id !== sectionId) return sec;
        const idx = sec.lines.findIndex((l) => l.id === lineId);
        if (idx === -1) return sec;
        const lines = [...sec.lines];
        lines.splice(idx + 1, 0, { id: newLineId, lyric: "", chords: [] });
        return { ...sec, lines };
      }),
    }));
    setEditingLine(newLineId);
  };

  // Start a new section (of the chosen type) at a given line: split its section
  // so lines before stay put and this line + everything below it become the new
  // section, inserted right after the original. When the line is already the
  // first of its section, the section is simply relabeled (fresh id) so no empty
  // leftover section is created.
  const startSectionAtLine = (lineId: string, label: string) => {
    setSectionPickerLine(null);
    update((s) => {
      const secIdx = s.sections.findIndex((sec) =>
        sec.lines.some((l) => l.id === lineId),
      );
      if (secIdx === -1) return s;
      const sec = s.sections[secIdx];
      const idx = sec.lines.findIndex((l) => l.id === lineId);
      const before = sec.lines.slice(0, idx);
      const after = sec.lines.slice(idx); // this line + everything below it
      const next = [...s.sections];
      if (before.length === 0) {
        next.splice(secIdx, 1, { id: uid(), label, lines: after });
      } else {
        next.splice(
          secIdx,
          1,
          { ...sec, lines: before },
          { id: uid(), label, lines: after },
        );
      }
      return { ...s, sections: next };
    });
  };

  const commitSectionLabel = (sectionId: string, label: string) => {
    const trimmed = label.trim() || "Section";
    update((s) => ({
      ...s,
      sections: s.sections.map((sec) =>
        sec.id !== sectionId ? sec : { ...sec, label: trimmed },
      ),
    }));
    setEditingSection(null);
  };

  const moveSection = (sectionId: string, dir: -1 | 1) => {
    update((s) => {
      const idx = s.sections.findIndex((sec) => sec.id === sectionId);
      if (idx === -1) return s;
      const target = idx + dir;
      if (target < 0 || target >= s.sections.length) return s;
      const next = [...s.sections];
      [next[idx], next[target]] = [next[target], next[idx]];
      return { ...s, sections: next };
    });
  };

  const reorderSections = (fromId: string, toIndex: number) => {
    update((s) => {
      const i = s.sections.findIndex((x) => x.id === fromId);
      if (i === -1) return s;
      const clamped = Math.max(0, Math.min(s.sections.length - 1, toIndex));
      if (i === clamped) return s;
      const next = [...s.sections];
      const [moved] = next.splice(i, 1);
      next.splice(clamped, 0, moved);
      return { ...s, sections: next };
    });
  };

  const renameSection = (id: string, label: string) => {
    update((s) => ({
      ...s,
      sections: s.sections.map((sec) => (sec.id === id ? { ...sec, label } : sec)),
    }));
  };

  const scrollToSection = (id: string) => {
    // Fit (paged): jump to the page the section starts on.
    if (fitPaged) {
      const hit = fitLayout!.pages.findIndex((pg) => pg.some((blk) => blk.section.id === id && blk.first));
      if (hit >= 0) showFitPage(hit);
      return;
    }
    const el = sectionRefs.current.get(id);
    if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const sectionIdsKey = song.sections.map((s) => s.id).sort().join("|");
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const ratios = new Map<string, number>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).dataset.sectionId;
          if (id) ratios.set(id, entry.intersectionRatio);
        }
        let bestId: string | null = null;
        let bestRatio = 0;
        for (const [id, r] of ratios) {
          if (r > bestRatio) { bestRatio = r; bestId = id; }
        }
        if (bestId) setActiveFlowId(bestId);
      },
      { rootMargin: "-80px 0px -40% 0px", threshold: [0, 0.25, 0.5, 0.75, 1] },
    );
    for (const el of sectionRefs.current.values()) observer.observe(el);
    return () => observer.disconnect();
  }, [sectionIdsKey]);

  const copySection = (sectionId: string) => {
    const sec = song.sections.find((x) => x.id === sectionId);
    if (!sec) return;
    setClipboard(cloneSection(sec));
    showToast("Section copied!");
  };

  const pasteSection = (
    targetSectionId: string,
    where: "above" | "below",
  ) => {
    if (!clipboard) return;
    const fresh = cloneSection(clipboard);
    update((s) => {
      const idx = s.sections.findIndex((sec) => sec.id === targetSectionId);
      if (idx === -1) return s;
      const insertAt = where === "above" ? idx : idx + 1;
      const next = [...s.sections];
      next.splice(insertAt, 0, fresh);
      return { ...s, sections: next };
    });
    setClipboard(null);
    showToast(`Pasted "${fresh.label}"`);
  };

  const deleteSection = (sectionId: string) => {
    // Snapshot first so the delete can be undone (a stray tap on a section's
    // delete control once cost a user their sections).
    const index = song.sections.findIndex((sec) => sec.id === sectionId);
    const removed = index === -1 ? null : song.sections[index];
    if (!removed || song.sections.length <= 1) return;
    update((s) => {
      if (s.sections.length <= 1) return s;
      return {
        ...s,
        sections: s.sections.filter((sec) => sec.id !== sectionId),
      };
    });
    const restore = () =>
      update((s) => {
        if (s.sections.some((sec) => sec.id === removed.id)) return s;
        const next = [...s.sections];
        next.splice(Math.min(index, next.length), 0, removed);
        return { ...s, sections: next };
      });
    const name = removed.label.trim() || "Section";
    if (onUndoableDelete) onUndoableDelete(`${name} deleted`, restore);
    else showToast(`${name} deleted`);
  };

  // Deep-copy a section (cloneSection gives fresh ids for the section, lines, and
  // chords) and insert the copy immediately after the original, renumbered for
  // its type. Positions/ordering come from array order (no position field), and
  // chord offsets are copied verbatim so chord-over-lyric alignment is preserved.
  const duplicateSection = (sectionId: string) => {
    update((s) => {
      const idx = s.sections.findIndex((sec) => sec.id === sectionId);
      if (idx === -1) return s;
      const copy = cloneSection(s.sections[idx]);
      copy.label = nextDuplicateLabel(s.sections, s.sections[idx].label);
      const next = [...s.sections];
      next.splice(idx + 1, 0, copy);
      return { ...s, sections: next };
    });
  };

  // Backspace/Delete on a truly empty line removes it. If it's the section's only
  // line, drop the now-empty section instead (deleteSection no-ops on the last
  // section, so the canonical empty-song state — one empty line — is preserved).
  const deleteEmptyLineOrSection = (sectionId: string, lineId: string) => {
    const sec = song.sections.find((s) => s.id === sectionId);
    if (!sec) return;
    if (sec.lines.length > 1) deleteLine(sectionId, lineId);
    else deleteSection(sectionId);
  };

  const addSection = () => {
    const verseCount = song.sections.filter((s) =>
      /^verse/i.test(s.label),
    ).length;
    const newId = uid();
    update((s) => ({
      ...s,
      sections: [
        ...s.sections,
        {
          id: newId,
          label: `Verse ${verseCount + 1}`,
          lines: [{ id: uid(), lyric: "", chords: [] }],
        },
      ],
    }));
    setEditingSection(newId);
  };

  const colGap = `${colGapPx}px`;
  // Multi-column flow (not a per-row grid) so sections pack continuously down
  // each column — a short INTRO doesn't leave a gap; the next section flows up
  // right under it. Reading order is preserved: fill column 1 top-to-bottom,
  // then 2, then 3.
  //
  // Fit mode reuses the same flow, but with the responsively-measured column
  // count and the --fit-font var that drives the auto-sized text. The inner
  // container keeps an auto (natural) height; the wrapper supplies the fixed
  // viewport height + vertical scroll, so overflow scrolls cleanly instead of
  // spilling into extra columns.
  //
  // -webkit-column-* mirrors every column property. Blink/WebKit have accepted
  // the unprefixed forms for years, but Samsung Internet and the Android WebView
  // that an installed PWA can be running trail desktop Chrome by many versions,
  // and the prefixed aliases are still honoured there — they cost nothing and
  // remove a whole class of "works on the laptop, not on the tablet".
  // column-fill is stated EXPLICITLY rather than left to the initial value: fit
  // mode gives the wrapper a definite height, and an engine that treats the flow
  // as height-constrained fills column 1 to the brim before starting column 2 —
  // which looks exactly like "it didn't split".
  const sectionsContainerStyle: React.CSSProperties = fitMode
    ? (fitMeasuring
      // Measure pass: whole sections, one column; the layout effect sets the
      // column width + candidate fonts imperatively. Never painted (the effect
      // re-renders before paint) — hidden anyway as a belt-and-braces.
      ? ({ visibility: "hidden" } as React.CSSProperties)
      // A page: N fixed-height columns filled top-down (column-fill:auto) with
      // forced breaks where each measured column starts. overflow hidden — the
      // guard effect re-packs if anything ever spills.
      : ({
        columnCount: fitColumns,
        WebkitColumnCount: fitColumns,
        columnGap: `${fitColumns === 3 ? 16 : 24}px`,
        WebkitColumnGap: `${fitColumns === 3 ? 16 : 24}px`,
        columnFill: "auto",
        WebkitColumnFill: "auto",
        height: `${fitLayout?.pageH ?? 0}px`,
        overflow: "hidden",
        width: "100%",
        maxWidth: "100%",
        "--fit-font": `${fitFont}px`,
      } as React.CSSProperties))
    : columnView
    ? ({
        columnCount: numCols,
        WebkitColumnCount: numCols,
        columnGap: colGap,
        WebkitColumnGap: colGap,
        columnFill: "balance",
        WebkitColumnFill: "balance",
      } as React.CSSProperties)
    : {};
  // The blocks the column flow actually lays out. A section is normally one
  // block; a song with fewer sections than columns has its sections pre-split in
  // JS (chunkSectionsForColumns) so the flow always has enough SIBLINGS to fill
  // every column — see that function for why asking the engine to fragment
  // inside a section is the thing that failed on Android.
  // Auto fit mode is judged against a constant 3 rather than its own measured
  // column count: the chunking changes the height the fit pass measures, so
  // feeding the measured count back in would make the pass depend on its own
  // output. A pinned choice is a fixed number, so it can be used directly.
  const flowCols = fitMode && !columnsPinned ? 3 : numCols;
  const columnBlocks: (ColumnBlock & Partial<Pick<FitPageBlock, "cont" | "breakBefore">>)[] = fitMode
    ? (fitPaged ? (fitLayout!.pages[fitPage] ?? []) : chunkSectionsForColumns(song.sections, 1))
    : effColumnView
    ? chunkSectionsForColumns(song.sections, flowCols)
    : chunkSectionsForColumns(song.sections, 1);
  // Word-block lines wrap within the column on their own, so chords can never
  // be clipped regardless of column width — no overflow clipping needed.
  // break-inside: avoid keeps a block whole within one column (with the legacy
  // -webkit-column-break-inside alias for older Blink/WebKit, where the
  // unprefixed property is ignored); the bottom margin is applied per block, so
  // only the LAST chunk of a section carries it and chunks that land in the same
  // column stack seamlessly.
  const sectionInColumnStyle: React.CSSProperties = effColumnView
    ? ({
        minWidth: 0,
        overflow: "visible",
        paddingRight: "0.4rem",
        wordBreak: "normal",
        overflowWrap: "break-word",
        breakInside: "avoid",
        WebkitColumnBreakInside: "avoid",
        pageBreakInside: "avoid",
      } as React.CSSProperties)
    : {};
  // A line's chord row must always travel with its lyric. Belt-and-braces: with
  // chunking, no block is ever fragmented in the first place.
  const lineInColumnStyle: React.CSSProperties = effColumnView
    ? ({ breakInside: "avoid", WebkitColumnBreakInside: "avoid", pageBreakInside: "avoid" } as React.CSSProperties)
    : {};

  const swipeStartRef = useRef<{ x: number; y: number } | null>(null);
  const onSwipeStart: React.TouchEventHandler<HTMLDivElement> = (e) => {
    // Track a swipe when navigation could result: a setlist song (normal view) or
    // ANY song in present mode (present swipe scrolls / crosses via goNext/goPrev).
    if (!setlistContext && !presenting) return;
    if (markupMode) return; // drawing, not swiping (see onFitPointerDown)
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, input, textarea, select, [contenteditable], [data-chip-id], [data-row-song-id], [data-chord-id]')) return;
    const t = e.touches[0];
    swipeStartRef.current = { x: t.clientX, y: t.clientY };
  };
  const onSwipeEnd: React.TouchEventHandler<HTMLDivElement> = (e) => {
    const start = swipeStartRef.current;
    swipeStartRef.current = null;
    if (!start) return;
    // Paged Fit has its own swipe (chart body only, edge- and pinch-safe) that
    // also does the song crossing — this one stands down so a swipe never
    // counts twice or fires from the screen edge. Scroll mode: unchanged.
    if (fitPaged) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    // Only a clearly-HORIZONTAL swipe navigates: far enough sideways (≥50px) AND
    // decisively more horizontal than vertical. A mostly-vertical drag falls
    // through here and scrolls the song normally; a tap (tiny movement) is handled
    // by the pointer tap-toggle path. Never preventDefault, so vertical scrolling
    // stays native.
    //
    // The 1.5× bias protects READING: scrolling a chart with a thumb drifts
    // sideways, and a bare |dx| > |dy| test turned such a drag into a page-turn.
    // Vertical intent always wins a close call — scrolling is the gesture a
    // musician makes constantly, page-turning is occasional.
    if (Math.abs(dx) < 50) return;
    if (Math.abs(dx) < Math.abs(dy) * 1.5) return;
    if (presenting) {
      // Present mode: route through goNext/goPrev (in-song scroll + setlist cross).
      if (dx < 0) goNext();
      else goPrev();
    } else if (setlistContext) {
      // Normal view: setlist song crossing.
      if (dx < 0) setlistContext.onNext?.();
      else setlistContext.onPrev?.();
    }
  };

  // Floating metronome pill: shown on songs with a tempo (or while playing), but
  // globally suppressible via the "Show metronome pill" setting. Hiding it never
  // touches bpm or the metronome — the tempo panel stays reachable via the header
  // "{N} BPM" chip and the ⋯ menu.
  const showMetronomePill = settings.showMetronomePill && (song.bpm != null || metronome.playing);
  // Present mode never renders the pill, so the beat bar is the only metronome
  // UI there — gate it on having a tempo, NOT on the "show pill" setting, or
  // present mode would lose the metronome entirely.
  const showPresentBeatBar = song.bpm != null || metronome.playing;

  return (
    <div
      ref={rootRef}
      // Focusable (programmatically only, not in the tab order) so the present
      // root can hold focus in real fullscreen and receive arrow/space/page keys;
      // no focus ring since focus here is a plumbing detail, not a UI affordance.
      tabIndex={presenting ? -1 : undefined}
      className={presenting
        // Fullscreen performance mode: full-bleed, its own scroll container, over
        // all chrome (fixed inset-0 also fills the real-fullscreen viewport).
        // overscroll-y-contain keeps a vertical drag INSIDE this scroller: without
        // it, dragging at the top/bottom boundary (or anywhere at all in fit
        // layout, where the card owns the scrolling and this root has nothing to
        // move) chains out to the page, and iPadOS reads that as its own
        // dismiss-fullscreen gesture — a scroll turning into an exit.
        ? "wp-swipe-zone fixed inset-0 z-[9999] w-full overflow-y-auto overscroll-y-contain bg-white dark:bg-slate-950 focus:outline-none"
        : ("relative w-full mx-auto px-4 sm:px-6 py-6 md:py-8 transition-[max-width] duration-200 " +
          // Read-only performance/view mode goes full-bleed (fills the width freed
          // by the auto-collapsed nav — important on tablet), capped at 1600px so
          // lines don't stretch absurdly on very wide desktop monitors. Edit mode
          // keeps the narrower, comfortable editing width.
          (readOnly ? "max-w-[1600px]" : "max-w-5xl") + (fitMode ? " wp-swipe-zone" : ""))}
      style={presenting
        ? {
            "--lyric-font-size": `${lyricCeiling}px`,
            // Clear the fixed top header. The measured height already includes
            // the header's own safe-area inset, so env() is NOT added again
            // here; the calc() is only the pre-measurement fallback.
            paddingTop: presentHeaderH != null
              ? `${presentHeaderH + 6}px`
              : `calc(env(safe-area-inset-top, 0px) + ${showPresentBeatBar ? "7rem" : "5rem"})`,
            // Clear the always-visible bottom bar (~52px incl. its inset).
            paddingBottom: "calc(env(safe-area-inset-bottom, 0px) + 4rem)",
            paddingLeft: "calc(env(safe-area-inset-left, 0px) + 0.75rem)",
            paddingRight: "calc(env(safe-area-inset-right, 0px) + 0.75rem)",
            // Fit (paged): the pages never scroll this layer — and the few px of
            // scroll room it used to have gave iPhone Safari something to pan,
            // so it took the page-turn swipe. No vertical scroll while in Fit.
            ...(fitMode ? { overflowY: "hidden" } : null),
            // touch-action: see .wp-swipe-zone (className) — vertical drags are
            // this element's scroll, horizontal drags are the page/song swipe.
          } as React.CSSProperties
        : {
            "--lyric-font-size": `${lyricCeiling}px`,
            // When the pill is visible, pad the bottom so the last lyric/section
            // scrolls clear of the fixed pill instead of hiding behind it.
            ...(showMetronomePill ? { paddingBottom: "calc(env(safe-area-inset-bottom, 0px) + 7.5rem)" } : {}),
          } as React.CSSProperties}
      onTouchStart={onSwipeStart}
      onTouchEnd={onSwipeEnd}
      onTouchCancel={() => { swipeStartRef.current = null; }}
      onPointerDown={(e) => { onPresentPointerDown(e); onFitPointerDown(e); }}
      onPointerUp={onPresentPointerUp}
      onPointerCancel={onPresentPointerCancel}
    >
      {/* TEMPORARY: renders nothing unless the URL has ?swipedebug=1 */}
      <SwipeDebug page={fitPage} pageCount={fitPageCount} paged={fitPaged} markup={markupMode} presenting={presenting} />
      {/* ── Fullscreen performance-mode overlay UI (over the same chart) ── */}
      {presenting && (
        <>
          {/* Persistent top header — song title + read-only section flow-bar,
              ALWAYS visible (NOT tied to tap-to-reveal). Exit is always there
              too (compact when controls are hidden); the column-layout button
              appears only when controls are revealed, and the chips never hide.
              stopPropagation so tapping a chip/control navigates rather than
              toggling controls. Subtle surface background (matches the chart, never
              a dark tab). The root's paddingTop clears this fixed header. */}
          <div ref={presentHeaderRef} onPointerDown={(e) => e.stopPropagation()} onPointerUp={(e) => e.stopPropagation()}
            className="fixed inset-x-0 top-0 z-[2] flex flex-col gap-0.5 bg-white dark:bg-slate-950 border-b border-slate-200/70 dark:border-slate-800/70"
            data-present-header
            style={{ paddingTop: `calc(max(env(safe-area-inset-top, 0px), ${statusBarFloor}px) + 0.25rem)`, paddingBottom: "0.2rem", paddingLeft: "calc(env(safe-area-inset-left, 0px) + 0.6rem)", paddingRight: "calc(env(safe-area-inset-right, 0px) + 0.6rem)" }}>
            {/* Controls bar: back · title · Key/Capo · # · Columns · Layout · ✎ · ⚙ · Lock.
                Width cascade (presentFold, measured above): ✎ folds into ⚙ →
                Columns / Layout become chips → Key · Capo wrap to line 2. */}
            <div ref={presentControlsRef} data-cols={narrowScreen ? "3" : "4"} data-present-fold={presentFold}
              className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-h-[1.75rem]" data-present-controls>
              {/* Back / exit: a 44px white circle with a purple chevron — the
                  same look as the floating ⚙️ / ▶ / zoom circles — identical in
                  portrait and landscape, phone and tablet. The header already
                  pads by the safe-area insets (notch / rounded corners). In
                  landscape there is no top inset, and iOS reserves the top
                  screen edge for its pull-down gesture, which swallowed taps on
                  the old 6px-from-the-top chevron — so when the top inset is 0
                  the button drops ~10px clear of that edge. */}
              <button type="button" onClick={exitPresent} data-pw="back"
                aria-label="Exit performance mode"
                title="Exit performance mode"
                style={{ marginTop: "max(0px, calc(10px - env(safe-area-inset-top, 0px)))" }}
                className="w-11 h-11 shrink-0 rounded-full flex items-center justify-center bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 shadow-md shadow-slate-900/10 text-[#8574f0] dark:text-[#b3a3ff] hover:bg-[#f3f0ff] dark:hover:bg-slate-700 transition-colors">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>
              </button>
              {/* Presenter top bar: song title (left, truncates with …), then a
                  compact Key stepper and the Capo readout (Key LEFT of Capo),
                  then the ⚙ gear before the Lock. The title keeps a minimum
                  width so it is never squeezed out. Key steps use the SAME
                  transpose as Quick Actions (handleTranspose); the Capo readout
                  opens the same capo wheel the old capo chip did. When the bar
                  runs out of room (fold 3) Key · Capo move to the second line
                  with the Columns · Layout chips so the title keeps the room. */}
              <span className="flex-1 min-w-[5.5rem] flex items-center" data-present-title>
                <span className="min-w-0 truncate text-sm font-semibold text-slate-600 dark:text-slate-300" title={song.title || "Untitled Song"}>{song.title || "Untitled Song"}</span>
              </span>
              {presentFold >= 3 && <span data-pw-break aria-hidden="true" className="basis-full h-0 order-[10]" />}
              <div className={"flex items-center gap-1.5 shrink-0" + (presentFold >= 3 ? " order-[11]" : "")} data-present-keycapo>
                <Stepper compact label="Key" valueText={effKey} value={<span data-present-key aria-live="polite">{effKey}</span>}
                  decLabel="Previous key" incLabel="Next key" onDec={() => stepKey(-1)} onInc={() => stepKey(1)}
                  open={keyPickerOpen} onOpen={() => openPicker("key")}>
                  {keyPickerOpen && renderKeyPicker()}
                </Stepper>
                <Stepper compact label="Capo" valueText={String(effCapo ?? 0)} value={<span data-present-capo>Capo {effCapo ?? 0}</span>}
                  decLabel="Capo down" incLabel="Capo up" onDec={() => stepCapo(-1)} onInc={() => stepCapo(1)}
                  decDisabled={(effCapo ?? 0) <= 0} incDisabled={(effCapo ?? 0) >= CAPO_VALUES[CAPO_VALUES.length - 1]}
                  open={capoPickerOpen} onOpen={() => openPicker("capo")}>
                  {capoPickerOpen && presenting && renderCapoPicker()}
                </Stepper>
              </div>
              {diagramSymbols.length > 0 && (
                <button type="button" title="Chord diagrams" aria-label="Toggle chord diagrams"
                  aria-pressed={presentDiagrams}
                  onClick={() => { setPresentDiagrams((v) => !v); revealControls(); }}
                  className={"w-7 h-7 rounded-lg flex items-center justify-center shrink-0 " + (presentDiagrams
                    ? SELECTED
                    : "text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800/60")}>
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><line x1="4" y1="5" x2="20" y2="5"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="19" x2="20" y2="19"/><line x1="9" y1="3" x2="9" y2="21"/><line x1="15" y1="3" x2="15" y2="21"/></svg>
                </button>
              )}
              {/* Columns · Layout — never blocked by the Lock. Full segmented
                  toggles while they fit; otherwise (fold ≥ 2) two compact chips
                  — Columns = bars glyph (1/2/3 bars, "A" = Auto), Layout = ↕ +
                  its label — each opening the SAME full toggle in a popover. */}
              {presentFold < 2 ? (
              <div className="flex items-center justify-center gap-2.5 shrink-0" data-present-toggles>
                <PresentSegmented label="Columns" value={String(columnPref)}
                  options={(narrowScreen ? ["auto", "1", "2"] : ["auto", "1", "2", "3"]).map((v) => ({ value: v, label: v === "auto" ? "Auto" : v }))}
                  onChange={(v) => switchView(v === "auto" ? "auto" : viewModeFor(Number(v) as 1 | 2 | 3))} />
                <PresentSegmented label="Layout" value={playLayout}
                  options={[{ value: "scroll", label: "Scroll" }, { value: "fit", label: "Fit" }]}
                  onChange={(v) => changePlayLayout(v as "scroll" | "fit")} />
              </div>
              ) : (
              <div className={"flex items-center gap-1.5 shrink-0" + (presentFold >= 3 ? " order-[12]" : "")} data-present-toggles data-compact="1">
                <div className="relative" data-present-pick-wrap>
                  <button type="button" data-present-chip="columns" title="Columns"
                    aria-haspopup="true" aria-expanded={presentPick === "columns"}
                    aria-label={`Columns: ${columnPref === "auto" ? "Auto" : columnPref} — tap to change`}
                    onClick={() => setPresentPick((p) => (p === "columns" ? null : "columns"))}
                    className={"tap-vert h-7 min-w-[2.25rem] px-2 rounded-md flex items-center justify-center bg-slate-100 dark:bg-slate-800/80 text-[#6350ef] dark:text-[#b3a3ff] " + (presentPick === "columns" ? "ring-1 ring-[#c9bdfb] dark:ring-[#4b3f80]" : "")}>
                    {columnPref === "auto" ? (
                      <span className="text-[13px] font-bold leading-none">A</span>
                    ) : (
                      <svg width="16" height="14" viewBox="0 0 16 14" aria-hidden="true">
                        {Array.from({ length: columnPref }, (_, i) => {
                          const bw = columnPref === 1 ? 6 : columnPref === 2 ? 5 : 3.6;
                          const gap = columnPref === 3 ? 1.6 : 2;
                          const x0 = (16 - (columnPref * bw + (columnPref - 1) * gap)) / 2;
                          return <rect key={i} x={x0 + i * (bw + gap)} y="1" width={bw} height="12" rx="1" fill="currentColor" />;
                        })}
                      </svg>
                    )}
                  </button>
                  {presentPick === "columns" && (
                    <div data-present-pick="columns" className="absolute left-0 top-full mt-1 z-10 p-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-xl">
                      <PresentSegmented label="Columns" value={String(columnPref)}
                        options={(narrowScreen ? ["auto", "1", "2"] : ["auto", "1", "2", "3"]).map((v) => ({ value: v, label: v === "auto" ? "Auto" : v }))}
                        onChange={(v) => { switchView(v === "auto" ? "auto" : viewModeFor(Number(v) as 1 | 2 | 3)); setPresentPick(null); }} />
                    </div>
                  )}
                </div>
                <div className="relative" data-present-pick-wrap>
                  <button type="button" data-present-chip="layout" title="Layout"
                    aria-haspopup="true" aria-expanded={presentPick === "layout"}
                    aria-label={`Layout: ${playLayout === "fit" ? "Fit" : "Scroll"} — tap to change`}
                    onClick={() => setPresentPick((p) => (p === "layout" ? null : "layout"))}
                    className={"tap-vert h-7 px-2 rounded-md flex items-center gap-1 bg-slate-100 dark:bg-slate-800/80 text-[12px] font-medium text-[#6350ef] dark:text-[#b3a3ff] " + (presentPick === "layout" ? "ring-1 ring-[#c9bdfb] dark:ring-[#4b3f80]" : "")}>
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><line x1="12" y1="3" x2="12" y2="21"/><polyline points="7 8 12 3 17 8"/><polyline points="7 16 12 21 17 16"/></svg>
                    {playLayout === "fit" ? "Fit" : "Scroll"}
                  </button>
                  {presentPick === "layout" && (
                    <div data-present-pick="layout" className="absolute right-0 top-full mt-1 z-10 p-1.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-xl">
                      <PresentSegmented label="Layout" value={playLayout}
                        options={[{ value: "scroll", label: "Scroll" }, { value: "fit", label: "Fit" }]}
                        onChange={(v) => { changePlayLayout(v as "scroll" | "fit"); setPresentPick(null); }} />
                    </div>
                  )}
                </div>
              </div>
              )}
              {/* Markup / draw — ALWAYS shown, right after the Fit/Scroll toggle
                  (never folds into ⚙). Same toggle as the normal toolbar's ✎:
                  pen by default, highlighter in the markup tools. When Key ·
                  Capo wrap (fold 3) it follows the Scroll chip on line 2 — or,
                  if line 2 is too tight (≈360px phones), stays on line 1 just
                  before ⚙ (presentMarkupUp). */}
              <button type="button" onClick={toggleMarkup} data-pw="markup"
                disabled={!online && !markupMode}
                title={!online && !markupMode ? "Markup / draw needs a connection" : markupMode ? "Exit Markup / draw" : "Markup / draw"}
                aria-pressed={markupMode}
                aria-label="Markup / draw"
                className={"w-7 h-7 rounded-lg flex items-center justify-center shrink-0 disabled:opacity-40 " + (presentFold >= 3 && !presentMarkupUp ? "order-[13] " : "") + (markupMode
                  ? SELECTED
                  : "text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800/60")}>
                <HighlighterIcon />
              </button>
              {/* ⚙ Quick Actions — the gear sits just left of the Lock. */}
              <div className="flex items-center gap-1.5 shrink-0">
                {renderQuickActionsGear("h-7 w-7")}
              </div>
              {/* Stage Lock — ALWAYS visible (not tap-gated) so the leader can
                  always see whether edits are live. Only for people who can edit
                  this chart; for everyone else present is permanently read-only. */}
              {canEdit && (
                <button type="button" onClick={togglePresentLock}
                  aria-pressed={presentUnlocked}
                  aria-label={presentUnlocked ? "Editing is on — tap to lock the chart" : "Chart is locked — tap to unlock editing"}
                  title={presentUnlocked ? "Editing on — tap to lock" : "Locked — tap to unlock editing"}
                  data-present-lock={presentUnlocked ? "unlocked" : "locked"}
                  className={"h-7 pl-1.5 pr-2 max-[341px]:px-1.5 rounded-full flex items-center gap-1 shrink-0 text-xs font-medium border transition-colors " + (presentUnlocked
                    ? "bg-amber-50 text-amber-700 border-amber-300 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-700"
                    : "bg-slate-100/80 text-slate-500 border-transparent hover:bg-slate-200/70 dark:bg-slate-800/70 dark:text-slate-400 dark:hover:bg-slate-700/70")}>
                  {presentUnlocked ? (
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>
                  ) : (
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
                  )}
                  {/* ≤340px: icon only (the word frees room for the song title). */}
                  <span className="max-[341px]:hidden">{presentUnlocked ? "Editing" : "Locked"}</span>
                </button>
              )}
            </div>
            {/* Section chips — their OWN full-width row under the controls, like a
                tab strip (navigation only; scrolls sideways so long songs are
                never cut off or covered). */}
            {song.sections.length > 0 && (
              <div className="w-full min-w-0 -mb-1 max-sm:pt-1" data-present-chips>
                <SongFlowBar
                  isDark={isDark}
                  compact
                  readOnly
                  sections={song.sections}
                  sectionStyles={sectionStyles}
                  activeId={fitPaged ? (fitLayout!.pages[fitPage]?.[0]?.section.id ?? null) : activeFlowId}
                  onScrollTo={scrollToSection}
                  onReorder={reorderSections}
                  onRename={renameSection}
                  onDuplicate={duplicateSection}
                  onDelete={deleteSection}
                />
              </div>
            )}
            {/* Visual metronome — pinned in the ALWAYS-visible header (not the
                tap-to-reveal controls), so the beat stays readable on stage
                without touching the screen. Full width for distance
                legibility; the Sound/Silent toggle sits inline so the mode can
                be flipped without leaving present mode. */}
            {showPresentBeatBar && (
              <div className="flex items-center gap-2">
                <BeatBar metronome={metronome} playing={metronome.playing} beats={beatsPerBarCount} variant="present" className="flex-1 min-w-0" />
                <SoundToggle silent={metronomeSilent} onChange={setMetronomeSilent} variant="present" />
              </div>
            )}
            {/* Chord diagrams — OFF by default on stage so the surface stays
                calm; the toggle appears with the revealed controls, and the
                strip itself then stays up until dismissed. */}
            {presentDiagrams && diagramSymbols.length > 0 && (
              <div className="pt-1">
                <ChordDiagramStrip
                  compact
                  symbols={diagramSymbols}
                  instrument={diagramInstrument}
                  onInstrumentChange={setDiagramInstrument}
                  onClose={() => setPresentDiagrams(false)}
                />
              </div>
            )}
          </div>
          {/* Stage Tempo / Capo: the Key line (their usual home) is hidden while
              presenting, so they open here, under the header — phones get the
              same bottom sheet as everywhere else. */}
          {tempoPanelOpen && (
            <div className="fixed inset-x-0 z-[3] pointer-events-none"
              style={{ top: presentHeaderH ?? 64, paddingLeft: "calc(env(safe-area-inset-left, 0px) + 0.6rem)" }}>
              <div className="relative w-fit pointer-events-auto">
                {renderTempoPanel(false)}
              </div>
            </div>
          )}
          {/* Bottom bar — revealed on tap, auto-hides. ONE compact light row
              in the app's floating-nav language (translucent white, soft blur,
              #e7e2f7 border, 18px radius, soft shadow): Prev pinned left, Next
              pinned right; centre = Auto-scroll · current section chip · A−/A+.
              Capped at 640px wide and a fixed ~48px tall, so it never grows into
              a slab on tablets. On narrow phones Auto-scroll drops to its icon
              and the chip truncates so it all stays on one row. Inset from the
              safe areas on every side. */}
          <div data-present-bar onPointerDown={(e) => e.stopPropagation()} onPointerUp={(e) => e.stopPropagation()}
              // Inset equally on both sides (the floating gear that used to sit
              // to its right on narrow screens now lives in the top bar).
              className="fixed z-[2] mx-auto max-w-[560px] flex items-center gap-1 sm:gap-1.5 px-1 py-1 rounded-[14px] bg-white dark:bg-slate-900 border border-[#e7e2f7] dark:border-slate-700 shadow-lg shadow-violet-900/10 dark:shadow-black/40"
              style={{ bottom: "calc(env(safe-area-inset-bottom, 0px) + 0.6rem)", left: "calc(env(safe-area-inset-left, 0px) + 0.6rem)", right: "calc(env(safe-area-inset-right, 0px) + 0.6rem)" }}>
              <button type="button" onClick={() => { goPrev(); revealControls(); }} aria-label="Previous section"
                aria-disabled={!navHasPrev || undefined} data-nav-dim={!navHasPrev || undefined}
                className={"shrink-0 flex items-center gap-0.5 h-8 pl-1 pr-2 sm:pl-1.5 sm:pr-2.5 rounded-[10px] text-[13px] font-medium transition-colors " + (navHasPrev ? NAV_ACTIVE : NAV_DIM)}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="18 15 12 9 6 15"/></svg>
                Prev
              </button>
              <div className="flex-1 min-w-0 flex items-center justify-center gap-1 sm:gap-2">
                {/* Auto-scroll is a Scroll-mode tool — hidden in paged Fit. */}
                {!fitMode && (<>
                {/* Auto-scroll — distinct "scroll down" icon (never mistaken for
                    the metronome play); lavender while running. */}
                <button type="button" onClick={() => { setAutoScrolling((o) => !o); revealControls(); }}
                  aria-pressed={autoScrolling} aria-label={autoScrolling ? "Stop auto-scroll" : "Auto-scroll"}
                  className={"shrink-0 flex items-center gap-1 h-8 px-2 rounded-[10px] border text-[13px] font-medium transition-colors " + (autoScrolling
                    ? "bg-[#efe9fe] border-[#d3c7f7] text-[#6350ef] dark:bg-[#2a2440] dark:border-[#4b3f80] dark:text-[#b3a3ff]"
                    : "bg-white border-[#e7e2f7] text-slate-600 hover:bg-[#f6f3ff] dark:bg-slate-900 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800")}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="text-[#8574f0] dark:text-[#b3a3ff]"><polyline points="7 5 12 10 17 5"/><polyline points="7 13 12 18 17 13"/></svg>
                  <span className="hidden sm:inline">{autoScrolling ? "Scrolling" : "Auto-scroll"}</span>
                </button>
                </>)}
                {/* Current section (+ setlist position on wider screens). */}
                {/* Empty at the very top (nothing scrolled past yet) → the first section. */}
                {song.sections.length > 0 && (
                  <span className="min-w-0 max-w-[9rem] sm:max-w-[14rem] h-6 px-2 inline-flex items-center gap-1 rounded-full bg-[#efe9fe] dark:bg-[#2a2440] border border-[#d3c7f7] dark:border-[#4b3f80] text-[#8574f0] dark:text-[#b3a3ff] text-xs font-medium"
                    aria-live="polite" data-present-section>
                    <span className="truncate">{fitPaged ? (fitLayout!.pages[fitPage]?.[0]?.section.label ?? "") : (presentSection || song.sections[0]?.label || "")}</span>
                    {setlistContext && (
                      <span className="hidden sm:inline shrink-0 font-normal opacity-75">· {setlistContext.currentIndex + 1}/{setlistContext.total}</span>
                    )}
                  </span>
                )}
                {/* Fit: the page counter lives here while presenting (no
                    in-card indicator), so the page gets that height back. */}
                {fitPaged && fitPageCount > 1 && (
                  <span aria-live="polite" data-fit-page
                    className="shrink-0 text-[12px] font-medium tabular-nums text-slate-500 dark:text-slate-400">
                    <span className="sr-only">Page </span>{fitPage + 1} / {fitPageCount}
                  </span>
                )}
                {/* Text size (A− / A+) — the presenter's text-size control. */}
                <div className="tap-vert shrink-0 flex items-center h-8 rounded-[10px] overflow-hidden border border-[#e7e2f7] dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300">
                  <button type="button" onClick={() => { adjustZoom(-1); revealControls(); }}
                    disabled={!canSmaller} aria-label="Smaller text" title="Smaller text"
                    className="h-full px-2 sm:px-2.5 flex items-center hover:bg-[#f6f3ff] dark:hover:bg-slate-800 disabled:opacity-40 disabled:hover:bg-transparent">
                    <span className="text-xs font-semibold">A</span><span className="text-xs">−</span>
                  </button>
                  <button type="button" onClick={() => { adjustZoom(1); revealControls(); }}
                    disabled={!canLarger} aria-label="Larger text" title="Larger text"
                    className="h-full px-2 sm:px-2.5 flex items-center border-l border-[#e7e2f7] dark:border-slate-700 hover:bg-[#f6f3ff] dark:hover:bg-slate-800 disabled:opacity-40 disabled:hover:bg-transparent">
                    <span className="text-[15px] font-semibold leading-none">A</span><span className="text-xs">+</span>
                  </button>
                </div>
              </div>
              <button type="button" onClick={() => { goNext(); revealControls(); }} aria-label="Next section"
                aria-disabled={!navHasNext || undefined} data-nav-dim={!navHasNext || undefined}
                className={"shrink-0 flex items-center gap-0.5 h-8 pl-2 pr-1 sm:pl-2.5 sm:pr-1.5 rounded-[10px] text-[13px] font-medium transition-colors " + (navHasNext ? NAV_ACTIVE : NAV_DIM)}>
                Next
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>
              </button>
            </div>
        </>
      )}
      {/* Persistent metronome control — fixed bottom-LEFT, reachable at any scroll
          position without reopening the tempo panel. Lifts above the offline
          indicator (same corner) when it's showing. Both view + edit mode.
          Hidden entirely when the user's "Show metronome pill" setting is off. */}
      {!presenting && showMetronomePill && (
        <MetronomePill bpm={bpm} playing={metronome.playing} onToggle={metronome.toggle} raised={offlineIndicatorActive}
          metronome={metronome} silent={metronomeSilent} onSilentChange={setMetronomeSilent} beats={beatsPerBarCount} />
      )}
      {!presenting && setlistContext && (
        <div className="mb-3 -mt-2 print:hidden">
          <div className="flex items-center justify-between gap-2 rounded-lg bg-[#f3f0ff]/70 dark:bg-[#2a2440]/40 border border-[#efe9fe] dark:border-[#2f2852]/50 px-3 py-1.5">
            <div className="text-xs text-[#6350ef] dark:text-[#c9bdfb] truncate min-w-0 flex-1">
              <span className="font-semibold truncate">{setlistContext.setlistName}</span>
              <span className="text-[#6350ef] dark:text-[#b3a3ff]"> · {setlistContext.currentIndex + 1} of {setlistContext.total}</span>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              {setlistContext.privateVersion && !setlistContext.privateVersion.isMine && (
                <button type="button"
                  onClick={() => onPrivateVersion?.("make", song)}
                  title="Make your own private copy of this song for this setlist — it goes in My Versions; only you will see it. The shared song stays as is."
                  className="h-7 px-2 mr-1 rounded-md flex items-center gap-1 text-[11px] font-semibold text-[#6350ef] dark:text-[#b3a3ff] hover:bg-[#efe9fe] dark:hover:bg-[#2f2852]/50 transition-colors">
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
                  <span className="hidden sm:inline">My own version</span>
                </button>
              )}
              <button type="button"
                onClick={() => setlistContext.onPrev?.()}
                disabled={!setlistContext.onPrev}
                title="Previous song"
                aria-label="Previous song"
                className="w-7 h-7 rounded-md flex items-center justify-center text-[#6350ef] dark:text-[#b3a3ff] hover:bg-[#efe9fe] dark:hover:bg-[#2f2852]/50 disabled:opacity-30 disabled:cursor-not-allowed transition-colors">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
              </button>
              <button type="button"
                onClick={() => setlistContext.onNext?.()}
                disabled={!setlistContext.onNext}
                title="Next song"
                aria-label="Next song"
                className="w-7 h-7 rounded-md flex items-center justify-center text-[#6350ef] dark:text-[#b3a3ff] hover:bg-[#efe9fe] dark:hover:bg-[#2f2852]/50 disabled:opacity-30 disabled:cursor-not-allowed transition-colors">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
              </button>
            </div>
          </div>
          {setlistContext.privateVersion?.isMine && (
            <PrivateVersionBar pv={setlistContext.privateVersion} onAction={(a) => onPrivateVersion?.(a, song)} />
          )}
        </div>
      )}
      <datalist id="section-presets">
        {SECTION_PRESETS.map((p) => (
          <option key={p} value={p} />
        ))}
      </datalist>

      {importReport && !presenting && (
        <ImportReviewBanner report={importReport} flagged={flaggedChordIds.length} canEdit={canEdit}
          onNext={checkNextFlagged} onAcceptAll={acceptAllFlagged} onDismiss={() => onDismissImportReport?.()} />
      )}
      <div className={"mb-2 sm:mb-5" + (presenting ? " hidden" : "")}>
        {editingTitle && !readOnly ? (
          <input
            autoFocus
            defaultValue={song.title}
            onFocus={(e) => e.target.select()}
            placeholder="Untitled Song"
            onBlur={(e) => {
              const v = e.target.value.trim();
              update((s) => ({ ...s, title: v }));
              setEditingTitle(false);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                const v = (e.target as HTMLInputElement).value.trim();
                update((s) => ({ ...s, title: v }));
                setEditingTitle(false);
              } else if (e.key === "Escape") {
                setEditingTitle(false);
              }
            }}
            className="text-2xl md:text-3xl font-bold tracking-tight bg-transparent outline-none w-full ring-2 ring-[#735fee] rounded-lg px-2 -mx-2 py-1"
          />
        ) : (
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => { if (!readOnly) setEditingTitle(true); else if (canTapToEdit) editHeaderField("title"); }}
              disabled={readOnly && !canTapToEdit}
              data-title-tap={canTapToEdit ? "read" : undefined}
              className="text-xl sm:text-2xl md:text-3xl font-bold tracking-tight text-left rounded-lg px-2 -mx-2 py-0.5 sm:py-1 enabled:hover:bg-slate-50 dark:enabled:hover:bg-slate-900 transition-colors disabled:cursor-default"
              title={!readOnly ? "Click to rename song" : canTapToEdit ? "Tap to edit the title" : undefined}
            >
              {song.title || (
                <span className="text-slate-500 dark:text-slate-500">Untitled Song</span>
              )}
            </button>
            {song.userId && song.userId !== currentUserId && (
              <span
                title="This song is shared with you. Saves apply for everyone with edit access."
                className="px-2 py-0.5 rounded-full bg-[#efe9fe] dark:bg-[#2a2440] text-[#6350ef] dark:text-[#b3a3ff] text-[11px] font-semibold uppercase tracking-wider"
              >
                Shared
              </span>
            )}
            {/* Only me / Shared privacy state — OWNER only (only the owner can
                change it; others already see the "Shared" shared-with-you badge). */}
            {isSongOwner && (readOnly ? (
              song.isDraft && (
                <span title="Only you can see this." className="px-2 py-0.5 rounded-full bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300 text-[11px] font-semibold uppercase tracking-wider whitespace-nowrap">
                  Only me
                </span>
              )
            ) : (
              <button
                type="button"
                onClick={() => update((s) => ({ ...s, isDraft: !s.isDraft }))}
                aria-pressed={!!song.isDraft}
                aria-label={song.isDraft ? "Only me — only you can see this. Tap to share." : "Shared — your team can see this. Tap to make private."}
                title={
                  song.isDraft
                    ? "Only you can see this. Tap to share."
                    : "Your team can see this. Tap to make private."
                }
                className={
                  "px-2 py-0.5 rounded-full text-[11px] font-semibold uppercase tracking-wider whitespace-nowrap transition-colors " +
                  (song.isDraft
                    ? "bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-300 dark:hover:bg-slate-600"
                    : "border border-dashed border-slate-300 dark:border-slate-600 text-slate-500 dark:text-slate-500 hover:border-slate-400 hover:text-slate-600 dark:hover:text-slate-300")
                }
              >
                {song.isDraft ? "Only me" : "Shared"}
              </button>
            ))}
          </div>
        )}
        <div className="text-[13px] sm:text-sm text-slate-500 dark:text-slate-400 mt-0.5 sm:mt-1 px-0.5 flex items-center gap-x-2 gap-y-0.5 sm:gap-2 flex-wrap">
          {readOnly ? (canTapToEdit ? (
            // Read view, editable song: one tap goes to edit with the artist field open.
            <button type="button" data-artist-tap="read" onClick={() => editHeaderField("artist")}
              title="Tap to edit the artist" aria-label={`Artist: ${song.artist || "Unknown artist"} — tap to edit`}
              className="text-left rounded px-1.5 py-0.5 max-sm:basis-full max-sm:-ml-1.5 hover:bg-slate-50 dark:hover:bg-slate-900 transition-colors">
              {song.artist || "Unknown artist"}
            </button>
          ) : (
            <span className="px-1.5 py-0.5 max-sm:basis-full max-sm:-ml-1.5">{song.artist || "Unknown artist"}</span>
          )) : editingArtist ? (
            <input
              autoFocus
              value={song.artist}
              onChange={(e) => update((s) => ({ ...s, artist: e.target.value }))}
              onBlur={() => setEditingArtist(false)}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === "Escape") (e.target as HTMLInputElement).blur(); }}
              placeholder="Artist"
              aria-label="Artist"
              // ≥16px on phones: iOS Safari zooms into (and stays zoomed on)
              // any focused field under 16px. Sized to its text; on phones the
              // artist gets its own line and the Key line the next.
              className="bg-slate-50 dark:bg-slate-900 outline-none ring-1 ring-[#c9bdfb] dark:ring-[#4b3f80] rounded px-1.5 py-0.5 max-sm:text-base [field-sizing:content] min-w-[6ch] max-w-full max-sm:basis-full max-sm:-ml-1.5"
            />
          ) : (
            // Two taps to edit (first tap arms it — ring + hint — second opens
            // the field), so a stray tap while working on the chart doesn't.
            <button type="button"
              onClick={() => {
                if (artistArmed) { setArtistArmed(false); setEditingArtist(true); return; }
                setArtistArmed(true);
              }}
              onBlur={() => setArtistArmed(false)}
              title={artistArmed ? "Tap again to edit the artist" : "Artist — tap twice to edit"}
              aria-label={`Artist: ${song.artist || "none"} — tap twice to edit`}
              className={"text-left rounded px-1.5 py-0.5 max-sm:basis-full max-sm:-ml-1.5 transition-colors " + (artistArmed
                ? "ring-1 ring-[#c9bdfb] dark:ring-[#4b3f80] bg-[#f6f3ff] dark:bg-[#2a2440]/40"
                : "hover:bg-slate-50 dark:hover:bg-slate-900")}>
              {song.artist || <span className="text-slate-400 dark:text-slate-500">Artist</span>}
              {artistArmed && <span className="ml-1.5 text-[11px] text-[#6350ef] dark:text-[#b3a3ff]">Tap again to edit</span>}
            </button>
          )}
          <span className="text-slate-300 dark:text-slate-600 max-sm:hidden">·</span>
          {/* Key line — Key · Capo · Tempo (every song), then ⚙ Quick Actions on
              the right. One line where it fits; when it doesn't, Tempo wraps to
              a second line while ⚙ stays pinned at the right of line 1. Key and
              Capo are "− value +" steppers; tapping a value opens the compact
              roller anchored under it. Phones: its own full-width line under the
              artist, with slightly tighter gaps / −+ buttons, and FIXED widths
              for the value cells, the "Play X" label and the Tempo pill — so the
              row is the same width whatever the key / BPM / capo, and whether
              Tempo wraps depends only on the screen width (never on a value
              changed earlier, e.g. in presenter). With a capo, "Play X" sits on
              its own small line under the Capo stepper, so it takes no room in
              the row. */}
          <div className="flex flex-1 min-w-0 items-start sm:items-center gap-x-2 sm:gap-x-3 max-sm:basis-full" data-key-line>
          <div className={"flex flex-1 min-w-0 flex-wrap items-center gap-x-2 sm:gap-x-3 gap-y-1.5" + (hasCapo ? " max-sm:items-start" : "")}>
          {/* Phones WITH a capo: the "Play X" label sits under the Capo stepper
              (not beside it), so Key · Capo · Tempo keep their no-capo widths;
              line-1 controls top-align with the steppers. */}
          <span className={"flex flex-wrap items-center gap-x-2 sm:gap-x-3 gap-y-1.5" + (hasCapo ? " max-sm:items-start" : "")} data-keycapo>
          <span className={"flex items-center gap-1 sm:gap-1.5" + (hasCapo ? " max-sm:h-8" : "")}>
            <span>Key</span>
            <Stepper label="Key" value={effKey} decLabel="Previous key" incLabel="Next key"
              onDec={() => stepKey(-1)} onInc={() => stepKey(1)} open={keyPickerOpen} onOpen={() => openPicker("key")}>
              {keyPickerOpen && !presenting && renderKeyPicker()}
            </Stepper>
          </span>
          {/* Capo: − fret +, then "Play X" (the shapes the chart shows) when set. */}
          <span className={"flex items-center gap-1 sm:gap-1.5" + (hasCapo ? " max-sm:items-start" : "")}>
            <span className={hasCapo ? "max-sm:h-8 max-sm:flex max-sm:items-center" : undefined}>Capo</span>
            <span className={"flex items-center gap-1.5" + (hasCapo ? " max-sm:flex-col max-sm:gap-0.5" : "")}>
            <Stepper label="Capo" value={String(effCapo ?? 0)} decLabel="Capo down" incLabel="Capo up"
              onDec={() => stepCapo(-1)} onInc={() => stepCapo(1)}
              decDisabled={(effCapo ?? 0) <= 0} incDisabled={(effCapo ?? 0) >= CAPO_VALUES[CAPO_VALUES.length - 1]}
              open={capoPickerOpen} onOpen={() => openPicker("capo")}>
              {capoPickerOpen && !presenting && renderCapoPicker()}
            </Stepper>
            {hasCapo && (
              <span data-play-key title="Capo shifts the displayed chord shapes down; the sounding key is unchanged."
                className="text-xs font-medium whitespace-nowrap text-[#6350ef] dark:text-[#c9bdfb] max-sm:text-[11px] max-sm:leading-none">Play {playKey(effKey, effCapo)}</span>
            )}
            </span>
          </span>
          </span>
          {/* Tempo shows on EVERY song, read view included — "🕒 Tempo" when the
              song has none — so the tempo/metronome panel is always one tap away.
              (A reader who can't edit the song changes only their own metronome;
              changeBpm saves for editors only.) */}
          <span className="flex items-center gap-2" data-tempo-group>
            <div className="relative">
              <button type="button" onClick={() => openPicker("tempo")}
                title="Tempo & metronome" aria-expanded={tempoPanelOpen}
                aria-label={song.bpm != null ? `Tempo ${song.bpm} BPM` : "Tempo"}
                className={"inline-flex items-center justify-center gap-1 h-8 max-sm:w-[82px] max-sm:px-0 sm:px-2.5 rounded-full bg-slate-100 dark:bg-slate-800/80 text-[13px] font-bold tabular-nums text-[#6350ef] dark:text-[#b3a3ff] hover:bg-[#f3f0ff] dark:hover:bg-[#2a2440]/60 transition-colors whitespace-nowrap " + (tempoPanelOpen ? "ring-1 ring-[#c9bdfb] dark:ring-[#4b3f80]" : "")}>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 13.8"/></svg>
                <span>{song.bpm != null ? `${song.bpm} BPM` : "Tempo"}</span>
              </button>
              {tempoPanelOpen && !presenting && renderTempoPanel()}
            </div>
          </span>
          </div>
          {/* ⚙ Quick Actions — pinned to the right end of line 1. */}
          <span className="ml-auto shrink-0 flex items-center gap-1.5 print:hidden">
            {renderQuickActionsGear("h-8 w-8 sm:h-9 sm:w-9")}
          </span>
          </div>
          {clipboard && !readOnly && (
            <span className="inline-flex items-center gap-2 px-2 py-0.5 rounded-full bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 text-xs border border-amber-200 dark:border-amber-900 print:hidden">
              <span className="font-medium">{clipboard.label}</span> copied
              <button
                onClick={() => setClipboard(null)}
                className="text-amber-700/70 dark:text-amber-300/70 hover:text-amber-900 dark:hover:text-amber-100 text-sm leading-none"
                aria-label="Clear clipboard"
              >
                ×
              </button>
            </span>
          )}
        </div>
      </div>

      {/* ONE row at every width ≥320px: back · columns · play | edit · markup
          … Save. (⚙ Quick Actions lives on the Key · Capo · Tempo line.) ≤360px: 4px gaps;
          ≤340px: 2px gaps + slightly narrower Columns / Back / Play / Save
          (tap areas unchanged). */}
      <div className={"mb-3 sm:mb-5 flex flex-nowrap items-center gap-[7px] max-[361px]:gap-1 max-[341px]:gap-0.5 print:hidden" + (presenting ? " hidden" : "")}>
        <div className="flex shrink-0 items-center gap-[7px] max-[361px]:gap-1 max-[341px]:gap-0.5">
          <button type="button" onClick={onBack} title="Back" aria-label="Back"
            className="w-8 max-[341px]:w-7 h-8 sm:w-9 sm:h-9 shrink-0 rounded-lg flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg>
          </button>
          <ViewToggle pref={columnPref} effective={viewMode} onChange={switchView} allowThree={!narrowScreen} />
          {/* Present: an outlined purple "screen" with a filled play triangle.
              The 1.6px outline is an inset ring (box-shadow) — Chromium rounds
              fractional border widths down to whole pixels. The visible shape is
              38×29; on touch screens the global coarse-pointer rule pads its hit
              area to ≥44×44. */}
          <button type="button" onClick={enterPresent} title="Fullscreen performance mode" aria-label="Fullscreen performance mode"
            className="w-[38px] max-[341px]:w-[34px] h-[29px] shrink-0 rounded-[9px] shadow-[inset_0_0_0_1.6px_#8574f0] dark:shadow-[inset_0_0_0_1.6px_#b3a3ff] bg-white dark:bg-transparent text-[#8574f0] dark:text-[#b3a3ff] hover:bg-[#f6f3ff] dark:hover:bg-[#2a2440]/60 flex items-center justify-center transition-colors">
            <svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true"><path d="M7.5 4.8v14.4a1.1 1.1 0 0 0 1.68.94l11.2-7.2a1.1 1.1 0 0 0 0-1.88l-11.2-7.2A1.1 1.1 0 0 0 7.5 4.8z" fill="currentColor"/></svg>
          </button>
        </div>
        <span aria-hidden="true" className="shrink-0 w-px h-5 bg-slate-200 dark:bg-slate-700" />
        <div className="flex flex-1 min-w-0 items-center gap-[7px] max-[361px]:gap-1 max-[341px]:gap-0.5">
          {canGenerateChords && (
            <button type="button" onClick={canUseAiChords ? openGenerate : onRequireUpgrade}
              title="Generate chords with AI"
              aria-label="Generate chords with AI"
              className="h-8 sm:h-9 px-2 sm:px-3 rounded-lg text-sm font-medium flex items-center gap-1.5 bg-[#735fee] text-white hover:bg-[#6650e6] shadow-sm shadow-violet-500/20 transition-colors">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M5 3v4M3 5h4M6 17v4M4 19h4M13 3l2.5 6.5L22 12l-6.5 2.5L13 21l-2.5-6.5L4 12l6.5-2.5L13 3z"/>
              </svg>
              <span className="hidden sm:inline">Generate Chords</span>
            </button>
          )}
          {canEdit && (
            <button type="button" onClick={toggleEditMode}
              title={editMode ? "Switch to read-only performance mode" : "Switch to edit mode"}
              aria-pressed={editMode}
              aria-label={editMode ? "Switch to read-only performance mode" : "Switch to edit mode"}
              className={TOOLBAR_BTN + " " + (editMode ? TOOLBAR_BTN_ACTIVE : TOOLBAR_BTN_REST)}>
              <PencilLineIcon />
            </button>
          )}
          {/* Markup (draw) — right beside ✏️ in BOTH edit and read view. */}
          {
            <button type="button"
              onClick={toggleMarkup}
              disabled={!online && !markupMode}
              title={!online && !markupMode ? "Markup needs a connection" : markupMode ? "Exit markup mode" : "Markup — draw on the chart"}
              aria-pressed={markupMode}
              aria-label={markupMode ? "Exit markup mode" : "Enter markup mode"}
              className={
                "h-8 w-8 sm:h-9 sm:w-9 shrink-0 border flex items-center justify-center transition-colors disabled:opacity-40 disabled:cursor-not-allowed " +
                (markupMode
                  ? TOOLBAR_BTN_ACTIVE
                  : "rounded-lg border-transparent bg-slate-100 enabled:hover:bg-slate-200 dark:bg-slate-800 dark:enabled:hover:bg-slate-700 text-slate-600 dark:text-slate-300")
              }>
              <HighlighterIcon />
            </button>
          }
          {!canEdit ? (
            // View-only member: no direct Save on someone else's shared song,
            // but they can still duplicate it into their own library.
            <button
              type="button"
              onClick={() => { setCopyTitle((song.title.trim() || "Untitled Song") + " (copy)"); setSaveAsCopyOpen(true); }}
              className={"h-8 sm:h-9 px-3 ml-auto shrink-0 rounded-lg text-sm font-medium flex items-center gap-1.5 " + SAVE_BTN}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
              <span className="hidden sm:inline">Save copy</span>
            </button>
          ) : !readOnly ? (
          <div ref={saveMenuRef} className="tap-vert relative flex ml-auto shrink-0">
            <button
              type="button"
              onClick={onSave}
              className={"h-8 sm:h-9 pl-3 pr-2.5 max-[341px]:pl-2 max-[341px]:pr-1.5 rounded-l-lg text-sm font-medium flex items-center gap-1.5 " + SAVE_BTN}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" />
                <polyline points="17 21 17 13 7 13 7 21" />
                <polyline points="7 3 7 8 15 8" />
              </svg>
              <span className="hidden sm:inline">Save</span>
            </button>
            <button
              type="button"
              onClick={() => setSaveMenuOpen((o) => !o)}
              aria-label="Save options"
              aria-haspopup="menu"
              aria-expanded={saveMenuOpen}
              className={"h-8 sm:h-9 px-1.5 max-[341px]:px-1 rounded-r-lg flex items-center justify-center border-l border-white/35 " + SAVE_BTN}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><polyline points="6 9 12 15 18 9" /></svg>
            </button>
            {isDirty && <span className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-amber-400 border-2 border-white dark:border-slate-950 pointer-events-none" />}
            {saveMenuOpen && (
              <div role="menu"
                className="absolute right-0 top-full mt-1 z-40 min-w-[180px] py-1 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 shadow-xl shadow-slate-900/20">
                <button type="button" role="menuitem"
                  onClick={() => { setSaveMenuOpen(false); onSave(); }}
                  className="w-full text-left px-3 py-2 text-sm hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200">
                  Save
                </button>
                <button type="button" role="menuitem"
                  onClick={() => {
                    setSaveMenuOpen(false);
                    setCopyTitle((song.title.trim() || "Untitled Song") + " (copy)");
                    setSaveAsCopyOpen(true);
                  }}
                  className="w-full text-left px-3 py-2 text-sm hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200">
                  Save as…
                </button>
              </div>
            )}
          </div>
          ) : null}
        </div>
      </div>

      {!presenting && (
        <SongFlowBar
          isDark={isDark}
          sections={song.sections}
          sectionStyles={sectionStyles}
          activeId={activeFlowId}
          readOnly={readOnly}
          onScrollTo={scrollToSection}
          onReorder={reorderSections}
          onRename={renameSection}
          onDuplicate={duplicateSection}
          onDelete={deleteSection}
        />
      )}

      {stylesPanelOpen && (
        <SectionStylesPanel
          song={song}
          settings={sectionStyles}
          onChange={onSectionStylesChange}
          onSave={onSectionStylesSave}
          onClose={() => setStylesPanelOpen(false)}
        />
      )}

      {/* (The present-mode song title now lives in the persistent top header above,
          alongside the always-visible section flow-bar — so the old sticky title
          strip here was removed to avoid a duplicate title.) */}

      {/* Chord diagrams — collapsible strip ABOVE the chart card in normal view.
          Remembered per user via prefs.showChordDiagrams; hidden in present
          mode and in print, which have their own handling. */}
      {!presenting && showChords && diagramSymbols.length > 0 && (
        <div className="mb-2 sm:mb-3 print:hidden">
          {prefs.showChordDiagrams ? (
            <ChordDiagramStrip
              symbols={diagramSymbols}
              instrument={diagramInstrument}
              onInstrumentChange={setDiagramInstrument}
              onClose={() => setShowDiagrams(false)}
            />
          ) : (
            <button type="button" onClick={() => setShowDiagrams(true)}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><line x1="4" y1="5" x2="20" y2="5"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="19" x2="20" y2="19"/><line x1="9" y1="3" x2="9" y2="21"/><line x1="15" y1="3" x2="15" y2="21"/></svg>
              Chord diagrams
              <span className="text-slate-500 dark:text-slate-500 font-normal">({diagramSymbols.length})</span>
            </button>
          )}
        </div>
      )}

      <div
        ref={fitWrapRef}
        // overscroll-x-none (NOT overscroll-none): `overflow-x-auto` makes this
        // card a scroll container on BOTH axes (per CSS, overflow-y:visible is
        // computed to auto when overflow-x is auto). In scroll mode the card is
        // auto-height with no internal vertical scroll room, so wheel/touch must
        // CHAIN up to the window. overscroll-behavior-y:none (what `overscroll-none`
        // adds) tells Blink to swallow that scroll instead of chaining — which
        // froze scrolling on Chrome/Android (WebKit/iOS chained anyway). Keep only
        // the x-axis contained so horizontal scroll of wide charts doesn't bounce.
        // Fit in the regular view (sm+): slimmer top/bottom padding — every px
        // goes to the page height (the "Page x / n" pill sits in the reserved strip).
        className={"rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm overflow-x-auto overscroll-x-none print:border-0 print:shadow-none print:p-0 " + (presenting ? (fitMode ? "p-2.5 sm:p-3" : "p-3 sm:p-4") : fitMode ? "p-4 sm:px-6 sm:pt-3 sm:pb-2 md:px-8" : "p-4 sm:p-6 md:p-8") + (fitMode ? " wp-swipe-zone" : "")}
        // Fit mode turns this card into the scroll viewport: fixed height with
        // vertical overflow, so the song scrolls inside it only when it can't be
        // shrunk to fit. Scroll mode keeps the card's natural auto height.
        // overscroll-behavior:contain applies ONLY in fit mode, where the card has
        // real internal scroll room: hitting its top/bottom then stops instead of
        // chaining out to the page, where iPadOS would take the drag as its
        // dismiss-fullscreen gesture. Scroll mode deliberately keeps chaining —
        // the card has no scroll room there and MUST hand the gesture upward
        // (containing it is what once froze scrolling on Chrome/Android).
        // Paged Fit: a fixed page viewport (no internal scroll); touch-action
        // keeps vertical page scroll + pinch-zoom native while horizontal moves
        // come to the swipe handlers below.
        style={fitMode ? { height: fitHeight ?? undefined, overflow: "hidden", overscrollBehavior: "contain", position: "relative" } : undefined}
      >
        {fitPaged && fitPageCount > 1 && !presenting && (
          <div aria-live="polite" data-fit-page
            className="pointer-events-none absolute bottom-2 left-1/2 -translate-x-1/2 z-[1] flex items-center gap-1.5 px-2.5 h-6 rounded-full bg-white/90 dark:bg-slate-900/90 border border-[#e7e2f7] dark:border-slate-700 text-[11px] font-semibold text-[#8574f0] dark:text-[#b3a3ff] tabular-nums shadow-sm">
            Page {fitPage + 1} / {fitPageCount}
          </div>
        )}
        <div
          ref={sectionsRef}
          data-bubble-skip
          data-song-body
          className={"relative " + (effColumnView ? "" : "space-y-8 min-w-fit")}
          style={sectionsContainerStyle}
        >
          {readOnly && (
            <MarkupOverlay
              enabled={markupMode}
              onDone={() => setMarkupMode(false)}
              songId={song.id}
              userId={currentUserId}
              reprojectKey={`${zoomOffset}|${Math.round(fitFont)}|${playLayout}|${viewMode}|${fitColumns}|${effColumnView}|${effKey}|${effCapo ?? "-"}`}
            />
          )}
          {columnBlocks.map((block) => {
            const section = block.section;
            const sIdx = block.sectionIndex;
            const colorKey = getSectionColorKey(section.label);
            const c = colors[colorKey];
            const styleKey = getSectionStyleKey(section.label);
            const sectionStyle = getEffectiveStyle(styleKey, sectionStyles.styles);
            // Section chord colours are user-customisable; keep whatever is chosen
            // readable (WCAG AA 4.5:1) on the chart card in light or dark mode.
            const chordColor = readableColor(sectionStyle.chordColor, isDark ? CARD_BG_DARK : CARD_BG_LIGHT);
            const labelWeightClass = sectionStyle.bold ? "font-extrabold" : "font-semibold";
            const sectionClassName = "group/section";
            const blockStyle: React.CSSProperties = effColumnView
              ? {
                  ...sectionInColumnStyle,
                  // Paged Fit packs tighter between sections (fewer pages).
                  marginBottom: block.last ? (fitMode ? "0.625rem" : "1.5rem") : 0,
                  // Paged Fit: start of a measured column.
                  ...(block.breakBefore ? { breakBefore: "column", WebkitColumnBreakBefore: "always" } as React.CSSProperties : {}),
                }
              : sectionInColumnStyle;
            return (
              <Fragment key={block.key}>
              <section
                ref={(el) => {
                  // Only the first chunk registers as THE section: scroll-to-section,
                  // the active-section observer and markup anchoring all want the top
                  // of the section, not each of its pieces.
                  if (!block.first) return;
                  if (el) sectionRefs.current.set(section.id, el);
                  else sectionRefs.current.delete(section.id);
                }}
                data-section-id={section.id}
                className={sectionClassName}
                // In present mode, offset section-jump targets below the fixed top
                // header (title + flow-bar) so scrollToSection doesn't land them
                // underneath it. No effect in normal view.
                style={presenting ? { ...blockStyle, scrollMarginTop: "calc(env(safe-area-inset-top, 0px) + 5rem)" } : blockStyle}
              >
                {/* Label chip + section tools ride the FIRST chunk only, so a
                    section that was pre-split for the column flow shows its name
                    once — and consecutive chunks in one column read as one
                    section, exactly as they did before any splitting. */}
                {(block.first || block.cont) && (
                <div className={"flex items-center gap-2 flex-wrap " + (fitMode ? "mb-1" : "mb-3")}>
                  {editingSection === section.id && !readOnly ? (
                    <input
                      autoFocus
                      list="section-presets"
                      defaultValue={section.label}
                      size={Math.max(10, section.label.length + 2)}
                      onFocus={(e) => e.target.select()}
                      onKeyDown={(e) => {
                        if (e.key === "Enter")
                          commitSectionLabel(
                            section.id,
                            (e.target as HTMLInputElement).value,
                          );
                        else if (e.key === "Escape") setEditingSection(null);
                      }}
                      onBlur={(e) =>
                        commitSectionLabel(section.id, e.target.value)
                      }
                      className={`text-xs uppercase tracking-wider outline-none rounded-md px-2.5 py-1 ring-2 ring-[#735fee] ${labelWeightClass}`}
                      style={{ background: c.bg, color: c.fg }}
                    />
                  ) : readOnly ? (
                    <span
                      className={`px-2.5 py-1 rounded-md text-xs uppercase tracking-wider ${labelWeightClass}`}
                      style={{ background: c.bg, color: c.fg }}
                    >
                      {section.label}{block.cont && <span className="normal-case font-normal opacity-80"> (cont.)</span>}
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setEditingSection(section.id)}
                      className={`px-2.5 py-1 rounded-md text-xs uppercase tracking-wider transition-opacity hover:opacity-80 ${labelWeightClass}`}
                      style={{ background: c.bg, color: c.fg }}
                      title="Click to rename section"
                    >
                      {section.label}
                    </button>
                  )}

                  {!readOnly && (
                    <div className={"tap-vert items-center gap-0.5 ml-1 print:hidden " + (columnView ? "hidden sm:flex" : "flex")}>
                      <ToolBtn
                        onClick={() => moveSection(section.id, -1)}
                        disabled={sIdx === 0}
                        title="Move section up"
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                          <polyline points="18 15 12 9 6 15" />
                        </svg>
                      </ToolBtn>
                      <ToolBtn
                        onClick={() => moveSection(section.id, 1)}
                        disabled={sIdx === song.sections.length - 1}
                        title="Move section down"
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                          <polyline points="6 9 12 15 18 9" />
                        </svg>
                      </ToolBtn>
                      <span className="w-px h-4 bg-slate-200 dark:bg-slate-700 mx-1" />
                      <ToolBtn
                        onClick={() => copySection(section.id)}
                        title="Copy section"
                      >
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                          <rect x="9" y="9" width="13" height="13" rx="2" />
                          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                        </svg>
                      </ToolBtn>
                      <span className="w-px h-4 bg-slate-200 dark:bg-slate-700 mx-1" />
                      <ToolBtn
                        onClick={() => deleteSection(section.id)}
                        disabled={song.sections.length <= 1}
                        title="Delete section"
                        tone="danger"
                      >
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                          <polyline points="3 6 5 6 21 6" />
                          <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                          <path d="M10 11v6M14 11v6" />
                          <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
                        </svg>
                      </ToolBtn>
                      {FEATURE_AI_CHORDS && section.lines.some((l) => l.lyric.trim() !== "") && (
                        <>
                          <span className="w-px h-4 bg-slate-200 dark:bg-slate-700 mx-1" />
                          <ToolBtn
                            onClick={() => regenerateSection(section.id)}
                            disabled={regeneratingSectionId !== null}
                            title="Regenerate chords for this section"
                          >
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className={regeneratingSectionId === section.id ? "animate-spin" : ""}>
                              <polyline points="23 4 23 10 17 10" />
                              <polyline points="1 20 1 14 7 14" />
                              <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
                            </svg>
                          </ToolBtn>
                        </>
                      )}
                    </div>
                  )}
                </div>
                )}

                <div
                  className={effColumnView ? "pl-3" : "pl-4"}
                  style={{ borderLeft: `3px solid ${c.bg}` }}
                >
                  {block.lines.map((line, i) => {
                    const lIdx = block.lineStart + i;
                    const isFirstLine = sIdx === 0 && lIdx === 0;
                    const tokens = tokenizeWords(line.lyric);
                    const hasWords = tokens.length > 0;
                    // chord-only line: no lyric words, so each chord becomes its
                    // own pseudo-word unit (ordered by pos) and spreads across
                    // the line instead of clustering on a single slot.
                    const chordOnly = !hasWords;
                    const visibleChords = line.chords.filter(
                      (ch) => ch.chord.trim() !== "" || editingChord === ch.id,
                    );
                    // UNIFORM rhythm: whenever chords are shown, EVERY line reserves
                    // the same chord row above its words — filled or empty — with
                    // the same gap and the same text leading. All lines (and every
                    // wrapped row) are the same height, so lines sit evenly and
                    // columns stay in step row-to-row. Kept compact: a small fixed
                    // gap, and the chord row is just the chord's own height.
                    const lineHasChordRoom = showChords;
                    const lineChordSlot = lineHasChordRoom ? chordSlotHeight : "0px";
                    const lineTopGap = lIdx === 0 ? "0px" : "0.2rem";
                    const lineTextLeading = lineHeight;
                    // Each unit: a draggable slot index, the word text below, and
                    // the chords sitting above it.
                    type WordUnit = { key: string; dragIndex: number; text: string; chords: Chord[]; tappable: boolean; gapAfter: boolean };
                    let units: WordUnit[];
                    if (hasWords) {
                      const chordsByWord = new Map<number, Chord[]>();
                      for (const ch of visibleChords) {
                        // Discard a chord whose stored word index is past the
                        // actual words rather than clamping it onto the last one.
                        if (ch.wordIndex != null && ch.wordIndex >= tokens.length) continue;
                        const wi = effectiveWordIndex(ch, line.lyric);
                        const arr = chordsByWord.get(wi);
                        if (arr) arr.push(ch);
                        else chordsByWord.set(wi, [ch]);
                      }
                      units = tokens.map((t, i) => ({
                        key: `w${i}`,
                        dragIndex: i,
                        text: t.text,
                        // Order chords on the same word by sub-word offset (then
                        // pos) so multiple chords render left-to-right. Single /
                        // offset-0 chords are unaffected.
                        chords: (chordsByWord.get(i) ?? [])
                          .slice()
                          .sort((a, b) => (a.offset ?? 0) - (b.offset ?? 0) || a.pos - b.pos),
                        tappable: true,
                        // Was there REAL whitespace after this token in the
                        // lyric? Latin words are space-separated so this is
                        // true throughout; adjacent CJK characters are not.
                        gapAfter: i < tokens.length - 1 && tokens[i + 1].start > t.end,
                      }));
                    } else {
                      units = [...visibleChords]
                        .sort((a, b) => a.pos - b.pos)
                        .map((ch, i) => ({
                          key: ch.id,
                          dragIndex: i,
                          text: " ",
                          chords: [ch],
                          tappable: false,
                          gapAfter: true,   // chord-only pseudo-words stay spaced
                        }));
                    }
                    const addSlotIndex = units.length;

                    const renderChordSpan = (ch: Chord) => (
                      <span
                        key={ch.id}
                        data-chord-id={ch.id}
                        data-chord-review={ch.review ? "" : undefined}
                        title={ch.review ? `Read as ${ch.review.read} — tap to check` : undefined}
                        onPointerDown={
                          readOnly
                            ? undefined
                            : handleChordDragStart(line.id, ch.id, chordOnly, displayChord(ch.chord))
                        }
                        onClick={
                          readOnly
                            // Read view: only a photo-import chord awaiting review
                            // is tappable — it opens in the chord editor.
                            ? (ch.review && canEdit && !presenting && !markupMode
                              ? (e) => { e.stopPropagation(); openFlaggedChord(ch.id); }
                              : undefined)
                            : (e) => {
                                e.stopPropagation();
                                if (chordDraggedRef.current) {
                                  chordDraggedRef.current = false;
                                  return;
                                }
                                // Already opened by the pointer handler for this tap.
                                if (e.timeStamp - tapHandledAtRef.current < 700) return;
                                // …or the finger-lift of a LONG-PRESS that just opened the
                                // chord menu (some browsers still send a click then).
                                if (e.timeStamp - menuOpenedAtRef.current < 1500) return;
                                setAddingChord(null);
                                setEditingChord(ch.id);
                              }
                        }
                        onContextMenu={
                          readOnly
                            ? undefined
                            : (e) => {
                                e.preventDefault();
                                // Android fires contextmenu on long-press too —
                                // our long-press timer already opened the menu.
                                if (e.timeStamp - menuOpenedAtRef.current < 1500 && contextMenu?.chordId === ch.id) return;
                                menuOpenedAtRef.current = e.timeStamp;
                                setContextMenu({
                                  chordId: ch.id,
                                  full: true,
                                  x: Math.min(e.clientX, window.innerWidth - 160),
                                  y: Math.min(e.clientY, window.innerHeight - 164),
                                });
                              }
                        }
                        className={`font-bold leading-none select-none rounded transition-colors ${
                          ch.review ? "outline outline-2 outline-dashed outline-amber-500 dark:outline-amber-400 " : ""
                        }${
                          readOnly
                            ? "px-0.5 cursor-default"
                            : // Generous hit-target. Word lines: chord is absolutely
                              // positioned, so -mx cancels the horizontal padding's
                              // shift to keep the glyph visually put (easier leftward
                              // re-grab). Chord-only lines: chords are inline, so no
                              // negative margin (would collapse/overlap neighbours).
                              // Word lines: inline-block, because touch-action
                              // does NOT apply to plain inline boxes in Chrome /
                              // Samsung Internet (iOS Safari applies it anyway), so
                              // on Android the chord's touch-action:none was ignored
                              // and the browser claimed the drag as a scroll
                              // (pointercancel). -my = padding keeps layout identical.
                              // Chord-only lines are flex items — already block-level
                              // (touch-action applies), so their classes are unchanged.
                              (hasWords
                                ? (webkitTouch ? "px-3 py-2.5 -mx-3 " : "inline-block px-3 py-2.5 -mx-3 -my-2.5 ")
                                : "px-2.5 py-2 ") +
                              (draggingId === ch.id
                                // Dim the original in place while its ghost rides the pointer.
                                ? "cursor-grabbing opacity-30"
                                : "cursor-grab hover:bg-[#f3f0ff] dark:hover:bg-[#2a2440]/60 data-[pressed]:bg-[#efe9fe] data-[pressed]:shadow-md data-[pressed]:shadow-violet-500/20 data-[pressed]:ring-2 data-[pressed]:ring-[#9d8bff] dark:data-[pressed]:bg-[#2a2440]")
                        }`}
                        style={{
                          // A review mark hugs the glyph: in edit view the span carries a big
                          // invisible hit-target padding, so pull the outline in by it.
                          ...(ch.review ? { outlineOffset: readOnly ? "1px" : hasWords ? "-8px" : "-6px" } : {}),
                          fontSize: chordFontSize,
                          color: chordColor,
                          touchAction: readOnly ? "auto" : "none",
                          // No iOS "copy / look up" callout or text selection
                          // on long-press — the long-press opens our menu.
                          WebkitTouchCallout: readOnly ? undefined : "none",
                          WebkitUserSelect: readOnly ? undefined : "none",
                          fontVariantEmoji: "text",
                          // Follow the chart font picker (prefs.chartFont). Chords are
                          // placed by measured text (ChordLead), so every face aligns.
                          fontFamily: lyricFontFamily,
                        }}
                      >
                        {displayChord(ch.chord)}
                      </span>
                    );

                    return (
                      <div
                        key={line.id}
                        data-line-id={line.id}
                        className="group/line flex items-start gap-1"
                        style={{ marginTop: lineTopGap, ...lineInColumnStyle }}
                        onClick={readOnly ? undefined : () => setActiveLine(line.id)}
                      >
                        <div className="flex-1 min-w-0" data-fit-line>
                        {/* Chord + lyric block and its delete × on one row, so the ×
                            centres on the lyric itself (not on the tool row below). */}
                        <div className="flex items-center gap-1">
                        <div className="flex-1 min-w-0">
                        {editingLine === line.id && !readOnly ? (
                          <input
                            autoFocus
                            defaultValue={line.lyric}
                            onFocus={(e) => e.target.select()}
                            onKeyDown={(e) => {
                              if (e.key === "Enter")
                                commitLine(line.id, (e.target as HTMLInputElement).value);
                              else if (e.key === "Escape") setEditingLine(null);
                              // Backspace/Delete on a truly empty line (no text typed,
                              // no chords) removes the line — a discoverable way to
                              // delete the orphan "+ chord / Tap to add lyrics" line.
                              else if (
                                (e.key === "Backspace" || e.key === "Delete") &&
                                (e.target as HTMLInputElement).value === "" &&
                                line.chords.every((ch) => ch.chord.trim() === "")
                              ) {
                                e.preventDefault();
                                deleteEmptyLineOrSection(section.id, line.id);
                              }
                            }}
                            onBlur={(e) => commitLine(line.id, e.target.value)}
                            className="bg-slate-50 dark:bg-slate-800/60 outline-none rounded px-1 py-0.5 ring-2 ring-[#735fee] w-full"
                            spellCheck={false}
                            style={{ fontSize: lyricFontSize, fontFamily: lyricFontFamily, lineHeight }}
                          />
                        ) : (
                          <>
                            <div
                              className="flex flex-wrap items-end"
                              style={{
                                // NOT a uniform columnGap. Every word unit is a
                                // flex child, and since each CJK character is
                                // its own unit, a blanket gap inserted 0.4em
                                // between EVERY Chinese character — which is why
                                // view mode looked stretched next to edit mode's
                                // plain <input>. The gap now comes from each
                                // unit's own marginRight, applied only where the
                                // lyric actually had whitespace. Latin is
                                // unchanged (its words are space-separated).
                                columnGap: 0,
                                rowGap: "0.05em",
                                fontSize: lyricFontSize,
                                fontFamily: lyricFontFamily,
                                lineHeight: lineTextLeading,
                              }}
                            >
                              {units.map((u) => {
                                const addingHere =
                                  addingChord?.lineId === line.id &&
                                  addingChord.wordIndex === u.dragIndex;
                                // Multi-chord words: spread the labels so they
                                // never overlap (single-chord words keep their
                                // exact offset). Imported charts often collapse
                                // several chords onto one word.
                                const chordCols =
                                  hasWords && u.chords.length > 1
                                    ? chordColumnsForUnit(
                                        u.chords,
                                        tokens[u.dragIndex]?.start ?? 0,
                                        (ch) => displayChord(ch.chord).length,
                                      )
                                    : null;
                                return (
                                  <div
                                    key={u.key}
                                    data-wu-line={line.id}
                                    data-wu-index={u.dragIndex}
                                    className="inline-flex flex-col items-start"
                                    style={u.gapAfter ? { marginRight: "0.4em" } : undefined}
                                  >
                                    {showChords && (hasWords ? (
                                      // Word line: each chord sits after a ChordLead —
                                      // an invisible copy of the word up to its column —
                                      // so its x is the measured width of that text (any
                                      // face), spreading across the word and past its end
                                      // into the trailing space. offsetWithinWord is the
                                      // measured inverse, so a dragged chord lands and
                                      // stays where it's dropped.
                                      <span
                                        // Tapping the EMPTY space above a word adds a
                                        // chord there, anchored to the word and to the
                                        // horizontal spot tapped (same maths as a drag).
                                        // Only the bare slot reacts — never a chord or
                                        // an open chord input inside it.
                                        onClick={
                                          readOnly || !u.tappable
                                            ? undefined
                                            : (e) => {
                                                if (e.target !== e.currentTarget) return;
                                                const wordEl = e.currentTarget.parentElement?.querySelector<HTMLElement>("[data-word-text]");
                                                startAddChord(line.id, u.dragIndex, wordEl ? offsetWithinWord(e.clientX, wordEl, u.text.length) : 0);
                                              }
                                        }
                                        title={readOnly || !u.tappable ? undefined : "Tap to add a chord here"}
                                        className={"relative block leading-none" + (readOnly || !u.tappable ? "" : " cursor-pointer")}
                                        style={{ minHeight: lineChordSlot, width: "100%" }}
                                      >
                                        {/* Positioning box exactly as wide as the WORD (an invisible
                                            copy of it sets the width), so "offset ÷ word length" keeps
                                            measuring against the word even though the slot itself is
                                            widened below to make room for the chords. Pointer-
                                            transparent so a tap on the empty slot still adds a chord. */}
                                        <span className="absolute left-0 bottom-0 pointer-events-none" data-chord-anchor>
                                        <span aria-hidden="true" className="block h-0 overflow-hidden invisible whitespace-pre">{u.text}</span>
                                        {u.chords.map((ch, idx) => (
                                          <span
                                            key={ch.id}
                                            className="absolute bottom-0 left-0 whitespace-nowrap pointer-events-none"
                                          >
                                            <ChordLead text={u.text} cols={chordCols ?? [ch.offset ?? 0]} idx={chordCols ? idx : 0} labels={u.chords.map((c) => displayChord(c.chord))} labelStyle={{ fontSize: chordFontSize, fontFamily: lyricFontFamily }} />
                                            <span className="pointer-events-auto">
                                            {editingChord === ch.id && !readOnly ? (
                                              <ChordInput
                                                defaultValue={displayChord(ch.chord)}
                                                fontSize={chordFontSize}
                                                onCommit={(v) => commitChord(line.id, ch.id, soundingChord(v))}
                                                hint={ch.review ? `Read as ${ch.review.read}` : undefined}
                                                onCancel={() => setEditingChord(null)}
                                              />
                                            ) : (
                                              renderChordSpan(ch)
                                            )}
                                            </span>
                                          </span>
                                        ))}
                                        {addingHere && (
                                          <span
                                            className="absolute bottom-0 left-0 whitespace-nowrap pointer-events-none"
                                          >
                                            <ChordLead text={u.text} cols={[addingChord?.offset ?? 0]} idx={0} />
                                            <span className="pointer-events-auto">
                                            <ChordInput
                                              fontSize={chordFontSize}
                                              onCommit={(v) => commitAddChord(line.id, u.dragIndex, addingChord?.offset ?? 0, soundingChord(v))}
                                              onCancel={() => setAddingChord(null)}
                                            />
                                            </span>
                                          </span>
                                        )}
                                        </span>
                                        {/* Room for the chords: an invisible, zero-height copy of
                                            "the word up to each chord + the chord name". It widens
                                            the word's box to cover every chord, so a chord wider
                                            than its word pushes the next word right (no chord-on-
                                            chord overlap) and a chord at the end of a row wraps
                                            WITH its word instead of hanging past the column edge.
                                            Same characters as the lyric (and the same measured lead
                                            as the chord), so it holds in every face. */}
                                        {u.chords.map((ch, idx) => {
                                          const col = chordCols ? chordCols[idx] : ch.offset ?? 0;
                                          const prefix = col <= u.text.length ? u.text.slice(0, col) : u.text + "\u00a0".repeat(col - u.text.length);
                                          return (
                                            <span key={`room-${ch.id}`} aria-hidden="true" data-chord-room
                                              className="block h-0 overflow-hidden invisible whitespace-pre pointer-events-none select-none">
                                              {chordCols
                                                // Same measured lead as the chord itself (ChordLead) —
                                                // equals prefix in monospace.
                                                ? leadChain(u.text, chordCols, idx, u.chords.map((c) => displayChord(c.chord)), { fontSize: chordFontSize, fontFamily: lyricFontFamily })
                                                : prefix}
                                              <span className="font-bold px-0.5" style={{ fontSize: chordFontSize, fontFamily: lyricFontFamily }}>{displayChord(ch.chord)}</span>
                                            </span>
                                          );
                                        })}

                                      </span>
                                    ) : (
                                      // Chord-only line: each chord is its own
                                      // pseudo-word unit, laid out inline (unchanged).
                                      <span
                                        className="flex items-end gap-1 leading-none"
                                        style={{ minHeight: chordSlotHeight }}
                                      >
                                        {u.chords.map((ch) =>
                                          editingChord === ch.id && !readOnly ? (
                                            <ChordInput
                                              key={ch.id}
                                              defaultValue={displayChord(ch.chord)}
                                              fontSize={chordFontSize}
                                              onCommit={(v) => commitChord(line.id, ch.id, soundingChord(v))}
                                              hint={ch.review ? `Read as ${ch.review.read}` : undefined}
                                              onCancel={() => setEditingChord(null)}
                                            />
                                          ) : (
                                            renderChordSpan(ch)
                                          ),
                                        )}
                                        {addingHere && (
                                          <ChordInput
                                            fontSize={chordFontSize}
                                            onCommit={(v) => commitAddChord(line.id, u.dragIndex, addingChord?.offset ?? 0, soundingChord(v))}
                                            onCancel={() => setAddingChord(null)}
                                          />
                                        )}
                                      </span>
                                    ))}
                                    <span
                                      data-word-text="1"
                                      data-word-id={`${line.id}:${u.dragIndex}`}
                                      onClick={
                                        readOnly || !showChords || !u.tappable
                                          ? undefined
                                          : (e) => startAddChord(line.id, u.dragIndex, offsetWithinWord(e.clientX, e.currentTarget as HTMLElement, u.text.length))
                                      }
                                      title={
                                        readOnly || !showChords || !u.tappable
                                          ? undefined
                                          : "Tap to add a chord above this word"
                                      }
                                      className={
                                        "rounded leading-tight " +
                                        (readOnly || !showChords || !u.tappable
                                          ? ""
                                          : "cursor-pointer hover:bg-[#f3f0ff]/70 dark:hover:bg-[#2a2440]/40")
                                      }
                                      style={{ ...(u.tappable ? {} : { minWidth: "1ch" }), lineHeight: lineTextLeading }}
                                    >
                                      {u.text}
                                    </span>
                                  </div>
                                );
                              })}
                              {/* chord-only lines get a trailing "+ chord" slot
                                  to append chords (also a drag target). */}
                              {chordOnly && !readOnly && showChords && (
                                <div
                                  data-wu-line={line.id}
                                  data-wu-index={addSlotIndex}
                                  className="inline-flex flex-col items-start"
                                >
                                  <span
                                    className="flex items-end gap-1 leading-none"
                                    style={{ minHeight: chordSlotHeight }}
                                  >
                                    {addingChord?.lineId === line.id &&
                                    addingChord.wordIndex === addSlotIndex ? (
                                      <ChordInput
                                        fontSize={chordFontSize}
                                        onCommit={(v) => commitAddChord(line.id, addSlotIndex, 0, v)}
                                        onCancel={() => setAddingChord(null)}
                                      />
                                    ) : (
                                      <button data-tap-expand
                                        type="button"
                                        onClick={() => startAddChord(line.id, addSlotIndex)}
                                        className="font-semibold text-[#6350ef] hover:text-[#6350ef] dark:hover:text-[#c9bdfb] rounded px-1 hover:bg-[#f3f0ff] dark:hover:bg-[#2a2440]/60 transition-colors"
                                        style={{ fontSize: chordFontSize }}
                                        title="Add a chord"
                                      >
                                        + chord
                                      </button>
                                    )}
                                  </span>
                                  <span style={{ minWidth: "1ch" }}> </span>
                                </div>
                              )}
                            </div>
                            {!readOnly && !line.lyric && (
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingChord(null);
                                  setAddingChord(null);
                                  setEditingLine(line.id);
                                }}
                                className="text-left text-slate-500 dark:text-slate-500 hover:text-[#735fee] transition-colors print:hidden"
                                style={{ fontSize: lyricFontSize, fontFamily: lyricFontFamily, lineHeight }}
                              >
                                {isFirstLine
                                  ? "Start typing your lyrics here…"
                                  : "Tap to add lyrics"}
                              </button>
                            )}
                          </>
                        )}
                        </div>
                        {!readOnly && (
                          <button
                            type="button"
                            onClick={() => deleteEmptyLineOrSection(section.id, line.id)}
                            title="Delete line"
                            aria-label="Delete line"
                            // Shown only for the line being worked on (tapped / focused; desktop
                            // also on hover). Its slot is always reserved, so the
                            // lyrics never reflow when it appears.
                            className={"shrink-0 self-center w-7 h-7 rounded-md flex items-center justify-center text-slate-400 dark:text-slate-500 hover:text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-opacity focus-visible:opacity-100 focus-visible:pointer-events-auto print:hidden " + (activeLine === line.id
                              ? "opacity-100"
                              : "opacity-0 pointer-events-none sm:group-hover/line:opacity-100 sm:group-hover/line:pointer-events-auto")}
                          >
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                          </button>
                        )}
                        </div>
                        {!readOnly && (
                          <div
                            className={
                              "-ml-1 mt-1 items-center gap-0.5 print:hidden " +
                              (activeLine === line.id || sectionPickerLine === line.id
                                ? "flex"
                                : "hidden sm:group-hover/line:flex")
                            }
                          >
                            <LineToolButton
                              label="Edit lyrics"
                              onClick={() => {
                                setEditingChord(null);
                                setAddingChord(null);
                                setEditingLine(line.id);
                              }}
                            >
                              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 20h4l10.5 -10.5a2.828 2.828 0 1 0 -4 -4l-10.5 10.5v4" /><path d="M13.5 6.5l4 4" /></svg>
                            </LineToolButton>
                            <LineToolButton
                              label="Insert line"
                              onClick={() => insertLineBelow(section.id, line.id)}
                            >
                              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6h-16a1 1 0 0 0 -1 1v3a1 1 0 0 0 1 1h16a1 1 0 0 0 1 -1v-3a1 1 0 0 0 -1 -1z" /><path d="M12 15l0 4" /><path d="M14 17l-4 0" /></svg>
                            </LineToolButton>
                            <span className="relative inline-flex">
                              <LineToolButton
                                label="Add section"
                                active={sectionPickerLine === line.id}
                                onMouseDown={(e) => e.stopPropagation()}
                                onClick={() => {
                                  setSectionOthersOpen(false);
                                  setSectionPickerLine((cur) => (cur === line.id ? null : line.id));
                                }}
                              >
                                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="4" y="4" width="16" height="16" rx="2" /><path d="M4 12h16" /></svg>
                              </LineToolButton>
                              {sectionPickerLine === line.id && (
                                <div
                                  ref={sectionPickerRef}
                                  onMouseDown={(e) => e.stopPropagation()}
                                  className="absolute z-40 top-full left-0 mt-1 w-48 p-1 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 shadow-xl shadow-slate-900/20"
                                >
                                  <div className="px-2 pt-1 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-500">
                                    Add section
                                  </div>
                                  {COMMON_SECTION_TYPES.map((t) => (
                                    <button
                                      key={t}
                                      type="button"
                                      onClick={() => startSectionAtLine(line.id, t)}
                                      className="w-full text-left px-2 py-1 rounded text-[12px] text-slate-700 dark:text-slate-200 hover:bg-[#f3f0ff] dark:hover:bg-[#2a2440]/60 hover:text-[#6350ef] dark:hover:text-[#c9bdfb] transition-colors"
                                    >
                                      {t}
                                    </button>
                                  ))}
                                  <button
                                    type="button"
                                    onClick={() => setSectionOthersOpen((o) => !o)}
                                    aria-expanded={sectionOthersOpen}
                                    className="w-full flex items-center justify-between px-2 py-1 mt-0.5 rounded text-[12px] font-medium text-slate-500 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-slate-700/60 transition-colors"
                                  >
                                    Others
                                    <svg className={`shrink-0 transition-transform duration-200 ${sectionOthersOpen ? "rotate-180" : ""}`} width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                      <polyline points="6 9 12 15 18 9" />
                                    </svg>
                                  </button>
                                  {sectionOthersOpen && OTHER_SECTION_TYPES.map((t) => (
                                    <button
                                      key={t}
                                      type="button"
                                      onClick={() => startSectionAtLine(line.id, t)}
                                      className="w-full text-left pl-4 pr-2 py-1 rounded text-[12px] text-slate-600 dark:text-slate-300 hover:bg-[#f3f0ff] dark:hover:bg-[#2a2440]/60 hover:text-[#6350ef] dark:hover:text-[#c9bdfb] transition-colors"
                                    >
                                      {t}
                                    </button>
                                  ))}
                                </div>
                              )}
                            </span>
                            <LineToolButton
                              label="Note"
                              onClick={() => bubbles.startDraft(section.id, lIdx)}
                            >
                              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M13 20l7 -7" /><path d="M13 20v-6a1 1 0 0 1 1 -1h6v-7a3 3 0 0 0 -3 -3h-10a3 3 0 0 0 -3 3v14a3 3 0 0 0 3 3h6z" /></svg>
                            </LineToolButton>
                            <LineToolButton
                              label="Delete line"
                              destructive
                              onClick={(e) => {
                                e.stopPropagation();
                                setSectionPickerLine(null);
                                setActiveLine(null);
                                deleteEmptyLineOrSection(section.id, line.id);
                              }}
                            >
                              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 6 5 6 21 6" /><path d="M19 6l-1 14a2 2 0 0 1 -2 2H8a2 2 0 0 1 -2 -2L5 6" /><path d="M10 11v6M14 11v6" /><path d="M8 6V4a2 2 0 0 1 2 -2h4a2 2 0 0 1 2 2v2" /></svg>
                            </LineToolButton>
                            <LineToolButton
                              label="Close"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSectionPickerLine(null);
                                setActiveLine(null);
                              }}
                            >
                              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M18 6l-12 12" /><path d="M6 6l12 12" /></svg>
                            </LineToolButton>
                          </div>
                        )}
                        <LineBubbles sectionId={section.id} lineIndex={lIdx} api={bubbles} readOnly={readOnly} hideTrigger />
                        </div>
                      </div>
                    );
                  })}

                  {!readOnly && block.last && (
                    <button
                      type="button"
                      onClick={() => addLineToSection(section.id)}
                      className="text-xs text-slate-500 dark:text-slate-400 hover:text-[#6350ef] dark:hover:text-[#b3a3ff] transition-colors flex items-center gap-1 mt-2 print:hidden"
                    >
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                        <line x1="12" y1="5" x2="12" y2="19" />
                        <line x1="5" y1="12" x2="19" y2="12" />
                      </svg>
                      Add line
                    </button>
                  )}
                </div>
              </section>
              {clipboard && !readOnly && block.last && (
                <PasteHint
                  label={clipboard.label}
                  onClick={() => pasteSection(section.id, "below")}
                />
              )}
              </Fragment>
            );
          })}
        </div>

        {!readOnly && (
          <button
            type="button"
            onClick={addSection}
            className="mt-8 text-sm font-medium text-slate-600 dark:text-slate-300 hover:text-[#6350ef] dark:hover:text-[#b3a3ff] transition-colors flex items-center gap-1.5 border-2 border-dashed border-slate-200 dark:border-slate-800 hover:border-[#9d8bff] dark:hover:border-[#6350ef] rounded-xl px-4 py-2.5 w-full justify-center print:hidden"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <line x1="12" y1="5" x2="12" y2="19" />
              <line x1="5" y1="12" x2="19" y2="12" />
            </svg>
            Add section
          </button>
        )}
      </div>

      {/* Feature 3 — chord progression info card, shown after AI generation. */}
      {!presenting && progressionInfo && (
        <div className="mt-6 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 px-4 py-3 print:hidden">
          <div className="flex items-center justify-between gap-3 mb-2">
            <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-500">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-[#735fee]"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>
              Chord progression
            </div>
            <button type="button" onClick={() => setProgressionInfo(null)} aria-label="Dismiss"
              className="text-slate-500 hover:text-slate-600 dark:hover:text-slate-300 text-sm leading-none">×</button>
          </div>
          <div className="flex items-baseline gap-2 flex-wrap">
            <span className="text-lg font-bold tracking-tight text-slate-800 dark:text-slate-100">{progressionInfo.progression}</span>
            {progressionInfo.name && (
              <span className="text-sm text-slate-500 dark:text-slate-400">· {progressionInfo.name}</span>
            )}
          </div>
          <div className="flex items-center gap-1.5 flex-wrap mt-2.5">
            <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-[#f3f0ff] dark:bg-[#2a2440]/50 text-[#6350ef] dark:text-[#c9bdfb] border border-[#efe9fe] dark:border-[#2f2852]">Key of {progressionInfo.key}</span>
            <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700">{progressionInfo.style}</span>
            <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 capitalize">{progressionInfo.complexity}</span>
          </div>
        </div>
      )}

      {/* References moved to the header 🔗 button + popover (above). */}

      <div className={"mt-5 text-xs text-slate-500 dark:text-slate-400 px-1 leading-relaxed space-y-1 print:hidden" + (presenting ? " hidden" : "")}>
        {readOnly ? (
          <p>
            Read-only{" "}
            <span className="font-semibold text-slate-700 dark:text-slate-300">
              performance
            </span>{" "}
            view — chords and lyrics only. Tap the{" "}
            <span className="font-semibold text-slate-700 dark:text-slate-300">
              pencil
            </span>{" "}
            button to edit.
          </p>
        ) : (
          <p>
            <span className="font-semibold text-slate-700 dark:text-slate-300">Tap</span> a chord to edit ·{" "}
            <span className="font-semibold text-slate-700 dark:text-slate-300">Tap</span> a word to add a chord ·{" "}
            <span className="font-semibold text-slate-700 dark:text-slate-300">Drag</span> a chord to move it ·{" "}
            <span className="font-semibold text-slate-700 dark:text-slate-300">Long-press</span> a chord for more
          </p>
        )}
      </div>

      {contextMenu && !readOnly && (
        // Long-press / right-click chord menu. Safe on touch: rows are ≥ 44px
        // tall on coarse pointers, and .tap-vert keeps each row's touch area to
        // its own row (vertical-only growth, which a 44px row doesn't need) —
        // no row can take another's taps. Delete is last, set apart by a
        // divider, in soft pink; it can be undone from the toast.
        <div
          ref={contextMenuRef}
          role="menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onMouseDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
          className="tap-vert fixed z-50 min-w-[160px] py-1 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 shadow-xl shadow-slate-900/20"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setEditingChord(contextMenu.chordId);
              setContextMenu(null);
            }}
            className={CHORD_MENU_ROW + " text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700"}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 20h9" />
              <path d="M16.5 3.5a2.121 2.121 0 1 1 3 3L7 19l-4 1 1-4z" />
            </svg>
            Edit
          </button>
          {contextMenu.full && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const line = song.sections.flatMap((sec) => sec.lines).find((l) => l.chords.some((c) => c.id === contextMenu.chordId));
                if (line) duplicateChord(line.id, contextMenu.chordId);
                setContextMenu(null);
              }}
              className={CHORD_MENU_ROW + " text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700"}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="9" y="9" width="13" height="13" rx="2" />
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
              </svg>
              Duplicate
            </button>
          )}
          <div role="separator" className="my-1.5 border-t border-slate-200 dark:border-slate-700" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              deleteChord(contextMenu.chordId);
              setContextMenu(null);
            }}
            className={CHORD_MENU_ROW + " text-[#d06a86] dark:text-rose-300 hover:bg-[#fbeef2] dark:hover:bg-rose-950/40"}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="3 6 5 6 21 6" />
              <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
              <path d="M10 11v6M14 11v6" />
              <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
            </svg>
            Delete
          </button>
        </div>
      )}

      <div data-coach="quick-actions" className={"fixed z-30 flex-col gap-2 print:hidden " + (presenting
          // Presenting: bottom-right on the bottom bar's row (never over the
          // chart).
          ? "flex right-[calc(env(safe-area-inset-right,0px)+0.6rem)] bottom-[calc(env(safe-area-inset-bottom,0px)+0.6rem+3px)]"
          : "right-4 bottom-[calc(6rem+env(safe-area-inset-bottom,0px))] md:bottom-8 hidden sm:flex")}>
        {/* (The ⚙ Quick Actions gear that used to sit here was removed: the
            header carries the gear in every mode — the Key line in edit / read
            view, the top bar in fullscreen.) */}
        {/* Auto-scroll has nothing to drive in fit mode — hide it there. */}
        {!fitMode && (
          <button type="button" onClick={() => setAutoScrolling(o => !o)} title={autoScrolling ? "Pause" : "Auto-scroll"}
            // While presenting the bar's Auto-scroll is the one control.
            className={"w-11 h-11 rounded-full shadow-lg border items-center justify-center transition-colors " + (presenting ? "hidden " : "flex ") + (autoScrolling ? "bg-[#efe9fe] text-[#6350ef] border-[#e0d6fb] dark:bg-[#2a2440] dark:text-[#b3a3ff] dark:border-[#3a3358]" : "bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-[#f3f0ff] dark:hover:bg-slate-700")}>
            {autoScrolling
              ? <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>
              : <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"/></svg>}
          </button>
        )}
        {/* Zoom circles: hidden while presenting — the presenter bar's A−/A+
            is the text-size control there (pinch still zooms the view). */}
        {!presenting && (
          <>
        <button type="button" onClick={() => adjustZoom(1)} title="Larger text" disabled={!canLarger}
          className="w-11 h-11 rounded-full shadow-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 enabled:hover:bg-[#f3f0ff] dark:enabled:hover:bg-slate-700 disabled:opacity-40 flex items-center justify-center transition-colors">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><circle cx="11" cy="11" r="7"/><line x1="11" y1="8" x2="11" y2="14"/><line x1="8" y1="11" x2="14" y2="11"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
        </button>
        <button type="button" onClick={() => adjustZoom(-1)} title="Smaller text" disabled={!canSmaller}
          className="w-11 h-11 rounded-full shadow-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 enabled:hover:bg-[#f3f0ff] dark:enabled:hover:bg-slate-700 disabled:opacity-40 flex items-center justify-center transition-colors">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><circle cx="11" cy="11" r="7"/><line x1="8" y1="11" x2="14" y2="11"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
        </button>
          </>
        )}
      </div>

      {/* Chord drag: live caret on the landing word + a ghost under the pointer. */}
      {webkitTouch ? (
        <>
          {/* WebKit/iOS — pre-fix overlay, positions from state. */}
          {dragCaret && (
            <div
              aria-hidden
              className="fixed z-40 pointer-events-none rounded bg-[#9d8bff]/25 ring-1 ring-[#9d8bff]/60 print:hidden"
              style={{ left: dragCaret.x, top: dragCaret.y, width: dragCaret.w, height: dragCaret.h }}
            />
          )}
          {dragGhost && (
            <div
              aria-hidden
              className="fixed z-50 pointer-events-none font-bold px-1 rounded-md bg-[#735fee] text-white shadow-lg shadow-violet-500/20 whitespace-nowrap print:hidden"
              style={{ left: dragGhost.x, top: dragGhost.y, fontSize: chordFontSize, fontFamily: lyricFontFamily, transform: "translate(-50%, -130%)" }}
            >
              {dragGhost.text}
            </div>
          )}
        </>
      ) : (
      <>
      {/* Blink — positions are written by the drag handler via ghostRef/caretRef;
          the caret stays hidden until the first landing preview is computed. */}
      {dragGhost && (
        <div
          ref={caretRef}
          aria-hidden
          className="fixed z-40 pointer-events-none rounded bg-[#9d8bff]/25 ring-1 ring-[#9d8bff]/60 print:hidden"
          style={{ display: "none" }}
        />
      )}
      {dragGhost && (
        <div
          ref={ghostRef}
          aria-hidden
          className="fixed z-50 pointer-events-none font-bold px-1 rounded-md bg-[#735fee] text-white shadow-lg shadow-violet-500/20 whitespace-nowrap print:hidden"
          style={{ left: dragGhost.x, top: dragGhost.y, fontSize: chordFontSize, fontFamily: lyricFontFamily, transform: "translate(-50%, -130%)" }}
        >
          {dragGhost.text}
        </div>
      )}
      </>
      )}

      {quickActionsOpen && (
        <QuickActionsPanel
          song={song}
          settings={settings}
          zoomOffset={fitMode ? fitStep : zoomOffset}
          zoomMin={fitMode ? FONT_MIN_PX - MIN_PAGE_FONT : zoomMin}
          zoomMax={fitMode ? FONT_MAX_PX - MIN_PAGE_FONT : zoomMax}
          effectiveFontSize={fitMode ? Math.round(fitFont) : lyricCeiling}
          chartFont={prefs.chartFont}
          onChartFontChange={handleChartFontChange}
          autoScrolling={autoScrolling}
          scrollSpeed={scrollSpeed}
          readOnly={readOnly}
          playLayout={playLayout}
          onPlayLayoutChange={changePlayLayout}
          onTranspose={keyChange}
          onCapoChange={capoChange}
          viewKey={viewOn ? effKey : undefined}
          viewCapo={viewOn ? effCapo : undefined}
          onResetView={viewTxChanged ? resetViewTx : undefined}
          onSettingsChange={onSettingsChange}
          // Fit: the ⚙ stepper drives the same minimum as A−/A+ (Auto-fit stays
          // on); Reset → 0 steps. Scroll: absolute offset as before.
          onZoomChange={(z) => { setOnePage(false); if (!fitMode) setZoomOffset(z); else if (z === 0) setZoomOffset(0); else adjustZoom(z > fitStep ? 1 : -1); }}
          fitAuto={fitAuto}
          onFitAutoChange={setFitAuto}
          columns={columnPref}
          columnsShowing={fitMode && !columnsPinned ? fitColumns : (viewMode === "split-3" ? 3 : viewMode === "split-2" ? 2 : 1)}
          columnsOrientation={orientation}
          allowThreeColumns={!narrowScreen}
          onColumnsChange={(c) => switchView(c === "auto" ? "auto" : viewModeFor(c))}
          onScrollSpeedChange={setScrollSpeed}
          onToggleAutoScroll={() => setAutoScrolling(o => !o)}
          onClose={() => setQuickActionsOpen(false)}
          // Former ⋯ More / 🔗 entries — the same handlers as before.
          tempoLabel={song.bpm != null ? `${song.bpm} BPM` : "Tempo"}
          onOpenTempo={() => { setQuickActionsOpen(false); setTempoPanelOpen(true); setKeyPickerOpen(false); setCapoPickerOpen(false); }}
          references={(songLinks.length > 0 || canEdit) ? (
            <SongReferences
              variant="popover"
              songId={song.id}
              links={songLinks}
              canEdit={canEdit}
              online={online}
              onAdd={onAddLink}
              onUpdate={onUpdateLink}
              onDelete={onDeleteLink}
              onReorder={onReorderLinks}
              showToast={showToast}
            />
          ) : undefined}
          referencesCount={songLinks.length}
          onePage={onePage}
          onOnePageToggle={() => setOnePage((v) => !v)}
          onSectionStyles={() => { setQuickActionsOpen(false); setStylesPanelOpen(true); }}
          onExport={() => { setQuickActionsOpen(false); onExport(); }}
          onPrint={() => { setQuickActionsOpen(false); setPreviewOpen(true); }}
          onDeleteSong={canEdit ? () => { setQuickActionsOpen(false); setConfirmDeleteOpen(true); } : undefined}
          // Markup / draw is always a visible button on the Performance bar now,
          // so the ⚙ Tools entry (only ever shown in Performance) is not passed.
          onToggleMarkup={undefined}
          markupOn={markupMode}
          markupDisabled={!online && !markupMode}
        />
      )}

      {/* Show-once new-user tips — anchored speech bubbles pointing at their
          target; one at a time, in context, non-blocking. */}
      {!readOnly && activeTip === "chord" && (
        <Coachmark
          anchor={CHORD_TIP_ANCHORS}
          prefer="below"
          text="Tip: tap any word to add a chord above it."
          onDismiss={() => dismissTip("chord")}
        />
      )}
      {!readOnly && activeTip === "line-toolbar" && (
        <Coachmark
          anchor="[data-fit-line]"
          prefer="below"
          text="Tip: tap a line to reveal its tools (add chord, section, delete)."
          onDismiss={() => dismissTip("line-toolbar")}
        />
      )}
      {readOnly && activeTip === "performance" && (
        <Coachmark
          anchor='[data-coach="quick-actions"]'
          prefer="above"
          text="Tip: fit-to-screen layout, zoom, and auto-scroll live in the controls here."
          onDismiss={() => dismissTip("performance")}
        />
      )}

      {previewOpen && (
        <PrintPreviewModal
          song={song}
          settings={settings}
          sectionStyles={sectionStyles}
          viewMode={viewMode}
          onSettingsChange={onSettingsChange}
          onPrint={onPrint}
          onClose={() => setPreviewOpen(false)}
        />
      )}

      {confirmDeleteOpen && (
        <ConfirmDialog
          title="Delete song?"
          message={`Delete song "${song.title.trim() || "Untitled Song"}"? This can't be undone.`}
          confirmLabel="Delete song"
          onCancel={() => setConfirmDeleteOpen(false)}
          onConfirm={() => { setConfirmDeleteOpen(false); onDelete(); }}
        />
      )}

      {FEATURE_AI_CHORDS && generateOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-end sm:items-center justify-center print:hidden"
          onClick={() => { if (!generating) setGenerateOpen(false); }}>
          <div
            className="w-full sm:max-w-md bg-white dark:bg-slate-900 rounded-t-2xl sm:rounded-2xl border-t sm:border border-slate-200 dark:border-slate-700 shadow-2xl pb-[env(safe-area-inset-bottom)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 pt-4 pb-2">
              <div className="flex items-center gap-2">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-[#735fee]"><path d="M5 3v4M3 5h4M6 17v4M4 19h4M13 3l2.5 6.5L22 12l-6.5 2.5L13 21l-2.5-6.5L4 12l6.5-2.5L13 3z"/></svg>
                <h2 className="text-base font-semibold">Generate Chords</h2>
              </div>
              <button type="button" onClick={() => { if (!generating) setGenerateOpen(false); }} disabled={generating}
                aria-label="Close"
                className="w-8 h-8 rounded-md flex items-center justify-center text-slate-500 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
              </button>
            </div>

            <div className="px-5 pb-5 pt-1 space-y-4">
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-500 mb-1.5">Key</div>
                <div className="grid grid-cols-6 gap-1.5">
                  {KEYS.map((k) => (
                    <button key={k} type="button" onClick={() => setGenKey(k)} disabled={generating}
                      className={"h-9 px-2 rounded-lg text-sm font-semibold transition-all disabled:opacity-50 " + (genKey === k ? "bg-[#735fee] text-white shadow-md shadow-violet-500/20" : "bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300")}>
                      {k}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-500 mb-1.5">Style</div>
                <div className="grid grid-cols-2 gap-1.5">
                  {(["Worship", "Gospel", "Contemporary", "Traditional"] as const).map((s) => (
                    <button key={s} type="button" onClick={() => setGenStyle(s)} disabled={generating}
                      className={"h-10 px-3 rounded-lg text-sm font-medium transition-colors disabled:opacity-50 " + (genStyle === s ? "bg-[#efe9fe] text-[#6350ef] ring-1 ring-inset ring-[#e0d6fb] dark:bg-[#2a2440] dark:text-[#b3a3ff] dark:ring-[#3a3358]" : "bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300")}>
                      {s}
                    </button>
                  ))}
                </div>
              </div>

              {!generatedOnce ? (
                <>
                  <button type="button" onClick={() => generateChords()} disabled={generating}
                    className="w-full h-11 rounded-xl text-sm font-semibold bg-[#735fee] text-white hover:bg-[#6650e6] shadow-sm shadow-violet-500/20 transition-colors flex items-center justify-center gap-2 disabled:opacity-70 disabled:cursor-not-allowed">
                    {generating ? (
                      <>
                        <svg className="animate-spin" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg>
                        Generating…
                      </>
                    ) : (
                      <>
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 3v4M3 5h4M6 17v4M4 19h4M13 3l2.5 6.5L22 12l-6.5 2.5L13 21l-2.5-6.5L4 12l6.5-2.5L13 3z"/></svg>
                        Generate Chords
                      </>
                    )}
                  </button>
                  <p className="text-[11px] text-slate-500 dark:text-slate-500 text-center">
                    Review the generated chords, then Save to keep them.
                  </p>
                </>
              ) : (
                <>
                  {/* Feature 4 — transpose / vocal-range suggestion based on the generated key. */}
                  {(() => {
                    const vk = vocalKeySuggestion(genKey);
                    if (!vk) return null;
                    return (
                      <div className="flex items-start gap-2 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 px-3 py-2">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-[#735fee] mt-0.5 shrink-0"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>
                        <p className="text-[12px] leading-snug text-slate-500 dark:text-slate-400">
                          Typically played in <span className="font-semibold text-slate-700 dark:text-slate-200">{vk.typical}</span>. For male vocalist: <span className="font-semibold text-slate-700 dark:text-slate-200">{vk.male.join(" or ")}</span>. For female: <span className="font-semibold text-slate-700 dark:text-slate-200">{vk.female.join(" or ")}</span>.
                        </p>
                      </div>
                    );
                  })()}

                  {/* Feature 1 — capo suggestion for hard keys. */}
                  {suggestedCapo && (
                    <div className="flex items-start gap-2 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-900 px-3 py-2">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-amber-500 mt-0.5 shrink-0"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>
                      <p className="text-[12px] leading-snug text-amber-700 dark:text-amber-300">
                        <span className="font-semibold">Capo {suggestedCapo.capo} suggested</span> — play in <span className="font-semibold">{suggestedCapo.shape}</span> shapes, sounds in {genKey}.
                      </p>
                    </div>
                  )}

                  {/* Feature 5 — regenerate with a different arrangement complexity to compare. */}
                  <div>
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-500 mb-1.5">Try another style</div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {([
                        { key: "simple" as const, label: "Simple", sub: "3 chords" },
                        { key: "standard" as const, label: "Standard", sub: "balanced" },
                        { key: "complex" as const, label: "Complex", sub: "full" },
                      ]).map((v) => (
                        <button key={v.key} type="button" onClick={() => generateChords(v.key)} disabled={generating}
                          className={"h-12 rounded-lg text-sm font-medium transition-colors disabled:opacity-50 flex flex-col items-center justify-center leading-none gap-0.5 " + (genComplexity === v.key ? "bg-[#efe9fe] text-[#6350ef] ring-1 ring-inset ring-[#e0d6fb] dark:bg-[#2a2440] dark:text-[#b3a3ff] dark:ring-[#3a3358]" : "bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300")}>
                          <span>{v.label}</span>
                          <span className={"text-[10px] " + (genComplexity === v.key ? "text-[#6350ef] dark:text-[#b3a3ff]" : "text-slate-500 dark:text-slate-500")}>{v.sub}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <button type="button" onClick={() => setGenerateOpen(false)} disabled={generating}
                    className="w-full h-11 rounded-xl text-sm font-semibold bg-[#735fee] text-white hover:bg-[#6650e6] shadow-sm shadow-violet-500/20 transition-colors flex items-center justify-center gap-2 disabled:opacity-70 disabled:cursor-not-allowed">
                    {generating ? (
                      <>
                        <svg className="animate-spin" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg>
                        Generating…
                      </>
                    ) : (
                      "Done — review chords"
                    )}
                  </button>
                  <p className="text-[11px] text-slate-500 dark:text-slate-500 text-center">
                    Try a variation, then Save to keep the version you like.
                  </p>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {saveAsCopyOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-end sm:items-center justify-center sm:p-4 print:hidden"
          onClick={() => setSaveAsCopyOpen(false)}>
          <div className="w-full sm:max-w-sm bg-white dark:bg-slate-900 rounded-t-2xl sm:rounded-2xl border-t sm:border border-slate-200 dark:border-slate-700 shadow-2xl pb-[env(safe-area-inset-bottom)] sm:pb-0"
            onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between px-5 pt-4 pb-2">
              <h2 className="text-base font-semibold">Save as</h2>
              <button type="button" onClick={() => setSaveAsCopyOpen(false)} aria-label="Close"
                className="w-8 h-8 rounded-md flex items-center justify-center text-slate-500 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
              </button>
            </div>
            <div className="px-5 pb-5 pt-1 space-y-3">
              <div>
                <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-500 mb-1.5">New song title</label>
                <input
                  autoFocus
                  value={copyTitle}
                  onChange={(e) => setCopyTitle(e.target.value)}
                  onFocus={(e) => e.target.select()}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && copyTitle.trim()) { onSaveAsCopy(copyTitle.trim(), song); setSaveAsCopyOpen(false); }
                    else if (e.key === "Escape") setSaveAsCopyOpen(false);
                  }}
                  className="w-full h-10 px-3 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 outline-none focus:border-[#9d8bff] dark:focus:border-[#6350ef] focus:ring-2 focus:ring-[#735fee]/20 transition-colors text-sm"
                />
              </div>
              <div className="flex items-center justify-end gap-2">
                <button type="button" onClick={() => setSaveAsCopyOpen(false)}
                  className="h-9 px-3 rounded-lg text-sm font-medium bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 transition-colors">
                  Cancel
                </button>
                <button type="button"
                  disabled={!copyTitle.trim()}
                  onClick={() => { onSaveAsCopy(copyTitle.trim(), song); setSaveAsCopyOpen(false); }}
                  className="h-9 px-4 rounded-lg text-sm font-semibold bg-[#735fee] hover:bg-[#6650e6] disabled:bg-slate-200 dark:disabled:bg-slate-700 disabled:text-slate-400 dark:disabled:text-slate-500 disabled:cursor-not-allowed text-white transition-colors shadow-sm shadow-violet-500/20">
                  Save as
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Phone Fit: extra scroll room (sized by the effect) so the page can sit under the header. */}
      {fitPaged && !presenting && <div ref={fitSpacerRef} aria-hidden style={{ height: 0 }} />}
    </div>
  );
}

/* ─── WheelPicker ─────────────────────────────────────────────────────────────
   One iOS-style rolling drum picker used for BOTH capo and tempo. CSS scroll-snap
   (no library): a fixed-height overflow-scroll column, each row snap-aligned to
   centre, with a centre highlight band and mask-faded/scaled neighbours. Touch
   flick and trackpad/mouse-wheel scroll natively; mouse click-drag is handled via
   pointer events; tapping a visible row scrolls+selects it. On settle (debounced
   scroll / drag end / tap) it snaps to the nearest row and calls onChange with
   that row's value — the ONLY output. It never re-centres from the `value` prop
   after mount, so committing can't fight the user's scroll. */
const WHEEL_ITEM_H = 40;               // px per row
const WHEEL_ITEM_H_SM = 30;            // compact roller (Key / Capo / Tempo popovers)
const WHEEL_VISIBLE = 5;               // rows shown (odd → one centred)
// `scrollend` fires exactly when scrolling (momentum + snap) fully settles — the
// reliable "the wheel stopped here" signal. Where unsupported (older iOS/Safari),
// we fall back to a debounced scroll timer.
const HAS_SCROLLEND = typeof window !== "undefined" && "onscrollend" in window;

// size "sm": the compact roller used by the Key / Capo / Tempo popovers —
// same spin, fade, snap and tap-to-select, just smaller rows and text.
function WheelPicker<T extends number | string>({ values, value, onChange, ariaLabel, width = 84, size = "md" }: {
  values: T[];
  value: T;
  onChange: (v: T) => void;
  ariaLabel: string;
  width?: number;
  size?: "md" | "sm";
}) {
  const ITEM_H = size === "sm" ? WHEEL_ITEM_H_SM : WHEEL_ITEM_H;
  const PAD = ITEM_H * ((WHEEL_VISIBLE - 1) / 2);
  const scrollRef = useRef<HTMLDivElement>(null);
  const settleRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const startRef = useRef<{ y: number; top: number; id: number; moved: boolean; mouse: boolean } | null>(null);
  const committedRef = useRef(value);

  const clampIdx = (i: number) => Math.max(0, Math.min(values.length - 1, i));

  // Fade + shrink rows by distance from centre (windowed for the 281-row tempo
  // wheel; off-window rows are hidden by the mask anyway). Direct DOM writes.
  const paint = () => {
    const el = scrollRef.current;
    if (!el) return;
    const frac = el.scrollTop / ITEM_H;
    const kids = el.children;
    const lo = clampIdx(Math.floor(frac) - 3);
    const hi = clampIdx(Math.ceil(frac) + 3);
    for (let i = lo; i <= hi; i++) {
      const row = kids[i] as HTMLElement;
      const dist = Math.abs(i - frac);
      row.style.opacity = String(Math.max(0.15, 1 - dist * 0.32));
      row.style.transform = `scale(${Math.max(0.6, 1 - dist * 0.16)})`;
    }
  };

  // The roll-settle commit: snap to the nearest row and apply that value. This is
  // the ONLY thing needed to select — no click. Guard makes it idempotent.
  const commit = () => {
    const el = scrollRef.current;
    if (!el) return;
    const idx = clampIdx(Math.round(el.scrollTop / ITEM_H));
    const target = idx * ITEM_H;
    if (Math.abs(el.scrollTop - target) > 0.5) el.scrollTop = target;  // hard snap
    const v = values[idx];
    if (v !== committedRef.current) { committedRef.current = v; onChange(v); }
  };
  // Keep a live ref so the (once-attached) scrollend listener always calls the
  // latest closure (fresh onChange).
  const commitRef = useRef(commit);
  commitRef.current = commit;

  // Centre the current value on mount only (never re-centre from prop → no fight).
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = clampIdx(values.indexOf(value)) * ITEM_H;
    committedRef.current = value;
    paint();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Commit when the scroll fully settles (after flick momentum + snap). This is
  // what makes rolling alone apply the value on touch, where the debounced scroll
  // timer can otherwise mis-fire during iOS momentum.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !HAS_SCROLLEND) return;
    const onEnd = () => commitRef.current();
    el.addEventListener("scrollend", onEnd);
    return () => el.removeEventListener("scrollend", onEnd);
  }, []);

  useEffect(() => () => {
    if (settleRef.current != null) clearTimeout(settleRef.current);
    if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
  }, []);

  const scheduleSettle = () => {
    if (settleRef.current != null) window.clearTimeout(settleRef.current);
    settleRef.current = window.setTimeout(commit, 140);
  };
  const onScroll = () => {
    if (rafRef.current == null) rafRef.current = window.requestAnimationFrame(() => { rafRef.current = null; paint(); });
    // With scrollend support, that event drives the commit; otherwise debounce.
    if (!HAS_SCROLLEND) scheduleSettle();
  };

  // Mouse/pen click-drag → scroll (touch uses native scrolling directly).
  const onPointerDown = (e: React.PointerEvent) => {
    const el = scrollRef.current;
    if (!el) return;
    const mouse = e.pointerType !== "touch";
    startRef.current = { y: e.clientY, top: el.scrollTop, id: e.pointerId, moved: false, mouse };
    // Mouse/pen drag-to-scroll needs pointer capture; touch uses native scrolling.
    if (mouse) el.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const s = startRef.current, el = scrollRef.current;
    if (!s || !el) return;
    if (Math.abs(e.clientY - s.y) > 3) s.moved = true;
    if (s.mouse) el.scrollTop = s.top - (e.clientY - s.y);   // touch: native scroll
  };

  // Tap → snap the tapped row to the centre and commit it. The row is derived from
  // the tap's Y (not from a row's own click, which the scale/fade + gaps make
  // unreliable): scale transforms keep each row's CENTRE at its layout position,
  // so round((tapY − containerCentre) / itemH) maps a tap anywhere to the nearest
  // row, then we add the currently-centred index.
  const selectFromTap = (clientY: number) => {
    const el = scrollRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const centerY = rect.top + rect.height / 2;
    const centerIdx = clampIdx(Math.round(el.scrollTop / ITEM_H));
    const idx = clampIdx(centerIdx + Math.round((clientY - centerY) / ITEM_H));
    el.scrollTo({ top: idx * ITEM_H, behavior: "smooth" });
    const v = values[idx];
    if (v !== committedRef.current) { committedRef.current = v; onChange(v); }
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const s = startRef.current, el = scrollRef.current;
    startRef.current = null;
    if (!s) return;
    if (el && s.mouse) { try { el.releasePointerCapture(s.id); } catch { /* already released */ } }
    if (!s.moved) selectFromTap(e.clientY);   // a tap (no drag) → select tapped row
    else if (s.mouse) scheduleSettle();        // mouse drag end → commit on settle
    // touch flick (moved) settles via scrollend / debounce
  };
  // A touch that turns into a native scroll fires pointercancel (never pointerup),
  // so it's correctly NOT treated as a tap — the flick commits via scrollend.
  const onPointerCancel = () => { startRef.current = null; };

  return (
    <div className="relative select-none mx-auto" style={{ height: ITEM_H * WHEEL_VISIBLE, width }} aria-label={ariaLabel}>
      {/* centre selection band (behind the numbers) */}
      <div className="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2 z-0 rounded-lg bg-[#f3f0ff] dark:bg-[#2a2440]/50 border-y border-[#e0d6fb] dark:border-[#3a3358]"
        style={{ height: ITEM_H }} />
      <div
        ref={scrollRef}
        onScroll={onScroll}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        className="relative z-[1] h-full overflow-y-scroll overscroll-contain touch-pan-y cursor-grab active:cursor-grabbing [&::-webkit-scrollbar]:hidden"
        style={{
          scrollbarWidth: "none",
          scrollSnapType: "y mandatory",
          paddingTop: PAD,
          paddingBottom: PAD,
          WebkitOverflowScrolling: "touch",
          WebkitMaskImage: "linear-gradient(to bottom, transparent, #000 32%, #000 68%, transparent)",
          maskImage: "linear-gradient(to bottom, transparent, #000 32%, #000 68%, transparent)",
        }}
      >
        {values.map((v) => (
          <div key={String(v)}
            className="flex items-center justify-center font-bold text-[#6350ef] dark:text-[#c9bdfb] tabular-nums will-change-transform cursor-pointer"
            style={{ height: ITEM_H, scrollSnapAlign: "center", fontSize: size === "sm" ? 17 : 22 }}>
            {v}
          </div>
        ))}
      </div>
    </div>
  );
}

/* ─── Key / Capo / Tempo: stepper + compact roller popover ─────────────────
   RollerPopover — a small card anchored UNDER the tapped value on every screen
   (no bottom sheet / centred modal; the song stays visible). Centred on the
   anchor, then nudged back inside the viewport. Marked data-picker-popover so
   the shared outside-click close ignores taps inside it. */
function RollerPopover({ title, children, anchored = true }: { title?: React.ReactNode; children: React.ReactNode; anchored?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !anchored) return;
    const r = el.getBoundingClientRect();
    const m = 8;
    const shift = r.left < m ? m - r.left : r.right > window.innerWidth - m ? window.innerWidth - m - r.right : 0;
    if (shift) el.style.transform = `translateX(calc(-50% + ${shift}px))`;
  }, [anchored]);
  return (
    <div ref={ref} data-picker-popover data-roller-popover onMouseDown={(e) => e.stopPropagation()}
      style={anchored ? { transform: "translateX(-50%)" } : undefined}
      className={(anchored ? "absolute left-1/2 top-full mt-1.5 z-50 " : "relative ") +
        "w-max rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-xl shadow-slate-900/10 dark:shadow-black/40 p-2"}>
      {title && <div className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider text-center mb-1 whitespace-nowrap">{title}</div>}
      {children}
    </div>
  );
}

/* Stepper — "− value +" in the app's slate pill with purple value. − / + nudge;
   tapping the value opens the roller (children = the popover). */
function Stepper({ label, value, valueText, onDec, onInc, onOpen, open, decLabel, incLabel, decDisabled, incDisabled, compact = false, children }: {
  label: string; value: React.ReactNode; valueText?: string; onDec: () => void; onInc: () => void; onOpen: () => void; open: boolean;
  decLabel: string; incLabel: string; decDisabled?: boolean; incDisabled?: boolean; compact?: boolean; children?: React.ReactNode;
}) {
  const h = compact ? "h-7" : "h-8";
  const btn = (compact ? "w-7" : "w-7 max-sm:w-[26px]") + " h-full shrink-0 flex items-center justify-center rounded-full text-slate-500 dark:text-slate-400 hover:text-[#6350ef] dark:hover:text-[#b3a3ff] active:bg-slate-200/70 dark:active:bg-slate-700/70 transition-colors disabled:opacity-30 disabled:pointer-events-none";
  return (
    <span className="relative inline-flex shrink-0">
      <span role="group" aria-label={label} data-stepper={label.toLowerCase()}
        className={"tap-vert inline-flex items-center rounded-full bg-slate-100 dark:bg-slate-800/80 transition-shadow " + h + (open ? " ring-1 ring-[#c9bdfb] dark:ring-[#4b3f80]" : "")}>
        <button type="button" aria-label={decLabel} onClick={onDec} disabled={decDisabled} className={btn}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true"><line x1="5" y1="12" x2="19" y2="12" /></svg>
        </button>
        <button type="button" onClick={onOpen} aria-haspopup="dialog" aria-expanded={open} data-stepper-value
          aria-label={`${label}: ${valueText ?? (typeof value === "string" || typeof value === "number" ? value : "")} — tap to choose`}
          className={(compact ? "min-w-[1.9rem] px-1" : "min-w-[1.9rem] px-1 max-sm:w-[22px] max-sm:min-w-0 max-sm:px-0") + " h-full rounded-md text-[13px] font-bold tabular-nums whitespace-nowrap text-[#6350ef] dark:text-[#b3a3ff] hover:bg-white/70 dark:hover:bg-slate-700/60 transition-colors"}>
          {value}
        </button>
        <button type="button" aria-label={incLabel} onClick={onInc} disabled={incDisabled} className={btn}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>
        </button>
      </span>
      {children}
    </span>
  );
}

/* ─── TempoPanel ──────────────────────────────────────────────────────────────
   Rolling BPM wheel + play/stop. The metronome uses HTML5 <Audio> click samples
   (NOT Web Audio) — the first .play() fires synchronously in the play tap to
   unlock iOS, then a self-scheduling setTimeout loop plays a click every 60/bpm
   sec, reading the live wheel tempo. Single-device only — no time signature,
   accent, count-in, or sync. Local `tempo` state drives the wheel + click;
   editors also persist to song.bpm (chip + save). Unmounts when the panel closes
   or the editor unmounts; cleanup clears the loop + releases the wake lock, so
   nothing ticks in the background. */
const BPM_MIN = 20;
const BPM_MAX = 300;
const BPM_DEFAULT = 120;
const clampBpm = (n: number) => Math.max(BPM_MIN, Math.min(BPM_MAX, n));
const BPM_VALUES = Array.from({ length: BPM_MAX - BPM_MIN + 1 }, (_, i) => BPM_MIN + i);
const CAPO_VALUES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

// Minimal structural type for the Screen Wake Lock sentinel — avoids depending
// on lib.dom's WakeLock types, which aren't present in all TS configs.
type WakeLockLike = { release: () => Promise<void> };

// A short click as a base64 WAV data-URI — generated in code so no binary asset
// needs committing. ~40ms 1kHz tone with a fast exponential decay. Used as the
// src for HTML5 <Audio> elements: HTMLAudioElement.play() after a user gesture is
// the most reliable way to make sound on mobile web/PWA (no AudioContext, no
// resume timing, no audio graph — which is where the Web Audio silence was).
function makeClickDataUri(): string {
  const sampleRate = 22050;
  const n = Math.floor(sampleRate * 0.04);   // 40ms
  const dataSize = n * 2;                      // 16-bit mono
  const buf = new ArrayBuffer(44 + dataSize);
  const dv = new DataView(buf);
  const wstr = (o: number, s: string) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  wstr(0, "RIFF"); dv.setUint32(4, 36 + dataSize, true); wstr(8, "WAVE");
  wstr(12, "fmt "); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, sampleRate, true); dv.setUint32(28, sampleRate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  wstr(36, "data"); dv.setUint32(40, dataSize, true);
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    const s = Math.sin(2 * Math.PI * 1000 * t) * Math.exp(-t * 55);   // decaying tone
    dv.setInt16(44 + i * 2, Math.max(-1, Math.min(1, s)) * 0x7fff, true);
  }
  const bytes = new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return "data:audio/wav;base64," + btoa(bin);
}
let _clickSrc: string | null = null;
const clickSrc = () => (_clickSrc ??= makeClickDataUri());

export type Metronome = {
  playing: boolean;
  toggle: () => void;
  stop: () => void;
  // Visual beat channel. The beat index lives in a ref and is published through
  // this tiny subscription rather than React state ON PURPOSE: a state update
  // per beat would re-render the whole song view (chart included) twice a
  // second at 120bpm. Only <BeatBar> subscribes, so only <BeatBar> re-renders.
  // -1 = stopped, otherwise 0..beatsPerBar-1 (0 is the downbeat).
  subscribeBeat: (cb: () => void) => () => void;
  getBeat: () => number;
};

// ── Lookahead scheduler constants ("A Tale of Two Clocks") ──────────────────
const LOOKAHEAD_MS = 25;        // how often the scheduler wakes to top up the queue
const SCHEDULE_AHEAD_S = 0.12;  // how far ahead beats are handed to the audio clock
// If the grid falls further behind than this — backgrounded tab, long stall —
// re-anchor instead of firing a burst of catch-up beats at once.
const RESYNC_AFTER_S = 0.25;

// ONE shared AudioContext for the whole app. Browsers cap concurrent contexts
// (~6) and this hook remounts on every song open, so a per-instance context
// would eventually fail to construct. Never closed — just left idle.
let _audioCtx: AudioContext | null = null;
let _clickBuf: AudioBuffer | null = null;
let _audioCtxFailed = false;

function getAudioCtx(): AudioContext | null {
  if (_audioCtx || _audioCtxFailed) return _audioCtx;
  try {
    const AC = window.AudioContext
      ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) { _audioCtxFailed = true; return null; }
    const ctx = new AC();
    // Same 1kHz decaying tone the WAV generator produces, straight into a buffer.
    const sr = ctx.sampleRate;
    const n = Math.floor(sr * 0.04);
    const buf = ctx.createBuffer(1, n, sr);
    const data = buf.getChannelData(0);
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      data[i] = Math.sin(2 * Math.PI * 1000 * t) * Math.exp(-t * 55);
    }
    _audioCtx = ctx;
    _clickBuf = buf;
    return ctx;
  } catch { _audioCtxFailed = true; return null; }
}

/* useMetronome — a Web Audio LOOKAHEAD scheduler, lifted to the SONG-VIEW level
   so it OUTLIVES the tempo popover (which unmounts on close). Playback state and
   the loop live here; opening/closing the panel is pure UI and never touches
   sound. The panel's play button and the corner pill both call the same
   toggle(), so there's one source of truth for isPlaying.

   WHY NOT setTimeout: the previous loop re-armed setTimeout AFTER each tick with
   a fixed delay, so every millisecond of timer overshoot and callback latency
   was baked into the grid permanently. Measured at 120bpm that was ~+1.3ms per
   beat idle and ~+5.9ms per beat under render load — 0.8s and 3.5s of
   accumulated lag across a five-minute song. Useless on stage against a band.

   HOW THIS WORKS:
   • nextBeatTime advances by EXACTLY 60/bpm, absolutely — never "now + interval"
     — so per-beat error cannot accumulate no matter how late a wake-up is.
   • A 25ms lookahead timer queues every beat falling inside the next 120ms.
     Timer jitter stops mattering: it only has to wake often enough to keep the
     queue fed, not to be punctual.
   • Clicks are handed to Web Audio with an exact start time, so the ATTACK is
     sample-accurate — scheduled on the audio hardware clock, immune to
     main-thread jank.
   • The beat bar is reconciled in requestAnimationFrame against those same
     scheduled times, so blocks light ON the beat rather than whenever a JS
     timer happened to fire.

   The master clock is AudioContext.currentTime whenever the context is running,
   so a scheduled beat time IS a context time and src.start(t) takes it verbatim
   — no conversion, no jitter. performance.now() is the fallback clock for when
   the context can't run (a suspended context's currentTime is frozen, which
   would stall the visual bar too, and the bar has to keep working in Silent
   mode). If the context reaches "running" after playback has already started,
   the grid is re-anchored onto it ONCE — a single conversion at the hand-over
   rather than one per beat. (Converting per beat re-samples two independent
   clocks every time and measurably jitters the audio grid: ±3.9ms worst case,
   5.2ms accumulated over 30 beats, when this was first built that way.) */
function useMetronome(bpm: number, silent: boolean, beats: number, timeSignature: string): Metronome {
  const [playing, setPlaying] = useState(false);
  const bpmRef = useRef(bpm);
  const wakeLockRef = useRef<WakeLockLike | null>(null);
  // Live mirror of the Sound/Silent choice, so flipping the toggle mid-play
  // takes effect on the next scheduled beat without restarting the loop.
  const silentRef = useRef(silent);
  const beatRef = useRef(-1);
  const beatsRef = useRef(beats);
  // Time signature drives BOTH the beat duration (via its denominator) and the
  // accent pattern, so it's mirrored in a ref like bpm — changing it mid-play
  // retunes on the next scheduled beat without restarting.
  const tsRef = useRef(timeSignature);
  const beatSubsRef = useRef(new Set<() => void>());

  // Scheduler state.
  const lookaheadRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);
  const nextBeatTimeRef = useRef(0);            // master clock, seconds
  const nextBeatIndexRef = useRef(0);
  const visualQueueRef = useRef<{ beat: number; time: number }[]>([]);
  const liveSourcesRef = useRef<AudioBufferSourceNode[]>([]);
  const pendingPoolRef = useRef<number[]>([]);

  // Fallback <Audio> pool. KEPT ON PURPOSE: Web Audio has previously gone silent
  // on some mobile browsers here, and a silent metronome is a worse failure than
  // an imprecise one. If the context never reaches "running" we still click —
  // on the same drift-free grid, just without sample-accurate attack.
  const poolRef = useRef<HTMLAudioElement[]>([]);
  const poolIdxRef = useRef(0);

  // Which clock the grid is anchored to for THIS run. Chosen at start() and
  // only ever upgraded perf → ctx (once, via the resume handler) so scheduled
  // times never jump between timebases mid-beat.
  const clockRef = useRef<"ctx" | "perf">("perf");
  const perfSec = () => performance.now() / 1000;
  const nowSec = () => (clockRef.current === "ctx" && _audioCtx ? _audioCtx.currentTime : perfSec());

  const emitBeat = () => { beatSubsRef.current.forEach((cb) => cb()); };
  // Stable identities — useSyncExternalStore resubscribes if these change.
  const subscribeBeat = useCallback((cb: () => void) => {
    beatSubsRef.current.add(cb);
    return () => { beatSubsRef.current.delete(cb); };
  }, []);
  const getBeat = useCallback(() => beatRef.current, []);

  // Screen Wake Lock: keep the display awake while playing so the OS doesn't lock
  // the screen and suspend audio. Silent no-op where unsupported.
  const requestWakeLock = async () => {
    try {
      const wl = (navigator as unknown as { wakeLock?: { request: (t: "screen") => Promise<WakeLockLike> } }).wakeLock;
      if (!wl) return;
      wakeLockRef.current = await wl.request("screen");
    } catch { /* unsupported or denied — ignore */ }
  };
  const releaseWakeLock = () => {
    const w = wakeLockRef.current;
    wakeLockRef.current = null;
    if (w) void w.release().catch(() => {});
  };

  const playPoolClick = (accent: 0 | 1 | 2) => {
    const pool = poolRef.current;
    if (!pool.length) return;
    const a = pool[poolIdxRef.current % pool.length];
    poolIdxRef.current++;
    try {
      a.volume = accent === 2 ? 1 : accent === 1 ? 0.78 : 0.55;
      a.playbackRate = accent === 2 ? 1.5 : accent === 1 ? 1.22 : 1;
      a.currentTime = 0;
      void a.play();
    } catch { /* ignore */ }
  };

  // Hand one beat to the audio clock at an exact time.
  // accent: 2 = downbeat, 1 = secondary pulse (compound metre), 0 = plain.
  const scheduleClickAt = (t: number, accent: 0 | 1 | 2) => {
    const ctx = getAudioCtx();
    if (ctx && _clickBuf && ctx.state === "running") {
      // On the ctx clock, t IS a context time — handed to start() verbatim,
      // which is what makes the attack sample-exact. Only the fallback clock
      // needs a conversion (and pays the jitter that comes with it).
      const when = clockRef.current === "ctx"
        ? t
        : ctx.currentTime + Math.max(0, t - perfSec());
      const src = ctx.createBufferSource();
      src.buffer = _clickBuf;
      // Downbeat accent from the SAME sample: louder and pitched up.
      // Downbeat highest and loudest; the compound secondary pulse sits
      // between it and a plain eighth, which is what makes 6/8 read "in 2".
      src.playbackRate.value = accent === 2 ? 1.5 : accent === 1 ? 1.22 : 1;
      const gain = ctx.createGain();
      gain.gain.value = accent === 2 ? 1 : accent === 1 ? 0.78 : 0.55;
      src.connect(gain).connect(ctx.destination);
      src.start(when);
      liveSourcesRef.current.push(src);
      src.onended = () => {
        liveSourcesRef.current = liveSourcesRef.current.filter((x) => x !== src);
      };
      return;
    }
    // Fallback path. A beat due right now is played SYNCHRONOUSLY so the very
    // first click stays inside the user gesture that started playback — iOS
    // refuses audio started outside one.
    const delayMs = (t - nowSec()) * 1000;
    if (delayMs <= 5) { playPoolClick(accent); return; }
    const id = window.setTimeout(() => {
      pendingPoolRef.current = pendingPoolRef.current.filter((x) => x !== id);
      playPoolClick(accent);
    }, delayMs);
    pendingPoolRef.current.push(id);
  };

  const scheduler = () => {
    const now = nowSec();
    // Fell badly behind (hidden tab, long stall): re-anchor rather than
    // machine-gunning every missed beat. Normal operation never reaches this.
    if (nextBeatTimeRef.current < now - RESYNC_AFTER_S) nextBeatTimeRef.current = now;
    let guard = 64;
    while (nextBeatTimeRef.current < now + SCHEDULE_AHEAD_S && guard-- > 0) {
      const t = nextBeatTimeRef.current;
      const beat = nextBeatIndexRef.current;
      if (!silentRef.current) scheduleClickAt(t, accentLevel(beat, tsRef.current));
      visualQueueRef.current.push({ beat, time: t });
      // THE ABSOLUTE ADVANCE — the whole point. bpm is read live so the wheel
      // retunes without restarting; beats likewise for time-signature changes.
      // Constant across every time signature: BPM is clicks per minute, so the
      // signature changes the bar length and the accent, never the beat speed.
      nextBeatTimeRef.current = t + beatDurationSeconds(bpmRef.current);
      nextBeatIndexRef.current = (beat + 1) % beatsRef.current;
    }
  };

  // Reconcile the bar to the SCHEDULED times, not to timer callbacks.
  const drawLoop = () => {
    const now = nowSec();
    const q = visualQueueRef.current;
    let changed = false;
    while (q.length && q[0].time <= now) {
      const e = q.shift()!;
      // Clamp: the signature may have shrunk since this beat was queued.
      beatRef.current = Math.min(e.beat, beatsRef.current - 1);
      changed = true;
    }
    if (changed) emitBeat();
    rafRef.current = requestAnimationFrame(drawLoop);
  };

  const cancelScheduledAudio = () => {
    liveSourcesRef.current.forEach((s) => { try { s.stop(); } catch { /* already ended */ } });
    liveSourcesRef.current = [];
    pendingPoolRef.current.forEach((id) => clearTimeout(id));
    pendingPoolRef.current = [];
  };

  const stop = () => {
    if (lookaheadRef.current != null) { clearInterval(lookaheadRef.current); lookaheadRef.current = null; }
    if (rafRef.current != null) { cancelAnimationFrame(rafRef.current); rafRef.current = null; }
    // Beats are queued up to 120ms ahead — they must not fire after stop.
    cancelScheduledAudio();
    visualQueueRef.current = [];
    beatRef.current = -1;           // clears the bar — stop kills audio AND visual
    emitBeat();
    releaseWakeLock();
    setPlaying(false);
  };

  const start = () => {
    // Create/resume the context INSIDE the user gesture — the only moment iOS
    // will let it start. Done even in Silent mode so a later switch to Sound
    // doesn't need a fresh gesture.
    const ctx = getAudioCtx();
    // Anchor this run's grid to the audio clock if it's already running.
    clockRef.current = ctx && ctx.state === "running" ? "ctx" : "perf";
    if (ctx && ctx.state !== "running") {
      void ctx.resume().then(() => {
        // Context came up after we'd already started (first-ever play, or a
        // policy-suspended context). Hand the grid over to the audio clock with
        // ONE conversion, then it's exact from here on.
        if (ctx.state !== "running" || clockRef.current === "ctx" || lookaheadRef.current == null) return;
        const at = perfSec();
        clockRef.current = "ctx";
        nextBeatTimeRef.current = ctx.currentTime + (nextBeatTimeRef.current - at);
        visualQueueRef.current = visualQueueRef.current.map((e) => ({
          beat: e.beat,
          time: ctx.currentTime + (e.time - at),
        }));
      }).catch(() => {});
    }
    // Unlock the fallback pool in the same gesture, for browsers where the
    // context never reaches "running". In Sound mode element 0 is left alone so
    // it can play the audible downbeat synchronously; in Silent mode it is
    // unlocked muted with the rest so switching to Sound later still works.
    poolRef.current.forEach((a, i) => {
      if (i === 0 && !silentRef.current) return;
      a.muted = true;
      a.play().then(() => { a.pause(); a.currentTime = 0; a.muted = false; }).catch(() => { a.muted = false; });
    });
    poolIdxRef.current = 0;

    beatRef.current = -1;
    visualQueueRef.current = [];
    nextBeatIndexRef.current = 0;
    nextBeatTimeRef.current = nowSec();   // downbeat due immediately
    scheduler();                          // schedule it now, inside the gesture
    lookaheadRef.current = window.setInterval(scheduler, LOOKAHEAD_MS);
    rafRef.current = requestAnimationFrame(drawLoop);
    void requestWakeLock();
    setPlaying(true);
  };
  const toggle = () => { if (playing) stop(); else start(); };

  // Live parameter mirrors — all read inside the scheduler, so changing any of
  // them retunes on the next scheduled beat WITHOUT restarting the loop.
  useEffect(() => { bpmRef.current = bpm; }, [bpm]);
  useEffect(() => {
    silentRef.current = silent;
    // Beats are queued up to 120ms ahead; drop the already-scheduled ones so
    // going Silent is silent immediately rather than a beat later.
    if (silent) cancelScheduledAudio();
    // cancelScheduledAudio is stable for the life of the hook (refs only).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [silent]);
  // Changing the time signature mid-play re-counts the bar on the next beat.
  // Clamp first so a shrink (6/8 → 3/4) can't leave the lit index past the end
  // of the bar for one frame.
  // Mirror the signature so the accent pattern retunes mid-play, exactly like
  // bpm and beats. (This effect was missed once, which silently froze the
  // accent pattern at whatever the signature was on mount.)
  useEffect(() => { tsRef.current = timeSignature; }, [timeSignature]);
  useEffect(() => {
    beatsRef.current = beats;
    if (beatRef.current >= beats) {
      beatRef.current = beats - 1;
      beatSubsRef.current.forEach((cb) => cb());
    }
  }, [beats]);

  // Fallback pool of 3 <Audio> elements (round-robin) so rapid clicks don't cut
  // each other off. Created client-side on mount; the cleanup also tears down
  // the scheduler so a song view unmounting mid-play leaves nothing running.
  useEffect(() => {
    const src = clickSrc();
    poolRef.current = Array.from({ length: 3 }, () => {
      const a = new Audio(src);
      a.volume = 0.7;
      a.preload = "auto";
      return a;
    });
    const pool = poolRef.current;
    const lookahead = lookaheadRef;
    const raf = rafRef;
    const live = liveSourcesRef;
    const pending = pendingPoolRef;
    const wake = wakeLockRef;
    return () => {
      if (lookahead.current != null) { clearInterval(lookahead.current); lookahead.current = null; }
      if (raf.current != null) { cancelAnimationFrame(raf.current); raf.current = null; }
      live.current.forEach((s) => { try { s.stop(); } catch { /* already ended */ } });
      live.current = [];
      pending.current.forEach((id) => clearTimeout(id));
      pending.current = [];
      pool.forEach((a) => { try { a.pause(); } catch { /* ignore */ } });
      poolRef.current = [];
      const w = wake.current; wake.current = null;
      if (w) void w.release().catch(() => {});
    };
  }, []);

  // Re-acquire the wake lock on return to foreground (it auto-releases when hidden).
  useEffect(() => {
    if (!playing) return;
    const onVisible = () => { if (document.visibilityState === "visible") void requestWakeLock(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [playing]);

  return { playing, toggle, stop, subscribeBeat, getBeat };
}

/* BeatBar — the silent visual metronome: one block per beat of the song's time
   signature, lit in sequence. It has NO timer of its own: useMetronome
   reconciles the beat index in requestAnimationFrame against the times the
   clicks were actually scheduled for, and publishes via subscribeBeat, so the
   blocks light on the beat rather than when a JS timer fired. Beat 1 is the
   downbeat and lights amber + ringed so the top of the bar reads at a glance
   from a distance; the rest light indigo. The lit block snaps on and fades out,
   which is what makes the pulse legible on stage. Subscribing here (not in the
   parent) keeps the per-beat re-render scoped to this one small component. */
function BeatBar({ metronome, playing, beats, variant, className }: {
  metronome: Metronome;
  playing: boolean;
  beats: number;              // from the song's time signature (top number)
  variant: "present" | "pill";
  className?: string;
}) {
  const beat = useSyncExternalStore(metronome.subscribeBeat, metronome.getBeat, () => -1);
  const present = variant === "present";
  return (
    <div aria-hidden className={"flex items-stretch " + (present ? "gap-1.5" : "gap-1") + (className ? " " + className : "")}>
      {Array.from({ length: beats }, (_, i) => {
        const lit = playing && beat === i;
        const downbeat = i === 0;
        return (
          <span key={i}
            className={
              "flex-1 rounded-full " +
              (present ? "h-2.5 " : "h-1.5 ") +
              // Snap bright instantly, then ease back down — a fade-in would
              // blur the attack and make the beat hard to lock onto.
              (lit ? "transition-none " : "transition-colors duration-150 ease-out ") +
              (lit
                ? (downbeat
                    ? "bg-amber-400 ring-2 ring-amber-300/70 dark:ring-amber-400/40"
                    : "bg-[#735fee] ring-2 ring-[#9d8bff]/50 dark:ring-[#9d8bff]/30")
                : (downbeat
                    ? "bg-amber-400/20 dark:bg-amber-400/15"
                    : "bg-slate-300/60 dark:bg-slate-700/60"))
            } />
        );
      })}
    </div>
  );
}

/* SoundToggle — Sound (audible click) ⇄ Silent (beat bar only). Flips the
   persisted setting; useMetronome reads it live, so switching mid-play takes
   effect on the next beat without restarting the loop. */
function SoundToggle({ silent, onChange, variant }: {
  silent: boolean;
  onChange: (silent: boolean) => void;
  variant: "present" | "pill";
}) {
  const present = variant === "present";
  return (
    <button type="button"
      onPointerDown={(e) => { e.preventDefault(); e.stopPropagation(); onChange(!silent); }}
      aria-pressed={silent}
      title={silent ? "Silent — visual beat only" : "Sound — audible click"}
      aria-label={silent ? "Metronome is silent, switch to sound" : "Metronome plays sound, switch to silent"}
      className={
        "shrink-0 rounded-full flex items-center justify-center transition-colors print:hidden " +
        (present ? "w-7 h-7 " : "w-6 h-6 ") +
        (silent
          ? "bg-slate-200/80 dark:bg-slate-700/80 text-slate-500 dark:text-slate-400"
          : "bg-[#efe9fe] dark:bg-[#2a2440]/70 text-[#6350ef] dark:text-[#b3a3ff]")
      }>
      {silent
        // muted speaker
        ? <svg width={present ? 15 : 13} height={present ? 15 : 13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/></svg>
        // speaker with waves
        : <svg width={present ? 15 : 13} height={present ? 15 : 13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 5.5a9 9 0 0 1 0 13"/></svg>}
    </button>
  );
}

/* TempoPanel — pure UI. Wheel + play/stop, both driving SHARED state passed in.
   No audio here: sound lives in useMetronome above the popover, so closing the
   panel never stops playback. */
function TempoPanel({ bpm, playing, onBpmChange, onToggle, metronome, silent, onSilentChange, timeSignature, onTimeSignatureChange, anchored = true }: {
  anchored?: boolean;
  bpm: number;
  playing: boolean;
  onBpmChange: (bpm: number) => void;
  onToggle: () => void;
  metronome: Metronome;
  silent: boolean;
  onSilentChange: (silent: boolean) => void;
  timeSignature: string;
  onTimeSignatureChange: (ts: string) => void;
}) {
  return (
    <RollerPopover anchored={anchored}>
      <div className="flex items-center gap-3 px-1">
        {/* Rolling wheel IS the BPM control. Its centred value drives the shared
            tempo; the metronome reads it live. */}
        <div className="text-center">
          <WheelPicker values={BPM_VALUES} value={bpm} onChange={onBpmChange} ariaLabel="Beats per minute" size="sm" width={64} />
          <div className="text-[10px] text-slate-500 uppercase tracking-wider mt-0.5">BPM</div>
        </div>
        <button type="button" aria-pressed={playing}
          onPointerDown={(e) => { e.stopPropagation(); e.preventDefault(); onToggle(); }}
          aria-label={playing ? "Stop metronome" : "Start metronome"}
          className={"w-10 h-10 rounded-full flex items-center justify-center transition-colors shrink-0 " + (playing
            ? SELECTED
            : "bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-[#f3f0ff] dark:hover:bg-[#2a2440]/60 hover:text-[#6350ef]")}>
          {playing
            ? <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>
            : <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>}
        </button>
        <SoundToggle silent={silent} onChange={onSilentChange} variant="present" />
      </div>
      {/* Time signature — sits with tempo because it's the same musical
          decision, and it re-counts the beat bar immediately below. */}
      <div className="flex flex-wrap gap-1 px-1 mt-2.5" role="group" aria-label="Time signature">
        {TIME_SIGNATURES.map((ts) => {
          const active = ts === timeSignature;
          return (
            <button key={ts} type="button" aria-pressed={active}
              onPointerDown={(e) => { e.stopPropagation(); e.preventDefault(); onTimeSignatureChange(ts); }}
              className={"px-2 h-7 rounded-lg text-xs font-semibold tabular-nums transition-colors " + (active
                ? SELECTED
                : "bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-[#f3f0ff] dark:hover:bg-[#2a2440]/60 hover:text-[#6350ef]")}>
              {ts}
            </button>
          );
        })}
      </div>
      {/* Same beat bar as present mode — lets the user confirm the visual pulse
          while dialling in the tempo, including with Sound off. */}
      <BeatBar metronome={metronome} playing={playing} beats={beatsPerBar(timeSignature)} variant="pill" className="mt-2.5 px-1" />
    </RollerPopover>
  );
}

/* MetronomePill — persistent floating control, pinned bottom-left of the song
   view (fixed → stays put through scroll). Reads/controls the SAME metronome as
   the panel's play button; audio logic untouched. CONTEXTUAL appearance:
   • IDLE  → small, low-contrast (▶ + BPM) so it barely draws the eye while reading.
   • PLAYING → grows into a prominent accent-filled STOP control (■ + BPM), with the
     subtle beat pulse, so it's an obvious, easy tap to stop instantly.
   Tap toggles play/stop; the two states cross-fade/grow via a single transition. */
function MetronomePill({ bpm, playing, onToggle, raised, metronome, silent, onSilentChange, beats }: {
  bpm: number;
  playing: boolean;
  onToggle: () => void;
  raised?: boolean;   // lift above the bottom-left offline indicator when it's showing
  metronome: Metronome;
  silent: boolean;
  onSilentChange: (silent: boolean) => void;
  beats: number;
}) {
  // Get out of the way while the reader scrolls by hand: the pill floats over
  // the chart, so during a finger/wheel scroll it fades out and returns ~1s
  // after the gesture ends. Programmatic scrolling (auto-scroll) and playback
  // don't trigger this, so the stop control stays put while performing.
  const [scrollingByHand, setScrollingByHand] = useState(false);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const onGesture = () => {
      setScrollingByHand(true);
      clearTimeout(t);
      t = setTimeout(() => setScrollingByHand(false), 1000);
    };
    window.addEventListener("touchmove", onGesture, { passive: true });
    window.addEventListener("wheel", onGesture, { passive: true });
    return () => {
      clearTimeout(t);
      window.removeEventListener("touchmove", onGesture);
      window.removeEventListener("wheel", onGesture);
    };
  }, []);
  return (
    // Wrapper carries the fixed position that used to live on the button —
    // the Sound/Silent control is interactive and can't nest inside a <button>.
    <div
      style={{ bottom: `calc(env(safe-area-inset-bottom) + ${raised ? "8rem" : "5rem"})`, transition: "all 0.2s ease" }}
      aria-hidden={scrollingByHand || undefined}
      className={"fixed left-4 z-40 print:hidden flex flex-col gap-1.5 items-start " +
        (scrollingByHand ? "opacity-0 translate-y-2 pointer-events-none" : "opacity-100")}>
      {/* Beat bar sits directly above the pill so the tempo is glanceable from
          the same spot the user already looks to start/stop. */}
      <BeatBar metronome={metronome} playing={playing} beats={beats} variant="pill" className="w-24 self-stretch" />
      <div className="flex items-center gap-3">
    <button type="button"
      onPointerDown={(e) => { e.preventDefault(); onToggle(); }}
      aria-pressed={playing}
      aria-label={playing ? `Stop metronome, ${bpm} BPM` : `Start metronome, ${bpm} BPM`}
      style={{ transition: "all 0.2s ease" }}
      className={"inline-flex items-center rounded-full font-semibold tabular-nums " + (playing
        // PLAYING: prominent accent-filled stop control — bigger, filled, ring-lifted,
        // easy to hit to stop instantly.
        ? "h-10 gap-2 pl-3 pr-4 text-sm bg-[#efe9fe] text-[#6350ef] border border-[#e0d6fb] shadow-md shadow-violet-500/15 dark:bg-[#2a2440] dark:text-[#b3a3ff] dark:border-[#3a3358]"
        // IDLE: quiet + minimal — small, low-contrast, barely there.
        : "h-8 gap-1.5 pl-2 pr-2.5 text-xs bg-white/70 dark:bg-slate-900/70 text-slate-500 dark:text-slate-500 border border-slate-200/70 dark:border-slate-700/70 shadow-sm backdrop-blur")}>
      <span className="inline-flex" style={playing ? { animation: `mp-beat ${(60 / bpm).toFixed(3)}s ease-in-out infinite` } : undefined}>
        {playing
          // ■ stop
          ? <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>
          // ▶ play
          : <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>}
      </span>
      {bpm}
    </button>
        <SoundToggle silent={silent} onChange={onSilentChange} variant="pill" />
      </div>
    </div>
  );
}

// Second row of the setlist bar when the open song is MY private version of
// this setlist slot: who sees it, and what I can do with it. Discard asks once
// inline (it can delete my edits).
function PrivateVersionBar({ pv, onAction }: {
  pv: NonNullable<SetlistContext["privateVersion"]>;
  onAction: (a: PrivateVersionAction) => void;
}) {
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const btn = "h-7 px-2 rounded-md text-[11px] font-semibold transition-colors";
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200/70 dark:border-amber-900/50 px-3 py-1">
      <span className="text-[11px] text-amber-800 dark:text-amber-300 min-w-0 flex-1">
        <span className="font-semibold">Your version</span> — only you can see it (in this setlist&apos;s My Versions){pv.inLibrary ? " · also in your library" : ""}
      </span>
      {confirmDiscard ? (
        <span className="flex items-center gap-1">
          <span className="text-[11px] text-amber-800 dark:text-amber-300">{pv.inLibrary ? "Go back to the shared song?" : "Discard your version?"}</span>
          <button type="button" onClick={() => { setConfirmDiscard(false); onAction("discard"); }} className={btn + " text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40"}>Yes</button>
          <button type="button" onClick={() => setConfirmDiscard(false)} className={btn + " text-slate-600 dark:text-slate-300 hover:bg-amber-100 dark:hover:bg-amber-900/40"}>No</button>
        </span>
      ) : (
        <span className="flex items-center gap-1">
          {pv.canShare && (
            <button type="button" onClick={() => onAction("share")} title="Replace the shared song in this setlist with your version, for everyone"
              className={btn + " text-[#6350ef] dark:text-[#b3a3ff] hover:bg-[#f3f0ff] dark:hover:bg-[#2a2440]/40"}>Share with team</button>
          )}
          {!pv.inLibrary && (
            <button type="button" onClick={() => onAction("library")} title="Also keep this version in your library"
              className={btn + " text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/40"}>Save to library</button>
          )}
          <button type="button" onClick={() => setConfirmDiscard(true)} title="Go back to the shared song"
            className={btn + " text-slate-500 dark:text-slate-400 hover:bg-amber-100 dark:hover:bg-amber-900/40"}>{pv.inLibrary ? "Use shared" : "Discard"}</button>
        </span>
      )}
    </div>
  );
}

/** Presenter header: a tiny captioned segmented toggle (Columns / Layout). */
function PresentSegmented({ label, value, options, onChange }: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  return (
    <div className="flex items-center gap-1" role="group" aria-label={label}>
      <div className="tap-vert flex items-center h-7 p-0.5 rounded-md bg-slate-100 dark:bg-slate-800/80">
        {options.map((o) => {
          const on = o.value === value;
          return (
            <button key={o.value} type="button" aria-pressed={on} data-seg={o.value}
              onClick={() => onChange(o.value)}
              className={"h-6 px-2 rounded-[5px] text-[12px] leading-none font-medium tabular-nums transition-colors " + (on
                ? "bg-white text-[#6350ef] shadow-sm dark:bg-[#2a2440] dark:text-[#c9bdfb]"
                : "text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200")}>
              {o.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
